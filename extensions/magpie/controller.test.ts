import { test, type TestContext } from "node:test";
import { deepStrictEqual, equal, match } from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { FakePi } from "#tsgw/test-support.test";
import { saveGatewayModelCache, gatewayModelCacheScope } from "#tsgw/models/gateway-catalog";
import { getGatewayCatalogService } from "#tsgw/models/gateway-catalog-service";
import { registerMagpie } from "./controller.ts";

const settle = async () => { await new Promise<void>(done => setImmediate(done)); await new Promise<void>(done => setImmediate(done)); };

async function fixture(t: TestContext, magpie = true) {
	const root = `https://${randomUUID()}.invalid`;
	const dir = mkdtempSync(join(tmpdir(), "magpie-controller-"));
	const file = join(dir, "cache.json");
	const key = "synthetic-key";
	saveGatewayModelCache(file, gatewayModelCacheScope(root, key), ["synthetic-model"], Date.now(), magpie ? true : undefined);
	const catalog = getGatewayCatalogService(root, key, file);
	await catalog.request(key, { allowNetwork: false });
	const previousFetch = globalThis.fetch;
	const calls: URL[] = [];
	const dialogs: string[][] = [];
	const choices: Array<number | undefined> = [];
	const pi = new FakePi();
	const extension = registerMagpie(pi, { root, gateway: () => catalog, onChange: () => {} });
	const ctx = {
		hasUI: true,
		model: { provider: "tsgw", id: "synthetic-model", api: "openai-responses", baseUrl: `${root}/v1` },
		modelRegistry: { getProviderAuth: async () => ({ auth: { apiKey: key, baseUrl: `${root}/v1`, headers: { "X-Extra-Auth": "synthetic-extra" } } }) },
		ui: {
			select: async (_title: string, options: string[]) => { dialogs.push(options); const index = choices.shift(); return index === undefined ? undefined : options[index]; },
			notify: () => {},
		},
	} as unknown as ExtensionCommandContext;
	globalThis.fetch = async input => {
		const url = new URL(String(input)); calls.push(url);
		if (url.pathname.endsWith("/me")) return Response.json({ name: "synthetic", readOnly: false, limits: [{ period: "day", cost: 1, costLimit: 50 }], models: [{ id: "model-a", label: "Model A" }], topModels: [], usage: { today: { calls: 2, cost: 1 }, "7d": {}, "30d": {} }, version: "test" });
		if (url.pathname.endsWith("/limit")) return Response.json({ limited: true, heldTo: ["budget"], quotas: false });
		return Response.json({ period: "month", calls: 2, cost: 1, rows: [] });
	};
	pi.invoke("session_start", {}, ctx);
	t.after(() => { pi.invoke("session_shutdown", {}, ctx); catalog.invalidate(); globalThis.fetch = previousFetch; rmSync(dir, { recursive: true, force: true }); });
	return { pi, ctx, extension, calls, dialogs, choices, catalog };
}

test("普通网关不展示 Magpie 菜单，也不请求 Magpie", async t => {
	const f = await fixture(t, false);
	deepStrictEqual(f.extension.choices(), []);
	f.pi.invoke("before_agent_start", { messageType: "user" }, f.ctx);
	f.pi.invoke("agent_settled", { aborted: false }, f.ctx);
	await settle();
	equal(f.calls.length, 0);
});

test("用户任务完成后读取 /me，底部摘要显示今日费用", async t => {
	const f = await fixture(t);
	f.pi.invoke("before_agent_start", { messageType: "user" }, f.ctx);
	f.pi.invoke("agent_settled", { aborted: false }, f.ctx);
	await settle();
	equal(f.calls[0].pathname, "/v1/magpie/me");
	equal(f.extension.label(), "💰$1.00");
});

test("三个普通 key 页面入口分别读取 me、limit 和 usage/requests", async t => {
	const f = await fixture(t);
	f.choices.push(undefined, undefined, undefined);
	await f.extension.handle(f.extension.choices()[0], f.ctx);
	await f.extension.handle(f.extension.choices()[1], f.ctx);
	await f.extension.handle(f.extension.choices()[2], f.ctx);
	deepStrictEqual(f.calls.map(url => url.pathname), ["/v1/magpie/me", "/v1/magpie/limit", "/v1/magpie/usage/requests"]);
	match(f.dialogs[0].join("\n"), /今日费用/);
	match(f.dialogs[1].join("\n"), /限制类型/);
	match(f.dialogs[2].join("\n"), /统计周期/);
});

test("重新读取 Magpie 信息强制 GET /me", async t => {
	const f = await fixture(t);
	await f.extension.handle(f.extension.choices()[3], f.ctx);
	await f.extension.handle(f.extension.choices()[3], f.ctx);
	equal(f.calls.filter(url => url.pathname.endsWith("/me")).length, 2);
});
