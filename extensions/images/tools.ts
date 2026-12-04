import type { AssistantImages, ImageContent } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { normalizeImageParameters, type ImageOperation, type TsgwImagesContext, type TsgwImagesResult, type ImageUsageReport } from "#tsgw/models/adapter/images/parameters";
import { DEFAULT_IMAGE_MODEL, OPENAI_IMAGE_API } from "#tsgw/models/vendors/openai";
import { editImageSchema, generateImageSchema, imageToolResultSchema, prepareImageToolParameters } from "./tool-schema.ts";
import { ImageToolFileError, resolveImageSources, saveImageOutput, validateImageOutput, type ImageFileResult } from "./tool-files.ts";

const namespace = {
	name: "tsgw_images",
	description: "tsgw 图片生成与编辑；仅通过 codemode 按需发现和调用。",
	instructions: `生成用 tsgw_generate_image，编辑用 tsgw_edit_image；两者都需 prompt，编辑另需 images（每项 path、image_url、file_id 择一），局部修改可加 mask。省略 model 时用 ${DEFAULT_IMAGE_MODEL}；也可显式传网关支持的图片模型 ID。成功以 requestStatus=succeeded、phase=complete 和 files[] 为准；失败、取消或结果未知不自动重试、不换模型。返回文件是本地临时路径，展示时先 tools.read() 再 image(block)，不打印图片 base64；编辑读取的本地原文件会外传。`,
};

export interface ImageToolDetails {
	operation: ImageOperation;
	model: string;
	phase: "validate" | "input" | "request" | "output" | "save" | "complete";
	/** unknown 包含 adapter error/aborted：只确认调用未成功，不能确认上游未处理/计费。 */
	requestStatus: "not-started" | "unknown" | "failed" | "succeeded";
	files: ImageFileResult[];
	usage_note?: string;
	usage_reports?: ImageUsageReport[];
	error?: { code: string; message: string };
}

/** 图片工具复用宿主固定图片登记、认证与图片适配器；不解析凭据、不自行发 HTTP。 */
export function registerImageTools(pi: ExtensionAPI): void {
	for (const operation of ["generate", "edit"] as const) {
		pi.registerTool({
			name: operation === "generate" ? "tsgw_generate_image" : "tsgw_edit_image",
			label: operation === "generate" ? "TSGW 生成图片" : "TSGW 编辑图片",
			description: (operation === "generate" ? "根据 prompt 生成图片，只需填写 prompt。" : "根据 prompt 和 images 编辑图片，可选 mask；蒙版对应第一张参考图。") +
				(operation === "edit" ? "仅使用获授权的图片；本地原文件会外传。" : "") +
				"返回图片与临时文件路径。失败、取消或超时后不自动重试或换模型。",
			parameters: operation === "generate" ? generateImageSchema : editImageSchema,
			outputSchema: imageToolResultSchema,
			exposure: "deferred",
			namespace,
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
			async execute(_id, params, signal, _onUpdate, ctx) {
				const details: ImageToolDetails = { operation, model: DEFAULT_IMAGE_MODEL, phase: "validate", requestStatus: "not-started", files: [] };
				let usage: AssistantImages["usage"];
				let images: ImageContent[] = [];
				const caller = signal && ctx.signal && signal !== ctx.signal ? AbortSignal.any([signal, ctx.signal]) : signal ?? ctx.signal ?? new AbortController().signal;
				try {
					const prepared = prepareImageToolParameters(operation, params);
					details.model = prepared.model;
					caller.throwIfAborted();
					const registry = ctx.modelRegistry;
					if (typeof registry.getModelOfType !== "function" || typeof registry.generateImages !== "function")
						throw new ImageToolFileError("unsupported-host", "图片工具需要宿主提供 modelRegistry.getModelOfType 和 generateImages。");
					const registered = registry.getModelOfType("image", "tsgw", prepared.model);
					const base = registered ?? (prepared.model === DEFAULT_IMAGE_MODEL ? undefined :
						registry.getModelOfType("image", "tsgw", DEFAULT_IMAGE_MODEL));
					if (!base || base.provider !== "tsgw" || base.api !== OPENAI_IMAGE_API ||
						base.id !== (registered ? prepared.model : DEFAULT_IMAGE_MODEL))
						throw new ImageToolFileError("model-unavailable", "宿主中缺少可用的 TSGW 图片模型登记；请检查插件加载与模型配置。");
					// 未登记的 ID 只用于本次请求，沿用已登记默认模型的网关及协议。
					const model = registered ?? { ...base, id: prepared.model, name: prepared.model };
					details.phase = "input";
					const references = operation === "edit" ? await resolveImageSources(prepared.images, prepared.mask, ctx.cwd, caller) : {};
					const context: TsgwImagesContext = { input: [{ type: "text", text: prepared.prompt }],
						tsgw: normalizeImageParameters({ ...prepared.parameters, operation, ...references }) };
					caller.throwIfAborted();
					details.phase = "request";
					details.requestStatus = "unknown";
					// 参数走显式 context.tsgw；timeout 是 options，不冒称 Pi 原生图片参数。
					const response: TsgwImagesResult = await registry.generateImages(model, context, { timeoutMs: prepared.timeoutMs, signal: caller });
					usage = response.usage;
					if (response.tsgwUsage?.status === "unaggregated") {
						usage = undefined;
						details.usage_note = "多图流式用量未汇总，未计入会话总量。";
						details.usage_reports = response.tsgwUsage.reports.map(report => ({ ...report }));
					}
					if (response.stopReason !== "stop") {
						details.requestStatus = "unknown";
						throw new ImageToolFileError(response.stopReason === "aborted" ? "aborted" : "request-failed",
							response.stopReason === "aborted" ? "图片调用已取消或超时，结果未知；请勿自动重试。" : "图片调用未成功，结果未知；请勿自动重试，请检查宿主模型认证与网关。");
					}
					details.requestStatus = "succeeded";
					details.phase = "output";
					images = validateImageOutput(response.output, context.tsgw!.n!, context.tsgw!.output_format!);
					details.phase = "save";
					details.files = await saveImageOutput(images);
					details.phase = "complete";
				} catch (error) {
					if (error instanceof ImageToolFileError) {
						details.error = { code: error.code, message: error.message };
						if (error.files.length) details.files = error.files;
					} else {
						// 不转发供应商异常、输入 URL、base64 或文件系统原始异常。
						if (caller.aborted) {
							const message = details.requestStatus === "not-started" ? "图片工具已取消，尚未调用上游。" : "图片调用已取消，结果未知；请勿自动重试。";
							details.error = { code: "aborted", message };
						} else if (details.phase === "validate" || details.phase === "input") {
							details.error = { code: "invalid-parameters", message: "图片工具参数无效；请检查字段白名单、数值范围、图片来源与参数组合。未调用上游。" };
						} else {
							details.error = { code: "request-unknown", message: "图片调用异常，结果未知；未自动重试，请检查宿主与网关。" };
						}
					}
				}
				return {
					content: [{ type: "text" as const, text: JSON.stringify(details) }, ...images],
					details, structuredContent: { ...details, files: details.files.map(file => ({ ...file })),
						...(details.usage_reports ? { usage_reports: details.usage_reports.map(report => ({ ...report })) } : {}) }, ...(usage ? { usage } : {}),
					...(details.error ? { isError: true } : {}),
				};
			},
		});
	}
}
