import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, stripTerminalSequences, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Action, View } from "./state.ts";

export function goalPanel(pi: ExtensionAPI, view: () => View | undefined, act: (msg: Action, ctx: ExtensionCommandContext) => void) {
	let redraw: (() => void) | undefined;
	let close: (() => void) | undefined;
	return {
		refresh: () => redraw?.(), close: () => close?.(),
		async open(ctx: ExtensionCommandContext) {
			if (!ctx.hasUI || ctx.mode !== "tui" || redraw) return ctx.ui.notify(view()?.note ?? "已关闭", "info");
			try {
				await ctx.ui.custom<void>((tui, theme, keys, done) => {
					let offset = 0, error = "";
					const finish = () => { close = undefined; redraw = undefined; done(); };
					close = finish;
					redraw = () => tui.requestRender();
					const props = () => ({ ...view(), error });
					function onMessage(msg: Action) {
						if (close !== finish) return;
						error = "";
						try { act(msg, ctx); } catch (e) { error = (e as Error).message; }
						tui.requestRender();
					}
					pi.events.emit("pi-web/v1/claim-ui", { entry: "./extensions/goal/web.ts", placement: "panel", props, onMessage });
					return {
						capturesViewportInput: true, invalidate() {},
						render(width: number) {
							const g = props();
							const lines = [theme.fg("accent", g.enabled ? "Goal · 开启" : "Goal · 关闭"), error, g.note,
								g.enabled ? "X 关闭自动续跑" : "使用 /goal 目标正文 开启，会产生额外调用", "↑↓ 滚动 · Esc 返回", g.objective]
								.flatMap(s => s ? wrapTextWithAnsi(replaceControlCharacters(stripTerminalSequences(s)), width) : []);
							const height = Math.max(1, tui.terminal.rows - 2);
							offset = Math.max(0, Math.min(offset, lines.length - height));
							return lines.slice(offset, offset + height);
						},
						handleInput(key: string) {
							if (keys.matches(key, "tui.select.cancel")) return finish();
							if (keys.matches(key, "tui.select.up")) offset--;
							if (keys.matches(key, "tui.select.down")) offset++;
							const g = view();
							if (key === "x" && g?.enabled) onMessage({ enabled: false, revision: g.revision });
							tui.requestRender();
						},
					};
				});
			} finally { close = undefined; redraw = undefined; }
		},
	};
}
