import { deepStrictEqual, equal, ok, strictEqual } from "node:assert/strict";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { effectiveModelsForGateway } from "./catalog.ts";
import { applyModelOperations } from "./operations.ts";
import { openaiModels, openaiThinking } from "./vendors/openai.ts";
import { builtinSearchSupport, resolveSearchDelegate } from "./web-search.ts";
import type { Payload, ThinkingLevel } from "./_tools.ts";

const root = "https://gateway.invalid";
const id = "gpt-6.1-terra";
const config = openaiModels(root).find(model => model.id === id)!;
ok(config);
equal(config.api, "openai-responses");
equal(config.baseUrl, `${root}/v1`);
equal(config.reasoning, true);
equal(config.maxTokens, 128000);
deepStrictEqual(config.input, ["text", "image"]);
deepStrictEqual(config.cost, { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 });
deepStrictEqual(config.thinkingLevelMap, {
	off: "none", minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max",
});
// 厂商策略覆盖当前聊天目录；不引入新图片型号。
deepStrictEqual(Object.keys(openaiThinking).sort(), openaiModels(root).map(model => model.id).sort());
for (const gatewayIds of [undefined, new Set<string>(), new Set(["gpt-6.1-terra-extra"])]) {
	equal(effectiveModelsForGateway(root, undefined, gatewayIds, false, false).some(model => model.id === id), false);
}
for (const gatewayId of [id, `openai/${id}`]) {
	deepStrictEqual(effectiveModelsForGateway(root, undefined, new Set([gatewayId]), false, false), [config]);
}
deepStrictEqual(effectiveModelsForGateway(root, { exclude: [id] }, new Set([id]), false, false), []);
deepStrictEqual(effectiveModelsForGateway(root, { exclude: ["gpt-*"], include: [id] }, new Set([id]), false, false), [config]);
// include 不能绕过网关交集。
deepStrictEqual(effectiveModelsForGateway(root, { include: [id] }, new Set(), false, false), []);

function freeze(value: unknown): void {
	if (value && typeof value === "object") {
		Object.values(value).forEach(freeze);
		Object.freeze(value);
	}
}
function apply(payload: Payload, thinkingLevel: ThinkingLevel): Payload {
	return applyModelOperations(payload, {
		provider: "tsgw", modelId: id, api: config.api!, thinkingLevel, tsSearchMode: "live",
	}) as Payload;
}
const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
for (const level of levels) {
	const input = {
		model: id, input: [{ role: "user", content: "保持" }],
		reasoning: { effort: "high", summary: "auto", retained: true },
		text: { format: { type: "text" }, verbosity: "high" },
		tools: [{ type: "function", name: "probe" }], include: ["reasoning.encrypted_content"],
		store: false, max_output_tokens: 512, parallel_tool_calls: false, prompt_cache_key: "keep",
	};
	const before = structuredClone(input);
	freeze(input);
	const result = apply(input, level);
	deepStrictEqual(input, before);
	deepStrictEqual(result, { ...input, text: { ...input.text, verbosity: "low" } });
	strictEqual(result.reasoning, input.reasoning);
	strictEqual(result.input, input.input);
	strictEqual(result.tools, input.tools);
	strictEqual(result.include, input.include);
	strictEqual((result.text as Payload).format, input.text.format);
	strictEqual(apply(result, level), result);
	strictEqual(applyModelOperations(input, {
		provider: "other", modelId: id, api: config.api!, thinkingLevel: level, tsSearchMode: "live",
	}), input);
}
// 官方支持不等于网关原生搜索已验收：本批不自动启用搜索或搜索代理。
for (const api of ["openai-responses", "openai-completions"]) {
	equal(builtinSearchSupport(id, api), undefined);
	equal(resolveSearchDelegate([{ id, api }]), undefined);
}

// 真实宿主 Responses adapter + 隔离 HTTP 夹具；不访问网关或个人凭据。
const runtime = await ModelRuntime.create({
	credentials: {
		read: async provider => provider === "tsgw" ? { type: "api_key" as const, key: "fixture-key" } : undefined,
		list: async () => [], modify: async () => undefined, delete: async () => {},
	},
	modelsPath: null, refreshOnCreate: false, allowModelNetwork: false,
});
runtime.registerProvider("tsgw", { models: openaiModels(root) });
const model = runtime.getModel("tsgw", id)!;
deepStrictEqual(getSupportedThinkingLevels(model), levels);
const requests: Record<string, unknown>[] = [];
function configurationEfforts(body: Payload): unknown[] {
	return (body.input as Payload[]).filter(item => item.type === "configuration_update")
		.map(item => (item.reasoning as Payload).effort);
}
function events(output: Record<string, unknown>[], completed: unknown[]): Response {
	const all = [
		{ type: "response.created", response: { id: "resp_fixture", status: "in_progress" } },
		...output,
		{ type: "response.completed", response: { id: "resp_fixture", status: "completed", output: completed,
			usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } },
	];
	return new Response(all.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}
let returnTool = false;
const fakeFetch: typeof fetch = async (url, init) => {
	const request = new Request(url, init);
	equal(request.url, `${root}/v1/responses`);
	equal(request.headers.get("authorization"), "Bearer fixture-key");
	requests.push(await request.json() as Record<string, unknown>);
	if (returnTool) {
		const reasoning = { type: "reasoning", id: "rs_fixture", summary: [], encrypted_content: "fixture-encrypted" };
		const call = { type: "function_call", id: "fc_fixture", call_id: "call_fixture", name: "probe", arguments: '{"value":"PING"}', status: "completed" };
		return events([
			{ type: "response.output_item.added", output_index: 0, item: reasoning },
			{ type: "response.output_item.done", output_index: 0, item: reasoning },
			{ type: "response.output_item.added", output_index: 1, item: { ...call, arguments: "" } },
			{ type: "response.function_call_arguments.delta", output_index: 1, delta: call.arguments },
			{ type: "response.output_item.done", output_index: 1, item: call },
		], [reasoning, call]);
	}
	const item = { type: "message", id: "msg_fixture", role: "assistant", status: "completed", content: [{ type: "output_text", text: "OK", annotations: [] }] };
	return events([
		{ type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
		{ type: "response.output_text.delta", output_index: 0, content_index: 0, delta: "OK" },
		{ type: "response.output_item.done", output_index: 0, item },
	], [item]);
};
const context = {
	messages: [{ role: "user" as const, content: "调用 probe。", timestamp: 0 }],
	tools: [{ name: "probe", description: "隔离测试函数", parameters: { type: "object", properties: { value: { type: "string" } }, required: ["value"] } }],
};
for (const level of levels) {
	const result = await runtime.streamSimple(model, context, {
		reasoning: level === "off" ? undefined : level, maxTokens: 512, maxRetries: 0, fetch: fakeFetch,
		onPayload: payload => apply(payload as Payload, level),
	}).result();
	equal(result.stopReason, "stop", result.errorMessage ?? id);
	deepStrictEqual(result.content.filter(part => part.type === "text").map(part => part.text), ["OK"]);
	const body = requests.at(-1)!;
	equal(body.model, id);
	equal((body.reasoning as Payload).effort, level === "off" ? "none" : "medium");
	deepStrictEqual(configurationEfforts(body), level === "off" ? [] : [config.thinkingLevelMap![level]]);
	equal((body.text as Payload).verbosity, "low");
	equal(body.max_output_tokens, 512);
	equal((body.tools as unknown[]).length, 1);
	equal(Object.hasOwn(body, "service_tier"), false);
}
returnTool = true;
const options = { maxTokens: 512, maxRetries: 0, fetch: fakeFetch, sessionId: "openai-switch-effort-fixture" };
const first = await runtime.streamSimple(model, context, { ...options, reasoning: "low",
	onPayload: payload => apply(payload as Payload, "low"),
}).result();
const firstBody = requests.at(-1)!;
equal(first.stopReason, "toolUse", first.errorMessage ?? id);
const call = first.content.find(part => part.type === "toolCall")!;
equal(call.name, "probe");
deepStrictEqual(call.arguments, { value: "PING" });
returnTool = false;
const second = await runtime.streamSimple(model, { ...context, messages: [...context.messages, first, {
	role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: "OK" }], isError: false, timestamp: 1,
}] }, { ...options, reasoning: "high", onPayload: payload => apply(payload as Payload, "high") }).result();
equal(second.stopReason, "stop", second.errorMessage ?? id);
deepStrictEqual(second.content.filter(part => part.type === "text").map(part => part.text), ["OK"]);
const secondBody = requests.at(-1)!;
equal((secondBody.reasoning as Payload).effort, (firstBody.reasoning as Payload).effort);
equal(secondBody.prompt_cache_key, "openai-switch-effort-fixture");
equal(secondBody.prompt_cache_key, firstBody.prompt_cache_key);
deepStrictEqual(configurationEfforts(secondBody), ["low", "high"]);
const replay = secondBody.input as Payload[];
deepStrictEqual(replay.slice(0, (firstBody.input as Payload[]).length), firstBody.input);
equal(replay.some(item => item.type === "reasoning" && item.encrypted_content === "fixture-encrypted"), true);
equal(replay.some(item => item.type === "function_call_output" && item.output === "OK"), true);
equal(requests.length, levels.length + 2);

// 按已确认的型号范围验证最终 HTTP 字段，不用待测 compat 生成预期。
const cacheCases = [
	{ retention: "short", options: undefined, key: "openai-cache-fixture" },
	{ retention: "long", options: { ttl: "30m" }, key: "openai-cache-fixture" },
	{ retention: "none", options: { mode: "explicit" }, key: undefined },
] as const;
const cacheIds = ["gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra"];
for (const cacheId of cacheIds) {
	const cacheModel = runtime.getModel("tsgw", cacheId)!;
	equal(cacheModel.promptCache, undefined, "显式缓存开关不得额外登记后台保温 TTL");
	for (const entry of cacheCases) {
		const result = await runtime.streamSimple(cacheModel, context, {
			reasoning: "low", maxTokens: 512, maxRetries: 0, fetch: fakeFetch,
			cacheRetention: entry.retention, sessionId: "openai-cache-fixture",
		}).result();
		equal(result.stopReason, "stop", result.errorMessage ?? cacheId);
		const body = requests.at(-1)!;
		equal(body.model, cacheId);
		deepStrictEqual(body.prompt_cache_options, entry.options);
		equal(Object.hasOwn(body, "prompt_cache_retention"), false);
		equal(body.prompt_cache_key, entry.key);
		deepStrictEqual(configurationEfforts(body), ["low"], cacheId);
	}
}
equal(requests.length, levels.length + 2 + cacheIds.length * cacheCases.length);

// 新型号复用真实宿主适配器，验证低档约束、目录交集及工具结果回传。
for (const newId of ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.3-astra"]) {
	const newConfig = openaiModels(root).find(entry => entry.id === newId)!;
	const newModel = runtime.getModel("tsgw", newId)!;
	deepStrictEqual(getSupportedThinkingLevels(newModel), ["low", "medium", "high", "xhigh", "max"]);
	equal(newConfig.maxTokens, 128000);
	deepStrictEqual(newConfig.input, ["text", "image"]);
	for (const gatewayIds of [undefined, new Set<string>(), new Set([`${newId}-extra`])]) {
		equal(effectiveModelsForGateway(root, undefined, gatewayIds, false, false).some(entry => entry.id === newId), false);
	}
	for (const gatewayId of [newId, `openai/${newId}`]) {
		deepStrictEqual(effectiveModelsForGateway(root, undefined, new Set([gatewayId]), false, false), [newConfig]);
	}
	deepStrictEqual(effectiveModelsForGateway(root, { exclude: [newId] }, new Set([newId]), false, false), []);
	deepStrictEqual(effectiveModelsForGateway(root, { include: [newId] }, new Set(), false, false), []);
	const newOptions = {
		maxTokens: 512, maxRetries: 0, fetch: fakeFetch,
		onPayload: (payload: unknown) => applyModelOperations(payload, {
			provider: "tsgw", modelId: newId, api: "openai-responses", thinkingLevel: "medium", tsSearchMode: "live",
		}),
	};
	for (const level of ["minimal", "low", "medium", "high", "xhigh", "max", undefined] as const) {
		const result = await runtime.streamSimple(newModel, context, { ...newOptions, reasoning: level }).result();
		equal(result.stopReason, "stop", result.errorMessage ?? newId);
		const body = requests.at(-1)!;
		equal(body.model, newId);
		equal((body.reasoning as Payload | undefined)?.effort, level === undefined ? undefined : "medium");
		deepStrictEqual(configurationEfforts(body), level === undefined ? [] : [level === "minimal" ? "low" : level]);
		equal((body.text as Payload).verbosity, "low");
		equal(Object.hasOwn(body, "service_tier"), false);
	}
	returnTool = true;
	const first = await runtime.streamSimple(newModel, context, { ...newOptions, reasoning: "medium" }).result();
	equal(first.stopReason, "toolUse", first.errorMessage ?? newId);
	const call = first.content.find(part => part.type === "toolCall")!;
	equal(call.name, "probe");
	deepStrictEqual(call.arguments, { value: "PING" });
	returnTool = false;
	const second = await runtime.streamSimple(newModel, { ...context, messages: [...context.messages, first, {
		role: "toolResult", toolCallId: call.id, toolName: call.name, content: [{ type: "text", text: "OK" }], isError: false, timestamp: 1,
	}] }, { ...newOptions, reasoning: "medium" }).result();
	equal(second.stopReason, "stop", second.errorMessage ?? newId);
	deepStrictEqual(second.content.filter(part => part.type === "text").map(part => part.text), ["OK"]);
	const replay = requests.at(-1)!.input as Record<string, unknown>[];
	equal(replay.some(item => item.type === "reasoning" && item.encrypted_content === "fixture-encrypted"), true);
	equal(replay.some(item => item.type === "function_call_output" && item.output === "OK"), true);
}
console.log("openai-terra.test.ts：目录过滤、档位请求、工具回放与逐型号缓存字段夹具通过（非真实网关验收）");
