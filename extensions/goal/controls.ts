import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { CLASSIFIER } from "./decision.ts";
import type { Action, View } from "./state.ts";

export function registerControls(pi: ExtensionAPI, view: () => View | undefined,
	act: (action: Action, ctx: ExtensionContext, fromModel: boolean) => void) {
	let pending: { text: string; revision: string } | undefined;
	let current: typeof pending;
	const clear = () => { pending = current = undefined; };
	pi.on("input", event => {
		clear();
		const g = view();
		if (g && !event.streamingBehavior && (event.source === "interactive" || event.source === "rpc"))
			pending = { text: event.text, revision: g.revision };
	});
	pi.on("before_agent_start", event => {
		current = event.messageType === "user" && pending?.text === event.prompt ? pending : undefined;
		pending = undefined;
	});
	pi.on("agent_settled", clear);
	pi.on("session_shutdown", clear);
	pi.on("session_tree", clear);
	const snapshot = () => {
		const g = view();
		if (!g) throw new Error("请在持久主会话中管理目标。");
		return { content: [{ type: "text" as const, text: JSON.stringify(g) }], details: {} };
	};
	pi.registerTool({
		name: "goal_get", label: "查看目标", exposure: "model-only", description: "查询当前会话的 Goal 开关和目标，不启动任务。",
		parameters: Type.Object({}, { additionalProperties: false }), async execute() { return snapshot(); },
	});
	pi.registerTool({
		name: "goal_set", label: "开关目标", exposure: "model-only",
		description: "仅按用户明确要求单独调用。enabled=true 开启或恢复，首次指定 objective；false 关闭。无需上报进度或主动申请完成。",
		parameters: Type.Object({ enabled: Type.Boolean(), objective: Type.Optional(Type.String({ minLength: 1, maxLength: 6000 })) },
			{ additionalProperties: false }),
		async execute(_id, args, signal, _update, ctx) {
			const g = view(), input = current;
			current = undefined;
			if (!g || !input || input.revision !== g.revision || ctx.hasPendingMessages()) throw new Error("请通过 /goal 控制当前目标。");
			const objective = args.objective?.trim() ?? g.objective;
			if (!objective || (!args.enabled && args.objective !== undefined)) throw new Error("请核对目标正文和操作。");
			const prompt = args.enabled ? `开启后由 ${CLASSIFIER} 判断是否继续，可能产生额外用量。` : "关闭自动续跑。";
			if (!ctx.hasUI || !await ctx.ui.confirm(prompt, `${objective}\n本次输入：${input.text}`, { signal }))
				throw new Error("用户未确认操作。");
			signal?.throwIfAborted();
			if (ctx.hasPendingMessages()) throw new Error("有新的排队输入，操作已失效。");
			act({ ...args, revision: g.revision }, ctx, true);
			return snapshot();
		},
	});
}
