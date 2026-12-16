import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { resolveImageSources } from "#tsgw/images/tool-files";
import { prepareVideo, VideoError, type VideoInput } from "#tsgw/models/adapter/video/adapter";

export async function videoBody(input: VideoInput, cwd: string, signal: AbortSignal) {
	const { paths, body } = prepareVideo(input);
	if (!paths.length) return JSON.stringify(body);
	const { images } = await resolveImageSources(paths.map(path => ({ path })), undefined, cwd, signal);
	const urls = images.map(image => image.image_url);
	if (input.reference_images) return JSON.stringify({ ...body, reference_images: urls });
	return JSON.stringify({ ...body,
		input_reference: input.input_reference ? urls[0] : undefined,
		last_frame: input.last_frame ? urls.at(-1) : undefined,
	});
}

// 与喜鹊 gateway/video.go 的 maxVideoBytes 一致。只探测容器头，不解码视频。
const maxBytes = 512 * 1024 * 1024;
export async function saveVideo(response: Response, signal: AbortSignal) {
	const mimeType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
	const length = response.headers.get("content-encoding") ? null : response.headers.get("content-length");
	if (!response.body || response.status !== 200 || (mimeType !== "video/mp4" && mimeType !== "video/quicktime") || Number(length) > maxBytes) {
		await response.body?.cancel();
		throw new VideoError("需要 512 MiB 以内的完整 MP4 或 MOV 响应。");
	}
	const directory = await mkdtemp(join(tmpdir(), "pi-tsgw-video-"));
	const path = join(directory, mimeType === "video/mp4" ? "video.mp4" : "video.mov");
	let bytes = 0;
	const header = Buffer.alloc(12);
	try {
		await pipeline(response.body, async function* (source) {
			for await (const chunk of source) {
				if (bytes < header.length) header.set(chunk.subarray(0, header.length - bytes), bytes);
				bytes += chunk.length;
				if (bytes > maxBytes) throw new VideoError("视频超过 512 MiB。");
				yield chunk;
			}
		}, createWriteStream(path, { flags: "wx", mode: 0o600 }), { signal });
		signal.throwIfAborted();
		if (bytes < 12 || header.toString("ascii", 4, 8) !== "ftyp" || (length !== null && bytes !== Number(length)))
			throw new VideoError("视频容器头或下载长度不符，未保存文件。");
		return { path, mimeType, bytes };
	} catch (error) {
		await rm(directory, { recursive: true, force: true });
		throw error;
	}
}
