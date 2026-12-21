import { test } from "node:test";
import { deepStrictEqual, equal, match } from "node:assert/strict";
import { createMagpieService, type MagpieRequest } from "./service.ts";

const request: MagpieRequest = { root: "https://gateway.invalid", headers: new Headers({ Authorization: "Bearer synthetic" }) };
const catalog = () => ({ valid: () => true, isMagpie: () => true });
const me = () => Response.json({ name: "synthetic", readOnly: false, limits: [{ period: "day", cost: 1, costLimit: 50 }], models: [{ id: "model-a", label: "Model A" }], topModels: [], usage: { today: { calls: 2, cost: 1 }, "7d": {}, "30d": {} }, version: "test" });

test("普通网关不请求 Magpie，失效作用域不提交响应", async () => {
	let valid = true;
	let calls = 0;
	const service = createMagpieService({ valid: () => valid, isMagpie: () => valid }, async () => { calls++; return me(); });
	const result = service.readMe(request);
	valid = false;
	deepStrictEqual(await result, {});
	deepStrictEqual(service.me(), {});
	equal(calls, 1);
	const plain = createMagpieService({ valid: () => true, isMagpie: () => false }, async () => { calls++; return me(); });
	deepStrictEqual(await plain.readMe(request), {});
	equal(calls, 1);
});

test("me、limit 和 usage/requests 使用独立 GET、缓存和强制读取", async () => {
	let now = 100;
	const urls: string[] = [];
	const service = createMagpieService(catalog(), async input => { urls.push(String(input));
		if (urls.at(-1)?.endsWith("/limit")) return Response.json({ limited: true, heldTo: ["budget"], quotas: false });
		if (urls.at(-1)?.includes("usage/requests")) return Response.json({ period: "month", calls: 2, cost: 1, rows: [] });
		return me();
	}, () => now);
	const [first, second] = await Promise.all([service.readMe(request), service.readMe(request)]);
	equal(urls.length, 1);
	deepStrictEqual(first, second);
	now = 200;
	await service.readMe(request);
	equal(urls.length, 1);
	await service.readMe(request, { force: true });
	await service.readLimit(request);
	await service.readUsage(request);
	equal(urls.length, 4);
	match(urls[3], /usage\/requests\?period=month&limit=20/);
});

test("普通 key 的 403 只记录失败，不保留未成功数据", async () => {
	const service = createMagpieService(catalog(), async () => new Response(null, { status: 403 }));
	const result = await service.readLimit(request);
	equal(result.data, undefined);
	equal(result.status, 403);
	match(result.error!, /403/);
});

test("等待者取消不会提交结果，最后一个等待者取消远端请求", async () => {
	let resolve!: (response: Response) => void;
	let signal: AbortSignal | null | undefined;
	const service = createMagpieService(catalog(), async (_input, init) => {
		signal = init?.signal;
		return new Promise<Response>(done => { resolve = done; });
	});
	const controller = new AbortController();
	const cancelled = service.readMe(request, { signal: controller.signal });
	controller.abort();
	deepStrictEqual(await cancelled, {});
	equal(signal?.aborted, true);
	resolve(me());
});
