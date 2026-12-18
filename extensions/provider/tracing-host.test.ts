import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import type {
	AgentSession,
	ExtensionError,
	SessionManager as SessionManagerType,
} from "@earendil-works/pi-coding-agent";
import {
	HostSandbox,
	TEST_KEY,
	TEST_ROOT,
} from "#tsgw/host-test-support.test";
import { modelsForRoot, PROVIDER_ID } from "#tsgw/models/catalog";
import { registerGatewayTracing } from "./tracing.ts";

const MODEL_ID = "deepseek-flash";
const FIXTURE_MODELS = modelsForRoot(TEST_ROOT, {
	include: [MODEL_ID],
	exclude: ["*"],
});
const OTHER_MODEL = {
	...FIXTURE_MODELS[0]!,
	id: "tracing-other",
	name: "Tracing other",
};

/**
 * 真实 Pi SDK、SessionManager、ModelRuntime 与扩展运行器；只有 HTTP 由 HostSandbox
 * 提供受控 Responses 夹具。追踪实现只注册 registerGatewayTracing，不复制业务逻辑。
 */
test(
	"真实宿主：网关追踪头绑定真实会话",
	{ timeout: 60_000 },
	async () => {
		const sandbox = new HostSandbox();
		const sessions: AgentSession[] = [];
		try {
			const {
				createAgentSession,
				DefaultResourceLoader,
				ModelRuntime,
				SessionManager,
				SettingsManager,
			} = await import("@earendil-works/pi-coding-agent");
			const settings = SettingsManager.inMemory({
				packages: [],
				extensions: [],
				compaction: { enabled: true, keepRecentTokens: 0 },
				// 关闭会话级自动重试，只保留传输级一次重试用于下面的稳定性断言。
				retry: {
					enabled: false, maxRetries: 0,
					provider: { maxRetries: 1, maxRetryDelayMs: 0 },
				},
				cacheWarming: "off",
				transport: "sse",
			});
			const loader = new DefaultResourceLoader({
				cwd: sandbox.cwd, agentDir: sandbox.agentDir,
				settingsManager: settings,
				noSkills: true, noPromptTemplates: true, noThemes: true,
				noContextFiles: true,
				systemPrompt: "隔离网关追踪头回归测试。",
				extensionFactories: [pi => {
					pi.registerProvider(PROVIDER_ID, {
						name: "TSGW tracing fixture",
						baseUrl: `${TEST_ROOT}/v1`,
						api: "openai-responses",
						apiKey: TEST_KEY,
						models: [...FIXTURE_MODELS,
							{ ...FIXTURE_MODELS[0]!, id: "fixture-completions", api: "openai-completions", reasoning: false },
							{ ...FIXTURE_MODELS[0]!, id: "fixture-messages", api: "anthropic-messages", baseUrl: TEST_ROOT, reasoning: false },
						],
					});
					pi.registerProvider("tracing-other", {
						baseUrl: `${TEST_ROOT}/v1`,
						api: "openai-responses",
						apiKey: TEST_KEY,
						models: [OTHER_MODEL],
					});
					registerGatewayTracing(pi, TEST_ROOT);
				}],
			});
			await loader.reload();
			assert.deepEqual(loader.getExtensions().errors, []);
			const runtime = await ModelRuntime.create({
				authPath: join(sandbox.agentDir, "auth.json"),
				modelsPath: join(sandbox.agentDir, "models.json"),
				modelsStorePath: join(sandbox.agentDir, "models-store.json"),
				refreshOnCreate: false, allowModelNetwork: false,
			});
			await runtime.setRuntimeApiKey(PROVIDER_ID, TEST_KEY);
			await runtime.setRuntimeApiKey("tracing-other", TEST_KEY);
			const model = () => {
				const found = runtime.getModel(PROVIDER_ID, MODEL_ID);
				assert.ok(found, "必须登记受控聊天模型");
				return found;
			};
			const open = async (
				sessionManager: SessionManagerType,
			): Promise<{ session: AgentSession; errors: ExtensionError[] }> => {
				const errors: ExtensionError[] = [];
				const { session } = await createAgentSession({
					cwd: sandbox.cwd, agentDir: sandbox.agentDir,
					modelRuntime: runtime, resourceLoader: loader,
					settingsManager: settings, sessionManager,
					tools: [], thinkingLevel: "off",
				});
				sessions.push(session);
				await session.setModel(model());
				await session.bindExtensions({
					mode: "print",
					onError: error => { errors.push(error); },
				});
				return { session, errors };
			};

			// 1. 同一会话多轮请求使用相同的会话 ID。
			const persistedDir = join(sandbox.root, "sessions");
			const { session, errors } = await open(
				SessionManager.create(sandbox.cwd, persistedDir),
			);
			const sessionId = session.sessionManager.getSessionId();
			assert.ok(sessionId, "真实 SessionManager 必须给出会话 ID");
			const preflight: Record<string, string | null> = {};
			await session.extensionRunner.emitBeforeProviderHeaders(preflight);
			assert.deepEqual(preflight, {
				"X-Magpie-Session": sessionId,
			});

			// 同名头大小写不敏感，存在即不覆盖（包括显式 null）。
			const preserved: Record<string, string | null> = {
				"X-MAGPIE-SESSION": null,
			};
			await session.extensionRunner.emitBeforeProviderHeaders(preserved);
			assert.deepEqual(preserved, {
				"X-MAGPIE-SESSION": null,
			});

			// 非 tsgw provider 即使指向同一 origin 也不补头。
			const other = runtime.getModel("tracing-other", OTHER_MODEL.id);
			assert.ok(other, "必须登记非 tsgw 对照模型");
			await session.setModel(other);
			const foreign: Record<string, string | null> = {};
			await session.extensionRunner.emitBeforeProviderHeaders(foreign);
			assert.deepEqual(foreign, {});
			await session.setModel(model());

			await session.prompt("第一轮追踪回归");
			assert.equal(sandbox.requests.length, 1);
			const first = sandbox.requests[0]!;
			assert.equal(first.headers.get("X-Magpie-Session"), sessionId);

			await session.prompt("第二轮追踪回归");
			assert.equal(sandbox.requests.length, 2);
			const second = sandbox.requests[1]!;
			assert.equal(second.headers.get("X-Magpie-Session"), sessionId);
			assert.deepEqual(errors, []);

			// 2. reload 保持真实会话 ID；旧运行器 shutdown 后不再补头。
			const oldRunner = session.extensionRunner;
			await session.reload();
			assert.equal(session.sessionManager.getSessionId(), sessionId);
			const late: Record<string, string | null> = {};
			await oldRunner.emitBeforeProviderHeaders(late);
			assert.deepEqual(late, {}, "失效运行器不得在 shutdown 后补头");
			await session.setModel(model());
			await session.prompt("reload 后追踪回归");
			const afterReload = sandbox.requests.at(-1)!;
			assert.equal(afterReload.headers.get("X-Magpie-Session"), sessionId);
			assert.deepEqual(errors, []);

			// 3. 持久文件重新 open：仍是同一个会话身份。
			const sessionFile = session.sessionFile;
			assert.ok(sessionFile, "持久会话必须写盘");
			const reopenedManager = SessionManager.open(sessionFile);
			assert.equal(reopenedManager.getSessionId(), sessionId);
			session.dispose();
			const { session: resumed, errors: resumedErrors } =
				await open(reopenedManager);
			await resumed.prompt("恢复会话后的追踪回归");
			const resumedRequest = sandbox.requests.at(-1)!;
			assert.equal(resumedRequest.headers.get("X-Magpie-Session"), sessionId);
			assert.deepEqual(resumedErrors, []);

			// 4. 两个新会话（其中一个记录 parentSession）身份互不影响。
			const withParent = SessionManager.inMemory(sandbox.cwd);
			withParent.newSession({ parentSession: sessionFile });
			assert.equal(withParent.getHeader()?.parentSession, sessionFile);
			const { session: childA, errors: errorsA } = await open(withParent);
			const { session: childB, errors: errorsB } =
				await open(SessionManager.inMemory(sandbox.cwd));
			const idA = childA.sessionManager.getSessionId();
			const idB = childB.sessionManager.getSessionId();
			assert.notEqual(idA, idB);
			assert.notEqual(idA, sessionId);
			assert.notEqual(idB, sessionId);

			await childA.prompt("子会话 A 追踪回归");
			const requestA = sandbox.requests.at(-1)!;
			assert.equal(requestA.headers.get("X-Magpie-Session"), idA);

			await childB.prompt("子会话 B 追踪回归");
			const requestB = sandbox.requests.at(-1)!;
			assert.equal(requestB.headers.get("X-Magpie-Session"), idB);
			assert.deepEqual([...errorsA, ...errorsB], []);

			// 5. 传输级重试沿用同一会话。
			const baseFetch = globalThis.fetch;
			const attempts: Headers[] = [];
			let firstAttempt = true;
			globalThis.fetch = async (input, init) => {
				const request = input instanceof Request
					? input
					: new Request(input, init);
				if (new URL(request.url).pathname === "/v1/responses") {
					attempts.push(request.headers);
					if (firstAttempt) {
						firstAttempt = false;
						return new Response("synthetic transient", {
							status: 503,
							headers: { "retry-after-ms": "0" },
						});
					}
				}
				return baseFetch(input, init);
			};
			try {
				const beforeRetry = sandbox.requests.length;
				await childB.prompt("同消息重试追踪回归");
				assert.equal(attempts.length, 2, "必须发生一次传输级重试");
				assert.equal(sandbox.requests.length, beforeRetry + 1);
				for (const headers of attempts)
					assert.equal(headers.get("X-Magpie-Session"), idB);
			} finally {
				globalThis.fetch = baseFetch;
			}

			// 6. 压缩摘要沿用当前会话。
			const summaryBefore = sandbox.requests.length;
			await childA.compact();
			const summaries = sandbox.requests.slice(summaryBefore);
			assert.ok(summaries.length > 0);
			for (const summary of summaries)
				assert.equal(summary.headers.get("X-Magpie-Session"), idA);
			assert.deepEqual([...errorsA, ...errorsB], []);

			// 7. 真实 Completions / Messages 适配器同样收到动态追踪头。
			for (const [modelId, path] of [
				["fixture-completions", "/v1/chat/completions"],
				["fixture-messages", "/v1/messages"],
			] as const) {
				const protocolModel = runtime.getModel(PROVIDER_ID, modelId);
				assert.ok(protocolModel);
				await childA.setModel(protocolModel);
				const captured: Headers[] = [];
				const guardedFetch = globalThis.fetch;
				globalThis.fetch = async (input, init) => {
					const request = new Request(input, init);
					const url = new URL(request.url);
					if (url.origin !== TEST_ROOT || url.pathname !== path) return guardedFetch(input, init);
					captured.push(request.headers);
					const events = modelId === "fixture-completions" ? [
						{ id: "fixture", choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: null }] },
						{ id: "fixture", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
					] : [
						{ type: "message_start", message: { id: "fixture", type: "message", role: "assistant", model: modelId, content: [], usage: { input_tokens: 1, output_tokens: 0 } } },
						{ type: "content_block_start", index: 0, content_block: { type: "text", text: "OK" } },
						{ type: "content_block_stop", index: 0 },
						{ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
						{ type: "message_stop" },
					];
					return new Response(events.map(event =>
						`${"type" in event ? `event: ${event.type}\n` : ""}data: ${JSON.stringify(event)}\n\n`,
					).join(""), { headers: { "content-type": "text/event-stream" } });
				};
				try {
					await childA.prompt("跨协议追踪回归");
					assert.deepEqual(sandbox.blocked, []);
					const reply = childA.messages.at(-1);
					assert.ok(reply?.role === "assistant");
					assert.notEqual(reply.stopReason, "error", `${modelId}: ${reply.errorMessage}`);
					assert.equal(childA.getLastAssistantText(), "OK");
					assert.equal(captured.length, 1);
					assert.equal(captured[0]!.get("X-Magpie-Session"), idA);
				} finally { globalThis.fetch = guardedFetch; }
			}
			assert.deepEqual(errorsA, []);

			// 8. 显式 shutdown 后同一运行器不再补头。
			await childB.extensionRunner.emit({
				type: "session_shutdown",
				reason: "quit",
			});
			const afterShutdown: Record<string, string | null> = {};
			await childB.extensionRunner.emitBeforeProviderHeaders(afterShutdown);
			assert.deepEqual(afterShutdown, {});
			assert.deepEqual(sandbox.blocked, []);
		} finally {
			for (const session of sessions) {
				try { session.dispose(); } catch { /* 已释放 */ }
			}
			sandbox.restore();
		}
	},
);
