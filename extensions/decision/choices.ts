import type { Api, ClassifierContext, ClassifierResult, Model, SimpleStreamOptions, Usage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isPlainObject, PayloadWriter } from "#tsgw/models/_tools";

type Labels = Record<string, string>;
const unit = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1;

/** Pi 只返回请求过的问题；在宿主可见范围内核对原生答案，保留概率与失败用量。 */
export function validChoices(context: ClassifierContext, result: ClassifierResult): boolean {
	if (Object.keys(result.answers).length !== Object.keys(context.questions).length) return false;
	for (const [key, question] of Object.entries(context.questions)) {
		if (question.type !== "choice") continue;
		const answer = result.answers[key];
		if (answer?.type !== "choice" || !Object.hasOwn(question.criteria, answer.choice) || !unit(answer.confidence)) return false;
		const probabilities = Object.entries(answer.probabilities);
		if (probabilities.length !== Object.keys(question.criteria).length ||
			!probabilities.every(([id, value]) => Object.hasOwn(question.criteria, id) && unit(value))) return false;
	}
	return true;
}

interface ChatOptions {
	name: string;
	instructions: string;
	signal: AbortSignal;
	timeoutMs: number;
	reasoning?: SimpleStreamOptions["reasoning"];
	preparePayload?: (writer: PayloadWriter) => void;
	onUsage: (usage: Usage) => void;
}

/** 一次无工具的文本选择。调用方从可用目录取得模型，并负责业务约束和后备策略。 */
export async function chooseWithChat(
	registry: ExtensionContext["modelRegistry"], model: Model<Api>, context: ClassifierContext, options: ChatOptions,
): Promise<Labels | undefined> {
	options.signal.throwIfAborted();
	const deadline = Date.now() + options.timeoutMs;
	const fields = Object.entries(context.questions);
	if (!fields.length || context.images?.length || options.timeoutMs <= 0 ||
		(model.api !== "openai-responses" && model.api !== "openai-completions")) return undefined;
	const properties: Record<string, { type: "string"; enum: string[] }> = Object.create(null);
	for (const [key, question] of fields) {
		if (question.type !== "choice" || !Object.keys(question.criteria).length) return undefined;
		properties[key] = { type: "string", enum: Object.keys(question.criteria) };
	}
	const format = {
		name: options.name, strict: true,
		schema: { type: "object", properties, required: Object.keys(properties), additionalProperties: false },
	};
	const result = await registry.streamSimple(model, {
		systemPrompt: options.instructions,
		messages: [{ role: "user", content: JSON.stringify(context), timestamp: Date.now() }],
	}, {
		signal: options.signal, timeoutMs: options.timeoutMs, maxRetries: 0, reasoning: options.reasoning, maxTokens: 1024,
		onPayload: payload => {
			if (!isPlainObject(payload)) return payload;
			const writer = new PayloadWriter(payload);
			options.preparePayload?.(writer);
			if (model.api === "openai-responses") {
				const text = writer.get("text");
				writer.set("text", { ...(isPlainObject(text) ? text : {}), format: { type: "json_schema", ...format } });
			} else writer.set("response_format", { type: "json_schema", json_schema: format });
			return writer.result();
		},
	}).result();
	options.signal.throwIfAborted();
	options.onUsage(result.usage);
	if (Date.now() >= deadline) return undefined;
	if (result.stopReason === "error" || result.stopReason === "aborted") throw new Error(result.errorMessage);
	if (result.stopReason !== "stop" || result.content.some(part => part.type === "toolCall")) return undefined;
	const text = result.content.flatMap(part => part.type === "text" ? [part.text] : []).join("");
	let answer: unknown;
	try { answer = JSON.parse(text); } catch { return undefined; }
	if (!isPlainObject(answer) || Object.keys(answer).length !== fields.length) return undefined;
	for (const [key, { enum: allowed }] of Object.entries(properties)) {
		const value = answer[key];
		if (typeof value !== "string" || !allowed.includes(value)) return undefined;
	}
	return Date.now() < deadline ? answer as Labels : undefined;
}
