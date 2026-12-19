import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { effectiveModelsForGateway } from "./catalog.ts";
import { parseGatewayModelList } from "./gateway-model-list.ts";
import { gatewayModelCacheScope, getGatewayModelIds, loadGatewayModelCache, readGatewayModelCacheSummary } from "./gateway-catalog.ts";

const root = "https://decision.example.test";

test("显式分类与旧 Jev 分开识别，按标准 ID 过滤，关闭分类不影响聊天", () => {
	const list = parseGatewayModelList({ data: [
		{ id: "jev-preview" }, { id: "jev-latest", kind: "chat" }, { id: "gemini-decision-2" },
		{ id: "one/jev-1.14", kind: "decision" }, { id: "gpt-6-luna-decision", kind: "decision" },
		{ id: "gpt-6-luna", kind: "decision" }, { id: "gpt-6-sol", kind: "chat" },
	] });
	assert.ok(list.ok);
	assert.equal(list.ids.length + (list.decisionIds?.length ?? 0), 7, "无类型 Jev 在混合目录中只计一次");
	const models = (enabled: boolean) => effectiveModelsForGateway(root, { exclude: ["jev-*"], include: ["jev-1.14"] },
		new Set(list.ids), false, enabled, new Set(list.decisionIds)).map(m => m.id).sort();
	assert.deepEqual(models(true), ["gpt-6-luna-decision", "gpt-6-sol", "jev-1.14"]);
	assert.deepEqual(models(false), ["gpt-6-sol"]);
	assert.deepEqual(effectiveModelsForGateway(root, undefined, new Set(list.ids), false, true, new Set(list.decisionIds))
		.filter(m => m.type === "classifier").map(m => m.id).sort(), ["gpt-6-luna-decision", "jev-1.14", "jev-preview"]);
	const old = new Set(["one/jev-latest", "gpt-6-luna-decision"]);
	assert.deepEqual(effectiveModelsForGateway(root, undefined, old, false, true).map(m => m.id), ["jev-latest"]);
	assert.deepEqual(effectiveModelsForGateway(root, undefined, old, false, true, new Set()), []);
});

test("纯分类快照在内存、磁盘和失败回退中一致，摘要区分同时间的不同分类", async t => {
	const dir = mkdtempSync(join(tmpdir(), "decision-catalog-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const cacheFilePath = join(dir, "cache.json");
	const scope = gatewayModelCacheScope(root, "test");
	const id = "one/gemini-decision-2";
	const first = await getGatewayModelIds(root, "test", { cacheFilePath, force: true,
		fetcher: async () => Response.json({ data: [{ kind: "decision", id }] }),
	}, 100);
	assert.ok(first.ok);
	assert.deepEqual(first.ids, []);
	assert.deepEqual(first.decisionIds, [id]);
	first.decisionIds.push("mutation");
	assert.deepEqual(loadGatewayModelCache(cacheFilePath, scope, 101), { ids: [], decisionIds: [id], fresh: true });
	assert.equal(readGatewayModelCacheSummary(cacheFilePath, 100, scope, [], [id])?.count, 1);
	assert.equal(readGatewayModelCacheSummary(cacheFilePath, 100, scope, [], ["other"]), undefined);
	const failed = await getGatewayModelIds(root, "test", { cacheFilePath, force: true,
		fetcher: async () => new Response(null, { status: 500 }),
	}, 102);
	assert.ok(failed.ok && failed.stale);
	assert.deepEqual(failed.decisionIds, [id]);
	assert.equal(failed.storedAt, 100);
});
