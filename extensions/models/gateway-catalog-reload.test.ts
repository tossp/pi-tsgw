import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { getGatewayCatalogService } from "./gateway-catalog-service.ts";
import { getMagpieService } from "../magpie/service.ts";

async function fixture(t: TestContext) {
	const dir = mkdtempSync(join(tmpdir(), "tsgw-reload-"));
	const root = `https://${randomUUID()}.invalid`;
	const key = "synthetic-key";
	const path = join(dir, "models.json");
	const previous = globalThis.fetch;
	const calls: string[] = [];
	globalThis.fetch = async input => {
		calls.push(String(input));
		if (String(input).endsWith("/v1/models")) return Response.json({ data: [{ id: "model-a", magpie_label: "synthetic" }] });
		return Response.json({ name: "synthetic", limits: [], models: [], topModels: [], usage: { today: { cost: 1 } } });
	};
	t.after(() => { globalThis.fetch = previous; rmSync(dir, { recursive: true, force: true }); });
	return { root, key, path, calls };
}

test("重载共享目录身份和 Magpie me 服务状态", async t => {
	const f = await fixture(t);
	const a = getGatewayCatalogService(f.root, f.key, f.path);
	const b = getGatewayCatalogService(f.root, f.key, f.path);
	assert.equal(a.identity, b.identity);
	assert.equal(getMagpieService(a), getMagpieService(b));
	await a.request(f.key, { allowNetwork: true });
	assert.deepEqual(a.peek()?.ids, ["model-a"]);
});

test("不同网关或 key 不共享 Magpie 状态", async t => {
	const f = await fixture(t);
	const a = getGatewayCatalogService(f.root, f.key, f.path);
	const b = getGatewayCatalogService(f.root, "other-key", f.path);
	assert.notEqual(a.identity, b.identity);
	assert.notEqual(getMagpieService(a), getMagpieService(b));
});
