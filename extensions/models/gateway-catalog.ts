import { createHash, randomUUID } from "node:crypto";
import {
	mkdirSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import { VERSION } from "@earendil-works/pi-coding-agent";
import { supportsClassifierModels } from "./capabilities.ts";
import { copyModelList, sameIds, parseGatewayModelList, type GatewayModelList } from "./gateway-model-list.ts";
import { getGatewayCatalogRegistry } from "./gateway-catalog-shared.ts";

export const DEFAULT_GATEWAY_MODEL_TIMEOUT_MS = 5_000;
export const DEFAULT_GATEWAY_MODEL_CACHE_TTL_MS = 24 * 60 * 60 * 1_000;

export type GatewayModelFailureReason =
	| "http"
	| "timeout"
	| "aborted"
	| "network"
	| "invalid-json"
	| "invalid-data"
	| "empty";

export type GatewayFetch = (
	input: string | URL,
	init?: RequestInit,
) => Promise<Response>;

export interface FetchGatewayModelIdsOptions {
	timeoutMs?: number;
	fetcher?: GatewayFetch;
	signal?: AbortSignal;
}

export interface GetGatewayModelIdsOptions extends FetchGatewayModelIdsOptions {
	cacheFilePath?: string;
	force?: boolean;
	/** 各入口独立判断新鲜度，但共用原始获取时间与缓存。 */
	ttlMs?: number;
}

export type FetchGatewayModelIdsResult =
	| ({ ok: true } & GatewayModelList)
	| {
			ok: false;
			reason: GatewayModelFailureReason;
			status?: number;
			detail?: string;
	  };

/** 网关仅提供可选模型 ID；规格与使用策略由本地目录定义，其余字段只辅助缓存和附加能力。 */
export interface ModelCacheEntry extends GatewayModelList {
	storedAt: number;
}

export interface ModelCache {
	get(): ModelCacheEntry | undefined;
	set(ids: readonly string[], now?: number, magpie?: true): void;
	isFresh(now?: number): boolean;
}

export interface LoadedGatewayModelCache extends GatewayModelList {
	fresh: boolean;
}

export type CachedGatewayModelIds = ModelCacheEntry & { fresh: boolean };

export interface GetCachedGatewayModelIdsOptions {
	cacheFilePath?: string;
	ttlMs?: number;
}

export type GetGatewayModelIdsResult =
	| {
			ok: true;
			ids: string[];
			decisionIds?: string[];
			cached: boolean;
			stale: boolean;
			storedAt: number;
			magpie?: true;
			fallbackReason?: GatewayModelFailureReason;
			fallbackStatus?: number;
	  }
	| Extract<FetchGatewayModelIdsResult, { ok: false }>;

function errorDetail(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function checkedTtl(ttlMs = DEFAULT_GATEWAY_MODEL_CACHE_TTL_MS): number {
	if (!Number.isFinite(ttlMs) || ttlMs < 0)
		throw new RangeError("ttlMs 必须是非负有限数值");
	return ttlMs;
}

function modelsUrl(baseUrl: string): string {
	return `${baseUrl.replace(/\/+$/, "")}/v1/models`;
}

/** 加载网关提供的 OpenAI 兼容模型列表。 */
export async function fetchGatewayModelIds(
	baseUrl: string,
	apiKey: string,
	opts: FetchGatewayModelIdsOptions = {},
): Promise<FetchGatewayModelIdsResult> {
	const timeoutMs = opts.timeoutMs ?? DEFAULT_GATEWAY_MODEL_TIMEOUT_MS;
	const fetcher = opts.fetcher ?? globalThis.fetch;
	if (opts.signal?.aborted) return { ok: false, reason: "aborted" };

	const controller = new AbortController();
	let timedOut = false;
	const abortFromCaller = (): void => controller.abort(opts.signal?.reason);
	opts.signal?.addEventListener("abort", abortFromCaller, { once: true });
	const timeout = setTimeout(
		() => {
			timedOut = true;
			controller.abort();
		},
		Math.max(0, timeoutMs),
	);

	try {
		let response: Response;
		try {
			response = await fetcher(modelsUrl(baseUrl), {
				method: "GET",
				headers: { authorization: `Bearer ${apiKey}`,
					...(supportsClassifierModels(VERSION) ? { "X-Magpie-Deciders": "1" } : {}) },
				signal: controller.signal,
			});
		} catch (error) {
			if (timedOut) return { ok: false, reason: "timeout" };
			if (opts.signal?.aborted) return { ok: false, reason: "aborted" };
			return { ok: false, reason: "network", detail: errorDetail(error) };
		}

		if (timedOut) return { ok: false, reason: "timeout" };
		if (opts.signal?.aborted) return { ok: false, reason: "aborted" };
		if (!response.ok) {
			return { ok: false, reason: "http", status: response.status };
		}

		let payload: unknown;
		try {
			payload = await response.json();
		} catch (error) {
			if (timedOut) return { ok: false, reason: "timeout" };
			if (opts.signal?.aborted) return { ok: false, reason: "aborted" };
			return { ok: false, reason: "invalid-json", detail: errorDetail(error) };
		}

		if (timedOut) return { ok: false, reason: "timeout" };
		if (opts.signal?.aborted) return { ok: false, reason: "aborted" };
		return parseGatewayModelList(payload);
	} finally {
		clearTimeout(timeout);
		opts.signal?.removeEventListener("abort", abortFromCaller);
	}
}

/** 为网关模型列表创建带有效期和防御性复制的内存缓存。 */
export function createModelCache(
	ttlMs = DEFAULT_GATEWAY_MODEL_CACHE_TTL_MS,
): ModelCache {
	const ttl = checkedTtl(ttlMs);
	let entry: ModelCacheEntry | undefined;

	return {
		get() {
			return entry
				? { ...entry, ids: [...entry.ids] }
				: undefined;
		},
		set(ids, now = Date.now(), magpie) {
			entry = { ids: [...ids], storedAt: now, ...(magpie ? { magpie } : {}) };
		},
		isFresh(now = Date.now()) {
			if (!entry) return false;
			return Math.max(0, now - entry.storedAt) < ttl;
		},
	};
}

/** 对两个身份组成部分一起计算哈希；缓存键和文件中不保存明文凭据。 */
export function gatewayModelCacheScope(baseUrl: string, apiKey: string): string {
	return createHash("sha256")
		.update(JSON.stringify([baseUrl.replace(/\/+$/, ""), apiKey]))
		.digest("hex");
}

function validIds(value: unknown): value is string[] {
	return Array.isArray(value) && value.every(id => typeof id === "string" && id.trim());
}

function readStoredGatewayModelCache(
	filePath: string,
): (ModelCacheEntry & { scope: string }) | undefined {
	try {
		const payload: unknown = JSON.parse(readFileSync(filePath, "utf8"));
		if (!payload || typeof payload !== "object") return undefined;
		const { storedAt, ids, decisionIds, scope: storedScope, magpie } = payload as {
			scope?: unknown;
			storedAt?: unknown;
			ids?: unknown;
			decisionIds?: unknown;
			magpie?: unknown;
		};
		if (
			typeof storedScope !== "string" || !storedScope ||
			typeof storedAt !== "number" ||
			!Number.isFinite(storedAt) ||
			storedAt < 0 ||
			!validIds(ids) || (decisionIds !== undefined && !validIds(decisionIds)) ||
			(!ids.length && !decisionIds?.length)
		)
			return undefined;
		return {
			scope: storedScope,
			storedAt,
			ids: Array.from(new Set(ids.map((id) => id.trim()))),
			...(decisionIds ? { decisionIds: [...new Set(decisionIds.map(id => id.trim()))] } : {}),
			...(magpie === true ? { magpie } : {}),
		};
	} catch {
		return undefined;
	}
}

function readGatewayModelCacheEntry(
	filePath: string,
	scope: string,
): ModelCacheEntry | undefined {
	const snapshot = readStoredGatewayModelCache(filePath);
	if (!scope || snapshot?.scope !== scope) return undefined;
	const { scope: _scope, ...entry } = snapshot;
	return entry;
}

/** 刷新后的文件摘要；可同时核对当前配置及已应用的完整模型 ID 快照。 */
export function readGatewayModelCacheSummary(
	cacheFilePath: string,
	minimumStoredAt: number,
	expectedScope?: string,
	expectedIds?: readonly string[],
	expectedDecisions?: readonly string[],
): { cacheFilePath: string; count: number; storedAt: number } | undefined {
	if (!Number.isFinite(minimumStoredAt) || minimumStoredAt < 0) return undefined;
	const snapshot = readStoredGatewayModelCache(cacheFilePath);
	if (!snapshot || snapshot.storedAt < minimumStoredAt)
		return undefined;
	if (expectedScope !== undefined && snapshot.scope !== expectedScope)
		return undefined;
	if (expectedIds && (!sameIds(snapshot.ids, expectedIds) || !sameIds(snapshot.decisionIds, expectedDecisions))) return undefined;
	return { cacheFilePath, count: snapshot.ids.length + (snapshot.decisionIds?.length ?? 0), storedAt: snapshot.storedAt };
}

function isCacheEntryFresh(
	entry: ModelCacheEntry,
	now: number,
	ttlMs: number,
): boolean {
	return Math.max(0, now - entry.storedAt) < ttlMs;
}

/** 原子持久化网关模型 ID；写入失败不影响主流程。 */
export function saveGatewayModelCache(
	filePath: string,
	scope: string,
	ids: readonly string[],
	now = Date.now(),
	magpie?: true,
	decisionIds?: readonly string[],
): void {
	const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
	try {
		mkdirSync(dirname(filePath), { recursive: true });
		writeFileSync(
			temporaryPath,
			JSON.stringify({ scope, storedAt: now, ids, decisionIds, ...(magpie ? { magpie } : {}) }),
			{ encoding: "utf8", mode: 0o600 },
		);
		renameSync(temporaryPath, filePath);
	} catch {
		try {
			unlinkSync(temporaryPath);
		} catch {
			// 临时文件可能尚未创建。
		}
	}
}

/** 加载持久化的网关模型列表；忽略缺失或无效的文件。 */
export function loadGatewayModelCache(
	filePath: string,
	scope: string,
	now = Date.now(),
	ttlMs = DEFAULT_GATEWAY_MODEL_CACHE_TTL_MS,
): LoadedGatewayModelCache | undefined {
	const ttl = checkedTtl(ttlMs);
	const entry = readGatewayModelCacheEntry(filePath, scope);
	if (!entry) return undefined;
	return {
		...copyModelList(entry),
		fresh: isCacheEntryFresh(entry, now, ttl),
	};
}

function memoryCacheKey(scope: string, filePath?: string): string {
	return filePath ? `${scope}\0${resolve(filePath)}` : scope;
}

function storeMemoryCache(key: string, entry: ModelCacheEntry): void {
	getGatewayCatalogRegistry().cache.entries.set(key, { ...copyModelList(entry), storedAt: entry.storedAt });
}

function selectLatestGatewayModelCacheEntry(
	key: string,
	cacheFilePath: string | undefined,
	ttlMs: number,
	now: number,
): { entry: ModelCacheEntry; fresh: boolean } | undefined {
	const memory = getGatewayCatalogRegistry().cache.entries.get(memoryCacheKey(key, cacheFilePath));
	const disk = cacheFilePath
		? readGatewayModelCacheEntry(cacheFilePath, key)
		: undefined;
	const entry =
		memory && disk
			? memory.storedAt >= disk.storedAt
				? memory
				: disk
			: (memory ?? disk);
	if (!entry) return undefined;
	return { entry, fresh: isCacheEntryFresh(entry, now, ttlMs) };
}

/** 仅读取本地内存与磁盘，按当前 baseUrl/key 选择 storedAt 最新的快照。 */
export function getCachedGatewayModelIds(
	baseUrl: string,
	apiKey: string,
	opts: GetCachedGatewayModelIdsOptions = {},
	now = Date.now(),
): CachedGatewayModelIds | undefined {
	const key = gatewayModelCacheScope(baseUrl, apiKey);
	const cacheKey = memoryCacheKey(key, opts.cacheFilePath);
	const memory = getGatewayCatalogRegistry().cache.entries.get(cacheKey);
	const selected = selectLatestGatewayModelCacheEntry(
		key,
		opts.cacheFilePath,
		checkedTtl(opts.ttlMs),
		now,
	);
	if (!selected) return undefined;
	// 选中更新的磁盘快照时同步共享内存，避免磁盘随后损坏或删除时回退旧内存。
	// 仅预热内存，不写磁盘，也不改变原始获取时间。
	if (!memory || selected.entry.storedAt > memory.storedAt)
		storeMemoryCache(cacheKey, selected.entry);
	return {
		...copyModelList(selected.entry),
		storedAt: selected.entry.storedAt,
		fresh: selected.fresh,
	};
}

/**
 * 加载网关模型 ID，默认有效期为 24 小时。
 *
 * 命中时选择内存与磁盘中 storedAt 较新的条目，避免新鲜内存遮蔽更新的磁盘。
 * 刷新失败时回退到该条目并保留原始获取时间；否则返回获取失败的结果。
 */
export async function getGatewayModelIds(
	baseUrl: string,
	apiKey: string,
	opts: GetGatewayModelIdsOptions = {},
	now = Date.now(),
): Promise<GetGatewayModelIdsResult> {
	if (opts.signal?.aborted) return { ok: false, reason: "aborted" };
	const key = gatewayModelCacheScope(baseUrl, apiKey);
	const ttlMs = checkedTtl(opts.ttlMs);
	const cacheKey = memoryCacheKey(key, opts.cacheFilePath);
	const cache = getGatewayCatalogRegistry().cache;
	const local = selectLatestGatewayModelCacheEntry(
		key, opts.cacheFilePath, ttlMs, now,
	);
	if (!opts.force && local?.fresh) {
		storeMemoryCache(cacheKey, local.entry);
		return {
			...copyModelList(local.entry),
			ok: true,
			cached: true,
			stale: false,
			storedAt: local.entry.storedAt,
		};
	}

	const requestKey = `${key}\0${opts.force ? "force" : "normal"}\0${opts.timeoutMs ?? DEFAULT_GATEWAY_MODEL_TIMEOUT_MS}`;
	// 共享请求无法安全地继承某个调用者的 AbortSignal：较新的调用者仍在等待时，
	// Pi 可能已替换该次刷新。只有不带信号的调用共享进行中的请求；
	// 可取消的调用独立发起获取请求。
	const shareRequest = opts.signal === undefined;
	let request = shareRequest ? cache.inFlight.get(requestKey) : undefined;
	if (!request) {
		const requestRevision = ++cache.revision;
		request = {
			revision: requestRevision,
			storedAt: now,
			promise: fetchGatewayModelIds(baseUrl, apiKey, opts),
		};
		if (shareRequest) cache.inFlight.set(requestKey, request);
	}

	// 请求可跨路径复用，但内存写入屏障按各自路径独立登记。
	cache.latest.set(cacheKey, Math.max(cache.latest.get(cacheKey) ?? 0, request.revision));
	const diskPath = opts.cacheFilePath ? resolve(opts.cacheFilePath) : undefined;
	if (diskPath) {
		// 登记每个订阅者的路径，包括目标路径不同的共享请求。
		// 加入较旧请求时，不得回退较新的版本屏障。
		cache.latestDisk.set(diskPath, Math.max(
			cache.latestDisk.get(diskPath) ?? 0, request.revision,
		));
	}

	let fetched: FetchGatewayModelIdsResult;
	try {
		fetched = await request.promise;
	} finally {
		if (shareRequest && cache.inFlight.get(requestKey) === request)
			cache.inFlight.delete(requestKey);
	}

	// 取消后绝不回退或写入，即使获取器忽略了取消信号。
	if (opts.signal?.aborted) return { ok: false, reason: "aborted" };
	if (fetched.ok) {
		// 以后启动的请求为准，即使较新的请求失败或取消。
		// 被取代的成功请求仍向调用者返回结果，但不写入缓存。
		if (cache.latest.get(cacheKey) === request.revision) {
			storeMemoryCache(cacheKey, { ...fetched, storedAt: request.storedAt });
			if (diskPath && cache.latestDisk.get(diskPath) === request.revision)
				saveGatewayModelCache(diskPath, key, fetched.ids, request.storedAt, fetched.magpie, fetched.decisionIds);
		}
		return {
			ok: true,
			...copyModelList(fetched),
			cached: false,
			stale: false,
			storedAt: request.storedAt,
		};
	}

	// 失败回退选择当前内存与磁盘中较新的条目，且不刷新其 storedAt。
	const fallback = selectLatestGatewayModelCacheEntry(
		key, opts.cacheFilePath, ttlMs, now,
	);
	if (fallback) {
		return {
			...copyModelList(fallback.entry),
			ok: true,
			storedAt: fallback.entry.storedAt,
			cached: true,
			stale: true,
			fallbackReason: fetched.reason,
			...(fetched.reason === "http" && fetched.status !== undefined
				? { fallbackStatus: fetched.status }
				: {}),
		};
	}
	return fetched;
}
