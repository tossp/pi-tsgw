/** Magpie gateway key 自身的限额、用量和限制信息。 */
export interface MagpieLimit extends Record<string, unknown> {
	period?: string;
	start?: string;
	reset?: string;
	calls?: number;
	tokens?: number;
	cost?: number;
	costLimit?: number;
	tokensLeft?: number;
	costLeft?: number;
	spent?: boolean;
}

export interface MagpieModel extends Record<string, unknown> {
	id: string;
	label?: string;
}

export interface MagpieTopModel extends Record<string, unknown> {
	id: string;
	calls?: number;
	errors?: number;
	input?: number;
	output?: number;
	cache_read?: number;
	cache_write?: number;
	cost?: number;
	unpriced?: number;
}

export interface MagpieUsage extends Record<string, unknown> {
	calls?: number;
	errors?: number;
	input?: number;
	output?: number;
	cache_read?: number;
	cache_write?: number;
	cost?: number;
	unpriced?: number;
}

export interface MagpieMe extends Record<string, unknown> {
	name?: string;
	readOnly?: boolean;
	limits: MagpieLimit[];
	models: MagpieModel[];
	tiers?: Record<string, string>;
	topModels: MagpieTopModel[];
	usage: Record<string, MagpieUsage>;
	version?: string;
}

export interface MagpieLimitInfo extends Record<string, unknown> {
	key?: string;
	full?: boolean;
	limited?: boolean;
	limits?: MagpieLimit[];
	limit?: MagpieLimit;
	heldTo?: string[];
	quotas?: boolean;
	models?: string[];
	quotaProviders?: string[];
	mcp?: unknown;
	expires?: string;
	maxConcurrency?: number;
	maxSessions?: number;
}

export interface MagpieUsageRequests extends Record<string, unknown> {
	period?: string;
	rows?: unknown[];
	total?: number;
	calls?: number;
	errors?: number;
	input?: number;
	output?: number;
	cache_read?: number;
	cache_write?: number;
	cost?: number;
	unpriced?: number;
}

export class MagpieDataError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "MagpieDataError";
	}
}

function record(value: unknown, where: string): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new MagpieDataError(`Magpie 数据无效：${where} 必须是 JSON 对象。`);
	return value as Record<string, unknown>;
}

function array<T>(value: unknown, where: string): T[] {
	if (!Array.isArray(value)) throw new MagpieDataError(`Magpie 数据无效：${where} 必须是数组。`);
	return value as T[];
}

function stringMap(value: unknown): Record<string, string> | undefined {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return;
	const result: Record<string, string> = {};
	for (const [key, item] of Object.entries(value)) if (typeof item === "string") result[key] = item;
	return result;
}

function models(value: unknown): MagpieModel[] {
	return array<Record<string, unknown>>(value, "models").flatMap(item => {
		if (typeof item.id !== "string" || !item.id.trim()) return [];
		return [{ ...item, id: item.id, ...(typeof item.label === "string" ? { label: item.label } : {}) }];
	});
}

function topModels(value: unknown): MagpieTopModel[] {
	return array<Record<string, unknown>>(value, "topModels").flatMap(item =>
		typeof item.id === "string" && item.id.trim() ? [{ ...item, id: item.id }] : []);
}

export function parseMagpieMe(value: unknown): MagpieMe {
	const payload = record(value, "me 响应");
	const usageValue = record(payload.usage ?? {}, "usage");
	const usage: Record<string, MagpieUsage> = {};
	for (const [period, item] of Object.entries(usageValue)) {
		if (typeof item === "object" && item !== null && !Array.isArray(item)) usage[period] = item as MagpieUsage;
	}
	return {
		...payload,
		limits: array<MagpieLimit>(payload.limits ?? [], "limits"),
		models: models(payload.models ?? []),
		topModels: topModels(payload.topModels ?? []),
		usage,
		...(stringMap(payload.tiers) ? { tiers: stringMap(payload.tiers) } : {}),
	};
}

export function parseMagpieLimit(value: unknown): MagpieLimitInfo {
	return record(value, "limit 响应") as MagpieLimitInfo;
}

export function parseMagpieUsageRequests(value: unknown): MagpieUsageRequests {
	return record(value, "usage/requests 响应") as MagpieUsageRequests;
}
