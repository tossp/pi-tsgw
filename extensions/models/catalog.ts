import type { ProviderModelConfig as AnyModelConfig } from "@earendil-works/pi-coding-agent";
import type { ChatModelConfig as ProviderModelConfig } from "./_tools.ts";
import { anthropicModels } from "./vendors/anthropic.ts";
import { deepseekModels } from "./vendors/deepseek.ts";
import { geminiDecision, geminiModels } from "./vendors/gemini.ts";
import { glmModels } from "./vendors/glm.ts";
import { grokModels } from "./vendors/grok.ts";
import { hunyuanModels } from "./vendors/hunyuan.ts";
import { kimiModels } from "./vendors/kimi.ts";
import { longcatModels } from "./vendors/longcat.ts";
import { mimoModels } from "./vendors/mimo.ts";
import { minimaxModels } from "./vendors/minimax.ts";
import { lunaDecision, openaiImageModels, openaiModels } from "./vendors/openai.ts";
import { jevDecision, TYPESAFE_CLASSIFIER_API, typesafeClassifierModels } from "./vendors/typesafe.ts";
import { qwenModels } from "./vendors/qwen.ts";

export const PROVIDER_ID = "tsgw";

/**
 * 中性的占位根地址。通过 settings.json（`"tsgw": { "baseUrl": ... }`）
 * 将扩展指向你的网关；仅在未配置时使用此默认值。
 */
export const DEFAULT_ROOT = "https://magpie.example.com";

/** 规范化网关根地址，包括处理常见的误加 `/v1` 后缀。 */
export function normalizeRoot(value = DEFAULT_ROOT): string {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error(`TSGW baseUrl 不是有效的 URL：${value}`);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new Error("TSGW baseUrl 必须使用 http 或 https");
	}
	url.hash = "";
	url.search = "";
	url.pathname = url.pathname.replace(/\/+$/, "");
	if (url.pathname === "/v1") url.pathname = "";
	else if (url.pathname.endsWith("/v1"))
		url.pathname = url.pathname.slice(0, -3);
	url.pathname = url.pathname.replace(/\/+$/, "");
	return url.toString().replace(/\/$/, "");
}

/** 模型黑白名单不区分大小写。`exclude` 负责排除；`include` 可拉回匹配项（拉回优先）。 */
export interface ModelFilter {
	include?: readonly string[];
	exclude?: readonly string[];
}

/** 前缀通配匹配：`gpt-6-*` 命中该系列全部；不带 `*` 时精确匹配。 */
function matches(pattern: string, id: string): boolean {
	if (pattern.endsWith("*")) return id.startsWith(pattern.slice(0, -1));
	return pattern === id;
}

function compilePatterns(patterns: readonly string[]): (id: string) => boolean {
	const normalizedPatterns = patterns.map((pattern) => pattern.toLowerCase());
	return (id) => {
		const normalizedId = id.toLowerCase();
		return normalizedPatterns.some((pattern) => matches(pattern, normalizedId));
	};
}

/** 按“拉回优先”语义过滤模型目录；无过滤条件时原样返回。 */
export function filterModels<T extends { id: string }>(
	models: readonly T[],
	filter?: ModelFilter,
): T[] {
	if (!filter) return [...models];
	const include = filter.include?.length
		? compilePatterns(filter.include)
		: undefined;
	const exclude = filter.exclude?.length
		? compilePatterns(filter.exclude)
		: undefined;
	return models.filter((model) => {
		const included = include?.(model.id) ?? false;
		const excluded = exclude?.(model.id) ?? false;
		return included || !excluded;
	});
}

/**
 * TSGW 的聊天模型目录：按固定顺序拼接各厂商分片，
 * 然后根据配置的黑白名单进行过滤。
 *
 * 新增模型 → 改对应 vendors 文件；新增供应商 → 这里增加导入与展开。
 */
export function modelsForRoot(
	root: string,
	filter?: ModelFilter,
): ProviderModelConfig[] {
	const models = [
		...deepseekModels(root),
		...glmModels(root),
		...mimoModels(root),
		...minimaxModels(root),
		...kimiModels(root),
		...longcatModels(root),
		...qwenModels(root),
		...hunyuanModels(root),
		...openaiModels(root),
		...geminiModels(root),
		...anthropicModels(root),
		...grokModels(root),
	];
	return filterModels(models, filter);
}

/** 状态页使用的模型目录，保留固定登记来源的厂商名称字段。 */
export function modelsForRootWithVendorName(
	root: string,
	filter?: ModelFilter,
): (ProviderModelConfig & { vendorName: string })[] {
	const models = [
		...deepseekModels(root).map(model => ({ ...model, vendorName: "DeepSeek" })),
		...glmModels(root).map(model => ({ ...model, vendorName: "GLM" })),
		...mimoModels(root).map(model => ({ ...model, vendorName: "小米" })),
		...minimaxModels(root).map(model => ({ ...model, vendorName: "MiniMax" })),
		...kimiModels(root).map(model => ({ ...model, vendorName: "Kimi" })),
		...longcatModels(root).map(model => ({ ...model, vendorName: "LongCat" })),
		...qwenModels(root).map(model => ({ ...model, vendorName: "Qwen" })),
		...hunyuanModels(root).map(model => ({ ...model, vendorName: "混元" })),
		...openaiModels(root).map(model => ({ ...model, vendorName: "OpenAI" })),
		...geminiModels(root).map(model => ({ ...model, vendorName: "Google" })),
		...anthropicModels(root).map(model => ({ ...model, vendorName: "Anthropic" })),
		...grokModels(root).map(model => ({ ...model, vendorName: "Grok" })),
	];
	return filterModels(models, filter);
}

/** 网关允许精确 ID 或带厂商前缀的同名 ID，匹配区分大小写。 */
function gatewayHasModel(gatewayIds: ReadonlySet<string>, id: string): boolean {
	if (gatewayIds.has(id)) return true;
	const suffix = `/${id}`;
	for (const gatewayId of gatewayIds)
		if (gatewayId.endsWith(suffix)) return true;
	return false;
}

export const decisionModels = [geminiDecision, lunaDecision, jevDecision] as const;

/** 聊天/分类取网关交集并应用用户过滤；图片按宿主能力固定登记，由调用时确认上游支持。 */
export function effectiveModelsForGateway(
	root: string,
	filter: ModelFilter | undefined,
	gatewayIds: ReadonlySet<string> | undefined,
	imagesEnabled: boolean,
	classifiersEnabled: boolean,
	decisionIds?: ReadonlySet<string>,
): AnyModelConfig[] {
	const intersected: AnyModelConfig[] = gatewayIds
		? modelsForRoot(root).filter(model => gatewayHasModel(gatewayIds, model.id)) : [];
	if (classifiersEnabled) {
		const legacy = decisionIds ?? gatewayIds;
		if (legacy) intersected.push(...typesafeClassifierModels(root).filter(model => gatewayHasModel(legacy, model.id)));
		for (const spec of decisionModels) {
			if (!decisionIds || !gatewayHasModel(decisionIds, spec.id)) continue;
			intersected.push({ ...structuredClone(spec), type: "classifier", api: TYPESAFE_CLASSIFIER_API,
				baseUrl: root.replace(/\/+$/, "") + "/v1", input: ["text"] });
		}
	}
	return [...filterModels(intersected, filter), ...(imagesEnabled ? openaiImageModels(root) : [])];
}
