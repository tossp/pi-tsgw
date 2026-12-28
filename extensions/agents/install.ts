import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { standardAgentProfiles } from "./profiles.ts";

export interface AgentInstallation {
	directory: string;
	installed: string[];
	removed: string[];
}

/** 沿用 Pi Web 的设置：启用 Agent 工具，按名称停用内置档案，不关闭整个功能。 */
function prepareAgentSettings(path: string): string {
	let stored: unknown = {};
	if (existsSync(path)) {
		try {
			stored = JSON.parse(readFileSync(path, "utf8"));
		} catch (error) {
			throw new Error("无法读取或解析子代理 settings.json", { cause: error });
		}
	}
	if (stored === null || typeof stored !== "object" || Array.isArray(stored)) {
		throw new Error("子代理 settings.json 必须是 JSON 对象");
	}
	const settings = stored as Record<string, unknown>;
	const disabled = Array.isArray(settings.disabledBuiltIns) ? [...settings.disabledBuiltIns] : [];
	for (const name of ["general-purpose", "explore", "plan"]) {
		if (!disabled.some(entry => typeof entry === "string" && entry.trim().toLowerCase() === name)) disabled.push(name);
	}
	return `${JSON.stringify({
		...settings, version: 1, builtInEnabled: true, disabledBuiltIns: disabled,
	}, null, 2)}\n`;
}

/** 先校验设置，避免已知配置错误导致定义被部分更新。 */
export function installStandardAgents(agentDir: string): AgentInstallation {
	const directory = join(agentDir, "agents");
	const settingsPath = join(directory, "settings.json");
	const settings = prepareAgentSettings(settingsPath);
	const profiles = standardAgentProfiles();
	const currentFiles = new Set(profiles.map(profile => `${profile.name}.md`));
	mkdirSync(directory, { recursive: true });
	for (const profile of profiles) {
		writeFileSync(join(directory, `${profile.name}.md`), profile.content, "utf8");
	}
	const removed: string[] = [];
	for (const name of readdirSync(directory)) {
		if (!name.startsWith("tsgw-") || !name.endsWith(".md") || currentFiles.has(name)) continue;
		unlinkSync(join(directory, name));
		removed.push(name);
	}
	writeFileSync(settingsPath, settings, { mode: 0o600 });
	return { directory, installed: [...currentFiles], removed };
}
