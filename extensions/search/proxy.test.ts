import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { registerSearchProxyTool } from "./proxy.ts";
import type { SearchDelegate } from "#tsgw/models/web-search";
import { modelsForRoot } from "#tsgw/models/catalog";

type Tool = Parameters<ExtensionAPI["registerTool"]>[0];
type Registry = ExtensionToolContext["modelRegistry"];
type Reply = Awaited<ReturnType<Registry["complete"]>>;
const usage: Reply["usage"] = {
	input: 2, output: 3, cacheRead: 1, cacheWrite: 0, totalTokens: 6,
	cost: { input: 0.1, output: 0.2, cacheRead: 0.01, cacheWrite: 0, total: 0.31 },
};

function fixture(withAnnotations = true) {
	let tool!: Tool;
	let delegate: SearchDelegate | undefined = { modelId: "gpt-6-luna", kind: "gpt" };
	const model = { ...modelsForRoot("https://proxy-test.invalid").find(model => model.id === "gpt-6-luna")!, provider: "tsgw" } as NonNullable<ReturnType<Registry["find"]>>;
	let calls = 0;
	let reply = { content: [{ type: "text", text: "answer" }], stopReason: "stop", usage } as Reply;
	let thrown = false;
	let payload: unknown;
	let operation: AbortSignal | undefined;
	const registry = {
		find: () => model,
		streamSimple: (_model, context, options) => {
			calls++;
			assert.equal(context.messages.length, 1);
			assert.equal(context.messages[0].role, "user");
			assert.equal(context.messages[0].content, "question");
			assert.equal(context.tools, undefined);
			assert.equal(options?.reasoning, "low");
			operation = options?.signal;
			const original = Object.freeze({ model: model.id, tools: Object.freeze([]), keep: 42 });
			payload = options?.onPayload?.(original, model as never);
			const url = "https://source.example/article";
			if (withAnnotations) for (const event of [
				{ type: "response.output_text.annotation.added", annotation: { url } },
				{ type: "response.output_item.done", item: { content: [{ annotations: [{ url }] }] } },
				{ type: "response.output_item.done", item: { content: [{ annotations: [
					{ url }, { url: "javascript:alert(1)" }, { url: "invalid" }, { url: "https://source.example/other" },
				] }] } },
			]) options?.onProviderStreamEvent?.(Object.freeze(event), model as never);
			return { result: async () => {
				if (thrown) throw new Error("private-provider-response-with-secret");
				return reply;
			} } as ReturnType<Registry["streamSimple"]>;
		},
	} satisfies Pick<Registry, "streamSimple" | "find">;
	registerSearchProxyTool({ registerTool: value => { tool = value as unknown as Tool; } } as ExtensionAPI,
		{ delegate: () => delegate });
	const ctx = { modelRegistry: registry } as unknown as ExtensionToolContext;
	return {
		tool, registry, model, calls: () => calls, payload: () => payload, operation: () => operation,
		run: (signal?: AbortSignal) => tool.execute("call", { query: "question" }, signal, undefined, ctx),
		delegate: (value: SearchDelegate | undefined) => { delegate = value; },
		reply: (value: Partial<Reply>) => { reply = { ...reply, ...value }; },
		throw: () => { thrown = true; },
	};
}

test("代理向冻结请求体注入实时搜索参数并保留 Pi 用量与引用 URL", async () => {
	const f = fixture();
	assert.equal(f.tool.exposure, "deferred");
	assert.equal(f.tool.namespace?.name, "tsgw_search");
	const controller = new AbortController();
	const result = await f.run(controller.signal);
	assert.equal(result.usage, usage);
	assert.equal(result.isError, undefined);
	assert.deepEqual(result.structuredContent, {
		delegate: "gpt-6-luna", answer: "answer", truncated: false,
		citations: ["https://source.example/article", "https://source.example/other"],
	});
	assert.deepEqual(f.payload(), {
		model: "gpt-6-luna", keep: 42, text: { verbosity: "low" },
		tools: [{ type: "web_search", search_context_size: "medium", external_web_access: true }],
	});
	controller.abort();
	assert.equal(f.operation()?.aborted, true);
});

test("无引用元数据时从回答提取链接，保留路径括号和查询参数，忽略带凭据的 URL", async () => {
	const f = fixture(false);
	const answer = "[RFC Editor 原文](https://www.rfc-editor.org/rfc/rfc9110.html)。" +
		"另见 https://example.org/wiki/A_(B)?x=1&y=2，<http://example.org/page>。" +
		"重复 https://www.rfc-editor.org/rfc/rfc9110.html. [忽略](https://user:pass@example.org/)";
	f.reply({ content: [{ type: "text", text: answer }] });
	assert.partialDeepStrictEqual((await f.run()).structuredContent, { answer, citations: [
		"https://www.rfc-editor.org/rfc/rfc9110.html", "https://example.org/wiki/A_(B)?x=1&y=2", "http://example.org/page",
	] });
});

test("元数据优先，正文链接去重并共享 50 条上限", async () => {
	const f = fixture();
	const links = Array.from({ length: 55 }, (_, i) => `https://example.org/${i}`);
	f.reply({ content: [{ type: "text", text: `https://source.example/other ${links.join(" ")}` }] });
	assert.partialDeepStrictEqual((await f.run()).structuredContent, { citations: [
		"https://source.example/article", "https://source.example/other", ...links.slice(0, 48),
	] });
});

test("代理在请求前校验当前委托模型与注册表中的实际协议", async () => {
	const f = fixture();
	f.delegate(undefined);
	await assert.rejects(f.run());
	f.delegate({ modelId: "gpt-6-luna", kind: "gpt" });
	f.model.api = "openai-completions";
	await assert.rejects(f.run());
	assert.equal(f.calls(), 0);
});

test("代理保留失败用量但绝不暴露提供方原始错误或部分回答", async () => {
	const f = fixture();
	f.reply({ stopReason: "error", errorMessage: "secret-provider-error", content: [{ type: "text", text: "https://partial-private-response.example/" }] });
	const result = await f.run();
	assert.equal(result.isError, true);
	assert.equal(result.usage, usage);
	assert.doesNotMatch(JSON.stringify(result), /secret-provider-error|partial-private-response/);
	assert.equal(f.calls(), 1);
	f.throw();
	await assert.rejects(f.run(), error => {
		assert.doesNotMatch(String(error), /private-provider-response-with-secret/);
		return true;
	});
	assert.equal(f.calls(), 2);
});

test("代理报告截断与空回答，预先取消时绝不发起请求", async () => {
	const f = fixture();
	f.reply({ stopReason: "length" });
	const truncated = await f.run();
	assert.equal((truncated.structuredContent as { truncated: boolean }).truncated, true);
	assert.equal(truncated.isError, undefined);
	assert.equal(truncated.usage, usage);
	assert.equal(f.calls(), 1);
	f.reply({ content: [] });
	const empty = await f.run();
	assert.equal(empty.isError, true);
	assert.equal(empty.usage, usage);
	assert.equal(f.calls(), 2);
	const before = f.calls();
	await assert.rejects(f.run(AbortSignal.abort()));
	assert.equal(f.calls(), before);
});
