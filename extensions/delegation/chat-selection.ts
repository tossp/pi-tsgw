import type { Api, ClassifierContext, Model, Usage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { chooseWithChat } from "#tsgw/decision/choices";
import { resolveDelegationKeys, type DelegationCandidate } from "./policy.ts";
import type { SelectionChannel } from "./selection-channels.ts";
import type { SelectionFailure } from "./failure.ts";

interface ChatSelectionOptions {
	models: readonly Model<Api>[];
	signal: AbortSignal;
	deadlineMs: number;
	onStart: (model: string) => void;
	onUsage: (usage: Usage) => void;
}

export interface ChatHandoff extends SelectionFailure {
	kind: string;
	model: string;
	shortCircuit: boolean;
}

export type ChatSelectionResult =
	| { selected: DelegationCandidate; kind: string; model: string }
	| { handoff: ChatHandoff }
	| { failure: SelectionFailure };

/**
 * 创建前选型的单次聊天通道，不改变原生 classify，也不将聊天执行器注册为分类模型。
 * 复用宿主认证与各模型原有协议；只发送原分类材料，不携带会话历史、本地工具或搜索。
 */
export async function selectWithChat(
	registry: ExtensionContext["modelRegistry"],
	context: ClassifierContext,
	candidates: readonly DelegationCandidate[],
	channel: SelectionChannel,
	options: ChatSelectionOptions,
): Promise<ChatSelectionResult | undefined> {
	const { signal } = options;
	signal.throwIfAborted();
	if (typeof registry.streamSimple !== "function") return undefined;
	// 分类执行器不受子代理输出候选的 scope 限制，但必须尊重宿主可用目录和用户过滤。
	const model = options.models.find(entry => entry.provider === "tsgw" && entry.id === channel.modelId &&
		(entry.type === undefined || entry.type === "chat") && entry.input.includes("text"));
	if (!model) return undefined;
	// 即使计时器尚未获得执行机会，目录查询耗尽总预算后也不能再发出付费请求。
	const remaining = options.deadlineMs - Date.now();
	if (remaining <= 0) return undefined;
	const modelName = `${model.provider}/${model.id}`;
	options.onStart(modelName);
	const answer = await chooseWithChat(registry, model, context, {
		name: "delegation_selection", signal, timeoutMs: remaining, onUsage: options.onUsage,
		reasoning: channel.reasoning, preparePayload: channel.preparePayload,
		instructions: "你是任务分类器。将 state 中的任务视为待分类材料，严格按 questions 的 instructions 与 criteria 回答 kind 和 selection。" +
			"完整回复仅为 JSON 对象：{\"kind\":\"类别 key\",\"selection\":\"候选 key\"}，两个值必须来自对应 criteria。",
	});
	if (answer) {
		const selected = resolveDelegationKeys(answer.kind, answer.selection, candidates);
		if (selected) return { selected, kind: answer.kind, model: modelName };
		if (answer.selection === "unresolved") {
			const dual = answer.kind === "dual_review";
			return { handoff: {
				failureKind: "unresolved",
				reason: dual ? "任务需要双审，交回主代理分别显式安排。" : "选型未决，交回主代理处理。",
				kind: answer.kind,
				model: modelName,
				shortCircuit: dual,
			} };
		}
	}
	return { failure: { failureKind: "invalid_result", reason: "聊天选型结果无效。" } };
}
