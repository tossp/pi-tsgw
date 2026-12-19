import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, stripTerminalSequences, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { ended, exhausted, live, type Action, type GoalStore } from "./state.ts";

export function goalPanel(pi: ExtensionAPI, store: GoalStore, act: (msg: Action, ctx: ExtensionCommandContext) => void) {
	let redraw: (() => void) | undefined;
	let close: (() => void) | undefined;
	return {
		refresh: () => redraw?.(),
		close: () => close?.(),
		async open(ctx: ExtensionCommandContext) {
			if (!ctx.hasUI || ctx.mode !== "tui" || redraw) {
				ctx.ui.notify(store.goal?.note ?? "使用 /goal 目标正文 创建任务。", "info");
				return;
			}
			try {
				await ctx.ui.custom<void>((tui, theme, keys, done) => {
					let page = 0, offset = 0;
					let limit = "";
					let confirm = "";
					let error = "";
					const finish = () => { close = undefined; redraw = undefined; done(); };
					close = finish;
					redraw = () => tui.requestRender();
					const props = () => {
						const snapshot = store.view(ctx, page);
						return { ...snapshot, error: snapshot.error || error };
					};
					function onMessage(msg: Action) {
						if (close !== finish) return;
						error = "";
						try {
							if (msg.action === "older" && props().older) page++;
							else if (msg.action === "newer") page = Math.max(0, page - 1);
							else { page = 0; act(msg, ctx); }
						} catch (e) { error = e instanceof Error ? e.message : "操作失败"; }
						tui.requestRender();
					}
					pi.events.emit("pi-web/v1/claim-ui", { entry: "./extensions/goal/web.ts", placement: "panel", props, onMessage });
					return {
						capturesViewportInput: true,
						invalidate() {},
						render(width: number) {
							const v = props(), g = v.goal;
							const lines: string[] = [];
							const hints = !g || ended(g) ? "Esc 返回，输入 /goal 目标正文 创建" :
								`${live(g) ? "P 暂停" : "R 核实后恢复"} · X 取消${g.reason === "review" ? " · A 确认验收" : ""} · ↑↓ 滚动 · Esc 关闭`;
							for (const text of [theme.fg("accent", `Goal · ${v.label}`), v.error, confirm && (confirm.startsWith("resume:") && g?.pending ? `已核实作业 ${g.pending} 最终结果后再按 R 确认；未知请退出。` : "再次按相同按键确认操作"), hints,
								g && (g.unknownUsage ? "旧记录用量或上限未知，不可恢复" : `主会话 Token ${g.used} / ${g.budget || "不限"}`),
								g && exhausted(g) && `输入新的累计上限，退格修改：${limit || "_"}`, g?.objective, g?.note,
								...(g?.criteria ?? []).map((c, i) => `${c} · ${g?.evidence[i] ?? "待验证"}`), ...v.history]) {
								if (text) lines.push(...wrapTextWithAnsi(replaceControlCharacters(stripTerminalSequences(text)), width));
							}
							const height = Math.max(1, tui.terminal.rows - 2);
							offset = Math.max(0, Math.min(offset, lines.length - height));
							return lines.slice(offset, offset + height);
						},
						handleInput(key: string) {
							if (keys.matches(key, "tui.select.cancel")) return finish();
							const g = store.goal;
							if (keys.matches(key, "tui.select.up") || keys.matches(key, "tui.select.down")) {
								offset += keys.matches(key, "tui.select.up") ? -1 : 1;
								tui.requestRender(); return;
							}
							if (!g || ended(g)) return;
							if (exhausted(g) && (/^[0-9]$/.test(key) || key === "\b" || key === "\x7f")) {
								limit = /\d/.test(key) ? (limit + key).slice(0, 16) : limit.slice(0, -1);
								confirm = ""; offset = 0; tui.requestRender(); return;
							}
							let action = "";
							if (key === "p" && live(g)) action = "pause";
							if (key === "x") action = "cancel";
							if (key === "r" && !live(g) && !g.unknownUsage) action = "resume";
							if (key === "a" && g.reason === "review") action = "approve";
							if (!action) return;
							offset = 0;
							const token = `${action}:${g.rev}`;
							if (action !== "pause" && confirm !== token) { confirm = token; tui.requestRender(); return; }
							confirm = "";
							onMessage({ id: g.id, rev: g.rev, action, confirmedJob: action === "resume" ? g.pending : undefined, budget: limit ? Number(limit) : undefined });
							limit = "";
						},
					};
				});
			} finally { close = undefined; redraw = undefined; }
		},
	};
}
