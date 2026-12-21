import { getSupportedThinkingLevels, type Api, type Model, type Usage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
	buildDelegationCandidates, buildDelegationContext, buildDelegationGuide,
	type DelegationCandidate,
} from "./policy.ts";
import type { DelegationFailureKind } from "./failure.ts";
import { abortable, selectInStages, type SelectionError, type SelectionSource } from "./selection-race.ts";
import { DELEGATION_KNOWLEDGE, DELEGATION_MODEL_SCORES } from "./knowledge.ts";
import { appendSelectionHistory, readSelectionHistory, selectionHistoryPrompt } from "./selection-history.ts";

export const SELECTION_TIMEOUT_MS = 15_000;
const MAX_CONTEXT_BYTES = 28 * 1024;

export type Decision = {
	status: "selected" | "blocked";
	chatModel?: string;
	chatModels?: string[];
	selectionErrors?: SelectionError[];
	selectionSource?: SelectionSource;
	model?: string;
	kind?: string;
	reason?: string;
	failureKind?: DelegationFailureKind;
	selectionGuide?: string;
	durationMs: number;
};

/** 调用方先判断是否创建新任务及是否有显式选择；这里只决定模型，不启动任务。 */
export async function selectTaskModel(
	task: Parameters<typeof buildDelegationContext>[0],
	ctx: Pick<ExtensionContext, "modelRegistry" | "scopedModels">,
	cancellation: AbortSignal,
	onUsage: (usage: Usage) => void,
	started = Date.now(),
): Promise<Decision> {
	let lastCandidates: DelegationCandidate[] | undefined;
	const deadlineMs = started + SELECTION_TIMEOUT_MS;
	const blocked = (reason: string, failureKind: DelegationFailureKind): Decision =>
		({ status: "blocked", reason, failureKind, durationMs: Date.now() - started });
	const registry = ctx.modelRegistry;
	const timeout = AbortSignal.timeout(Math.max(0, deadlineMs - Date.now()));
	const signal = AbortSignal.any([cancellation, timeout]);
	const chatModelIds: string[] = [];
	const selectionErrors: SelectionError[] = [];
	const failure = (reason: string, kind: DelegationFailureKind, guidance?: string): Decision => {
		return { ...blocked(reason, kind),
			...(chatModelIds.length ? { chatModel: chatModelIds[0], chatModels: [...chatModelIds] } : {}),
			...(selectionErrors.length ? { selectionErrors: [...selectionErrors] } : {}),
			...(kind === "cancelled" ? {} : { selectionGuide: guidance ?? buildDelegationGuide(lastCandidates) }) };
	};
	try {
		signal.throwIfAborted();
		if (!task.prompt.trim()) return failure("任务提示词为空。", "invalid_input", "请补充任务正文后再派遣。");
		if (typeof registry.getAvailableOfType !== "function")
			return failure("当前宿主不支持查询选型模型目录。", "unsupported");
		let models: readonly Model<Api>[] = [];
		const candidates = async (): Promise<DelegationCandidate[]> => {
			lastCandidates = undefined;
			models = await abortable(registry.getAvailableOfType("chat", "tsgw", { signal }), signal);
			const available = buildDelegationCandidates(DELEGATION_KNOWLEDGE, models, getSupportedThinkingLevels,
				ctx.scopedModels, DELEGATION_MODEL_SCORES);
			lastCandidates = available;
			return available;
		};
		const available = await candidates();
		if (!available.length) return failure("没有符合选型规则和当前目录/会话范围的聊天模型。", "unavailable");
		const history = readSelectionHistory();
		const context = buildDelegationContext(task, available, selectionHistoryPrompt(history));
		if (Buffer.byteLength(JSON.stringify(context), "utf8") > MAX_CONTEXT_BYTES)
			return failure("选型材料超过 28 KiB，请精简提示词或显式指定模型；未截断任务。", "invalid_input");
		const result = await selectInStages(registry, context, available, {
			models, signal, deadlineMs,
			onStart: source => { chatModelIds.push(source.model); },
			onUsage,
			onError: error => { selectionErrors.push(error); },
		});
		if (Date.now() >= deadlineMs) return failure("分类选型超时（15 秒上限）。", "timeout");
		if ("failure" in result) return failure(result.failure.reason, result.failure.failureKind);
		const { selected, kind, source } = result.winner;
		// 分类过程中目录可能刷新；必须再次校验，不能静默选另一个模型。
		const current = await candidates();
		signal.throwIfAborted();
		if (Date.now() >= deadlineMs) return failure("分类选型超时（15 秒上限）。", "timeout");
		if (!current.some(candidate => candidate.model === selected.model))
			return failure("选定模型或思考档位已不在当前可用候选中。", "model_unavailable");
		appendSelectionHistory({
			prompt: task.prompt,
			...(task.description !== undefined ? { description: task.description } : {}),
			kind,
			model: selected.model,
			at: new Date().toISOString(),
		});
		return { status: "selected", model: selected.model,
			selectionSource: source,
			...(chatModelIds.length ? { chatModel: chatModelIds[0], chatModels: [...chatModelIds] } : {}),
			...(selectionErrors.length ? { selectionErrors: [...selectionErrors] } : {}),
			...(kind ? { kind } : {}), durationMs: Date.now() - started };
	} catch {
		if (cancellation.aborted) return failure("分类选型已取消（调用或会话已结束）。", "cancelled");
		if (timeout.aborted) return failure("分类选型超时（15 秒上限）。", "timeout");
		return failure("分类选型失败（原因未明），请检查目录与宿主认证。", "unknown");
	}
}
