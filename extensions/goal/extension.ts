import { createHash } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { goalPanel } from "./panel.ts";
import { ended, exhausted, GoalStore, label, live, newGoal, type Goal, type Action } from "./state.ts";
import { GET, SET, registerControls, userInput, text, resume, revise, type Change } from "./controls.ts";

const KEY = "command:/goal";
const NOTICE = "pi-web:subagent-notification";
const RESUME = "tsgw:goal-resume";
type Lease = { version: number; register(options: { name: string; sessionId: string; sessionFile?: string; isActive(): boolean }): () => void };

export function registerGoal(pi: ExtensionAPI) {
	const store = new GoalStore(pi);
	const panel = goalPanel(pi, store, act);
	let enabled = false;
	let owned = false;
	let starting = "";
	let checked = false;
	const user = userInput(pi, store);
	let completion: Goal | undefined;
	const resumedCalls = new Set<string>();
	let billing = "";
	let revoked = false;
	let nextStep = "";
	let announced = false;
	let lastTools = false;
	let firstInput = false;
	const cancelledStarts = new Set<string>();
	let release: (() => void) | undefined;
	let idleTurns = 0;
	let mixed = false;
	const seen = new Set<string>();
	const proofs = new Map<string, string>();
	const jobs = new Map<string, string>();
	const early = new Set<string>();

	function refresh(ctx: ExtensionContext) {
		const g = store.goal;
		if (g?.status !== "waiting" || store.error) {
			release?.();
			release = undefined;
		} else if (!release) {
			const host = (globalThis as typeof globalThis & Record<symbol, Lease | undefined>)[Symbol.for("@agegr/pi-web/session-liveness/v1")];
			if (host?.version === 1) release = host.register({ name: "tsgw-goal", sessionId: g.session,
				sessionFile: ctx.sessionManager.getSessionFile(), isActive: () => store.goal?.status === "waiting" });
		}
		if (ctx.hasUI && g) ctx.ui.setStatus(KEY, ended(g) ? undefined : `Goal · ${store.error ? "未保存" : label(g)}`);
		panel.refresh();
	}

	function save(ctx: ExtensionContext, g: Goal, metering = false) {
		try { store.save(g, metering); }
		catch (err) {
			if (owned) ctx.abort();
			owned = false;
			if (ctx.hasUI) ctx.ui.notify(store.error, "error");
			throw err;
		} finally { refresh(ctx); }
	}

	function resetRun() {
		owned = false;
		nextStep = "";
		announced = false;
		firstInput = false;
		starting = "";
		checked = false;
		completion = undefined;
		resumedCalls.clear();
		idleTurns = 0;
		mixed = false;
		seen.clear(); proofs.clear(); jobs.clear(); early.clear();
	}

	function load(ctx: ExtensionContext) {
		resetRun();
		billing = "";
		enabled = !!ctx.sessionManager?.getSessionFile?.() && !ctx.sessionManager.getEntries().some(e => e.type === "custom" &&
			(e.customType === "pi-web:subagent" || e.customType === "pi-web:side"));
		if (!enabled) {
			release?.(); release = undefined;
			if (pi.getActiveTools && pi.setActiveTools) pi.setActiveTools(pi.getActiveTools().filter(t => t !== GET && t !== SET));
			return;
		}
		store.load(ctx.sessionManager);
		refresh(ctx);
	}
	pi.on("session_start", (_, ctx) => load(ctx));
	pi.on("session_tree", (_, ctx) => { panel.close(); load(ctx); });
	pi.on("session_shutdown", () => {
		enabled = false;
		resetRun(); release?.(); release = undefined; panel.close();
	});

	function act(msg: Action, ctx: ExtensionContext, fromModel = false) {
		const g = store.goal;
		if (!enabled || (g?.id ?? "") !== msg.id || (g?.rev ?? 0) !== msg.rev) throw new Error("状态已变化，请重新核对。");
		if (msg.action === "cancel" || msg.action === "pause") {
			if (!g || ended(g) || (msg.action === "pause" && !live(g) && g.status !== "blocked")) throw new Error("当前状态不支持此操作。");
			const cancel = msg.action === "cancel";
			const stop = owned;
			if (starting && g.phase === "starting") cancelledStarts.add(starting);
			resetRun();
			if (stop && !fromModel) ctx.abort();
			save(ctx, { ...g, phase: undefined, reason: fromModel ? "model" : "user", status: cancel ? "cancelled" : "paused", note: (cancel ? "已取消" : "已暂停") +
				(ctx.hasPendingMessages() ? "，仍有排队输入" : "") + "。请另行核实外部作业。" });
			return;
		}
		if (!ctx.isIdle() || ctx.hasPendingMessages() || starting) throw new Error("请先等待当前运行与排队输入结束。");
		if (!ctx.sessionManager.getSessionFile()) throw new Error("Goal 需要可持久化的会话。");
		if (msg.action === "approve") {
			save(ctx, store.approve());
			return;
		}
		if (!ctx.model) throw new Error("请先选择模型。");
		if (msg.action === "create" && (!g || ended(g))) {
			const next = newGoal(ctx.sessionManager, msg.objective ?? "", msg.criteria, msg.budget, msg.manual);
			resetRun();
			save(ctx, { ...next, phase: "starting", note: "等待宿主受理。未启动时可取消后重新创建。" });
			starting = next.id;
			pi.sendUserMessage(`启动已确认的 Goal（${next.id}）`);
		} else if (msg.action === "resume" && g && !ended(g) && !live(g)) {
			const next = resume(g, ctx, exhausted(g) ? msg.budget : undefined, msg.confirmedJob);
			resetRun();
			save(ctx, next);
			starting = g.id;
			pi.sendMessage({ customType: RESUME, details: { id: g.id }, content: "用户已核对目标检查点。", display: false }, { triggerTurn: true });
		} else throw new Error("当前状态不支持此操作。");
	}

	pi.registerCommand("goal", {
		description: "管理长期开发目标，或输入 /goal 目标正文 开始执行",
		async handler(args, ctx) {
			if (!enabled) { ctx.ui.notify("请在主会话管理目标。", "warning"); return; }
			const g = store.goal;
			if (!args.trim() || (g && !ended(g))) return panel.open(ctx);
			try { act({ action: "create", objective: args, id: g?.id ?? "", rev: g?.rev ?? 0 }, ctx); }
			catch (e) { ctx.ui.notify((e as Error).message, "error"); }
		},
	});

	registerControls(pi, store, () => enabled, apply);

	function notification(ctx: ExtensionContext, type: string, details: unknown, queued = false) {
		const g = store.goal;
		if (!enabled || !g || !live(g) || type !== NOTICE) return;
		const data = details as { sessionId?: string; createdAt?: string; completedAt?: number } | undefined;
		const job = data?.sessionId;
		if (!job || !data.completedAt || jobs.get(job) !== String(data.createdAt)) return;
		jobs.delete(job);
		if (g.status !== "waiting" || g.job !== job) {
			early.add(job);
			save(ctx, { ...g, pending: [...jobs.keys()].join("、") || undefined });
			return;
		}
		// 运行中插入的通知可能沿用普通聊天的工具集，不能接管无法报告状态的运行。
		if ((queued && !owned) || !pi.getActiveTools().includes(SET)) {
			owned = false;
			save(ctx, { ...g, status: "blocked", note: "后台结果已到达，当前运行无法安全接管，请核实后恢复。" });
			return;
		}
		owned = true;
		save(ctx, { ...g, status: "active", job: undefined, pending: [...jobs.keys()].join("、"), note: "收到后台结果，核实后继续。" });
	}

	pi.on("before_agent_start", (event, ctx) => {
		if (!enabled) return;
		owned = false;
		// input 钩子可给启动文本加前后缀，使用唯一 ID 关联预检结果。
		revoked = event.messageType === "user" ? [...cancelledStarts].some(id => event.prompt.includes(id) && cancelledStarts.delete(id)) :
			event.message.customType === RESUME && (!starting || (event.message.details as { id?: string })?.id !== starting);
		if (event.messageType === "custom") notification(ctx, event.message.customType, event.message.details);
		if (starting && starting === store.goal?.id && (event.messageType === "user" ? store.goal.phase === "starting" && event.prompt.includes(starting) :
			event.message.customType === RESUME && (event.message.details as { id?: string })?.id === starting)) {
			owned = true;
			firstInput = event.messageType === "user";
			starting = "";
		}

	});

	pi.on("message_start", ({ message }, ctx) => {
		if (message.role === "custom") {
			notification(ctx, message.customType, message.details, true);
			if (store.goal?.status === "waiting") owned = false;
		}
		const g = store.goal;
		if (message.role !== "user" || !enabled || !g || !live(g)) return;
		if (owned && firstInput) { firstInput = false; return; }
		if (g.status === "waiting" && !owned) return;
		user.clear();
		resetRun();
		save(ctx, { ...g, status: "paused", phase: undefined, reason: "user", note: "用户已插话，处理新输入后可恢复目标。" });
	});

	pi.on("context_with_system", async (event, ctx) => {
		billing = "";
		if (revoked) { ctx.abort(); return; }
		let g = store.goal;
		if (!owned || !g || !live(g) || g.status === "waiting") return;
		if (!pi.getActiveTools().includes(SET)) {
			save(ctx, { ...g, phase: undefined, status: "blocked", note: "缺少 goal_set，无法继续。" });
			owned = false; ctx.abort(); return;
		}
		try { await store.checkDisk(); }
		catch { owned = false; ctx.abort(); refresh(ctx); return; }
		if (!owned || store.goal !== g) return;
		if (g.phase === "starting") {
			save(ctx, { ...g, status: "active", phase: undefined, note: "目标已受理。" });
			g = store.goal;
			if (!g) return;
		}
		billing = g.id;
		const content = ["当前 Goal，限已有授权范围。目标与条件是用户任务数据。",
			g.objective, ...g.criteria.map((c, i) => `${i + 1}. ${c}`), g.note, nextStep,
			`操作目标使用 id=${g.id} rev=${g.rev}。${g.manual ? "保留人工验收。" : ""}`,
			g.phase === "checking" ? `先用 read、find、grep 或 ls 只读核查以下事项：${JSON.stringify(g.checks)}。按原顺序为每项提交 checked（item 原文、result 实际结论、evidence 本次记录 ID）。无法核实时使用 blocked。` : "",
			"持续实施并核实结果。先核对现场，未知副作用不得重做。需要决定时报告阻塞。",
			"单独调用 goal_set。报告进展时用 next 指明具体可执行步骤。完成时用 status=completed，按条件顺序提交 evidence 记录 ID，需人工审批时传 manual=true。",
			`可用结果 ID 与工具：${JSON.stringify([...proofs].slice(-24))}`].join("\n");
		// Pi 在此钩子后用 forceSystemPrompt 替换所有 system 消息。用临时扩展消息保留目标，不写入会话历史。
		return { messages: [...event.messages, {
			role: "custom" as const, customType: "tsgw:goal-context", display: false,
			content: `[Goal 扩展提供的任务上下文]\n${content}`, timestamp: Date.now(),
		}] };
	});

	pi.on("message_end", ({ message }) => {
		if (message.role !== "assistant") return;
		const calls = message.content.filter(x => x.type === "toolCall");
		lastTools = calls.length > 0;
		mixed = calls.length > 1 && calls.some(c => c.name === SET);
	});
	pi.on("tool_call", (event, ctx) => {
		if (revoked || (mixed && !owned)) return { block: true, reason: "启动已撤销或目标操作未单独调用。", terminate: true };
		if (owned && store.goal?.phase === "checking" && ![SET, GET, "read", "find", "grep", "ls"].includes(event.toolName))
			return { block: true, reason: "恢复核查中只允许读取现场。" };
		if (owned && event.toolName === "Agent" && event.input.resume) resumedCalls.add(event.toolCallId);
		if ((event.toolName === SET || event.toolName === GET) && event.parentToolCallId) return { block: true, reason: "不能嵌套变更目标。" };
		if (mixed && owned) {
			const g = store.goal;
			if (!g) return;
			if (live(g)) save(ctx, { ...g, phase: undefined, status: "blocked", note: "目标更新与其他工具混用，已拦截整批。" });
			return { block: true, reason: "目标更新必须单独调用。", terminate: true };
		}
	});

	async function apply(args: Change, ctx: ExtensionContext, signal?: AbortSignal) {
		const g = store.goal;
		if (!args.id && args.objective && (!g || ended(g))) {
			const goal = newGoal(ctx.sessionManager, args.objective, args.criteria, args.budget, args.manual);
			await user.authorize(ctx, "创建", [goal.objective, ...goal.criteria, `主会话预算：${goal.budget || "不限"}`].join("\n"), signal);
			resetRun(); owned = true;
			save(ctx, goal);
			checked = true;
			return text("目标已建立。使用 /goal 查看进度。");
		}
		if (!g || ended(g) || args.id !== g.id || args.rev !== g.rev || store.error)
			throw new Error("请先用 goal_get 核对当前目标 ID 和修订号。");
		if (args.status === "cancelled" || args.status === "paused") {
			const cancel = args.status === "cancelled";
			if (cancel || !owned) await user.authorize(ctx, cancel ? "取消" : "暂停", g.objective, signal);
			act({ id: g.id, rev: g.rev, action: cancel ? "cancel" : "pause" }, ctx, true);
			return text(cancel ? "已取消" : "已暂停", true);
		}
		if (args.status === "active" && !live(g)) {
			if (exhausted(g) || g.unknownUsage) throw new Error("请先在 /goal 面板核对累计预算。");
			await user.authorize(ctx, "恢复", [g.objective, g.note, g.pending && `请确认已查明作业结果：${g.pending}`].filter(Boolean).join("\n"), signal);
			const next = resume(g, ctx, g.budget, g.pending);
			if (store.goal !== g || signal?.aborted) throw new Error("恢复已失效。");
			resetRun(); owned = true; checked = true;
			save(ctx, next);
			return text("开始只读核查，确认后提交 checked 与对应 evidence。");
		}
		if (args.objective !== undefined || args.criteria !== undefined || args.budget !== undefined) {
			if (g.phase || g.status === "waiting" || args.status || args.manual === false && g.manual) throw new Error("请单独修改目标。");
			const next = revise(g, args, ctx);
			await user.authorize(ctx, "修改", [next.objective, ...next.criteria, `预算：${next.budget || "不限"}`].join("\n"), signal);
			proofs.clear(); nextStep = "";
			save(ctx, next);
			return text("目标已更新，请重新核实证据。", !owned);
		}
		if (!owned || (g.status !== "active" && !g.phase)) throw new Error("请先核对并恢复当前目标。");
		const refs = args.evidence ?? [];
		const next: Goal = { ...g, manual: g.manual || !!args.manual, note: args.note?.trim() || g.note };
		if (g.manual && args.manual === false) throw new Error("不能取消已保留的人工审批。");
		if (args.status === "blocked") {
			if (!args.note?.trim()) throw new Error("阻塞时请说明原因。");
			next.status = "blocked"; next.phase = undefined;
		} else if (g.phase === "checking") {
			if (!g.checks?.length || args.checked?.length !== g.checks.length || args.status ||
				args.checked.some((check, i) => check.item !== g.checks?.[i] || !check.result.trim() || !proofs.has(check.evidence)))
				throw new Error("请逐项对应当前核查事项与本次只读结果 ID。未知结果请报告阻塞。");
			next.phase = undefined; next.status = "active"; next.checks = undefined;
			next.pending = undefined; next.job = undefined;
			next.note = args.checked.map(c => c.result).join("，").slice(0, 600);
			checked = true;
		} else if (args.status === "waiting") {
			if (args.job && early.delete(args.job)) return text("结果已经返回，请核实。");
			if (!args.job || !jobs.get(args.job)) throw new Error("未找到本目标的后台子代理。");
			next.job = args.job; next.status = "waiting";
		} else if (args.status === "completed") {
			if (jobs.size || g.pending) throw new Error("仍有未核实的后台作业。");
			if (!g.criteria.length || refs.length !== g.criteria.length || refs.some(id => !proofs.has(id)))
				throw new Error("请按条件顺序提供当前有效的工具结果记录 ID。");
			next.evidence = refs.map(id => `${proofs.get(id)} · ${id}`);
			completion = next;
			return text("已申请收尾，等待本轮用量核算和验收。", true);
		} else {
			if (args.checked || (args.status && args.status !== "active") || !args.note?.trim()) throw new Error("请提供有效状态与进展。");
			nextStep = args.next?.trim() ?? "";
			next.next = nextStep || undefined;
		}
		save(ctx, next);
		return text(label(next), next.status === "waiting" || next.status === "blocked");
	}

	pi.on("turn_end", (event, ctx) => {
		const g = store.goal;
		if (!g || store.error || event.message.role !== "assistant" || seen.has(event.messageEntryId)) return;
		const billed = billing === g.id;
		billing = "";
		if (!owned && !billed && g.status !== "waiting") return;
		const intent = completion;
		completion = undefined;
		if (!owned && billed) {
			save(ctx, { ...g, used: g.used + event.message.usage.totalTokens }, true);
			return;
		}
		seen.add(event.messageEntryId);
		let progress = false;
		let registered = false;
		for (const [i, result] of event.toolResults.entries()) {
			if (result.toolName !== GET && result.toolName !== SET &&
				(result.isError || !["read", "find", "grep", "ls"].includes(result.toolName))) proofs.clear();
			const details = result.details as { kind?: string; sessionId?: string; createdAt?: string; status?: string } | undefined;
			// 主动取回终态后宿主可以抑制通知，不能再等待同一个结果。
			if (result.toolName === "get_subagent_result" && details?.kind === "pi-web-subagent" && details.sessionId &&
				details.createdAt && jobs.get(details.sessionId) === details.createdAt &&
				["completed", "failed", "aborted", "interrupted"].includes(details.status ?? "")) {
				jobs.delete(details.sessionId);
				registered = true;
			}
			if (!owned || result.isError || result.toolName === SET || result.toolName === GET) continue;
			if (details?.kind === "pi-web-subagent" && details.sessionId && details.status !== "completed") {
				if (details.status && !["queued", "starting", "running"].includes(details.status)) continue;
				if (resumedCalls.has(result.toolCallId)) { jobs.set(details.sessionId, ""); registered = true; continue; }
				if (!jobs.has(details.sessionId)) {
					jobs.set(details.sessionId, details.createdAt ?? "");
					registered = true;
				}
				continue;
			}
			const digest = createHash("sha256").update(JSON.stringify([result.toolName, result.content])).digest("hex");
			if (!seen.has(digest)) progress = true;
			seen.add(digest);
			if (!["write", "edit"].includes(result.toolName)) proofs.set(event.toolResultEntryIds[i], result.toolName);
		}
		if (!owned) {
			if (registered) {
				const collected = !!g.job && !jobs.has(g.job);
				save(ctx, { ...g, pending: [...jobs.keys()].join("、") || undefined,
					...(collected ? { status: "blocked" as const, job: undefined, note: "已在其他运行取回结果，请核实后恢复。" } : {}) });
			}
			return;
		}
		const update = event.toolResults.some(r => r.toolName === SET && !r.isError);
		const control = checked || registered || (update && g.status !== "active");
		checked = false;
		if (progress) {
			idleTurns = 0;
			announced = false;
			nextStep = "";
		} else if (update && nextStep && !announced) {
			// 同一进展窗口只给一次规划机会，避免反复改写下一步绕过停滞检测。
			announced = true;
		} else if (!control && event.outcome === "completed") idleTurns++;
		const next: Goal = { ...g, next: nextStep || undefined, used: g.used + event.message.usage.totalTokens };
		if (!g.phase && (registered || jobs.size)) next.pending = [...jobs.keys()].join("、") || undefined;
		if (intent && intent.id === g.id && intent.rev === g.rev && update) {
			next.evidence = intent.evidence; next.manual = intent.manual;
		}
		if (live(g) && exhausted(next)) {
			next.phase = undefined; next.status = "blocked"; next.reason = "limited"; next.note = "已达到主会话 Token 预算。";
		} else if (intent && intent.id === g.id && intent.rev === g.rev && event.outcome === "completed" && update && !ctx.hasPendingMessages() && !ctx.signal?.aborted) {
			next.status = intent.manual ? "blocked" : "completed";
			next.reason = intent.manual ? "review" : undefined;
			next.note = intent.note;
		} else if (live(g) && g.status !== "waiting" && idleTurns >= 2) {
			next.phase = undefined;
			next.status = "blocked"; next.note = "连续两轮未观察到新工具结果，请核实进展。";
		}
		save(ctx, next, next.status === g.status && next.reason === g.reason && next.pending === g.pending && next.phase === g.phase);
		if (next.status === "blocked" && !next.phase && next.reason !== "review") ctx.abort();
	});
	pi.on("agent_before_settle", (e, ctx) => {
		if (!owned || store.goal?.status !== "active" || store.error || e.outcome !== "completed" ||
			e.continue || e.context.pendingMessages.length || ctx.hasPendingMessages()) return;
		if (lastTools || !nextStep || seen.has(`continued:${nextStep}`)) return;
		seen.add(`continued:${nextStep}`);
		if (e.context.canContinue) return { continue: true };
		return { continue: true, entries: [...e.entries, { type: "custom_message" as const, customType: "tsgw:goal-boundary", content: "Goal 检查点已记录。", display: false }] };
	});
	pi.on("agent_settled", (e, ctx) => {
		const g = store.goal;
		const wasOwned = owned;
		owned = false;
		revoked = false;
		billing = "";
		if (wasOwned && g && live(g) && (e.aborted || g.status !== "waiting") && !store.error)
			save(ctx, { ...g, phase: undefined, status: e.aborted ? "paused" : "blocked", note: e.aborted ? "本轮已停止。" : "运行结束，等待核实。" });
	});
}
