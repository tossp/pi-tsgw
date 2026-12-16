import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, readdir, stat, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TEST_KEY, TEST_ROOT } from "#tsgw/host-test-support.test";
import { withMediaHost } from "#tsgw/media-host.test";
import { registerAudioTools } from "./tools.ts";
import { saveAudio } from "./files.ts";

// 单声道 8 kHz、16 位 PCM，两个静音样本。
const wav = Buffer.from("524946462800000057415645666d74201000000001000100401f0000803e000002001000646174610400000000000000", "hex");
const audio = { data: wav.toString("base64"), format: "wav" };
const mp3 = Buffer.alloc(417);
mp3.set([0xff, 0xfb, 0x90, 0]);

test("Pi SDK 音频工具使用运行时认证，保持原始音频并隔离外部响应", { timeout: 30_000 }, async t => {
	await withMediaHost(registerAudioTools, async (host, cwd) => {
		process.env.TMPDIR = cwd;
		const requests: Request[] = [];
		let reply: () => Response = () => Response.json({ choices: [{ finish_reason: "stop", message: {
			audio: { data: audio.data }, final_text_preview: "生成的正文",
		} }] });
		globalThis.fetch = async (input, init) => {
			const request = new Request(input, init);
			requests.push(request);
			assert.equal(request.headers.get("authorization"), `Bearer ${TEST_KEY}`);
			assert.equal(request.method, "POST");
			assert.equal(request.redirect, "error");
			return reply();
		};
		const call = (params: Record<string, unknown>, tool = "tsgw_generate_audio", signal?: AbortSignal) =>
			host.extensionRunner.createToolContext("audio", signal).executeTool(tool, params, { signal });
		await t.test("预置唱歌保留标签和导演指导，消息摘要不含编码", async () => {
			const { result, isError } = await call({ type: "冰糖", text: "(唱歌)晚风", instructions: "轻柔", format: "wav", output: "inline" });
			assert.ok(!isError, JSON.stringify(result.content));
			assert.equal(requests[0].url, `${TEST_ROOT}/v1/chat/completions`);
			assert.deepEqual(await requests[0].json(), { model: "xiaomi/mimo-v2.5-tts", stream: false, audio: { format: "wav", voice: "冰糖" },
				messages: [{ role: "user", content: "轻柔" }, { role: "assistant", content: "(唱歌)晚风" }] });
			assert.deepEqual(result.structuredContent, { model: "xiaomi/mimo-v2.5-tts", bytes: wav.length,
				content: [{ type: "audio", mimeType: "audio/wav", data: audio.data }] });
			assert.ok(!JSON.stringify([result.content, result.details]).includes(audio.data));
			assert.deepEqual(await readdir(cwd), []);
		});
		await t.test("设计经显式授权生成正文，克隆仅传入参考音频", async () => {
			const { result } = await call({ type: "design", instructions: "沉稳", optimize_text_preview: true, format: "wav" });
			assert.partialDeepStrictEqual(result.structuredContent, { final_text_preview: "生成的正文", mimeType: "audio/wav", bytes: wav.length });
			const { path } = result.structuredContent as { path: string };
			assert.match(path, /\.wav$/);
			assert.deepEqual(await readFile(path), wav);
			assert.equal((await stat(path)).mode & 0o777, 0o600);
			assert.ok(!JSON.stringify(result).includes(audio.data));
			assert.deepEqual(await requests.at(-1)!.json(), { model: "xiaomi/mimo-v2.5-tts-voicedesign", stream: false,
				messages: [{ role: "user", content: "沉稳" }], audio: { format: "wav", optimize_text_preview: true } });
			const cloned = await call({ type: "clone", reference: audio, text: "你好", format: "wav" });
			assert.ok(!cloned.isError);
			assert.deepEqual(await requests.at(-1)!.json(), { model: "xiaomi/mimo-v2.5-tts-voiceclone", stream: false,
				messages: [{ role: "assistant", content: "你好" }], audio: { format: "wav", voice: `data:audio/wav;base64,${audio.data}` } });
		});
		await t.test("相对路径按内容识别格式，克隆只发送原始录音且不会覆盖同名文件", async () => {
			const name = "参考 录音.mp3";
			await writeFile(join(cwd, name), wav);
			const params = { type: "clone", model: "xiaomi/mimo-v2.5-tts-voiceclone", text: "你好", reference: { path: name }, format: "wav" };
			const first = await call(params);
			assert.ok(!first.isError, JSON.stringify(first.result.content));
			const body = await requests.at(-1)!.json();
			assert.equal(body.audio.voice, `data:audio/wav;base64,${audio.data}`);
			assert.ok(!JSON.stringify(body).includes(name));
			const second = await call(params);
			const saved = first.result.structuredContent as { path: string };
			assert.notEqual(saved.path, (second.result.structuredContent as { path: string }).path);
			assert.deepEqual(await readFile(saved.path), wav);
			assert.deepEqual(await readFile(join(cwd, name)), wav);
		});
		await t.test("目录、缺失、混合来源、损坏及过大文件在请求前失败", async () => {
			const before = requests.length;
			await writeFile(join(cwd, "broken.wav"), wav.subarray(0, 40));
			await writeFile(join(cwd, "large.mp3"), "");
			await truncate(join(cwd, "large.mp3"), 100_000_001);
			for (const source of [{ path: "." }, { path: "missing.mp3" }, { path: "broken.wav" },
				{ path: "large.mp3" }, { path: "参考 录音.mp3", ...audio }]) {
				const outcome = await call({ audio: source }, "tsgw_transcribe_audio");
				assert.equal(outcome.isError, true);
			}
			assert.equal(requests.length, before);
		});
		await t.test("音色组合、录音或编码不合法时不发请求", async () => {
			const before = requests.length;
			for (const params of [{ type: "design", text: "a" }, { type: "design", instructions: "a" },
				{ type: "clone", text: "a", reference: audio, model: "xiaomi/mimo-v2.5-tts" },
				{ type: "clone", text: "a" }, { type: "clone", text: "[sing]a", reference: audio },
				{ type: "冰糖", text: "a", reference: audio }, { type: "冰糖", text: "a", optimize_text_preview: false },
				{ type: "clone", text: "a", reference: { ...audio, format: "mp3" } },
				{ type: "clone", text: "a", reference: { ...audio, data: `data:audio/wav;base64,${audio.data}` } }]) {
				const outcome = await call(params);
				assert.equal(outcome.isError, true);
				assert.partialDeepStrictEqual(outcome.result.structuredContent, { requestStarted: false });
			}
			assert.equal(requests.length, before);
		});
		await t.test("标准语音端点直接接收二进制，转写按 multipart 提交原始字节", async () => {
			reply = () => new Response(mp3, { headers: { "Content-Type": "audio/mpeg" } });
			const speech = await call({ model: "test/tts", type: "alloy", text: "你好", output: "inline" });
			assert.deepEqual(speech.result.structuredContent, { model: "test/tts", bytes: mp3.length,
				content: [{ type: "audio", mimeType: "audio/mpeg", data: mp3.toString("base64") }] });
			assert.equal(requests.at(-1)!.url, `${TEST_ROOT}/v1/audio/speech`);
			assert.deepEqual(await requests.at(-1)!.json(), { model: "test/tts", input: "你好", voice: "alloy", response_format: "mp3" });
			reply = () => Response.json({ text: "转写结果" });
			const transcript = await call({ audio, language: "zh" }, "tsgw_transcribe_audio");
			assert.deepEqual(transcript.result.structuredContent, { model: "mimo-v2.5-asr", text: "转写结果" });
			assert.equal(requests.at(-1)!.url, `${TEST_ROOT}/v1/audio/transcriptions`);
			const form = await requests.at(-1)!.formData();
			assert.equal(form.get("language"), "zh");
			assert.equal(form.get("model"), "mimo-v2.5-asr");
			assert.deepEqual(Buffer.from(await (form.get("file") as File).arrayBuffer()), wav);
		});
		await t.test("codemode 能直接将生成的音频交给转写工具，无需模型抄写编码", async () => {
			const codemode = host.agent.state.tools.find(tool => tool.name === "codemode")!;
			const before = requests.length;
			reply = () => requests.length === before + 1 ? new Response(mp3) : Response.json({ text: "音频回传" });
			const result = await codemode.execute("audio-roundtrip", { code: `
				const generated = await tools.tsgw_generate_audio({ model: "test/tts", type: "alloy", text: "你好" });
				if (!generated.path.endsWith(".mp3") || generated.content || generated.mimeType !== "audio/mpeg") throw Error("文件结果异常");
				const transcript = await tools.tsgw_transcribe_audio({ audio: { path: generated.path } });
				text(transcript.text);
			` });
			assert.ok(!result.isError, JSON.stringify(result.content));
			assert.match(JSON.stringify(result.content), /音频回传/);
			assert.equal(requests.length, before + 2);
			const form = await requests.at(-1)!.formData();
			assert.ok(!form.has("language"));
			assert.deepEqual(Buffer.from(await (form.get("file") as File).arrayBuffer()), mp3);
		});
		await t.test("创建临时目录期间取消保存会清理目录，不影响其他文件", async () => {
			const before = await readdir(cwd);
			const controller = new AbortController();
			const pending = saveAudio(mp3, "mp3", controller.signal);
			controller.abort();
			await assert.rejects(pending);
			assert.deepEqual(await readdir(cwd), before);
		});
		await t.test("保存失败保留已生成提示，绝不重复提交或泄漏音频", async () => {
			const before = requests.length;
			process.env.TMPDIR = join(cwd, "missing");
			try {
				reply = () => new Response(mp3);
				const result = await call({ model: "test/tts", type: "alloy", text: "你好" });
				assert.equal(result.isError, true);
				assert.match(JSON.stringify(result.result.content), /已生成/);
				assert.ok(!JSON.stringify(result.result).includes(mp3.toString("base64")));
				assert.equal(requests.length, before + 1);
			} finally { process.env.TMPDIR = cwd; }
		});
		await t.test("取消传递至正在进行的 HTTP 请求，停止等待并且不重发", async () => {
			const controller = new AbortController();
			const before = requests.length;
			const intercepted = globalThis.fetch;
			let cancelled = false;
			try {
				globalThis.fetch = async (input, init) => {
					const request = new Request(input, init);
					requests.push(request);
					controller.abort();
					cancelled = request.signal.aborted;
					request.signal.throwIfAborted();
					return new Response(mp3);
				};
				const result = await call({ type: "冰糖", text: "你好" }, "tsgw_generate_audio", controller.signal);
				assert.equal(result.isError, true);
				assert.equal(cancelled, true);
				assert.equal(requests.length, before + 1);
			} finally { globalThis.fetch = intercepted; }
		});
		await t.test("拒绝损坏的音频、缺预览及上游错误，不重试或暴露响应", async () => {
			const before = requests.length;
			for (const response of [new Response(TEST_KEY, { status: 503 }),
				Response.json({ choices: [{ finish_reason: "stop", message: { audio: { data: audio.data } } }] }),
				Response.json({ choices: [{ finish_reason: "stop", message: { audio: { data: "aW5k" }, final_text_preview: "正文" } }] })]) {
				reply = () => response;
				const outcome = await call({ type: "design", instructions: "测试", optimize_text_preview: true, format: "wav" });
				assert.equal(outcome.isError, true);
				assert.partialDeepStrictEqual(outcome.result.structuredContent, { requestStarted: true });
				assert.ok(!JSON.stringify(outcome.result).includes(TEST_KEY));
			}
			assert.equal(requests.length, before + 3);
		});
	});
});
