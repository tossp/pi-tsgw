import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, stripTerminalSequences, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { windowRemaining } from "#tsgw/magpie/summary";
import { snapshotLines } from "#tsgw/magpie/ui";
import { cardDetails, cardLabel, groupCards } from "#tsgw/magpie/view";
import type { MagpieCard } from "#tsgw/magpie/data";
import type { MagpieSnapshot } from "#tsgw/magpie/service";
import type { catalogDiagnosticRows } from "./status.ts";

export const STATUS_PANEL_COMMAND = "/tsgw status";
const TITLE = "TSGW 状态与额度";
const MAX_WEB_PROPS_LENGTH = 64 * 1024;

export function statusPanelSnapshot(catalog: ReturnType<typeof catalogDiagnosticRows>, snapshot: MagpieSnapshot<MagpieCard[]> | undefined) {
	return {
		catalog,
		...(snapshot && { quota: {
			info: [
				...snapshotLines(snapshot),
				...(snapshot.data?.length === 0 ? ["当前没有可见额度卡片。"] : []),
			],
			groups: groupCards(snapshot.data ?? []).map(group => ({
				name: group.name,
				accounts: group.cards.map((card, index) => ({
					label: cardLabel(card, index),
					details: cardDetails(card),
					readAt: card.asOf || card.readAt,
					readingNotes: [
						...(card.asOf || snapshot.error ? ["沿用旧读数"] : []),
						...(card.readDeferred ? ["沿用缓存"] : []),
						...(card.error ? ["读取失败"] : []),
					],
					balance: card.balance,
					windows: (card.windows ?? []).map(window => {
						const remaining = window.text && !window.unlimited ? undefined : windowRemaining(window);
						const balance = window.balance === undefined ? undefined
							: `钱包余额 ${window.balance} ${window.unit ?? ""}`.trimEnd();
						return {
							name: window.name?.trim() || "未命名窗口",
							remaining: remaining === Infinity ? "unlimited" as const : remaining,
							display: window.display?.trim() || balance,
							resetsAt: window.resetsAt,
						};
					}),
				})),
			})),
		} }),
	};
}

type StatusPanelSnapshot = ReturnType<typeof statusPanelSnapshot>;
export type WebStatusPanelProps = StatusPanelSnapshot & { quotaTooLarge?: true };

function panelLines(snapshot: StatusPanelSnapshot): string[] {
	const quota = snapshot.quota;
	return [
		"目录状态", ...snapshot.catalog.map(({ label, value }) => `${label}：${value}`),
		...(quota ? ["", "Magpie 额度", ...quota.info, ...quota.groups.flatMap(group => [
			"", group.name,
			...group.accounts.flatMap(account => [account.label, ...account.details]),
		])] : []),
	];
}

export function createStatusPanel(pi: ExtensionAPI, snapshot: () => StatusPanelSnapshot) {
	let redraw: (() => void) | undefined;
	return {
		update: () => redraw?.(),
		async open(ctx: ExtensionCommandContext): Promise<void> {
			if (redraw) {
				ctx.ui.notify("TSGW 状态面板已打开。", "info");
				return;
			}
			try {
				await ctx.ui.custom<void>((tui, theme, keybindings, done) => {
					let view = snapshot();
					let offset = 0;
					const pageSize = () => Math.max(1, tui.terminal.rows - 9);
					redraw = () => {
						view = snapshot();
						tui.requestRender();
					};
					pi.events.emit("pi-web/v1/claim-ui", {
						entry: "./extensions/provider/web/status-panel.ts",
						placement: "panel",
						props: (): WebStatusPanelProps => JSON.stringify(view).length <= MAX_WEB_PROPS_LENGTH
							? view : { catalog: view.catalog, quotaTooLarge: true },
					});
					return {
						capturesViewportInput: true,
						render(width: number): string[] {
							const lines = panelLines(view).flatMap(line => wrapTextWithAnsi(replaceControlCharacters(stripTerminalSequences(line)), width));
							const size = pageSize();
							offset = Math.min(offset, Math.max(0, lines.length - size));
							return [
								...wrapTextWithAnsi(theme.fg("accent", TITLE), width),
								...lines.slice(offset, offset + size),
								...wrapTextWithAnsi(theme.fg("muted", "方向键／翻页键浏览 · Esc 关闭"), width),
							];
						},
						handleInput(data: string): void {
							if (keybindings.matches(data, "tui.select.cancel")) { done(); return; }
							if (keybindings.matches(data, "tui.select.up")) offset--;
							else if (keybindings.matches(data, "tui.select.down")) offset++;
							else if (keybindings.matches(data, "tui.select.pageUp")) offset -= pageSize();
							else if (keybindings.matches(data, "tui.select.pageDown")) offset += pageSize();
							else return;
							offset = Math.max(0, offset);
							tui.requestRender();
						},
						invalidate() {},
					};
				});
			} finally { redraw = undefined; }
		},
	};
}
