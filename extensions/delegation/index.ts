import { getSupportedThinkingLevels, type ModelThinkingLevel, type Usage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, MessageEndEventResult, ToolCallEventResult, ToolResultEvent, ToolResultEventResult } from "@earendil-works/pi-coding-agent";
import { isPlainObject } from "#tsgw/models/_tools";
import { SELECTION_TIMEOUT_MS, selectTaskModel, type Decision } from "./select-task.ts";

const GUIDANCE = "新建子代理时，直接调用 Agent，写清任务、必要事实、输入与工具条件、关键难点、验收标准和约束。" +
	"用户指定模型或固定审阅组合时按要求显式传 model；否则省略 model，由 TSGW 自动补入模型与思考档位。" +
	"resume 沿用原模型与已有选型。";

interface Attempt {
	started: number;
	controller: AbortController;
	completion: Promise<Decision>;
	decision?: Decision;
	usage?: Usage;
}

function selectionErrorsText(decision: Decision): string {
	return decision.selectionErrors?.length ? "\n选型通道报错（返回前已收到）：\n" +
		decision.selectionErrors.map(error => `- ${error.source.model}：${error.reason}`).join("\n") : "";
}

function failureText(decision: Decision): string {
	const sourceLine = decision.failureKind === "unresolved" && decision.selectionSource
		? `\n选型来源：聊天模型 ${decision.selectionSource.model}${decision.kind ? `（已判类别：${decision.kind}，按规则交回主代理）` : "（按规则交回主代理）"}`
		: `\n选型来源：无（未完成有效选型${decision.chatModels?.length ? `；已尝试聊天模型 ${decision.chatModels.join("、")}` : ""}）。`;
	return `TSGW ${decision.reason ?? "分类选型未完成。"}本次未创建子代理。` +
		sourceLine +
		selectionErrorsText(decision) +
		(decision.selectionGuide ? `\n\n${decision.selectionGuide}` : "");
}

/** 按参数契约识别兼容 Agent，不把宿主的工具暴露方式作为选型前提。 */
function hasAgent(pi: ExtensionAPI): boolean {
	const tool = (pi.getAllTools?.() ?? []).find(entry => entry.name === "Agent");
	if (!tool || !isPlainObject(tool.parameters)) return false;
	const properties = tool.parameters.properties;
	return isPlainObject(properties) && ["prompt", "model", "resume"].every(name =>
		isPlainObject(properties[name]) && properties[name].type === "string");
}

function supplied(value: unknown): boolean {
	return typeof value === "string" && value.trim().length > 0;
}

const WAKEUP_NOTIFICATION_TYPE = "pi-web:wakeup-notification";

function isConversationEntry(entry: { type: string; message?: { role?: string } }): boolean {
	return entry.type === "message" && ["user", "assistant", "toolResult", "custom"].includes(entry.message?.role ?? "");
}

function isFirstWakeupTurn(
	entries: readonly { type: string; customType?: string; message?: { role?: string; customType?: string } }[],
	branch: readonly { type: string; message?: { role?: string } }[],
): boolean {
	if (entries.some(entry => entry.type === "message" && entry.message?.role === "custom" &&
		entry.message.customType === WAKEUP_NOTIFICATION_TYPE)) return false;
	return !branch.some(isConversationEntry);
}

function wakeupText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content.filter((block): block is { type: "text"; text: string } =>
		isPlainObject(block) && block.type === "text" && typeof block.text === "string")
		.map(block => block.text).join("\n");
}

function selectedModelParts(value: string): { provider: string; id: string; level: ModelThinkingLevel } | undefined {
	const slash = value.indexOf("/");
	const colon = value.lastIndexOf(":");
	if (slash <= 0 || colon <= slash + 1 || colon === value.length - 1) return;
	return { provider: value.slice(0, slash), id: value.slice(slash + 1, colon), level: value.slice(colon + 1) as ModelThinkingLevel };
}

function addUsage(first: Usage | undefined, second: Usage | undefined): Usage | undefined {
	if (!first) return second;
	if (!second) return first;
	return {
		input: first.input + second.input, output: first.output + second.output,
		cacheRead: first.cacheRead + second.cacheRead, cacheWrite: first.cacheWrite + second.cacheWrite,
		totalTokens: first.totalTokens + second.totalTokens,
		cost: {
			input: first.cost.input + second.cost.input, output: first.cost.output + second.cost.output,
			cacheRead: first.cost.cacheRead + second.cost.cacheRead,
			cacheWrite: first.cost.cacheWrite + second.cost.cacheWrite, total: first.cost.total + second.cost.total,
		},
		...(first.reasoning === undefined && second.reasoning === undefined ? {} :
			{ reasoning: (first.reasoning ?? 0) + (second.reasoning ?? 0) }),
		...(first.cacheWrite1h === undefined && second.cacheWrite1h === undefined ? {} :
			{ cacheWrite1h: (first.cacheWrite1h ?? 0) + (second.cacheWrite1h ?? 0) }),
	};
}

/** 只接管新建 Agent 的一次选型；不拥有子会话，不接触其后续轮次或调度。 */
export function registerDelegation(pi: ExtensionAPI): void {
	let active = false;
	let lifecycle = new AbortController();
	const attempts = new Map<string, Attempt>();
	const clear = () => {
		for (const attempt of attempts.values()) attempt.controller.abort();
		attempts.clear();
	};
	pi.on("session_start", (_event, ctx) => {
		active = false;
		lifecycle.abort();
		clear();
		lifecycle = new AbortController();
		// Pi Web 在 session_start 前写入该公开可读标记；普通 fork 的 parentSession 不是角色证据。
		const entries = ctx?.sessionManager?.getEntries?.() ?? [];
		active = !entries.some(entry => entry.type === "custom" && entry.customType === "pi-web:subagent");
	});
	pi.on("session_shutdown", () => {
		active = false;
		lifecycle.abort();
		clear();
	});
	pi.on("agent_end", clear);
	pi.on("before_agent_start", event => {
		if (!active || !pi.getActiveTools().includes("Agent") || !hasAgent(pi)) return;
		if (event.systemPromptOptions) event.systemPromptOptions.sections.tsgw_delegation = GUIDANCE;
		else return { systemPrompt: `${event.systemPrompt}\n\n${GUIDANCE}` };
	});

	pi.on("message_start", async (event, ctx) => {
		if (!active || event.message.role !== "custom" || event.message.customType !== WAKEUP_NOTIFICATION_TYPE) return;
		const entries = ctx.sessionManager.getEntries();
		if (!isFirstWakeupTurn(entries, ctx.sessionManager.getBranch())) return;
		const decision = await selectTaskModel({ prompt: wakeupText(event.message.content) }, ctx, ctx.signal ?? new AbortController().signal, () => {});
		if (decision.status !== "selected" || !decision.model) return;
		const parts = selectedModelParts(decision.model);
		if (!parts) return;
		const model = ctx.modelRegistry.find(parts.provider, parts.id);
		if (!model || !getSupportedThinkingLevels(model).includes(parts.level)) return;
		if (!await pi.setModel(model)) return;
		pi.setThinkingLevel(parts.level);
	});

	pi.on("tool_call", async (event, ctx): Promise<ToolCallEventResult | undefined> => {
		if (event.toolName !== "Agent" || supplied(event.input.resume) || supplied(event.input.model)) return;
		if (!active || !hasAgent(pi)) return;
		const caller = ctx.signal;
		let attempt = attempts.get(event.toolCallId);
		if (!attempt) {
			attempt = { started: Date.now(), controller: new AbortController(), completion: Promise.resolve({ status: "blocked", durationMs: 0 }) };
			attempts.set(event.toolCallId, attempt);
			const input: Record<string, unknown> = event.input;
			const task = {
				prompt: typeof input.prompt === "string" ? input.prompt : "",
				...(typeof input.description === "string" ? { description: input.description } : {}),
				...(typeof input.subagent_type === "string" ? { subagent_type: input.subagent_type } : {}),
				...(Array.isArray(input.input_files) && input.input_files.every(path => typeof path === "string") ?
					{ input_files: [...input.input_files] as string[] } : {}),
				...(typeof input.run_in_background === "boolean" ? { run_in_background: input.run_in_background } : {}),
			};
			const cancellation = AbortSignal.any([lifecycle.signal, attempt.controller.signal, ...(caller ? [caller] : [])]);
			const current = attempt;
			attempt.completion = selectTaskModel(task, ctx, cancellation, usage => {
				current.usage = addUsage(current.usage, usage);
			}, current.started);
		}
		let decision = await attempt.completion;
		if (!active || attempt.controller.signal.aborted || caller?.aborted)
			decision = { ...decision, status: "blocked", model: undefined, selectionSource: undefined,
				failureKind: "cancelled", selectionGuide: undefined,
				reason: "分类选型已取消（调用或会话已结束）。" };
		else if (decision.status === "selected" && Date.now() >= attempt.started + SELECTION_TIMEOUT_MS)
			decision = { ...decision, status: "blocked", model: undefined, selectionSource: undefined,
				failureKind: "timeout", reason: "分类选型超时（15 秒上限）。" };
		attempt.decision = decision;
		if (decision.status !== "selected" || !decision.model)
			return { block: true, reason: failureText(decision) };
		// 只补模型，不改变 prompt/profile/后台标志/隔离方式；原 Agent 继续执行。
		event.input.model = decision.model;
	});

	const decorateResult = (event: Pick<ToolResultEvent, "toolCallId" | "toolName" | "content" | "isError"> &
		Partial<Pick<ToolResultEvent, "details" | "structuredContent" | "usage">>
	): ToolResultEventResult | undefined => {
		const attempt = attempts.get(event.toolCallId);
		if (event.toolName !== "Agent" || !attempt?.decision) return;
		attempts.delete(event.toolCallId);
		const decision = attempt.decision;
		let summary: string;
		if (decision.status === "selected") {
			summary = `TSGW 创建前选型：${decision.model}；选型来源：聊天模型 ${decision.selectionSource?.model}`;
			if (event.isError) summary += "；Agent 调用未成功。";
			summary += selectionErrorsText(decision);
		} else {
			summary = failureText(decision);
		}
		return {
			content: event.content.some(block => block.type === "text" && block.text === summary)
				? event.content : [...event.content, { type: "text" as const, text: summary }],
			...(event.structuredContent === undefined ? {} : { structuredContent: event.structuredContent }),
			details: { ...(isPlainObject(event.details) ? event.details : { originalDetails: event.details }),
				tsgwDelegation: decision },
			usage: addUsage(event.usage, attempt.usage),
		};
	};
	pi.on("tool_result", decorateResult);
	// Pi 的执行前阻止/取消路径不会触发 tool_result；在最终消息处补记已报告的分类用量。
	// 正常执行已在 tool_result 消费记录，不能在 message_end 再次加账。
	pi.on("message_end", (event): MessageEndEventResult | undefined => {
		if (event.message.role !== "toolResult") return;
		const result = decorateResult(event.message);
		if (result) return { message: { ...event.message, ...result } as typeof event.message };
	});
}
