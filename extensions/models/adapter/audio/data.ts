export type Format = "mp3" | "wav";
export type AudioSource = { format: Format; data: string };

export function mimeType(format: Format) {
	return format === "mp3" ? "audio/mpeg" : "audio/wav";
}

/** Buffer.from 会忽略非 Base64 字符并接受 URL 安全变体，回编码确保输入为规范的纯 Base64。 */
export function decodeAudio(source: AudioSource): Buffer<ArrayBuffer> {
	const bytes = Buffer.from(source.data, "base64");
	if (bytes.toString("base64") !== source.data || !matchesAudio(bytes, source.format))
		throw new Error("需要与 format 一致的完整 WAV/MP3 纯 Base64 音频。");
	return bytes;
}

/** 校验容器和帧边界，不解码音频。 */
export function matchesAudio(bytes: Buffer, format: Format): boolean {
	return format === "wav" ? matchesWave(bytes) : format === "mp3" && matchesMp3(bytes);
}

function matchesWave(bytes: Buffer): boolean {
	if (bytes.length < 44 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WAVE" ||
		bytes.readUInt32LE(4) + 8 !== bytes.length) return false;
	let offset = 12, alignment = 0, data = 0;
	while (offset + 8 <= bytes.length) {
		const chunk = bytes.toString("latin1", offset, offset + 4);
		const size = bytes.readUInt32LE(offset + 4);
		offset += 8;
		if (offset + size > bytes.length) return false;
		if (chunk === "fmt ") {
			if (size < 16 || alignment || !bytes.readUInt16LE(offset) || !bytes.readUInt16LE(offset + 2) ||
				!bytes.readUInt32LE(offset + 4)) return false;
			alignment = bytes.readUInt16LE(offset + 12);
		}
		if (chunk === "data") data += size;
		offset += size + (size & 1);
	}
	return offset === bytes.length && alignment > 0 && data > 0 && data % alignment === 0;
}

function matchesMp3(bytes: Buffer): boolean {
	let start = 0, end = bytes.length;
	if (bytes.toString("latin1", 0, 3) === "ID3") {
		if (end < 10 || ![2, 3, 4].includes(bytes[3]) || bytes.subarray(6, 10).some(b => b > 127)) return false;
		start = 10 + bytes.subarray(6, 10).reduce((n, b) => n * 128 + b, 0);
		if (bytes[3] === 4 && (bytes[5] & 16)) start += 10;
	}
	if (end >= 128 && bytes.toString("latin1", end - 128, end - 125) === "TAG") end -= 128;
	if (end >= 32 && bytes.toString("latin1", end - 32, end - 24) === "APETAGEX") {
		const size = bytes.readUInt32LE(end - 20);
		if (size < 32 || size > end) return false;
		end -= size + (bytes.readUInt32LE(end - 12) & 0x80000000 ? 32 : 0);
	}
	let offset = start;
	while (offset + 4 <= end) {
		const header = bytes[offset + 1], rate = bytes[offset + 2];
		const version = (header >> 3) & 3, bitrate = rate >> 4, frequency = (rate >> 2) & 3;
		if (bytes[offset] !== 255 || (header & 0xe6) !== 0xe2 || version === 1 || !bitrate || bitrate === 15 || frequency === 3) return false;
		const kbps = version === 3 ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
			: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
		const hz = [44100, 48000, 32000][frequency] / [4, 0, 2, 1][version];
		offset += Math.floor((version === 3 ? 144 : 72) * kbps[bitrate] * 1000 / hz) + ((rate >> 1) & 1);
	}
	return offset > start && offset === end;
}
