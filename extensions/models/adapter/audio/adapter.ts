import { isPlainObject } from "../../_tools.ts";
import { decodeAudio, matchesAudio, mimeType, type Format } from "./data.ts";

// 沿用 compute 的 MiMo 音频协议。仅用于按次调用，不加入聊天目录或子代理候选。
const voices = ["mimo_default", "冰糖", "茉莉", "苏打", "白桦", "Mia", "Chloe", "Milo", "Dean"];
const singing = /^\s*(?:\((?:唱歌|sing|singing)\)|（(?:唱歌|sing|singing)）|\[(?:唱歌|sing|singing)\]|［(?:唱歌|sing|singing)］)/i;
const maxAudioBytes = 10 * 1024 * 1024;

type AudioInput = { bytes: Buffer<ArrayBuffer>; format: Format };

export interface Generation {
	type: string;
	text?: string;
	instructions?: string;
	reference?: AudioInput;
	optimize_text_preview?: boolean;
	format?: Format;
	model?: string;
}

export interface Transcription {
	audio: AudioInput;
	language?: "auto" | "zh" | "en";
	model?: string;
}

export class AudioError extends Error {}

// 喜鹊的 speech 目录不会把裸 TTS 型号加入聊天路由。指定渠道后仍须按 MiMo 的聊天协议提交。
const mimoModels = {
	preset: "xiaomi/mimo-v2.5-tts",
	design: "xiaomi/mimo-v2.5-tts-voicedesign",
	clone: "xiaomi/mimo-v2.5-tts-voiceclone",
};

function generationModel(type: string, requested?: string) {
	const expected = mimoModels[type === "design" || type === "clone" ? type : "preset"];
	if (requested === undefined) return expected;
	const known = Object.values(mimoModels).find(id => id === requested || id === `xiaomi/${requested}`);
	if (known === expected) return expected;
	if (known || expected !== mimoModels.preset) throw new AudioError("MiMo 音色型号与 type 不匹配，请省略 model 或提供对应型号。");
	return requested;
}

export function prepareGeneration(input: Generation) {
	const { type, text, instructions, reference, optimize_text_preview: optimize, format = "mp3" } = input;
	const design = type === "design", clone = type === "clone";
	if (!design && optimize !== undefined) throw new AudioError("仅 design 可设置 optimize_text_preview。");
	if (design && !instructions?.trim()) throw new AudioError("design 需要 instructions 描述音色。");
	if (clone !== (reference !== undefined)) throw new AudioError("仅 clone 必须提供有权使用的 reference 录音。");
	if (text === undefined ? !optimize : !text.trim()) throw new AudioError("请提供播报正文，仅 design 开启正文优化时可以省略。");
	if ((design || clone) && text && singing.test(text)) throw new AudioError("唱歌标签仅支持预置音色。");
	const model = generationModel(type, input.model);
	if (!Object.values(mimoModels).includes(model)) {
		return {
			path: "/audio/speech", model,
			body: JSON.stringify({ model, input: text, voice: type, instructions, response_format: format }),
			decode: async (response: Response) => {
				const bytes = await readBytes(response, maxAudioBytes);
				if (!matchesAudio(bytes, format)) throw new AudioError("语音响应不是所选格式的完整音频。");
				return audioResult(bytes, format);
			},
		};
	}
	const audio: Record<string, unknown> = { format };
	if (design) {
		audio.optimize_text_preview = optimize ?? false;
	} else if (reference) {
		audio.voice = `data:${mimeType(reference.format)};base64,${reference.bytes.toString("base64")}`;
	} else {
		if (!voices.includes(type)) throw new AudioError("请使用 MiMo 预置音色，或指定支持 /audio/speech 的 model 和音色。");
		audio.voice = type;
	}
	const messages = [];
	if (instructions !== undefined) messages.push({ role: "user", content: instructions });
	if (text !== undefined) messages.push({ role: "assistant", content: text });
	return {
		path: "/chat/completions", model,
		body: JSON.stringify({ model, stream: false, messages, audio }),
		decode: async (response: Response) => {
			const result = JSON.parse((await readBytes(response, 16 * 1024 * 1024)).toString());
			const choice = result?.choices?.[0], message = choice?.message;
			const data = message?.audio?.data;
			if (choice?.finish_reason !== "stop" || typeof data !== "string") throw new AudioError("MiMo 未返回完整音频。");
			const bytes = decodeAudio({ data, format });
			if (bytes.length > maxAudioBytes) throw new AudioError("生成音频超过 10 MiB。");
			const preview = message.final_text_preview;
			if (optimize && (typeof preview !== "string" || !preview.trim() || preview.length > 16_000))
				throw new AudioError("音色设计未返回有效的最终正文。");
			return audioResult(bytes, format, optimize ? preview : undefined);
		},
	};
}

function audioResult(bytes: Buffer, format: Format, preview?: string) {
	return {
		bytes, format,
		...(preview !== undefined ? { final_text_preview: preview } : {}),
	};
}

export function prepareTranscription({ audio, language = "auto", model = "mimo-v2.5-asr" }: Transcription) {
	const { bytes } = audio;
	const body = new FormData();
	body.set("model", model);
	body.set("file", new Blob([bytes], { type: mimeType(audio.format) }), `audio.${audio.format}`);
	body.set("response_format", "json");
	if (language !== "auto") body.set("language", language);
	return {
		path: "/audio/transcriptions", model, body,
		decode: async (response: Response) => {
			const result: unknown = JSON.parse((await readBytes(response, 2 * 1024 * 1024)).toString());
			if (!isPlainObject(result) || typeof result.text !== "string" || !result.text.trim())
				throw new AudioError("网关未返回有效的转写文本。");
			return { text: result.text };
		},
	};
}

async function readBytes(response: Response, limit: number) {
	if (!response.body) throw new AudioError("网关未返回音频或转写结果。");
	const chunks: Uint8Array[] = [];
	let length = 0;
	for await (const chunk of response.body) {
		length += chunk.length;
		if (length > limit) throw new AudioError("音频接口响应超过大小限制。");
		chunks.push(chunk);
	}
	return Buffer.concat(chunks, length);
}
