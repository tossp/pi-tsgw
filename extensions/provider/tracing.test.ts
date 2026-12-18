import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { FakePi, TEST_ROOT, TSGW_SOL } from "#tsgw/test-support.test";
import { registerGatewayTracing } from "./tracing.ts";

type Headers = Record<string, string | null>;
function setup(root = TEST_ROOT) {
	const pi = new FakePi();
	const manager = SessionManager.inMemory();
	const ctx = { model: { ...TSGW_SOL }, sessionManager: manager };
	registerGatewayTracing(pi as unknown as ExtensionAPI, root);
	const emit = (name: Parameters<FakePi["invoke"]>[0]) => pi.invoke(name, { type: name }, ctx);
	const headers = (initial: Headers = {}) => {
		pi.invoke("before_provider_headers", { type: "before_provider_headers", headers: initial }, ctx);
		return initial;
	};
	emit("session_start");
	return { pi, ctx, manager, emit, headers };
}

test("仅补充宿主会话 ID", () => {
	const s = setup();
	assert.deepEqual(s.headers(), { "X-Magpie-Session": s.manager.getSessionId() });
});

test("停用实例不再访问宿主身份；新实例不沿用其他会话ID", () => {
	const s = setup();
	s.emit("session_shutdown");
	const stale = new Proxy({}, { get() { throw new Error("失效上下文不得读取"); } });
	const headers = {};
	s.pi.invoke("before_provider_headers", { type: "before_provider_headers", headers }, stale);
	assert.deepEqual(headers, {});
	const other = setup();
	assert.notEqual(s.manager.getSessionId(), other.manager.getSessionId());
	assert.equal(other.headers()["X-Magpie-Session"], other.manager.getSessionId());
});

test("仅匹配当前tsgw模型的网关origin和路径，不使用活动模型旧快照", () => {
	const s = setup(`${TEST_ROOT}/gateway`);
	s.ctx.model.baseUrl = `${TEST_ROOT}/gateway/v1`;
	assert.ok(s.headers()["X-Magpie-Session"]);
	for (const url of [
		`${TEST_ROOT}/other/v1`, `${TEST_ROOT}/gateway-other/v1`,
		"http://magpie.example.com/gateway/v1", "https://magpie.example.com:444/gateway/v1",
		"https://other.example.com/gateway/v1", "invalid-url",
	]) {
		s.ctx.model.baseUrl = url;
		assert.deepEqual(s.headers(), {});
	}
	s.ctx.model.baseUrl = `${TEST_ROOT}/gateway/v1`;
	s.ctx.model.provider = "other";
	assert.deepEqual(s.headers(), {});
});

test("保留调用方同名头包括大小写及null，不更改其他请求头", () => {
	const s = setup();
	const initial = { "x-magpie-session": null, "X-Fixture": "preserve" };
	assert.deepEqual(s.headers({ ...initial }), initial);
});

test("缺少真实sessionId时不以消息ID或随机值兜底", () => {
	const s = setup();
	const headers = {};
	s.pi.invoke("before_provider_headers", { type: "before_provider_headers", headers }, {
		model: TSGW_SOL,
		sessionManager: { getSessionId: () => "" },
	});
	assert.deepEqual(headers, {});
});
