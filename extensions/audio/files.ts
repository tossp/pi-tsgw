import { constants } from "node:fs";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AudioError } from "#tsgw/models/adapter/audio/adapter";
import { decodeAudio, matchesAudio, mimeType, type AudioSource, type Format } from "#tsgw/models/adapter/audio/data";

export async function loadAudio(source: AudioSource | { path: string }, cwd: string, signal: AbortSignal) {
	signal.throwIfAborted();
	if ("data" in source) return { bytes: decodeAudio(source), format: source.format };
	try {
		const file = await open(resolve(cwd, source.path), constants.O_RDONLY | constants.O_NONBLOCK);
		try {
			const stat = await file.stat();
			if (!stat.isFile()) throw new AudioError("录音路径必须指向普通文件。");
			// 转写需将完整录音放入 Blob，克隆还需生成 Base64 和 JSON。
			if (stat.size > 100_000_000) throw new AudioError("本地录音不能超过 100 MB。");
			const bytes = await file.readFile({ signal });
			const format = bytes.toString("latin1", 0, 4) === "RIFF" ? "wav" : "mp3";
			if (bytes.length !== stat.size || !matchesAudio(bytes, format)) throw new AudioError("请提供完整的 WAV 或 MP3 录音。");
			return { bytes, format } as const;
		} finally { await file.close(); }
	} catch (cause) {
		if (cause instanceof AudioError) throw cause;
		throw new AudioError("无法读取 Pi 主机上的录音，请检查文件路径和权限。");
	}
}

export async function saveAudio(bytes: Buffer, format: Format, signal: AbortSignal) {
	let directory: string | undefined;
	try {
		signal.throwIfAborted();
		directory = await mkdtemp(join(tmpdir(), "pi-tsgw-audio-"));
		const path = join(directory, `audio.${format}`);
		await writeFile(path, bytes, { flag: "wx", mode: 0o600, signal });
		signal.throwIfAborted();
		return { path, mimeType: mimeType(format) };
	} catch {
		if (directory) await rm(directory, { recursive: true, force: true });
		throw new AudioError("语音已生成，但未能保存到本地临时目录，请检查权限和剩余空间。");
	}
}
