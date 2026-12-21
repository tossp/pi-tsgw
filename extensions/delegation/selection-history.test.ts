import { deepStrictEqual, equal } from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import {
	appendSelectionHistory,
	clearSelectionHistory,
	readSelectionHistory,
	selectionHistoryPrompt,
} from "./selection-history.ts";

function entry(index: number) {
	return { prompt: `任务 ${index}`, kind: "implement", model: `tsgw/model-${index}:high`, at: new Date(index).toISOString() };
}

test("选型历史：无记录不注入提示，有记录就注入", () => {
	const filePath = join(mkdtempSync(join(tmpdir(), "selection-history-")), "history.jsonl");
	deepStrictEqual(readSelectionHistory(filePath), []);
	equal(selectionHistoryPrompt([]), "");
	appendSelectionHistory(entry(1), filePath);
	equal(selectionHistoryPrompt(readSelectionHistory(filePath)).includes("最近的选型结果"), true);
	appendSelectionHistory(entry(2), filePath);
	const prompt = selectionHistoryPrompt(readSelectionHistory(filePath));
	equal(prompt.includes("最近的选型结果"), true);
	equal(prompt.includes('"prompt":"任务 1"'), true);
	equal(prompt.includes('"prompt":"任务 2"'), true);
	clearSelectionHistory(filePath);
});

test("选型历史：追加写入并保留最近八行", () => {
	const filePath = join(mkdtempSync(join(tmpdir(), "selection-history-")), "history.jsonl");
	for (let index = 1; index <= 10; index++) appendSelectionHistory(entry(index), filePath);
	const lines = readFileSync(filePath, "utf8").trim().split("\n");
	equal(lines.length, 8);
	deepStrictEqual(readSelectionHistory(filePath).map(entry => entry.prompt),
		["任务 3", "任务 4", "任务 5", "任务 6", "任务 7", "任务 8", "任务 9", "任务 10"]);
	clearSelectionHistory(filePath);
});
