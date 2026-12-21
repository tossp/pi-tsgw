import type { ExtensionAPI, ExtensionCommandContext, ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, stripTerminalSequences, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { snapshotLines } from "#tsgw/magpie/ui";
import type { MagpieMe } from "#tsgw/magpie/me";
import type { MagpieSnapshot } from "#tsgw/magpie/service";
import type { MagpieLimitInfo, MagpieUsageRequests } from "#tsgw/magpie/me";
import type { catalogDiagnosticRows } from "./status.ts";

export const STATUS_PANEL_COMMAND = "/tsgw status";
const TITLE = "TSGW 状态与模型";
const MAX_WEB_PROPS_LENGTH = 64 * 1024;

type Model = ProviderModelConfig & { type?: string; vendorName?: string };
interface ModelChip { id: string; name: string; available: boolean; type?: string; }
interface ModelGroup { vendor: string; models: ModelChip[]; }

function modelName(model: Model): string {
	return typeof model.name === "string" && model.name.trim() ? model.name : model.id;
}

function modelGroups(available: readonly Model[], registered: readonly Model[]): ModelGroup[] {
	const availableIds = new Set(available.map(model => model.id));
	const all = [...registered];
	for (const model of available) if (!all.some(item => item.id === model.id)) all.push(model);
	const groups = new Map<string, ModelGroup>();
	const vendorById = new Map(registered.map(model => [model.id, model.vendorName]));
	for (const model of all) {
		const vendor = model.vendorName ?? vendorById.get(model.id) ?? "其他";
		let group = groups.get(vendor);
		if (!group) { group = { vendor, models: [] }; groups.set(vendor, group); }
		group.models.push({ id: model.id, name: modelName(model), available: availableIds.has(model.id), type: model.type });
	}
	return [...groups.values()];
}

function magpieInfo(
	me: MagpieSnapshot<MagpieMe> | undefined,
	limit: MagpieSnapshot<MagpieLimitInfo> | undefined,
	usage: MagpieSnapshot<MagpieUsageRequests> | undefined,
): string[] {
	const info: string[] = [];
	if (me) {
		info.push("/me", ...snapshotLines(me));
		if (me.data) {
			const today = me.data.usage.today ?? {};
			const week = me.data.usage["7d"] ?? {};
			const month = me.data.usage["30d"] ?? {};
			info.push(`账户：${me.data.name ?? "未提供"}`, `权限：${me.data.readOnly ? "只读" : "可用"}`,
				`今日费用：$${(today.cost ?? 0).toFixed(2)}`, `今日调用：${today.calls ?? 0} 次`,
				`今日 Token：${(today.input ?? 0) + (today.output ?? 0)}`,
				`7 天费用：$${(week.cost ?? 0).toFixed(2)} · ${week.calls ?? 0} 次`,
				`30 天费用：$${(month.cost ?? 0).toFixed(2)} · ${month.calls ?? 0} 次`,
				`可用模型：${me.data.models.length}`,
				...(me.data.version ? [`网关版本：${me.data.version}`] : []));
			for (const window of me.data.limits) info.push(`限额 ${window.period ?? "未知"}：$${(window.cost ?? 0).toFixed(2)} / $${(window.costLimit ?? 0).toFixed(2)}，重置 ${window.reset ?? "未知"}`);
		}
	}
	if (limit) {
		info.push("/limit", ...snapshotLines(limit));
		if (limit.data) info.push(`完整访问：${limit.data.full === true ? "是" : "否"}`, `预算限制：${limit.data.limited === true ? "有" : "无"}`,
			...(limit.data.heldTo?.length ? [`限制范围：${limit.data.heldTo.join("、")}`] : []),
			...(limit.data.models?.length ? [`模型规则：${limit.data.models.length} 条`] : []),
			...(limit.data.expires ? [`过期时间：${limit.data.expires}`] : []));
	}
	if (usage) {
		info.push("/usage/requests", ...snapshotLines(usage));
		if (usage.data) info.push(`统计周期：${usage.data.period ?? "未知"}`, `调用：${usage.data.calls ?? 0} 次`, `错误：${usage.data.errors ?? 0} 次`,
			`输入 Token：${usage.data.input ?? 0}`, `输出 Token：${usage.data.output ?? 0}`, `缓存读取：${usage.data.cache_read ?? 0}`,
			`费用：$${(usage.data.cost ?? 0).toFixed(2)}`, `明细行：${usage.data.rows?.length ?? 0}`);
	}
	return info;
}

export function statusPanelSnapshot(
	catalog: ReturnType<typeof catalogDiagnosticRows>,
	magpie: MagpieSnapshot<MagpieMe> | undefined,
	limit: MagpieSnapshot<MagpieLimitInfo> | undefined = undefined,
	usage: MagpieSnapshot<MagpieUsageRequests> | undefined = undefined,
	available: readonly Model[] = [],
	registered: readonly Model[] = [],
) {
	return { catalog, models: modelGroups(available, registered),
		...((magpie || limit || usage) ? { magpie: { info: magpieInfo(magpie, limit, usage) } } : {}),
	};
}

type StatusPanelSnapshot = ReturnType<typeof statusPanelSnapshot>;
export type WebStatusPanelProps = StatusPanelSnapshot & { modelsTooLarge?: true };

function modelLines(groups: ModelGroup[]): string[] {
	const lines: string[] = ["模型目录"];
	for (const group of groups) {
		lines.push(`${group.vendor}（${group.models.filter(model => model.available).length}/${group.models.length}）`);
		for (const model of group.models) lines.push(`${model.available ? "🟢" : "⚪"} ${model.name}`);
	}
	return lines;
}

function panelLines(snapshot: StatusPanelSnapshot): string[] {
	return [
		"目录状态", ...snapshot.catalog.map(({ label, value }) => `${label}：${value}`),
		...modelLines(snapshot.models),
		...(snapshot.magpie ? ["Magpie 用量", ...snapshot.magpie.info] : []),
	];
}

export function createStatusPanel(pi: ExtensionAPI, snapshot: () => StatusPanelSnapshot, refresh: (ctx: ExtensionCommandContext) => void) {
	let redraw: (() => void) | undefined;
	return {
		update: () => redraw?.(),
		async open(ctx: ExtensionCommandContext): Promise<void> {
			if (redraw) { ctx.ui.notify("TSGW 状态面板已打开。", "info"); return; }
			try {
				await ctx.ui.custom<void>((tui, theme, keybindings, done) => {
					let view = snapshot();
					let offset = 0;
					const pageSize = () => Math.max(1, tui.terminal.rows - 9);
					redraw = () => { view = snapshot(); tui.requestRender(); };
					pi.events.emit("pi-web/v1/claim-ui", {
						entry: "./extensions/provider/web/status-panel.ts",
						placement: "panel",
						props: (): WebStatusPanelProps => JSON.stringify(view).length <= MAX_WEB_PROPS_LENGTH ? view : { catalog: view.catalog, models: [], modelsTooLarge: true },
						onMessage: (message: unknown) => {
							if (typeof message === "object" && message !== null &&
								(message as { type?: unknown }).type === "refresh-models") refresh(ctx);
						},
					});
					return {
						capturesViewportInput: true,
						render(width: number): string[] {
							const lines = panelLines(view).flatMap(line => wrapTextWithAnsi(replaceControlCharacters(stripTerminalSequences(line)), width));
							const size = pageSize(); offset = Math.min(offset, Math.max(0, lines.length - size));
							return [...wrapTextWithAnsi(theme.fg("accent", TITLE), width), ...lines.slice(offset, offset + size), ...wrapTextWithAnsi(theme.fg("muted", "方向键／翻页键浏览 · Esc 关闭"), width)];
						},
						handleInput(data: string): void {
							if (keybindings.matches(data, "tui.select.cancel")) { done(); return; }
							if (keybindings.matches(data, "tui.select.up")) offset--;
							else if (keybindings.matches(data, "tui.select.down")) offset++;
							else if (keybindings.matches(data, "tui.select.pageUp")) offset -= pageSize();
							else if (keybindings.matches(data, "tui.select.pageDown")) offset += pageSize();
							else return;
							offset = Math.max(0, offset); tui.requestRender();
						},
						invalidate() {},
					};
				});
			} finally { redraw = undefined; }
		},
	};
}
