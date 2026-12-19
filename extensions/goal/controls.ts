import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { ended, exhausted, live, newGoal, type Goal, type GoalStore } from "./state.ts";

export const GET = "goal_get";
export const SET = "goal_set";
const schema = Type.Object({
	id: Type.Optional(Type.String()), rev: Type.Optional(Type.Integer({ minimum: 0 })),
	status: Type.Optional(Type.String({ description: "active、waiting、blocked、paused、completed、cancelled" })),
	objective: Type.Optional(Type.String({ minLength: 1, maxLength: 3000 })),
	criteria: Type.Optional(Type.String({ maxLength: 2000, description: "每行一项" })),
	budget: Type.Optional(Type.Integer({ minimum: 0 })), manual: Type.Optional(Type.Boolean({ description: "保留用户最终确认" })),
	note: Type.Optional(Type.String({ minLength: 1, maxLength: 600 })), next: Type.Optional(Type.String({ maxLength: 500 })),
	job: Type.Optional(Type.String({ maxLength: 200 })),
	checked: Type.Optional(Type.Array(Type.Object({
		item: Type.String({ minLength: 1 }), result: Type.String({ minLength: 1, maxLength: 600 }),
		evidence: Type.String({ minLength: 1 }),
	}, { additionalProperties: false }), { minItems: 1, description: "逐项提交核查内容、已证实的结果和本次只读证据 ID。未知请阻塞。" })),
	evidence: Type.Optional(Type.Array(Type.String(), { maxItems: 12 })),
}, { additionalProperties: false });
export type Change = Static<typeof schema>;
export const text = (value: string, terminate = false) => ({ content: [{ type: "text" as const, text: value }], details: {}, terminate });

function snapshot(store: GoalStore, ctx: ExtensionContext, page: number) {
	const view = store.view(ctx, page);
	const g = view.goal;
	const actions: string[] = [];
	if (!view.error) {
		if (!g || ended(g)) actions.push("create");
		else {
			actions.push("cancelled");
			if (live(g)) actions.push("paused");
			if (g.phase === "checking") actions.push("checked", "blocked");
			if (!g.phase && g.status === "active") actions.push("progress", "waiting", "blocked", "completed");
			if (!live(g) && !exhausted(g) && !g.unknownUsage) actions.push("active");
			if (!g.phase && g.status !== "waiting" && !g.unknownUsage) actions.push("modify");
			if (g.reason === "review") actions.push("approve_in_panel");
		}
	}
	return { ...view, goal: g ?? null, actions };
}

export function registerControls(pi: ExtensionAPI, store: GoalStore, enabled: () => boolean,
	apply: (change: Change, ctx: ExtensionContext, signal: AbortSignal | undefined) => Promise<ReturnType<typeof text>>) {
	pi.registerTool({
		name: GET, label: "读取目标", exposure: "model-only", description: "读取目标状态、修订号、证据、预算和分页记录。仅查询，不恢复。",
		parameters: Type.Object({ id: Type.Optional(Type.String()), page: Type.Optional(Type.Integer({ minimum: 0 })) }),
		async execute(_id, args, _signal, _update, ctx) {
			if (!enabled()) throw new Error("只能在持久主会话查询目标。");
			if (args.id && args.id !== store.goal?.id) throw new Error("该目标不是当前目标。");
			return text(JSON.stringify(snapshot(store, ctx, args.page ?? 0)));
		},
	});
	pi.registerTool({
		name: SET, label: "管理目标", exposure: "model-only",
		description: "单独调用。用户明确要求长期执行时用 objective 创建目标，预算 0 表示不限。更新须传当前 id、rev。修改目标用 objective 或 criteria，不能取消人工审批或提高预算。用 note、next 报进度，active 请求恢复，waiting 附 job，completed 按验收条件顺序附 evidence 记录 ID。须人工审批时传 manual=true。",
		parameters: schema,
		async execute(_id, args, signal, _update, ctx) {
			if (!enabled()) throw new Error("只能在持久主会话管理目标。");
			signal?.throwIfAborted();
			const result = await apply(args, ctx, signal);
			return text(JSON.stringify({ message: result.content[0]?.text, ...snapshot(store, ctx, 0) }), result.terminate);
		},
	});
}

/** 只匹配本次主会话输入。扩展代发、历史文本、通知和无法关联的排队输入均不赋权。 */
export function userInput(pi: ExtensionAPI, store: GoalStore) {
	let pending: { text: string; rev: number; id?: string } | undefined;
	let current: typeof pending;
	const clear = () => { pending = current = undefined; };
	pi.on("input", event => {
		clear();
		if (!event.streamingBehavior && (event.source === "interactive" || event.source === "rpc"))
			pending = { text: event.text, rev: store.goal?.rev ?? 0, id: store.goal?.id };
	});
	pi.on("before_agent_start", event => {
		current = event.messageType === "user" && pending?.text === event.prompt ? pending : undefined;
		pending = undefined;
	});
	pi.on("agent_settled", clear);
	pi.on("session_shutdown", clear);
	pi.on("session_tree", clear);
	return {
		clear,
		async authorize(ctx: ExtensionContext, action: string, detail: string, signal?: AbortSignal) {
			const g = store.goal, input = current;
			if (!input || input.rev !== (g?.rev ?? 0) || input.id !== g?.id || ctx.hasPendingMessages())
				throw new Error("缺少当前用户授权或状态已变化，请通过 /goal 面板处理。");
			current = undefined;
			// 输入来源不能证明授权范围。即使文本相同，也只接受本次确认框的答复。
			if (!ctx.hasUI || !await ctx.ui.confirm(`${action}目标？`, `${detail}\n本次输入：${input.text}`, { signal }))
				throw new Error("未确认操作，目标没有变更。");
			signal?.throwIfAborted();
			if (store.goal !== g || ctx.hasPendingMessages()) throw new Error("状态已变化，请重新核对。");
		},
	};
}

export function resume(g: Goal, ctx: ExtensionContext, budget = g.budget, confirmedJob?: string): Goal {
	if (g.unknownUsage) throw new Error("旧记录缺少用量或上限，无法确认剩余预算。");
	if (ended(g) || live(g) || ctx.hasPendingMessages()) throw new Error("当前不能恢复。");
	if (!Number.isSafeInteger(budget) || ((exhausted(g) || budget !== 0) && budget <= g.used)) throw new Error("请提高累计预算。");
	if (ctx.sessionManager.getSessionId() !== g.session || ctx.cwd !== g.cwd) throw new Error("请回到原项目会话。");
	if (g.pending && confirmedJob !== g.pending) throw new Error(`请先核实后台作业 ${g.pending} 的最终结果。`);
	return { ...g, phase: "checking", reason: undefined, budget, evidence: [],
		checks: [g.note || g.objective, ...(g.pending ? g.pending.split("、") : [])] };
}

export function revise(g: Goal, change: Change, ctx: ExtensionContext): Goal {
	const implicit = g.criteria.length === 1 && g.criteria[0] === g.objective;
	const { objective, criteria, budget } = newGoal(ctx.sessionManager, change.objective ?? g.objective,
		change.criteria ?? (implicit ? "" : g.criteria.join("\n")), change.budget ?? g.budget);
	if (g.unknownUsage || (g.budget && (!budget || budget > g.budget))) throw new Error("提高预算须使用面板。");
	return { ...g, objective, criteria, budget, evidence: [], manual: g.manual || !!change.manual, reason: undefined,
		note: change.note ?? "已调整目标，请重新核实验收条件。" };
}
