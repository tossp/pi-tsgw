import { isPlainObject } from "../../_tools.ts";

export class VideoError extends Error {}

export interface VideoInput {
	model: string;
	prompt: string;
	seconds?: number;
	resolution?: string;
	aspect_ratio?: string;
	input_reference?: string;
	last_frame?: string;
	reference_images?: string[];
}

// magpie-community/plugins 2981246 packages/minimax/native.mjs 的 durationOf、resolutionOf
// 会静默调整入参。提前拒绝无法按原值提交的组合，不把这些限值用于 WorkBuddy 动态规格。
const limits = new Map([
	["MiniMax-H3", { min: 4, resolutions: ["768P", "2K"] }],
	["MiniMax-H3-Max", { min: 5, resolutions: ["480P", "768P"] }],
	["MiniMax-Hailuo-2.3", { min: 6, resolutions: ["768P", "1080P"] }],
]);

export function prepareVideo(input: VideoInput) {
	const { model, prompt, seconds, resolution, aspect_ratio, input_reference, last_frame, reference_images } = input;
	const frames = [input_reference, last_frame].filter((v): v is string => v !== undefined);
	if (frames.length && reference_images) throw new VideoError("首尾帧与主体参考图请分开使用。");
	if (frames.length && aspect_ratio) throw new VideoError("使用首尾帧时由图片决定宽高比，请省略 aspect_ratio。");
	const body = { model, prompt, seconds };
	const paths = reference_images ?? frames;
	if (model === "workbuddy/kling-video-v3" || model === "workbuddy/minimax-video-h3") {
		if (reference_images) throw new VideoError("WorkBuddy 仅支持首尾帧，不接受主体参考图。");
		if (model === "workbuddy/kling-video-v3" && last_frame && !input_reference)
			throw new VideoError("Kling 使用尾帧时需要同时提供首帧。");
		return { paths, body: { ...body, resolution, aspect_ratio } };
	}
	const id = /^(?:xcm\/)?minimax-code\/([^/]+)$/.exec(model)?.[1];
	const spec = id && limits.get(id);
	if (!spec) throw new VideoError("请指定支持的视频渠道和完整模型 ID。");
	if (resolution && !spec.resolutions.includes(resolution))
		throw new VideoError(`该模型支持的分辨率为 ${spec.resolutions.join("、")}。`);
	if (seconds !== undefined) {
		if (id === "MiniMax-Hailuo-2.3") {
			if (![6, 10].includes(seconds)) throw new VideoError("Hailuo 2.3 仅支持 6 或 10 秒。");
		} else if (seconds < spec.min || seconds > 15) throw new VideoError(`请指定 ${spec.min} 至 15 秒。`);
	}
	return { paths, body: { ...body, size: resolution, ratio: aspect_ratio } };
}

// 视频 ID 是网关签发的单个路径段，保持原值，不拆解或重建渠道与任务信息。
export const videoIdPattern = "^video_[A-Za-z0-9_.-]+$";
const videoId = new RegExp(videoIdPattern);
const statuses = ["queued", "in_progress", "completed", "failed"];

export async function readVideoTask(response: Response, requestedId?: string) {
	const task: unknown = await response.json();
	if (!isPlainObject(task) || typeof task.id !== "string" || !videoId.test(task.id) ||
		(requestedId !== undefined && requestedId !== task.id) || typeof task.status !== "string" || !statuses.includes(task.status))
		throw new VideoError("网关未返回有效的视频任务 ID 和状态。");
	const { id, status, progress, model } = task;
	return {
		id, status,
		...(typeof progress === "number" ? { progress } : {}),
		...(typeof model === "string" ? { model } : {}),
		...(status === "failed" ? { error: "视频任务失败，请检查网关任务记录。" } : {}),
	};
}

export function retryAfter(response: Response) {
	const value = response.headers.get("retry-after");
	if (!value) return undefined;
	const seconds = /^\d+$/.test(value) ? Number(value) : Math.ceil((Date.parse(value) - Date.now()) / 1000);
	return Number.isFinite(seconds) ? Math.max(0, seconds) : undefined;
}
