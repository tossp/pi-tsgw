import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export const ENTRY = "tsgw:goal:v3";
export type Goal = { enabled: boolean; objective: string };
export type View = Goal & { note: string; revision: string };
export type Action = { enabled: boolean; objective?: string; revision: string };

/** 只在装载或切分支时读取一次。历史记录不能自动打开新一轮执行。 */
export function previousObjective(ctx: ExtensionContext): string | undefined {
	const manager = ctx.sessionManager;
	if (!manager?.getSessionFile?.()) return;
	if (manager.getEntries().some(e => e.type === "custom" && (e.customType === "pi-web:subagent" || e.customType === "pi-web:side"))) return;
	let objective = "";
	let id = manager.getLeafId();
	while (id) {
		const entry = manager.getEntry(id);
		if (!entry) break;
		id = entry.parentId;
		if (entry.type !== "custom") continue;
		if (entry.customType === ENTRY) {
			return (entry.data as Goal).objective;
		} else if (entry.customType === "tsgw:goal:v1" || entry.customType === "tsgw:goal:v2") {
			const old = entry.data as { session: string; cwd: string; objective: string; criteria?: string[]; manual?: boolean };
			if (old.session !== manager.getSessionId() || old.cwd !== manager.getCwd()) continue;
			objective = [old.objective, ...(old.criteria ?? []).filter(c => c !== old.objective),
				old.manual || entry.customType === "tsgw:goal:v1" ? "最终验收须由用户确认。" : ""].filter(Boolean).join("\n");
			break;
		}
	}
	return objective;
}
