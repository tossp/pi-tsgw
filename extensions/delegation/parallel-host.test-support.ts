import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { TEST_KEY, TEST_ROOT } from "#tsgw/host-test-support.test";
import { textSse, toolCallSse, type AnyRecord } from "./host.test-support.ts";

export const MAIN_MODEL_ID = "gpt-6-sol";
export const HUNYUAN_ID = "hy4-flash";
export const DEEPSEEK_ID = "deepseek-flash";
export const CHAT_SELECTION_IDS = [HUNYUAN_ID, DEEPSEEK_ID] as const;
export type ChatLane = (typeof CHAT_SELECTION_IDS)[number];
export const HUNYUAN_WINDOW_MS = 7_000;
export const TOTAL_BUDGET_MS = 15_000;
export const HUNYUAN_PATH = "/v1/chat/completions";

// 上游正文只用于确认不泄露，不应出现在结果、文本、details 或错误摘要中。
export const CHAT_SECRET = "LANE-UPSTREAM-FAILURE-DETAIL";
// 合成用量：夹具 Agent 10/2、每款选型通道 12/3。
export const AGENT_TOKENS = { input: 10, output: 2, total: 12 };
export const CHAT_TOKENS = { input: 12, output: 3, total: 15 };
export const LANE_HTTP = 500;

export type ChatQuestions = Record<string, { criteria: Record<string, string> }>;
export interface RacePlan { next?: { name: string; args: AnyRecord; callId: string; itemId: string } }
type LaneMode = "select" | "invalid" | "error" | "hang";
interface LaneRequest {
	body: AnyRecord;
	headers: Headers;
	at: number;
}

export function laneModel(lane: ChatLane): string {
	return `tsgw/${lane}`;
}

export function sourceEntry(): string {
	let dir = dirname(fileURLToPath(import.meta.url));
	while (true) {
		const manifest = join(dir, "package.json");
		if (existsSync(manifest) && JSON.parse(readFileSync(manifest, "utf8")).name === "pi-tsgw")
			return join(dir, "index.ts");
		const parent = dirname(dir);
		assert.notEqual(parent, dir, "无法定位源码入口");
		dir = parent;
	}
}

/** 观察混元窗口结束时宿主是否取消 HTTP 请求。 */
function abortNotice(signal: AbortSignal | null | undefined, ms: number): Promise<boolean> {
	if (!signal || signal.aborted) return Promise.resolve(signal?.aborted === true);
	return new Promise<boolean>(resolve => {
		const timer = setTimeout(() => resolve(false), ms);
		signal.addEventListener("abort", () => { clearTimeout(timer); resolve(true); }, { once: true });
	});
}

/** Responses 聊天通道只有分类器系统提示与一条 user 消息；后者应与原生分类材料逐字一致。 */
export function chatMessage(body: AnyRecord, instructionRole: "developer" | "system"): string {
	const input = body.input;
	assert.ok(Array.isArray(input), "Responses 请求必须带 input 数组");
	const messages = (input as AnyRecord[]).filter(item => item.type !== "configuration_update");
	assert.deepEqual(messages.map(item => item.role), [instructionRole, "user"],
		"聊天通道只允许分类器系统提示与原分类材料，不携带会话历史或工具结果");
	const message = messages[1] as AnyRecord;
	if (typeof message.content === "string") return message.content;
	assert.ok(Array.isArray(message.content));
	return message.content.map(part => String((part as AnyRecord).text ?? "")).join("");
}

export function chatSystemPrompt(body: AnyRecord, role: "developer" | "system" = "system"): string {
	const input = body.input;
	assert.ok(Array.isArray(input) && input.length > 0);
	const system = input[0] as AnyRecord;
	assert.equal(system.role, role);
	assert.ok(typeof system.content === "string");
	return system.content as string;
}

/** Chat Completions 只有 system 与 user 两条消息；system 是两路共用的分类器提示。 */
export function chatCompletionMessage(body: AnyRecord): { system: string; user: string } {
	assert.deepEqual(body.messages && (body.messages as AnyRecord[]).map(message => message.role),
		["system", "user"], "Chat Completions 只允许分类器系统提示与原分类材料");
	const [system, user] = body.messages as AnyRecord[];
	assert.equal(typeof system!.content, "string");
	assert.equal(typeof user!.content, "string");
	return { system: system!.content as string, user: user!.content as string };
}

function selectionFormat(questions: ChatQuestions): AnyRecord {
	return {
		type: "json_schema", name: "delegation_selection", strict: true,
		schema: {
			type: "object", properties: {
				kind: { type: "string", enum: Object.keys(questions.kind!.criteria) },
				selection: { type: "string", enum: Object.keys(questions.selection!.criteria) },
			}, required: ["kind", "selection"], additionalProperties: false,
		},
	};
}

/** Chat Completions 把严格 schema 嵌在 response_format.json_schema 下，不带 Responses 的 type 包裹。 */
function chatSchema(questions: ChatQuestions): AnyRecord {
	const { type: _type, ...schema } = selectionFormat(questions);
	return schema;
}

/** 混元 Chat Completions：显式 no_think、1024 上限与严格 response_format，不带工具。 */
export function assertHunyuanLane(body: AnyRecord, questions: ChatQuestions): void {
	assert.equal(body.model, HUNYUAN_ID, "primary 固定使用混元");
	assert.equal(body.stream, true);
	assert.equal(body.max_tokens, 1_024, "回答上限 1024，思考由 no_think 关闭");
	assert.equal(body.reasoning_effort, "no_think", "混元必须显式关闭思考");
	assert.equal(body.tools, undefined, "聊天选型不注入任何工具");
	assert.equal(body.input, undefined, "不得把 Responses 的 input 发给 Chat Completions");
	assert.deepEqual(body.response_format, { type: "json_schema", json_schema: chatSchema(questions) },
		"混元的严格 schema 必须到达实际 HTTP 请求，且枚举与本次分类问题一致");
}

/** DeepSeek Responses 后备：低思考档、1024 上限、严格 schema，不带工具。 */
export function assertResponsesLane(body: AnyRecord, questions: ChatQuestions): void {
	assert.equal(body.model, DEEPSEEK_ID, "后备固定使用 DeepSeek，不因候选排序改用其它模型");
	const configurationUpdates = (body.input as AnyRecord[]).filter(item => item.type === "configuration_update");
	assert.deepEqual(configurationUpdates, [], "DeepSeek 不追加 Luna 专用的 reasoning 配置更新");
	assert.deepEqual([(body.reasoning as AnyRecord).effort, body.max_output_tokens, body.stream, body.tools ?? []],
		["low", 1024, true, []], "DeepSeek 固定低思考档与 1024 上限，不带本地工具或内置搜索");
	assert.deepEqual(body.text, { format: selectionFormat(questions) },
		"DeepSeek 的严格 schema 必须到达实际 HTTP 请求，且枚举与本次分类问题一致");
}

/** 合成 Chat Completions 流：文本结果与其它通道相同的 12/3 用量。 */
export function chatCompletionSse(text: string): Response {
	const chunks = [
		{ id: "chatcmpl_fixture", choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
		{ id: "chatcmpl_fixture", choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
			usage: { prompt_tokens: CHAT_TOKENS.input, completion_tokens: CHAT_TOKENS.output,
				total_tokens: CHAT_TOKENS.total } },
	];
	return new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n",
		{ headers: { "content-type": "text/event-stream" } });
}

/** chatModels 必须按实际发起顺序列全通道；chatModel 仍是其中首个发起者，兼容旧 trace。 */
export function assertChatModels(decision: AnyRecord, lanes: readonly ChatLane[]): void {
	assert.deepEqual(decision.chatModels, lanes.map(laneModel), "chatModels 必须按实际请求顺序记录全部通道");
	assert.equal(decision.chatModel, lanes.length ? laneModel(lanes[0]!) : undefined,
		"chatModel 保持首个实际发起的聊天模型");
	assert.equal(decision.classifier, undefined, "委派选型已移除原生分类通道，不再记录 classifier");
}

export interface SelectionErrorEntry {
	source: { type: "chat"; model: string };
	failureKind: string;
	reason: string;
	statusCode?: number;
}

/**
 * 逐路错误只能来自已发起且已返回的通道：缺席、未发起和取消的通道都不得出现。
 * 摘要最多给出模型、失败类型与 HTTP 码，不能携带上游正文或凭据。
 */
export function selectionErrors(decision: AnyRecord): SelectionErrorEntry[] {
	const errors = decision.selectionErrors;
	assert.ok(Array.isArray(errors), "失败 trace 必须带 selectionErrors 数组");
	return errors as SelectionErrorEntry[];
}

export function assertNoUpstreamLeak(serialized: string): void {
	for (const secret of [CHAT_SECRET, TEST_KEY])
		assert.equal(serialized.includes(secret), false, "不得泄露上游正文或凭据");
}

export function assertNoSelectionErrors(decision: AnyRecord): void {
	const value = decision.selectionErrors;
	assert.ok(value === undefined || (Array.isArray(value) && value.length === 0),
		"被取消或未发起的通道不得计入逐路错误");
}

/** 单路聊天通道已报告用量按各自目录价折算，用于逐路核对累计结果。 */
export function laneCost(runtime: ModelRuntime, lane: ChatLane): { input: number; output: number } {
	const model = runtime.getModel("tsgw", lane);
	assert.ok(typeof model?.cost?.input === "number" && typeof model.cost.output === "number",
		`${lane} 目录价必须可用`);
	return { input: CHAT_TOKENS.input / 1_000_000 * model.cost.input,
		output: CHAT_TOKENS.output / 1_000_000 * model.cost.output };
}

/** 隔离 HTTP 夹具，按实际协议记录混元与 DeepSeek 请求。 */
export function createLaneHarness({ guardedFetch, plan }: { guardedFetch: typeof fetch; plan: RacePlan }) {
	const mainRequests: AnyRecord[] = [];
	const hunyuanRequests: LaneRequest[] = [];
	const deepseekRequests: LaneRequest[] = [];
	const systemoneRequests: AnyRecord[] = [];
	let hunyuanMode: LaneMode = "error", deepseekMode: Exclude<LaneMode, "hang"> = "error";
	let hunyuanAborted = false;
	let selection = "";
	const answer = (mode: "select" | "invalid", lane: ChatLane): Response => {
		const choice = mode === "invalid" ? "option_999" : selection;
		const text = JSON.stringify({ kind: "implement", selection: choice });
		if (lane === HUNYUAN_ID) return chatCompletionSse(text);
		return textSse(text);
	};
	const errorResponse = (lane: ChatLane): Response =>
		Response.json({ error: { message: `synthetic ${lane} failure: ${CHAT_SECRET}` } }, { status: LANE_HTTP });
	const respondHunyuan = async (signal: AbortSignal | null | undefined): Promise<Response> => {
		if (hunyuanMode === "hang") {
			hunyuanAborted = await abortNotice(signal, HUNYUAN_WINDOW_MS + 10_000);
			throw signal?.reason ?? new Error("混元请求未收到预期的取消信号");
		}
		if (hunyuanMode === "error") return errorResponse(HUNYUAN_ID);
		if (hunyuanMode === "invalid") return answer("invalid", HUNYUAN_ID);
		return answer("select", HUNYUAN_ID);
	};
	const fetchImpl: typeof fetch = async (input, init) => {
		const request = new Request(input, init);
		const signal = init?.signal ?? request.signal;
		const url = new URL(request.url);
		if (url.origin !== TEST_ROOT) return guardedFetch(request);
		if (url.pathname === HUNYUAN_PATH) {
			assert.equal(request.method, "POST");
			assert.equal(request.headers.get("authorization"), `Bearer ${TEST_KEY}`);
			const body = await request.clone().json() as AnyRecord;
			hunyuanRequests.push({ body, headers: request.headers, at: Date.now() });
			assert.equal(body.model, HUNYUAN_ID, `混元路径只允许混元自身，收到 ${String(body.model)}`);
			return respondHunyuan(signal);
		}
		if (url.pathname === "/v1/responses") {
			const body = await request.clone().json() as AnyRecord;
			if (body.model === MAIN_MODEL_ID) {
				mainRequests.push(body);
				const call = plan.next;
				plan.next = undefined;
				return call ? toolCallSse(call) : textSse("fixture main reply");
			}
			assert.equal(request.headers.get("authorization"), `Bearer ${TEST_KEY}`);
			deepseekRequests.push({ body, headers: request.headers, at: Date.now() });
			assert.equal(body.model, DEEPSEEK_ID, `Responses 路径除主模型外只允许 DeepSeek，收到 ${String(body.model)}`);
			return deepseekMode === "error" ? errorResponse(DEEPSEEK_ID) : answer(deepseekMode, DEEPSEEK_ID);
		}
		if (url.pathname === "/v1/systemone") {
			const body = await request.clone().json() as AnyRecord;
			systemoneRequests.push(body);
			throw new Error("委派选型不应再请求原生分类通道");
		}
		return guardedFetch(request);
	};
	return {
		mainRequests, hunyuanRequests, deepseekRequests, systemoneRequests,
		fetch: fetchImpl,
		get hunyuanAborted() { return hunyuanAborted; },
		laneCounts: () => [hunyuanRequests.length, deepseekRequests.length],
		expectSelection: (key: string) => { selection = key; },
		arrange: ({ hunyuan, deepseek = "error" }: { hunyuan: LaneMode; deepseek?: Exclude<LaneMode, "hang"> }) => {
			hunyuanMode = hunyuan;
			deepseekMode = deepseek;
			hunyuanAborted = false;
		},
	};
}
