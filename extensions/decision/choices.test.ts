import assert from "node:assert/strict";
import test from "node:test";
import type { Api, ClassifierContext, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { chooseWithChat } from "./choices.ts";

const question: ClassifierContext = {
	state: { lastTest: "passed", changedAfterTest: true },
	questions: { decision: { type: "choice", instructions: "确定当前去向", criteria: { continue: "继续", completed: "完成" } } },
};
const model = { api: "openai-responses", provider: "tsgw", id: "gpt-6-luna" } as Model<Api>;

test("取消计时器尚未调度时，两种协议都拒绝实际超时的合法答案", async t => {
	let now = 0, tokens = 0;
	t.mock.method(Date, "now", () => now);
	const registry = { streamSimple: () => ({ result: async () => {
		now += 25;
		return { stopReason: "stop", content: [{ type: "text", text: '{"decision":"completed"}' }], usage: { totalTokens: 2 } };
	} }) } as unknown as Parameters<typeof chooseWithChat>[0];
	for (const api of ["openai-responses", "openai-completions"] as const) {
		assert.equal(await chooseWithChat(registry, { ...model, api }, question, {
			instructions: "按问题返回 JSON", name: "goal_test", signal: new AbortController().signal,
			timeoutMs: 5, onUsage: u => { tokens += u.totalTokens; },
		}), undefined);
	}
	assert.equal(tokens, 4);
});

test("独立单题按输入构造 Responses 约束，保留原字段，拒绝非法结果且不补发", async () => {
	const payload = Object.freeze({ text: Object.freeze({ verbosity: "low" }), input: [] });
	let calls = 0, usage = 0;
	let reply = '{"decision":"continue"}';
	const registry = {
		streamSimple(_model: unknown, _input: unknown, options: SimpleStreamOptions) {
			calls++;
			assert.equal(options.maxRetries, 0);
			return { async result() {
				const body = await options.onPayload!(payload, model) as typeof payload & { text: { format: { schema: unknown } } };
				assert.equal(body.input, payload.input);
				assert.equal(body.text.verbosity, "low");
				assert.deepEqual(JSON.parse(JSON.stringify(body.text.format.schema)), {
					type: "object", required: ["decision"], additionalProperties: false,
					properties: { decision: { type: "string", enum: ["continue", "completed"] } },
				});
				return { stopReason: "stop", content: [{ type: "text", text: reply }], usage: { totalTokens: 5 } };
			} };
		},
	} as unknown as Parameters<typeof chooseWithChat>[0];
	const run = () => chooseWithChat(registry, model, question, {
		instructions: "按问题返回 JSON", name: "goal_test", signal: new AbortController().signal,
		timeoutMs: 1000, onUsage: u => { usage += u.totalTokens; },
	});
	assert.deepEqual(await run(), { decision: "continue" });
	for (reply of ['{"decision":"other"}', '{"decision":"completed","extra":true}', '{}', '请重试']) {
		assert.equal(await run(), undefined);
	}
	assert.equal(calls, 5);
	assert.equal(usage, 25);
});
