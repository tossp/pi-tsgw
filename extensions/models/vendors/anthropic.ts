import type { ChatModelConfig as ProviderModelConfig } from "../_tools.ts";
import { ANTHROPIC_COMPAT } from "./_protocols.ts";

/**
 * Anthropic Claude 系列（anthropic-messages 协议）。
 * 官方文档：https://docs.claude.com/en/docs/about-claude/models/
 * Claude 5 沿用原登记规格和估价。
 */
export function anthropicModels(root: string): ProviderModelConfig[] {
	// 宿主 SDK 会追加 /v1/messages，基地址不再加厂商路径。
	// 线程续接仅用于 Claude，不放入其他厂商复用的协议配置。
	const compat = { ...ANTHROPIC_COMPAT, supportsMessageThreads: true };
	// 5.5 的输入、上下文、输出上限和思考档位按喜鹊无前缀目录（2026-12-30）。
	// 温度限制和美元参考价取自 Pi AI 1.12.0 的 providers/data/anthropic.json。
	const claude55 = {
		api: "anthropic-messages",
		baseUrl: root,
		reasoning: true,
		thinkingLevelMap: { off: null, minimal: null, low: "low", medium: "medium", high: "high", xhigh: null, max: null },
		input: ["text", "image"],
		contextWindow: 1000000,
		maxTokens: 64000,
		compat: { ...compat, supportsTemperature: false },
	} satisfies Omit<ProviderModelConfig, "id" | "name" | "cost">;
	return [
		{
			...claude55,
			id: "claude-opus-5-5",
			name: "Claude Opus 5.5",
			cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
		},
		{
			...claude55,
			id: "claude-sonnet-5-5",
			name: "Claude Sonnet 5.5",
			cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
		},
		{
			id: "claude-opus-5",
			name: "Claude Opus 5",
			api: "anthropic-messages",
			baseUrl: root,
			reasoning: true,
			thinkingLevelMap: {
				low: "low",
				medium: "medium",
				high: "high",
				xhigh: "xhigh",
				max: "max",
			},
			input: ["text", "image"],
			cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
			contextWindow: 1000000,
			maxTokens: 128000,
			compat,
		},
		{
			id: "claude-sonnet-5",
			name: "Claude Sonnet 5",
			api: "anthropic-messages",
			baseUrl: root,
			reasoning: true,
			thinkingLevelMap: {
				low: "low",
				medium: "medium",
				high: "high",
				xhigh: "xhigh",
				max: "max",
			},
			input: ["text", "image"],
			cost: { input: 6, output: 30, cacheRead: 0.6, cacheWrite: 7.5 },
			contextWindow: 1000000,
			maxTokens: 128000,
			compat,
		},
	];
}
