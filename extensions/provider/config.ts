import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 模型 provider 配置来自 Pi 设置文件（settings.json）的 `tsgw` 命名空间。
 * provider 不读取环境变量
 * （密钥仅由 Pi 自身的凭据解析机制处理）。
 */
export interface TsgwSettings {
	baseUrl?: string;
	includeModels?: string[];
	excludeModels?: string[];
}

export function readTsgwSettings(): TsgwSettings {
	let raw: unknown;
	try {
		raw = JSON.parse(
			readFileSync(join(getAgentDir(), "settings.json"), "utf8"),
		);
	} catch {
		return {};
	}
	if (!raw || typeof raw !== "object" || !("tsgw" in raw)) return {};
	const { tsgw } = raw;
	if (!tsgw || typeof tsgw !== "object" || Array.isArray(tsgw)) return {};
	const settings = tsgw as Record<string, unknown>;
	if (settings.baseUrl !== undefined && typeof settings.baseUrl !== "string")
		throw new Error("settings.json 中的 tsgw.baseUrl 必须是字符串。");
	for (const key of ["includeModels", "excludeModels"]) {
		const patterns = settings[key];
		if (patterns !== undefined && (!Array.isArray(patterns) || patterns.some(item => typeof item !== "string")))
			throw new Error(`settings.json 中的 tsgw.${key} 必须是字符串数组。`);
	}
	return settings as TsgwSettings;
}
