import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { ImageToolFileError } from "#tsgw/images/tool-files";
import { mediaAuth } from "#tsgw/models/adapter/media-auth";
import { readVideoTask, retryAfter, VideoError, videoIdPattern, type VideoInput } from "#tsgw/models/adapter/video/adapter";
import { saveVideo, videoBody } from "./files.ts";

const namespace = {
	name: "tsgw_video", description: "提交视频生成，按任务 ID 查询或下载。",
	instructions: "仅提交获授权的正文和图片，生成可能计费。保留任务 ID，按 retryAfterSeconds 等待后再查。超时或取消不会撤销远端任务，禁止自动重交或换模型。下载仅保存到 Pi 主机。",
};
const shared = { namespace, exposure: "deferred" as const };
const annotations = { destructiveHint: false, openWorldHint: true, idempotentHint: false, readOnlyHint: false };
const path = Type.String({ pattern: "\\S", description: "Pi 主机上的 PNG、JPEG 或 WebP 文件路径。" });
const generation = Type.Object({
	model: Type.String({ description: "完整路由。minimax-code/ 或 xcm/minimax-code/ 后接 MiniMax-H3、MiniMax-H3-Max、MiniMax-Hailuo-2.3，或 workbuddy/kling-video-v3、workbuddy/minimax-video-h3。" }),
	prompt: Type.String({ pattern: "\\S", description: "画面与动作描述。" }),
	seconds: Type.Optional(Type.Integer({ minimum: 1, description: "整数秒，省略采用渠道默认时长。" })),
	resolution: Type.Optional(Type.String({ pattern: "^(480P|720P|768P|1080P|2K|4K)$" })),
	aspect_ratio: Type.Optional(Type.String({ pattern: "^[1-9][0-9]*:[1-9][0-9]*$", description: "宽高比，如 16:9。有首尾帧时省略。" })),
	input_reference: Type.Optional(Type.String({ ...path, description: "首帧图片本地路径。" })),
	last_frame: Type.Optional(Type.String({ ...path, description: "尾帧图片本地路径。" })),
	reference_images: Type.Optional(Type.Array(path, { minItems: 1, maxItems: 9, description: "MiniMax Code 主体参考图，不能和首尾帧混用。" })),
}, { additionalProperties: false });
const byId = Type.Object({ id: Type.String({ pattern: videoIdPattern, description: "创建任务返回的完整视频 ID。" }) }, { additionalProperties: false });
const failure = Type.Object({
	error: Type.String(), requestStarted: Type.Boolean(), httpStatus: Type.Optional(Type.Number()),
	retryAfterSeconds: Type.Optional(Type.Number()),
});
const task = Type.Union([Type.Object({
	id: Type.String(), status: Type.String(), progress: Type.Optional(Type.Number()),
	model: Type.Optional(Type.String()), error: Type.Optional(Type.String()),
}), failure]);

export function registerVideoTools(pi: ExtensionAPI, root: string) {
	pi.registerTool({
		...shared, name: "tsgw_generate_video", label: "TSGW 提交视频生成", annotations,
		description: "提交一次异步文生或图生视频任务，返回 ID 和状态，不等待成片。必须指定完整渠道和模型。",
		parameters: generation, outputSchema: task,
		execute: (_id, params, signal, _update, ctx) => execute(root, ctx, signal, { action: "create", ...params }),
	});
	pi.registerTool({
		...shared, name: "tsgw_video_status", label: "TSGW 查询视频状态",
		annotations: { ...annotations, readOnlyHint: true, idempotentHint: true },
		description: "查询一次任务状态，返回 queued、in_progress、completed 或 failed。限流时按 retryAfterSeconds 等待。",
		parameters: byId, outputSchema: task,
		execute: (_id, params, signal, _update, ctx) => execute(root, ctx, signal, { action: "status", id: params.id }),
	});
	pi.registerTool({
		...shared, name: "tsgw_download_video", label: "TSGW 下载视频", annotations,
		description: "下载已完成的视频到独立临时目录，返回本地路径、媒体类型和字节数。不会上传。",
		parameters: byId, outputSchema: Type.Union([Type.Object({ path: Type.String(), mimeType: Type.String(), bytes: Type.Number() }), failure]),
		execute: (_id, params, signal, _update, ctx) => execute(root, ctx, signal, { action: "download", id: params.id }),
	});
}

type Operation = ({ action: "create" } & VideoInput) | { action: "status" | "download"; id: string };
async function execute(root: string, ctx: ExtensionContext, caller: AbortSignal | undefined, operation: Operation) {
	const timeout = AbortSignal.timeout(300_000);
	const signal = AbortSignal.any([timeout, ...[caller, ctx.signal].filter((s): s is AbortSignal => !!s)]);
	let requestStarted = false;
	let response: Response | undefined;
	try {
		const auth = await mediaAuth(ctx.modelRegistry, root, signal);
		if (!auth) throw new VideoError("请先通过宿主配置 TSGW 认证。");
		const { base, headers } = auth;
		const create = operation.action === "create";
		const suffix = create ? "" : `/${encodeURIComponent(operation.id)}${operation.action === "download" ? "/content" : ""}`;
		const body = create ? await videoBody(operation, ctx.cwd, signal) : undefined;
		if (create) headers.set("Content-Type", "application/json");
		signal.throwIfAborted();
		requestStarted = true;
		response = await fetch(`${base}/v1/videos${suffix}`, { method: create ? "POST" : "GET", headers, body, signal, redirect: "error" });
		if (!response.ok) {
			await response.body?.cancel();
			throw new VideoError(response.status === 409 && operation.action === "download"
				? "视频尚不可下载，请查询任务状态。" : `视频接口返回 HTTP ${response.status}。`);
		}
		const details = operation.action === "download" ? await saveVideo(response, signal)
			: await readVideoTask(response, create ? undefined : operation.id);
		return { content: [{ type: "text" as const, text: JSON.stringify(details) }], details, structuredContent: details };
	} catch (cause) {
		let error = cause instanceof VideoError || cause instanceof ImageToolFileError ? cause.message : "视频请求、响应处理或文件保存失败。";
		if (signal.aborted) error = timeout.aborted ? "视频调用超时。" : "视频调用已取消。";
		if (operation.action === "create" && requestStarted) error += "任务可能已提交并计费，请勿自动重交。";
		const wait = response && retryAfter(response);
		const details = { error, requestStarted, ...(response && !response.ok ? { httpStatus: response.status } : {}),
			...(wait !== undefined ? { retryAfterSeconds: wait } : {}) };
		return { isError: true, content: [{ type: "text" as const, text: error }], details, structuredContent: details };
	}
}
