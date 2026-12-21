import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { MagpieLimitInfo, MagpieMe, MagpieUsageRequests } from "./me.ts";
import type { MagpieSnapshot } from "./service.ts";

export function snapshotLines<T>(snapshot: MagpieSnapshot<T>): string[] {
	return [
		...(snapshot.error ? [snapshot.error] : []),
		...(snapshot.fetchedAt === undefined ? [] : [`获取时间：${new Date(snapshot.fetchedAt).toLocaleString()}`]),
		...(snapshot.data === undefined ? ["尚无可用读数。"] : []),
	];
}

function money(value: unknown): string {
	return typeof value === "number" && Number.isFinite(value) ? `$${value.toFixed(2)}` : "未知";
}

function usageLine(label: string, value: unknown): string {
	return `${label}：${typeof value === "number" && Number.isFinite(value) ? value.toLocaleString() : "未知"}`;
}

function meLines(me: MagpieMe): string[] {
	const today = me.usage.today ?? {};
	const week = me.usage["7d"] ?? {};
	const month = me.usage["30d"] ?? {};
	const lines = [
		`账户：${me.name || "未提供"}`,
		`状态：${me.readOnly ? "只读" : "可用"}`,
		`今日费用：${money(today.cost)}`,
		usageLine("今日调用", today.calls),
		usageLine("今日 Token", (today.input ?? 0) + (today.output ?? 0)),
		`近 7 天：${money(week.cost)} · ${week.calls ?? 0} 次`,
		`近 30 天：${money(month.cost)} · ${month.calls ?? 0} 次`,
		`可用模型：${me.models.length}`,
	];
	if (me.version) lines.push(`网关版本：${me.version}`);
	return lines;
}

function limitLines(limit: MagpieLimitInfo): string[] {
	const lines: string[] = [];
	if (limit.heldTo?.length) lines.push(`限制类型：${limit.heldTo.join("、")}`);
	if (limit.quotas !== undefined) lines.push(`上游额度可见：${limit.quotas ? "是" : "否"}`);
	if (limit.maxConcurrency !== undefined) lines.push(`最大并发：${limit.maxConcurrency}`);
	if (limit.maxSessions !== undefined) lines.push(`最大会话：${limit.maxSessions}`);
	if (limit.expires) lines.push(`过期时间：${limit.expires}`);
	return lines.length ? lines : ["当前 key 没有额外限制。"];
}

function usageRequestLines(usage: MagpieUsageRequests): string[] {
	return [
		`统计周期：${usage.period || "month"}`,
		usageLine("调用", usage.calls),
		usageLine("错误", usage.errors),
		usageLine("输入 Token", usage.input),
		usageLine("输出 Token", usage.output),
		usageLine("缓存读取", usage.cache_read),
		`费用：${money(usage.cost)}`,
		`明细行：${usage.rows?.length ?? 0}`,
	];
}

export async function showMe(ui: ExtensionUIContext, snapshot: MagpieSnapshot<MagpieMe>, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return;
	await ui.select("Magpie 用量", [...snapshotLines(snapshot), ...(snapshot.data ? meLines(snapshot.data) : [])], { signal });
}

export async function showLimit(ui: ExtensionUIContext, snapshot: MagpieSnapshot<MagpieLimitInfo>, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return;
	await ui.select("Magpie 限制", [...snapshotLines(snapshot), ...(snapshot.data ? limitLines(snapshot.data) : [])], { signal });
}

export async function showUsage(ui: ExtensionUIContext, snapshot: MagpieSnapshot<MagpieUsageRequests>, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return;
	await ui.select("Magpie 详细用量", [...snapshotLines(snapshot), ...(snapshot.data ? usageRequestLines(snapshot.data) : [])], { signal });
}

export function bottomUsageLabel(me: MagpieMe | undefined): string | undefined {
	if (!me) return;
	const cost = me.usage.today?.cost;
	return typeof cost === "number" && Number.isFinite(cost) ? `💰$${cost.toFixed(2)}` : undefined;
}
