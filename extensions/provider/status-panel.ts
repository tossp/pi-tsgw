import type { ExtensionAPI, ExtensionCommandContext, ProviderModelConfig } from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, stripTerminalSequences, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { snapshotLines } from "#tsgw/magpie/ui";
import type { MagpieMe } from "#tsgw/magpie/me";
import type { MagpieSnapshot } from "#tsgw/magpie/service";
import type { catalogDiagnosticRows } from "./status.ts";

export const STATUS_PANEL_COMMAND = "/tsgw status";
const TITLE = "TSGW 状态与模型";
const MAX_WEB_PROPS_LENGTH = 64 * 1024;

type Model = ProviderModelConfig & { type?: string };
interface ModelChip { id: string; name: string; available: boolean; type?: string; }
interface ModelGroup { vendor: string; models: ModelChip[]; }

function vendorOf(id: string): string {
	const slash = id.indexOf("/");
	return slash > 0 ? id.slice(0, slash) : id.split("-")[0] || "其他";
}

function modelName(model: Model): string {
	return typeof model.name === "string" && model.name.trim() ? model.name : model.id;
}

function modelGroups(available: readonly Model[], registered: readonly Model[]): ModelGroup[] {
	const availableIds = new Set(available.map(model => model.id));
	const all = [...registered];
	for (const model of available) if (!all.some(item => item.id === model.id)) all.push(model);
	const groups = new Map<string, ModelGroup>();
	for (const model of all) {
		const vendor = vendorOf(model.id);
		let group = groups.get(vendor);
		if (!group) { group = { vendor, models: [] }; groups.set(vendor, group); }
		group.models.push({ id: model.id, name: modelName(model), available: availableIds.has(model.id), type: model.type });
	}
	return [...groups.values()];
}

export function statusPanelSnapshot(
	catalog: ReturnType<typeof catalogDiagnosticRows>,
	magpie: MagpieSnapshot<MagpieMe> | undefined,
	available: readonly Model[] = [],
	registered: readonly Model[] = [],
) {
	return {
		catalog,
		models: modelGroups(available, registered),
		...(magpie && { magpie: {
			info: [...snapshotLines(magpie), ...(magpie.data ? [
				`今日费用：$${(magpie.data.usage.today?.cost ?? 0).toFixed(2)}`,
				`今日调用：${magpie.data.usage.today?.calls ?? 0} 次`,
				`可用模型：${magpie.data.models.length}`,
			] : [])],
		} }),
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

export function createStatusPanel(pi: ExtensionAPI, snapshot: () => StatusPanelSnapshot) {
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
