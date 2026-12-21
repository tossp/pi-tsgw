import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";

export const MAX_SELECTION_HISTORY = 8;

export interface SelectionHistoryEntry {
	prompt: string;
	description?: string;
	kind: string;
	model: string;
	at: string;
}

export function defaultSelectionHistoryPath(): string {
	return join(getAgentDir(), "tsgw", "delegation-selection.jsonl");
}

function readLines(filePath: string): string[] {
	if (!existsSync(filePath)) return [];
	return readFileSync(filePath, "utf8").split(/\r?\n/).filter(Boolean);
}

export function readSelectionHistory(filePath = defaultSelectionHistoryPath()): SelectionHistoryEntry[] {
	try {
		return readLines(filePath).slice(-MAX_SELECTION_HISTORY).flatMap(line => {
			try {
				const value = JSON.parse(line) as SelectionHistoryEntry;
				return value && typeof value.prompt === "string" && typeof value.model === "string" ? [value] : [];
			} catch {
				return [];
			}
		});
	} catch {
		return [];
	}
}

export function selectionHistoryPrompt(entries: readonly SelectionHistoryEntry[]): string {
	if (!entries.length) return "";
	return [
		"以下是最近的选型结果，仅供参考。",
		"如果当前任务属于审核、走读或复核类任务，可以参考这些历史结果，尽量不要选择最近已经使用过的相同模型。",
		"如果当前任务属于执行类任务，可以继续选择相同模型，不需要刻意避开历史选择。",
		JSON.stringify(entries),
	].join("\n");
}

export function appendSelectionHistory(
	entry: SelectionHistoryEntry,
	filePath = defaultSelectionHistoryPath(),
): void {
	try {
		mkdirSync(dirname(filePath), { recursive: true });
		appendFileSync(filePath, `${JSON.stringify(entry)}\n`, "utf8");
		const lines = readLines(filePath);
		if (lines.length <= MAX_SELECTION_HISTORY) return;
		const removeCount = Math.min(2, lines.length - MAX_SELECTION_HISTORY);
		writeFileSync(filePath, `${lines.slice(removeCount).join("\n")}\n`, "utf8");
	} catch {
		// 选型历史是可选提示，缓存失败不应阻塞当前任务。
	}
}

export function clearSelectionHistory(filePath: string): void {
	if (existsSync(filePath)) unlinkSync(filePath);
}