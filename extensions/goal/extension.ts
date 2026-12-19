import { randomUUID } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { registerControls } from "./controls.ts";
import { decide, decisionInput } from "./decision.ts";
import { goalPanel } from "./panel.ts";
import { ENTRY, previousObjective, type Action, type View } from "./state.ts";

type Activity = { subagentsActive: boolean; wakeupsPending: boolean | null };
type Lease = { version: number; register(options: { name: string; sessionId: string; sessionFile?: string; isActive(): boolean }): () => void };

function busy(pi: ExtensionAPI) {
	let state: Activity | undefined;
	pi.events.emit("tsgw/v1/session-activity", { respond: (s: Activity) => { state = s; } });
	if (state?.subagentsActive || state?.wakeupsPending) return true;
	if (state?.subagentsActive === false && state.wakeupsPending === false) return false;
	throw new Error("无法确认后台活动，请检查宿主版本及唤醒调度状态。");
}

export function registerGoal(pi: ExtensionAPI) {
	let goal: View | undefined;
	let unsubscribe: (() => void) | undefined;
	let judging: AbortController | undefined;
	let latest = "", previous = "";
	let release: (() => void) | undefined;
	let mixed = false;
	let instruction = "";
	let stale = false, summary = false;
	let notificationRevision: string | undefined;
	const panel = goalPanel(pi, () => goal, act);
	function invalidate() {
		judging?.abort();
		judging = undefined;
		latest = "";
	}
	function refresh(ctx: ExtensionContext, note: string) {
		if (!goal) return;
		goal.note = note;
		if (ctx.hasUI) ctx.ui.setStatus("command:/goal", goal.enabled ? `Goal · ${note}` : undefined);
		panel.refresh();
	}
	function change(ctx: ExtensionContext, enabled: boolean, objective: string, note: string) {
		invalidate();
		previous = "";
		release?.(); release = undefined;
		goal = { enabled: false, objective, revision: randomUUID(), note };
		try {
			pi.appendEntry(ENTRY, { enabled, objective });
		} catch {
			const error = "目标保存失败，自动续跑已关闭。";
			refresh(ctx, error);
			if (ctx.hasUI) ctx.ui.notify(error, "error");
			return false;
		}
		goal.enabled = enabled;
		if (enabled) {
			const host = (globalThis as typeof globalThis & Record<symbol, Lease | undefined>)[Symbol.for("@agegr/pi-web/session-liveness/v1")];
			if (host?.version === 1) release = host.register({ name: "tsgw-goal", sessionId: ctx.sessionManager.getSessionId(),
				sessionFile: ctx.sessionManager.getSessionFile(), isActive: () => goal?.enabled === true });
		}
		refresh(ctx, note);
		return true;
	}
	function close(ctx: ExtensionContext, note: string) {
		return goal?.enabled && change(ctx, false, goal.objective, note);
	}
	function notify(action: "start" | "continue" | "summary") {
		// 历史只保留中性标记，具体指令仅附在匹配的运行上。
		pi.sendMessage({ customType: `tsgw:goal-${action}`, content: "Goal 通知", display: false,
			details: { revision: goal?.revision } }, { triggerTurn: true });
	}
	function act(msg: Action, ctx: ExtensionContext, fromModel = false) {
		if (!goal || goal.revision !== msg.revision) throw new Error("目标已变化，请重读。");
		if (!msg.enabled) {
			if (!close(ctx, "已关闭")) throw new Error("未开启或保存失败。");
			return;
		}
		if (goal.enabled) throw new Error("请先关闭现有目标。");
		if (!fromModel && (!ctx.isIdle() || ctx.hasPendingMessages())) throw new Error("请等待会话空闲再开启。");
		const objective = (msg.objective ?? goal.objective).trim();
		if (!objective || objective.length > 6000) throw new Error("请填写目标，最多 6000 字。");
		if (!ctx.model) throw new Error("请先选择模型。");
		if (!change(ctx, true, objective, "执行中")) { if (fromModel) ctx.abort(); throw new Error("开启失败。"); }
		if (!fromModel) notify("start");
	}
	function reset() {
		invalidate(); panel.close(); release?.(); release = undefined;
		unsubscribe?.(); unsubscribe = undefined;
		goal = undefined;
		previous = instruction = ""; stale = mixed = summary = false; notificationRevision = undefined;
	}
	function load(ctx: ExtensionContext) {
		reset();
		const objective = previousObjective(ctx);
		if (objective === undefined) {
			if (pi.getActiveTools && pi.setActiveTools) pi.setActiveTools(pi.getActiveTools().filter(t => t !== "goal_get" && t !== "goal_set"));
			return;
		}
		const stop = pi.events.on("tsgw/v1/session-stop", () => close(ctx, "用户已停止"));
		const input = pi.events.on("tsgw/v1/session-input", () => { if (judging) invalidate(); });
		unsubscribe = () => { stop(); input(); };
		goal = { enabled: false, objective, revision: randomUUID(), note: "已关闭" };
	}
	pi.on("session_start", (_, ctx) => load(ctx));
	pi.on("session_tree", (_, ctx) => load(ctx));
	pi.on("session_shutdown", reset);
	registerControls(pi, () => goal, act);
	pi.registerCommand("goal", {
		description: "查看或开启目标，/goal off 关闭自动续跑",
		async handler(args, ctx) {
			if (!goal) return ctx.ui.notify("请在持久主会话中使用 Goal。", "warning");
			const text = args.trim();
			if (!text) return panel.open(ctx);
			try { act({ enabled: text !== "off", objective: text, revision: goal.revision }, ctx); }
			catch (e) { ctx.ui.notify((e as Error).message, "error"); }
		},
	});
	pi.on("input", e => { if (goal?.enabled && e.text.trim() !== "/goal") invalidate(); });
	pi.on("before_agent_start", event => {
		invalidate(); stale = mixed = summary = false; instruction = ""; notificationRevision = undefined;
		if (!goal || event.messageType !== "custom") return;
		const kind = event.message.customType;
		if (!["tsgw:goal-start", "tsgw:goal-continue", "tsgw:goal-summary"].includes(kind)) return;
		notificationRevision = (event.message.details as { revision?: string })?.revision;
		stale = notificationRevision !== goal.revision;
		summary = kind === "tsgw:goal-summary";
		instruction = summary ? "请只输出本次工作总结和下一步建议，说明实际完成部分、验证结果与阻塞。不要执行新工作。" :
			"请按用户最新授权自主推进目标并核实结果，不必汇报给 Goal。";
	});
	pi.on("message_start", ({ message }) => {
		// steer 和 followUp 可在同一运行投递，不能把总结限制带给后来的消息。
		const report = message.role === "custom" && ["pi-web:subagent-notification", "pi-web:wakeup-notification"].includes(message.customType);
		if (message.role !== "user" && !report) return;
		summary = stale = false;
		notificationRevision = undefined;
		instruction = report && goal?.enabled ? "请核实宿主返回的结果，按当前用户授权继续原目标。" : "";
		if (instruction) notificationRevision = goal?.revision;
	});
	pi.on("context_with_system", (event, ctx) => {
		if (stale) { ctx.abort(); return; }
		if (notificationRevision && notificationRevision !== goal?.revision) return;
		if (!goal || !instruction) return;
		return { messages: [...event.messages, { role: "custom" as const, customType: "tsgw:goal-context", display: false,
			content: `${instruction}\n用户目标：${goal.objective}`, timestamp: Date.now() }] };
	});
	pi.on("message_end", ({ message }) => {
		if (!goal || message.role !== "assistant") return;
		const calls = message.content.filter(c => c.type === "toolCall");
		mixed = calls.length > 1 && calls.some(c => c.name === "goal_set");
		latest = message.stopReason === "stop" ? message.content.filter(c => c.type === "text").map(c => c.text).join("\n") : "";
	});
	pi.on("tool_call", event => {
		if (summary) return { block: true, terminate: true, reason: "总结时仅输出结果和下一步建议。" };
		if (mixed || stale || (event.toolName === "goal_set" && event.parentToolCallId))
			return { block: true, terminate: true, reason: "目标操作已失效或未单独调用。" };
	});
	pi.on("agent_settled", (event, ctx) => {
		instruction = ""; stale = mixed = summary = false; notificationRevision = undefined;
		if (!goal?.enabled) return;
		if (event.aborted || !latest.trim()) { close(ctx, "运行中断，已关闭"); return; }
		const controller = new AbortController();
		judging = controller;
		setImmediate(() => void evaluate(ctx, controller).catch(() => {
			if (controller.signal.aborted || judging !== controller) return;
			// SDK dispose() 可直接使上下文过期，此时不能再写入或触发界面操作。
			try { if (!ctx.isIdle()) return; } catch { reset(); return; }
			const warning = "未获得有效的后台状态或分类结果，已关闭自动续跑。请核对宿主与分类目录。";
			if (close(ctx, warning) && ctx.hasUI) ctx.ui.notify(warning, "warning");
		}));
	});
	async function evaluate(ctx: ExtensionContext, controller: AbortController) {
		function ready() {
			if (judging !== controller || !goal?.enabled || !ctx.isIdle() || ctx.hasPendingMessages()) return false;
			if (!busy(pi)) return true;
			refresh(ctx, "等待后台工作返回，若没有回报请手动继续");
			return false;
		}
		if (!goal || !ready()) return;
		refresh(ctx, "判断中");
		const input = decisionInput(ctx, goal.objective, latest);
		const answer = await decide(ctx, input, controller.signal);
		if (!ready()) return;
		if (answer === "stop") {
			if (close(ctx, "已关闭，已请求总结")) notify("summary");
			return;
		}
		const key = JSON.stringify(input.state);
		if (key === previous) {
			const reason = "连续判断没有新结果，自动续跑已关闭。";
			if (close(ctx, reason) && ctx.hasUI) ctx.ui.notify(reason, "warning");
			return;
		}
		previous = key;
		refresh(ctx, "继续执行");
		notify("continue");
	}
}
