import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostSandbox, TEST_ROOT, TEST_KEY } from "#tsgw/host-test-support.test";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Action, Goal, View } from "./state.ts";

export async function until(check: () => boolean) {
	for (let i = 0; i < 250; i++) { if (check()) return; await delay(5); }
	assert.fail("未观察到预期状态");
}

export async function setup(box: HostSandbox, configure?: (pi: ExtensionAPI) => void) {
	const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import("@earendil-works/pi-coding-agent");
	const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import("@earendil-works/pi-ai");
	const { registerGoal } = await import("./extension.ts");
	const { classify } = await import("../models/adapter/classifiers/adapter.ts");
	const { geminiDecision } = await import("../models/vendors/gemini.ts");
	const provider = fauxProvider({ models: [{ id: "goal-test" }] });
	const settingsManager = SettingsManager.inMemory({ packages: [], cacheWarming: "off", retry: { enabled: false } });
	const modelRuntime = await ModelRuntime.create({ authPath: join(box.agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
	modelRuntime.registerNativeProvider(provider.provider);
	const activity = { subagentsActive: false, wakeupsPending: false as boolean | null };
	const answers: (string | Promise<string>)[] = [];
	const inputs: { objective: string; latest: string; results: string[]; user?: string }[] = [];
	const guarded = globalThis.fetch;
	globalThis.fetch = async (input, init) => {
		const req = new Request(input, init);
		if (req.url !== `${TEST_ROOT}/v1/systemone`) return guarded(req);
		const body = await req.json();
		inputs.push(body.state);
		assert.equal(body.model, geminiDecision.id);
		assert.deepEqual(Object.keys(body.questions.decision.criteria), ["continue", "stop"]);
		const choice = await answers.shift();
		if (!choice) return Response.json({}, { status: 500 });
		return Response.json({ model: body.model, id: "demo", answers: { decision: { type: "choice", choice, confidence: 0.9,
			probabilities: choice === "stop" ? { stop: .9, continue: .1 } : { continue: .9, stop: .1 } } }, usage: { input_tokens: 10, output_tokens: 1 } });
	};
	let effects = 0;
	let card: { props(): View & { error: string }; onMessage(msg: Action): void } | undefined;
	let close!: () => void;
	let host!: ExtensionAPI;
	const resourceLoader = new DefaultResourceLoader({ cwd: box.cwd, agentDir: box.agentDir, settingsManager,
		noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [registerGoal, pi => {
			host = pi;
			configure?.(pi);
			const api = "typesafe-system-one", baseUrl = `${TEST_ROOT}/v1`;
			pi.registerProvider("tsgw", { api: "openai-responses", baseUrl, apiKey: TEST_KEY,
				models: [{ ...geminiDecision, type: "classifier", api, baseUrl, input: ["text"] }], classifiers: { [api]: { classify } } });
			pi.events.on("tsgw/v1/session-activity", data => (data as { respond(x: typeof activity): void }).respond(activity));
			pi.events.on("pi-web/v1/claim-ui", value => { card = value as typeof card; });
			pi.registerTool({ name: "fixture", label: "测试", description: "合成结果", parameters: Type.Object({}),
				async execute() { effects++; return { content: [{ type: "text", text: "验证通过" }], details: {} }; } });
		}],
	});
	await resourceLoader.reload();
	assert.deepEqual(resourceLoader.getExtensions().errors, []);
	const sessionManager = SessionManager.create(box.cwd, join(box.root, "sessions"));
	const { session } = await createAgentSession({ cwd: box.cwd, agentDir: box.agentDir, settingsManager, modelRuntime, resourceLoader,
		sessionManager, model: provider.getModel("goal-test") });
	const errors: string[] = [];
	await session.bindExtensions({ mode: "print", onError: e => errors.push(String(e.error)) });
	const states = () => sessionManager.getEntries().flatMap(e => e.type === "custom" && e.customType === "tsgw:goal:v3" ? [e.data as Goal] : []);
	const notices = () => sessionManager.getEntries().flatMap(e => e.type === "custom_message" && e.customType.startsWith("tsgw:goal-") ? [e.customType] : []);
	async function openPanel() {
		const runner = session.extensionRunner;
		runner.setUIContext({ ...runner.getUIContext(), confirm: async () => true,
			custom: async factory => new Promise(resolve => {
				close = () => resolve(undefined as never);
				void factory({ requestRender() {} } as never, {} as never, {} as never, close);
			}),
		}, "tui");
		card = undefined;
		const opened = session.prompt("/goal");
		await until(() => !!card);
		return { props: () => card!.props(), act: (msg: Action) => card!.onMessage(msg), async close() { close(); await opened; } };
	}
	return { session, provider, inputs, answers, activity, states, notices, openPanel, stop: () => host.events.emit("tsgw/v1/session-stop", {}),
		effects: () => effects, reply: fauxAssistantMessage, call: fauxToolCall,
		dispose() { session.dispose(); box.restore(); assert.deepEqual(errors, []); assert.deepEqual(box.blocked, []); } };
}
