import { match, strictEqual } from "node:assert";
import {
	catalogDiagnostics,
	catalogLabel,
	type CatalogStatus,
} from "./status.ts";
import { DEFAULT_GATEWAY_MODEL_CACHE_TTL_MS as TTL } from "#tsgw/models/gateway-catalog";

const STORED_AT = Date.parse("2026-01-02T03:04:05.000Z");
const NOW = STORED_AT + 1_000;
const BASE: CatalogStatus = Object.freeze({
	count: 42,
	source: "network",
	storedAt: STORED_AT,
	loading: false,
});

function testCatalogLabels(): void {
	const failed = { ...BASE, error: "目录刷新失败" };
	for (const [state, credential, root, expected] of [
		[{ ...failed, loading: true }, false, false, "⏳ 🧠42"],
		[failed, false, false, "🔴 🧠42"],
		[BASE, false, true, "⚠️ 🧠42"],
		[BASE, true, false, "⚠️ 🧠42"],
		[{ ...BASE, storedAt: NOW - TTL }, false, true, "⚠️ 🧠42"],
		[{ ...BASE, source: "static" }, true, true, "🟡 🧠42"],
		[{ ...BASE, count: 0 }, true, true, "🟢 🧠0"],
		[{ ...BASE, error: "" }, true, true, "🟢 🧠42"],
	] as const) {
		strictEqual(catalogLabel(state, credential, root, NOW), expected);
	}
}

function testTtlAndTimestamps(): void {
	for (const source of ["cache", "network"] as const) {
		const state = Object.freeze({ ...BASE, source });
		for (const [age, fresh] of [
			[-1, true], // 时钟回拨，与目录缓存保持一致。
			[0, true],
			[TTL - 1, true],
			[TTL, false],
			[TTL + 1, false],
		] as const) {
			const now = STORED_AT + age;
			strictEqual(
				catalogLabel(state, true, true, now),
				`${fresh ? "🟢" : "🟡"} 🧠42`,
			);
			const diagnostics = catalogDiagnostics(state, now);
			match(diagnostics, new RegExp(`缓存状态：${fresh ? "新鲜" : "过期"}`));
			match(diagnostics, /真实获取时间：2026-01-02T03:04:05\.000Z/);
		}
	}

	// 启动窗口已统一为默认 24 小时；显式 ttlMs 仅作为状态展示覆盖。
	const displayTtl = { ...BASE, source: "cache" as const, ttlMs: 2 * TTL };
	strictEqual(catalogLabel(displayTtl, true, true, STORED_AT + 2 * TTL - 1), "🟢 🧠42");
	strictEqual(catalogLabel(displayTtl, true, true, STORED_AT + 2 * TTL), "🟡 🧠42");
	const empty = { ...BASE, count: 0, source: "empty" as const };
	strictEqual(catalogLabel(empty, true, true, NOW), "🟡 🧠0");
	// empty 只表示网关目录缺席：仍可计固定图片，且不能假装网关目录已获取。
	const imagesOnly = { ...empty, count: 2 };
	strictEqual(catalogLabel(imagesOnly, true, true, NOW), "🟡 🧠2");
	match(catalogDiagnostics(imagesOnly, NOW), /目录数量：2/);
	match(catalogDiagnostics(imagesOnly, NOW), /目录来源：\S+/);

	// 缺失/无效时间不得冒充新鲜目录，也不应使 ISO 格式化抛错。
	for (const storedAt of [undefined, NaN, Infinity, -Infinity, -1, 1e20]) {
		const state = { ...BASE, storedAt };
		strictEqual(catalogLabel(state, true, true, NOW), "🟡 🧠42");
		const diagnostics = catalogDiagnostics(state, NOW);
		match(diagnostics, /真实获取时间：未知/);
		match(diagnostics, /缓存状态：未知/);
	}
	const epoch = { ...BASE, storedAt: 0 };
	strictEqual(catalogLabel(epoch, true, true, TTL - 1), "🟢 🧠42");
	strictEqual(catalogLabel(epoch, true, true, TTL), "🟡 🧠42");
	match(catalogDiagnostics(epoch, 0), /1970-01-01T00:00:00\.000Z/);

	// 静态目录没有真实获取时间，即使调用者意外携带 storedAt。
	const staticState = { ...BASE, source: "static" as const };
	match(catalogDiagnostics(staticState, NOW), /真实获取时间：未知/);
	match(catalogDiagnostics(staticState, NOW), /缓存状态：未知/);

	const originalNow = Date.now;
	try {
		Date.now = () => NOW;
		strictEqual(catalogLabel(BASE, true, true), catalogLabel(BASE, true, true, NOW));
		strictEqual(catalogDiagnostics(BASE), catalogDiagnostics(BASE, NOW));
		Date.now = () => STORED_AT + TTL;
		strictEqual(catalogLabel(BASE, true, true), "🟡 🧠42");
		match(catalogDiagnostics(BASE), /缓存状态：过期/);
	} finally {
		Date.now = originalNow;
	}
}

function testDiagnostics(): void {
	for (const [source, label] of [
		["static", "内置静态"],
		["cache", "缓存"],
		["network", "网关"],
	] as const) {
		match(catalogDiagnostics({ ...BASE, source }, NOW), new RegExp(`目录来源：${label}`));
	}
	const state = Object.freeze({ ...BASE, count: 0, loading: true, error: "网关目录请求超时" });
	const text = catalogDiagnostics(state, NOW);
	match(text, /目录数量：0/);
	match(text, /目录加载：进行中/);
	match(text, /错误：网关目录请求超时/);
	// 错误与缓存新鲜度独立展示，不把请求错误假称为缓存过期。
	match(text, /缓存状态：新鲜/);
}

testCatalogLabels();
testTtlAndTimestamps();
testDiagnostics();
console.log("status.test.ts：全部断言通过");
