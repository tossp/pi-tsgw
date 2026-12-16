import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TEST_KEY, TEST_ROOT } from "#tsgw/host-test-support.test";
import { withMediaHost } from "#tsgw/media-host.test";
import { PNG } from "#tsgw/models/adapter/images/image-fixtures.test";
import { registerVideoTools } from "./tools.ts";

const id = "video_workbuddy.fake.1234.0";
const model = "workbuddy/kling-video-v3";
const prompt = "雨后的花园";
const url = `${TEST_ROOT}/v1/videos`;
const image = `data:image/png;base64,${PNG}`;
const bytes = Buffer.from("000000146674797069736F6D0000020069736F6D000000086D646174", "hex");

test("Pi SDK 视频任务只提交一次，可独立查询并下载", { timeout: 30_000 }, async t => {
	await withMediaHost(registerVideoTools, async (host, cwd) => {
		process.env.TMPDIR = cwd;
		await writeFile(join(cwd, "a.png"), Buffer.from(PNG, "base64"));
		const requests: Request[] = [];
		let reply = () => Response.json({ id, model, status: "queued", progress: 0, prompt, secret: TEST_KEY });
		globalThis.fetch = async (input, init) => {
			const request = new Request(input, init);
			requests.push(request);
			assert.equal(request.headers.get("authorization"), `Bearer ${TEST_KEY}`);
			assert.equal(request.redirect, "error");
			return reply();
		};
		const call = (tool: string, params: Record<string, unknown>, signal?: AbortSignal) =>
			host.extensionRunner.createToolContext("video", signal).executeTool(tool, params, { signal });
		const status = () => call("tsgw_video_status", { id });
		const download = () => call("tsgw_download_video", { id });
		await t.test("codemode 可提交明确路由和本地帧，任务结果只保留必要字段", async () => {
			const tool = host.agent.state.tools.find(tool => tool.name === "codemode")!;
			const result = await tool.execute("video", { code: `
				const job = await tools.tsgw_generate_video({model:"workbuddy/kling-video-v3",prompt:"雨后的花园",
					seconds:5,resolution:"720P",input_reference:"a.png",last_frame:"a.png"});
				text(job);
			` });
			assert.ok(!result.isError, JSON.stringify(result.content));
			assert.match(JSON.stringify(result.content), /video_workbuddy/);
			assert.ok(!JSON.stringify(result.content).includes(TEST_KEY));
			assert.equal(requests.length, 1);
			assert.equal(requests[0].url, url);
			assert.equal(requests[0].method, "POST");
			assert.deepEqual(await requests[0].json(), { model, prompt, seconds: 5, resolution: "720P", input_reference: image, last_frame: image });
		});
		await t.test("MiniMax Code 保留嵌套渠道并按 size 和 ratio 传参", async () => {
			const route = "xcm/minimax-code/MiniMax-H3";
			const result = await call("tsgw_generate_video", { model: route, prompt, reference_images: ["a.png"],
				seconds: 6, resolution: "2K", aspect_ratio: "16:9" });
			assert.ok(!result.isError);
			assert.deepEqual(await requests.at(-1)!.json(), { model: route, prompt, reference_images: [image], seconds: 6, size: "2K", ratio: "16:9" });
		});
		await t.test("错误组合、缺失文件、任务路径和会被上游改写的规格在提交前拒绝", async () => {
			const before = requests.length;
			for (const params of [{}, { model, reference_images: ["a.png"] }, { model, last_frame: "a.png" },
				{ model, input_reference: "missing.png" }, { model: "minimax-code/MiniMax-H3-Max", resolution: "2K" },
				{ model: "minimax-code/MiniMax-Hailuo-2.3", seconds: 9 }, { model: "minimax-code/MiniMax-H3", seconds: 2 }]) {
				assert.equal((await call("tsgw_generate_video", { prompt, ...params })).isError, true);
			}
			assert.equal((await call("tsgw_video_status", { id: "../models" })).isError, true);
			assert.equal(requests.length, before);
		});
		await t.test("限流返回等待秒数，状态查询不会重发创建，响应 ID 必须匹配", async () => {
			const before = requests.length;
			reply = () => new Response(TEST_KEY, { status: 429, headers: { "Retry-After": "12" } });
			const limited = await status();
			assert.partialDeepStrictEqual(limited.result.structuredContent, { httpStatus: 429, retryAfterSeconds: 12 });
			assert.ok(!JSON.stringify(limited.result).includes(TEST_KEY));
			reply = () => Response.json({ id: "video_other", status: "completed" });
			assert.equal((await status()).isError, true);
			for (const state of ["in_progress", "completed", "failed"]) {
				reply = () => Response.json({ id, status: state, error: TEST_KEY });
				const outcome = await status();
				assert.partialDeepStrictEqual(outcome.result.structuredContent, { id, status: state });
				assert.ok(!JSON.stringify(outcome.result).includes(TEST_KEY));
			}
			assert.equal(requests.length, before + 5);
			assert.ok(requests.slice(before).every(request => request.method === "GET" && request.url === `${url}/${id}`));
		});
		await t.test("下载流保留原字节，文件权限为 0600。响应不完整、未就绪或格式错误时清理残片", async () => {
			reply = () => new Response(new ReadableStream({ start(controller) {
				controller.enqueue(bytes.subarray(0, 5)); controller.enqueue(bytes.subarray(5)); controller.close();
			} }), { headers: { "Content-Type": "video/mp4" } });
			const saved = await download();
			assert.ok(!saved.isError, JSON.stringify(saved.result.content));
			assert.equal(requests.at(-1)!.url, `${url}/${id}/content`);
			const { path } = saved.result.structuredContent as { path: string };
			assert.deepEqual(await readFile(path), bytes);
			assert.equal((await stat(path)).mode & 0o777, 0o600);
			const files = await readdir(cwd);
			for (const response of [new Response(TEST_KEY, { status: 409 }),
				new Response(TEST_KEY, { headers: { "Content-Type": "video/mp4" } }),
				new Response(bytes, { headers: { "Content-Type": "video/mp4", "Content-Length": "100" } })]) {
				reply = () => response;
				assert.equal((await download()).isError, true);
				assert.deepEqual(await readdir(cwd), files);
			}
		});
		await t.test("取消和上游失败不重交，隐藏原始响应", async () => {
			const before = requests.length;
			const controller = new AbortController();
			reply = () => { controller.abort(); requests.at(-1)!.signal.throwIfAborted(); return Response.json({}); };
			assert.equal((await call("tsgw_generate_video", { model, prompt }, controller.signal)).isError, true);
			assert.equal(requests.at(-1)!.signal.aborted, true);
			reply = () => new Response(TEST_KEY, { status: 503 });
			const failed = await call("tsgw_generate_video", { model, prompt });
			assert.partialDeepStrictEqual(failed.result.structuredContent, { requestStarted: true, httpStatus: 503 });
			assert.ok(!JSON.stringify(failed.result).includes(TEST_KEY));
			assert.equal(requests.length, before + 2);
		});
	});
});
