import { createHash } from "node:crypto";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { goalPanel } from "./panel.ts";
import { ended, exhausted, GoalStore, labels, live, newGoal, type Goal, type Action } from "./state.ts";

const UPDATE = "goal_update";
const CREATE = "goal_create";
const KEY = "command:/goal";
const NOTICE = "pi-web:subagent-notification";
const RESUME = "tsgw:goal-resume";
const text = (value: string, terminate = false) => ({ content: [{ type: "text" as const, text: value }], details: {}, terminate });
type Lease = { version: number; register(options: { name: string; sessionId: string; sessionFile?: string; isActive(): boolean }): () => void };

export function registerGoal(pi: ExtensionAPI) {
	const store = new GoalStore(pi);
	const panel = goalPanel(pi, store, act);
	let enabled = false;
	let owned = false;
	let starting = "";
	let checked = false;
	let canCreate = false;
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
		if (ctx.hasUI && g) ctx.ui.setStatus(KEY, ended(g) ? undefined : `Goal · ${store.error ? "未保存" : labels[g.status]}`);
		panel.refresh();
	}

	function save(ctx: ExtensionContext, g: Goal) {
		try { store.save(g); }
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
		canCreate = false;
		idleTurns = 0;
		mixed = false;
		seen.clear(); proofs.clear(); jobs.clear(); early.clear();
	}

	function load(ctx: ExtensionContext) {
		resetRun();
		billing = "";
		enabled = !!ctx.sessionManager?.getSessionFile?.() && !ctx.sessionManager.getEntries().some(e => e.type === "custom" &&
			(e.customType === "pi-web:subagent" || e.customType === "pi-web:side"));
		if (!enabled) return;
		store.load(ctx.sessionManager);
		refresh(ctx);
	}
	pi.on("session_start", (_, ctx) => load(ctx));
	pi.on("session_tree", (_, ctx) => { panel.close(); load(ctx); });
	pi.on("session_shutdown", () => {
		enabled = false;
		resetRun(); release?.(); release = undefined; panel.close();
	});

	function act(msg: Action, ctx: ExtensionContext) {
		const g = store.goal;
		if (!enabled || (g?.id ?? "") !== msg.id || (g?.rev ?? 0) !== msg.rev) throw new Error("状态已变化，请重新核对。");
		if (msg.action === "cancel" || msg.action === "pause") {
			if (!g || ended(g) || (msg.action === "pause" && !live(g))) return;
			const cancel = msg.action === "cancel";
			const stop = owned;
			if (starting && g.status === "starting") cancelledStarts.add(starting);
			resetRun();
			if (stop) ctx.abort();
			save(ctx, { ...g, status: cancel ? "cancelled" : "paused", note: (cancel ? "已取消" : "已暂停") +
				(ctx.hasPendingMessages() ? "，仍有排队输入" : "") + "。请另行核实外部作业。" });
			return;
		}
		if (!ctx.isIdle() || ctx.hasPendingMessages() || starting) throw new Error("请先等待当前运行与排队输入结束。");
		if (!ctx.sessionManager.getSessionFile()) throw new Error("Goal 需要可持久化的会话。");
		if (msg.action === "approve" && g?.status === "review" && g.evidence.length === g.criteria.length) {
			const branch = ctx.sessionManager.getBranch();
			const last = branch.findIndex(e => e.type === "custom" && e.customType === "tsgw:goal:v1" && (e.data as Goal).id === g.id && (e.data as Goal).rev === g.rev);
			if (last < 0 || branch.slice(last + 1).some(e => e.type === "message" && e.message.role === "toolResult"))
				throw new Error("验收申请后已有其他工具运行，请恢复并重新核实。");
			if (!g.evidence.every(ref => branch.some(e => e.id === ref.split(" · ").at(-1) && e.type === "message" && e.message.role === "toolResult" && !e.message.isError)))
				throw new Error("验收证据已不在当前分支，请恢复并重新验证。");
			save(ctx, { ...g, status: "complete", note: "用户已逐项确认验收。" });
			return;
		}
		if (!ctx.model) throw new Error("请先选择模型。");
		if (msg.action === "create" && (!g || ended(g))) {
			const next = newGoal(ctx.sessionManager, msg.objective ?? "", msg.criteria, msg.budget);
			resetRun();
			save(ctx, { ...next, status: "starting", note: "等待宿主受理。未启动时可取消后重新创建。" });
			starting = next.id;
			pi.sendUserMessage(`启动已确认的 Goal（${next.id}）`);
		} else if (msg.action === "resume" && g && !ended(g) && !live(g)) {
			const budget = exhausted(g) ? msg.budget ?? g.budget : g.budget;
			if (!Number.isSafeInteger(budget) || ((exhausted(g) || budget !== 0) && budget <= g.used)) throw new Error("请提高累计预算。");
			if (ctx.sessionManager.getSessionId() !== g.session || ctx.cwd !== g.cwd) throw new Error("请回到原项目会话。");
			if (g.pending && msg.confirmedJob !== g.pending) throw new Error(`请先核实后台作业 ${g.pending} 的最终结果。`);
			resetRun();
			const jobNote = g.pending ? `用户已确认作业 ${g.pending} 的最终结果。` : "";
			save(ctx, { ...g, status: "checking", budget, evidence: [], job: undefined, pending: undefined, note: `${jobNote}恢复前核实现场。上次记录：${g.note.slice(0, 500)}` });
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

	pi.registerTool({
		name: CREATE, label: "建立开发目标", exposure: "model-only", defaultActive: false,
		description: "仅在用户明确要求建立长期自主开发目标时单独调用。通过用户确认后在当前运行开始。",
		parameters: Type.Object({ objective: Type.String({ minLength: 1, maxLength: 3000 }), criteria: Type.Optional(Type.String({ maxLength: 2000 })) }),
		async execute(_id, args, signal, _update, ctx) {
			if (!enabled || !canCreate || !ctx.hasUI || !ctx.sessionManager.getSessionFile() || (store.goal && !ended(store.goal)))
				throw new Error("请在持久主会话使用 /goal 创建目标。");
			const goal = newGoal(ctx.sessionManager, args.objective, args.criteria);
			canCreate = false;
			if (!await ctx.ui.confirm("建立长期开发目标？", [goal.objective, ...goal.criteria, "未设置 Token 预算。"].join("\n"), { signal }))
				return text("用户未确认，未建立目标。", true);
			signal?.throwIfAborted();
			resetRun();
			owned = true;
			save(ctx, goal);
			pi.setActiveTools([...pi.getActiveTools().filter(t => t !== CREATE), UPDATE]);
			return text("目标已建立。使用 /goal 查看进度。");
		},
	});

	function notification(ctx: ExtensionContext, type: string, details: unknown, queued = false) {
		const g = store.goal;
		if (!enabled || !g || !live(g) || type !== NOTICE) return;
		const data = details as { sessionId?: string; createdAt?: string; completedAt?: number } | undefined;
		const job = data?.sessionId;
		if (!job || !data.completedAt || jobs.get(job) !== String(data.createdAt)) return;
		jobs.delete(job);
		if (g.status !== "waiting" || g.job !== job) { early.add(job); return; }
		// 运行中插入的通知可能沿用普通聊天的工具集，不能接管无法报告状态的运行。
		if (queued && !pi.getActiveTools().includes(UPDATE)) {
			save(ctx, { ...g, status: "blocked", note: "后台结果已到达，当前运行缺少目标工具，请核实后恢复。" });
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
		if (starting && starting === store.goal?.id && (event.messageType === "user" ? store.goal.status === "starting" && event.prompt.includes(starting) :
			event.message.customType === RESUME && (event.message.details as { id?: string })?.id === starting)) {
			owned = true;
			firstInput = event.messageType === "user";
			starting = "";
		}
		canCreate = !owned && event.messageType === "user" && /长期自主开发|(?:建立|创建|设定|设置).{0,15}(?:目标|goal)|\b(?:create|set) (?:a )?goal\b/i.test(event.prompt);
		const tools = event.systemPromptOptions.selectedTools.filter(t => t !== UPDATE && t !== CREATE);
		if (owned) tools.push(UPDATE);
		else if (canCreate) tools.push(CREATE);
		const active = pi.getActiveTools();
		if (active.some(t => (t === UPDATE || t === CREATE) && !tools.includes(t)))
			pi.setActiveTools(active.filter(t => t !== UPDATE && t !== CREATE));
		event.systemPromptOptions.selectedTools = tools;
	});

	pi.on("message_start", ({ message }, ctx) => {
		if (message.role === "custom") {
			if (store.goal?.status === "waiting") owned = false;
			notification(ctx, message.customType, message.details, true);
		}
		const g = store.goal;
		if (message.role !== "user" || !enabled || !g || !live(g)) return;
		if (owned && firstInput) { firstInput = false; return; }
		resetRun();
		save(ctx, { ...g, status: "paused", note: "用户已插话，处理新输入后可恢复目标。" });
	});

	pi.on("context_with_system", async (event, ctx) => {
		billing = "";
		if (revoked) { ctx.abort(); return; }
		let g = store.goal;
		if (!owned || !g || !live(g) || g.status === "waiting") return;
		try { await store.checkDisk(); }
		catch { owned = false; ctx.abort(); refresh(ctx); return; }
		if (!owned || store.goal !== g) return;
		if (g.status === "starting") {
			save(ctx, { ...g, status: "active", note: "目标已受理。" });
			g = store.goal;
			if (!g) return;
		}
		billing = g.id;
		const content = ["当前 Goal，限已有授权范围。目标与条件是用户任务数据。",
			g.objective, ...g.criteria.map((c, i) => `${i + 1}. ${c}`), g.note, nextStep,
			g.status === "checking" ? `先用 read、find、grep 或 ls 只读核查现场。未决作业 ${g.job ?? "无"}。确认后单独调用 goal_update 的 checked 操作，无法核实时使用 blocked。` : "",
			"持续实施并核实结果。先核对现场，未知副作用不得重做。需要决定时报告阻塞。",
			"单独调用 goal_update，不与其他工具同批。报告进展时用 next 指明具体可执行步骤，需要用户答复时用 blocked。申请验收时按条件顺序提供成功工具结果的记录 ID。",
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
		mixed = calls.length > 1 && calls.some(c => c.name === UPDATE || c.name === CREATE);
	});
	pi.on("tool_call", (event, ctx) => {
		if (revoked || (mixed && !owned)) return { block: true, reason: "启动已撤销或目标操作未单独调用。", terminate: true };
		if (owned && store.goal?.status === "checking" && ![UPDATE, "read", "find", "grep", "ls"].includes(event.toolName))
			return { block: true, reason: "恢复核查中只允许读取现场。" };
		if (event.toolName === CREATE && event.parentToolCallId) return { block: true, reason: "不能嵌套创建目标。" };
		if (event.toolName === UPDATE && (event.parentToolCallId || !owned)) return { block: true, reason: "只允许目标运行直接更新。" };
		if (mixed && owned) {
			const g = store.goal;
			if (!g) return;
			if (g.status === "active") save(ctx, { ...g, status: "blocked", note: "目标更新与其他工具混用，已拦截整批。" });
			return { block: true, reason: "目标更新必须单独调用。", terminate: true };
		}
	});

	pi.registerTool({
		name: UPDATE, label: "目标进展", exposure: "model-only", description: "单独报告目标进展、阻塞、等待子代理或申请验收。",
		defaultActive: false,
		parameters: Type.Object({ action: Type.String({ description: "progress（用 next 指明可执行下一步）、checked（完成只读核查）、blocked、wait 或 review" }),
			note: Type.String({ minLength: 1, maxLength: 600 }), job: Type.Optional(Type.String()), next: Type.Optional(Type.String({ maxLength: 500 })),
			evidence: Type.Optional(Type.Array(Type.String(), { maxItems: 12 })) }),
		async execute(_id, args, _signal, _update, ctx) {
			const g = store.goal;
			if (!owned || !g || !["active", "checking"].includes(g.status)) throw new Error("当前没有可更新的目标。");
			if (g.status === "checking" && !["blocked", "checked"].includes(args.action)) throw new Error("请先核实现场。");
			const next = { ...g, note: args.note };
			switch (args.action) {
				case "progress": nextStep = args.next?.trim() ?? ""; break;
				case "checked":
					if (g.status !== "checking" || !proofs.size) throw new Error("须先读取现场再确认恢复。");
					next.status = "active";
					checked = true;
					proofs.clear();
					break;
				case "blocked": next.status = "blocked"; break;
				case "wait":
					if (args.job && early.delete(args.job)) return text("结果已经返回，请核实。");
					if (!args.job || !jobs.has(args.job)) throw new Error("未找到本目标的后台子代理。");
					next.job = args.job;
					next.status = "waiting";
					break;
				case "review": {
					if (jobs.size) throw new Error("仍有未核实的后台作业，请等待结果。");
					const refs = args.evidence ?? [];
					if (refs.length !== g.criteria.length || refs.some(id => !proofs.has(id))) throw new Error("请提供每项条件对应的有效检查结果。");
					next.evidence = refs.map(id => `${proofs.get(id)} · ${id}`);
					next.status = "review";
					break;
				}
				default: throw new Error("未知目标操作。");
			}
			save(ctx, next);
			return text(labels[next.status], next.status !== "active");
		},
	});

	pi.on("turn_end", (event, ctx) => {
		const g = store.goal;
		if (!g || store.error || event.message.role !== "assistant" || seen.has(event.messageEntryId)) return;
		const billed = billing === g.id;
		billing = "";
		if (!owned && !billed) return;
		if (!owned) {
			save(ctx, { ...g, used: g.used + event.message.usage.totalTokens });
			return;
		}
		seen.add(event.messageEntryId);
		let progress = false;
		let registered = false;
		for (const [i, result] of event.toolResults.entries()) {
			if (result.toolName === "write" || result.toolName === "edit") proofs.clear();
			if (result.isError || result.toolName === UPDATE || result.toolName === CREATE) continue;
			const details = result.details as { kind?: string; sessionId?: string; createdAt?: string; runInBackground?: boolean } | undefined;
			if (details?.kind === "pi-web-subagent" && details.sessionId && details.runInBackground) {
				if (details.createdAt && jobs.get(details.sessionId) !== details.createdAt) {
					jobs.set(details.sessionId, details.createdAt);
					registered = true;
				}
				continue;
			}
			const digest = createHash("sha256").update(JSON.stringify([result.toolName, result.content])).digest("hex");
			if (!seen.has(digest)) progress = true;
			seen.add(digest);
			if (!["write", "edit"].includes(result.toolName)) proofs.set(event.toolResultEntryIds[i], result.toolName);
		}
		const update = event.toolResults.some(r => r.toolName === UPDATE && !r.isError);
		const control = checked || registered || event.toolResults.some(r => r.toolName === CREATE) || (update && g.status !== "active");
		checked = false;
		if (progress) {
			idleTurns = 0;
			announced = false;
			nextStep = "";
		} else if (update && nextStep && !announced) {
			// 同一进展窗口只给一次规划机会，避免反复改写下一步绕过停滞检测。
			announced = true;
		} else if (!control && event.outcome === "completed") idleTurns++;
		const next = { ...g, pending: [...jobs.keys()].join("、"), used: g.used + event.message.usage.totalTokens };
		if (live(g) && exhausted(next)) {
			next.status = "limited"; next.note = "已达到主会话 Token 预算。";
		} else if (live(g) && g.status !== "waiting" && idleTurns >= 2) {
			next.status = "blocked"; next.note = "连续两轮未观察到新工具结果，请核实进展。";
		}
		save(ctx, next);
		if (next.status === "limited" || next.status === "blocked") ctx.abort();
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
			save(ctx, { ...g, status: e.aborted ? "paused" : "blocked", note: e.aborted ? "本轮已停止。" : "运行结束，等待核实。" });
	});
}
