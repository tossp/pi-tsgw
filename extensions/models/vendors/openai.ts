import type { ProviderModelConfig as AnyModelConfig } from "@earendil-works/pi-coding-agent";
import type { ChatModelConfig as ProviderModelConfig } from "../_tools.ts";
import { type PayloadWriter, type ThinkingApplier } from "../_tools.ts";

// Pi 1.10.0 pi-ai/providers/data/opencode-go.json 的决策型号及分档参考价。
// 采用该目录的 922K 窗口，低于喜鹊部分渠道标注的 1050K；不套用 Luna 聊天输出价。
export const lunaDecision = {
	id: "gpt-6-luna-decision", name: "GPT-6 Luna Decision", contextWindow: 922_000,
	cost: { input: 0.1, output: 0, cacheRead: 0.01, cacheWrite: 0.125,
		tiers: [{ inputTokensAbove: 272_000, input: 0.2, output: 0, cacheRead: 0.02, cacheWrite: 0.25 }] },
};

/**
 * OpenAI GPT 系列（Responses 协议）。
 * 官方文档：https://platform.openai.com/docs/models
 * GPT-6.3 Astra：2026-12-12 核验（记忆系统 1195）。
 * https://developers.openai.com/api/docs/models/gpt-6.3-astra
 * 窗口、输出上限及标准价格与 6.2 Astra 相同。Pi 聊天输入仅登记文本和图像。
 * GPT-6.2 Astra / Sol：2026-11-17 核验（记忆系统 1167）。
 * https://developers.openai.com/api/docs/models/gpt-6.2-astra
 * https://developers.openai.com/api/docs/models/gpt-6.2-sol
 * 两款官方 API 总窗口为 1050000，最大输出为 128000。工具调用要求 Responses，不支持 none/minimal。
 * 标准档 ≤272K：Astra 输入 $8 / 缓存命中 $0.4 / 30 分钟缓存写入 $10 / 输出 $40；
 * Sol 输入 $2 / 缓存命中 $0.1 / 30 分钟缓存写入 $2.5 / 输出 $10。
 * 12 小时缓存写入分别为 $20 / $5；>272K 时整次请求输入与缓存 ×2、输出 ×1.5。
 * GPT-6.1 Sol：https://developers.openai.com/api/docs/models/gpt-6.1-sol
 * 官方 API 总窗口为 1050000，最大输出为 128000。
 * 标准档 ≤272K：输入 $2 / 缓存命中 $0.1 / 缓存写入 $2.5 / 输出 $10（2026-09-30）。
 * GPT-6 Sol：https://developers.openai.com/api/docs/models/gpt-6-sol
 * GPT-6 Luna：https://developers.openai.com/api/docs/models/gpt-6-luna
 * 两款价格为标准档 ≤272K 输入费率（2026-09-23 核验）。
 * GPT-6.1 Terra：https://developers.openai.com/api/docs/models/gpt-6.1-terra
 * 2026-10-27 核验（记忆系统 1049）：工具调用要求 Responses；支持文本、图像输入。
 * 标准档 ≤272K：输入 $1 / 缓存命中 $0.05 / 30 分钟缓存写入 $1.25 / 输出 $5。
 * 12 小时缓存写入为 $2.50；>272K 时整次请求输入与缓存 ×2、输出 ×1.5。
 * 此处沿用目录标准参考价，不代表网关实扣或长上下文／长缓存动态计费。
 */
export function openaiModels(root: string): ProviderModelConfig[] {
	const v1 = `${root}/v1`;
	// GPT Responses 沿用 Pi 官方的显式缓存和会话内推理档策略。
	// https://github.com/earendil-works/pi/blob/v1.6.0/packages/ai/catalog/providers/openai.ts#L135
	const responsesCompat = { supportsExplicitPromptCacheMode: true, supportsMidConvoEffort: true };
	return [
		...(["6.3", "6.2"] as const).map((version): ProviderModelConfig => ({
			id: `gpt-${version}-astra`,
			name: `GPT ${version} Astra`,
			api: "openai-responses",
			baseUrl: v1,
			reasoning: true,
			thinkingLevelMap: {
				off: null,
				minimal: null,
				low: "low",
				medium: "medium",
				high: "high",
				xhigh: "xhigh",
				max: "max",
			},
			input: ["text", "image"],
			cost: { input: 8, output: 40, cacheRead: 0.4, cacheWrite: 10 },
			contextWindow: 1050000,
			maxTokens: 128000,
			compat: responsesCompat,
		})),
		{
			id: "gpt-6.2-sol",
			name: "GPT 6.2 Sol",
			api: "openai-responses",
			baseUrl: v1,
			reasoning: true,
			thinkingLevelMap: {
				off: null,
				minimal: null,
				low: "low",
				medium: "medium",
				high: "high",
				xhigh: "xhigh",
				max: "max",
			},
			input: ["text", "image"],
			cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
			contextWindow: 1050000,
			maxTokens: 128000,
			compat: responsesCompat,
		},
		{
			id: "gpt-6-astra",
			name: "GPT-6 Astra",
			api: "openai-responses",
			baseUrl: v1,
			reasoning: true,
			thinkingLevelMap: {
				// Pi 会将省略的较低档位视为受支持；需显式禁用。
				off: null,
				minimal: null,
				low: "low",
				medium: "medium",
				high: "high",
				xhigh: "xhigh",
				max: "max",
			},
			input: ["text", "image"],
			cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
			contextWindow: 1050000,
			maxTokens: 128000,
			compat: responsesCompat,
		},
		{
			id: "gpt-6.1-sol",
			name: "GPT 6.1 Sol",
			api: "openai-responses",
			baseUrl: v1,
			reasoning: true,
			thinkingLevelMap: {
				// 将最低可用档位保持为 low，自动生成标题时也如此。
				off: null,
				minimal: null,
				low: "low",
				medium: "medium",
				high: "high",
				xhigh: "xhigh",
				max: "max",
			},
			input: ["text", "image"],
			cost: { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
			contextWindow: 1050000,
			maxTokens: 128000,
			compat: responsesCompat,
		},
		{
			id: "gpt-6.1-terra",
			name: "GPT 6.1 Terra",
			api: "openai-responses",
			baseUrl: v1,
			reasoning: true,
			thinkingLevelMap: {
				off: "none",
				// 官方无 minimal；沿用 GPT 系列映射至最低思考档 low。
				minimal: "low",
				low: "low",
				medium: "medium",
				high: "high",
				xhigh: "xhigh",
				max: "max",
			},
			input: ["text", "image"],
			cost: { input: 1, output: 5, cacheRead: 0.05, cacheWrite: 1.25 },
			contextWindow: 1050000,
			maxTokens: 128000,
			compat: responsesCompat,
		},
		{
			id: "gpt-6-sol",
			name: "GPT 6 Sol",
			api: "openai-responses",
			baseUrl: v1,
			reasoning: true,
			thinkingLevelMap: {
				off: "none",
				minimal: "low",
				low: "low",
				medium: "medium",
				high: "high",
				xhigh: "xhigh",
				max: "max",
			},
			input: ["text", "image"],
			cost: { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
			contextWindow: 1050000,
			maxTokens: 128000,
			compat: responsesCompat,
		},
		{
			id: "gpt-6-luna",
			name: "GPT 6 Luna",
			api: "openai-responses",
			baseUrl: v1,
			reasoning: true,
			thinkingLevelMap: {
				off: "none",
				minimal: "low",
				low: "low",
				medium: "medium",
				high: "high",
				xhigh: "xhigh",
				max: "max",
			},
			input: ["text", "image"],
			cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
			contextWindow: 1050000,
			maxTokens: 128000,
			compat: responsesCompat,
		},
	];
}

// GPT Responses 思维链：保留 Pi 的 `reasoning`，文本 verbosity 固定为 low。
// 不写 service_tier：flex 仅在测试阶段有限支持（受模型/账号限制），会被 OpenAI 上游以
// 400 "Unsupported service_tier: flex" 拒绝，让请求走项目默认服务档位。
function applyOpenAIResponses(writer: PayloadWriter): void {
	writer.setTextVerbosity("low");
}

export const openaiThinking = {
	"gpt-6.3-astra": (w, _c) => applyOpenAIResponses(w),
	"gpt-6.2-astra": (w, _c) => applyOpenAIResponses(w),
	"gpt-6.2-sol": (w, _c) => applyOpenAIResponses(w),
	"gpt-6-astra": (w, _c) => applyOpenAIResponses(w),
	"gpt-6.1-sol": (w, _c) => applyOpenAIResponses(w),
	"gpt-6.1-terra": (w, _c) => applyOpenAIResponses(w),
	"gpt-6-sol": (w, _c) => applyOpenAIResponses(w),
	"gpt-6-luna": (w, _c) => applyOpenAIResponses(w),
} satisfies Record<string, ThinkingApplier>;

export const OPENAI_IMAGE_API = "tsgw-openai-images";
export const DEFAULT_IMAGE_MODEL = "gpt-image-2";
const OPENAI_IMAGE_MODEL_NAMES = {
	"gpt-image-2.6-flare": "GPT Image 2.6 Flare",
	"gpt-image-2.6-sunburst": "GPT Image 2.6 Sunburst",
	[DEFAULT_IMAGE_MODEL]: "GPT Image 2",
} as const;
export const OPENAI_IMAGE_MODEL_IDS = Object.keys(OPENAI_IMAGE_MODEL_NAMES);
export type OpenAIImageModelConfig = Extract<AnyModelConfig, { type: "image" }>;

/**
 * 喜鹊接受裸 gpt-image-2 来生成和编辑图片，由网关选择渠道。
 * 价格暂未纳入计费映射，0 表示未知而非免费；不混入 openaiModels 的聊天目录。
 */
export function openaiImageModels(root: string): OpenAIImageModelConfig[] {
	return Object.entries(OPENAI_IMAGE_MODEL_NAMES).map(([id, name]) => ({
		type: "image", id, name,
		api: OPENAI_IMAGE_API, baseUrl: `${root}/v1`,
		input: ["text", "image"], output: ["image"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	}));
}
