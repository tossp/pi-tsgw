import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { HostSandbox } from "#tsgw/host-test-support.test";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Action, View } from "./state.ts";
import type { Goal } from "./state.ts";

export async function setup(box: HostSandbox, configure?: (pi: ExtensionAPI) => void, fixedTokens?: number) {
	const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } = await import("@earendil-works/pi-coding-agent");
	const { fauxProvider, fauxAssistantMessage, fauxToolCall } = await import("@earendil-works/pi-ai");
	const { registerGoal } = await import("./extension.ts");
	const provider = fauxProvider({ models: [{ id: "goal-test" }] });
	const settingsManager = SettingsManager.inMemory({ packages: [], cacheWarming: "off", retry: { enabled: false } });
	const modelRuntime = await ModelRuntime.create({ authPath: join(box.agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
	modelRuntime.registerNativeProvider(provider.provider);
	let effects = 0;
	let card!: { props(): View; onMessage(msg: Action): void };
	let close!: () => void;
	const resourceLoader = new DefaultResourceLoader({ cwd: box.cwd, agentDir: box.agentDir, settingsManager,
		noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
		extensionFactories: [pi => {
			if (fixedTokens) pi.on("turn_end", e => {
				if (e.message.role === "assistant") e.message.usage.totalTokens = fixedTokens;
			});
			registerGoal(pi);
		}, pi => {
			configure?.(pi);
			pi.events.on("pi-web/v1/claim-ui", value => { card = value as typeof card; });
			pi.registerTool({ name: "Agent", label: "子代理", description: "合成执行", parameters: Type.Object({ resume: Type.Optional(Type.String()) }),
				async execute(_id, args) { return { content: [{ type: "text", text: "运行中" }], details: {
					kind: "pi-web-subagent", sessionId: "job", createdAt: "start", runInBackground: !!args.resume, status: "running",
				} }; } });
			pi.registerTool({ name: "get_subagent_result", label: "取回结果", description: "合成结果", parameters: Type.Object({ failed: Type.Optional(Type.Boolean()) }),
				async execute(_id, args) { return { content: [{ type: "text", text: "执行结束" }], isError: args.failed,
					details: { kind: "pi-web-subagent", sessionId: "job", createdAt: "start", status: args.failed ? "failed" : "completed" } }; } });
			pi.registerTool({ name: "background_fixture", label: "后台", description: "合成后台作业", parameters: Type.Object({}),
				async execute() { return { content: [{ type: "text", text: "已受理" }], details: {
					kind: "pi-web-subagent", sessionId: "job", createdAt: "start", runInBackground: true,
				} }; } });
			pi.registerTool({ name: "fixture", label: "测试", description: "合成结果", parameters: Type.Object({}),
				async execute() { effects++; return { content: [{ type: "text", text: "验证通过" }], details: {} }; } });
		}],
	});
	await resourceLoader.reload();
	assert.deepEqual(resourceLoader.getExtensions().errors, []);
	const sessionManager = SessionManager.create(box.cwd, join(box.root, "sessions"));
	const { session } = await createAgentSession({ cwd: box.cwd, agentDir: box.agentDir, modelRuntime, resourceLoader,
		settingsManager, sessionManager, model: provider.getModel("goal-test") });
	const errors: string[] = [];
	await session.bindExtensions({ mode: "print", onError: e => errors.push(String(e.error)) });
	const latest = () => {
		const entry = sessionManager.getEntries().reverse().find(e => e.type === "custom" && e.customType === "tsgw:goal:v2");
		return entry?.type === "custom" ? entry.data as Goal : undefined;
	};
	async function run(input = "/goal 完成离线验证") {
		await session.prompt(input);
		for (let i = 0; i < 200 && (!session.isIdle || !latest() || latest()?.phase === "starting" || latest()?.status === "active"); i++) await delay(10);
		assert.deepEqual(errors, []);
		assert.deepEqual(box.blocked, []);
		return latest();
	}
	async function openPanel() {
		const runner = session.extensionRunner;
		runner.setUIContext({ ...runner.getUIContext(), confirm: async () => true,
			custom: async factory => new Promise(resolve => {
				close = () => resolve(undefined as never);
				void factory({ requestRender() {} } as never, {} as never, {} as never, close);
			}),
		}, "tui");
		const opened = session.prompt("/goal");
		for (let i = 0; !card && i < 100; i++) await delay(5);
		assert.ok(card);
		return {
			act(action: string, extra: Partial<Action> = {}) {
				const { id = "", rev = 0 } = card.props().goal ?? {};
				card.onMessage({ id, rev, action, ...extra });
				return card.props();
			},
			async close() { close(); await opened; },
		};
	}
	return { session, provider, run, latest, openPanel, effects: () => effects, reply: fauxAssistantMessage, call: fauxToolCall,
		set: (args: import("@earendil-works/pi-ai").JsonObject) => () => {
			const g = latest();
			const result = sessionManager.getEntries().filter(e => e.type === "message" && e.message.role === "toolResult").at(-1);
			return fauxAssistantMessage([fauxToolCall("goal_set", { id: g!.id, rev: g!.rev,
				...args, ...(typeof args.checked === "string" ? { checked: [{ item: g!.checks![0]!, result: args.checked, evidence: result!.id }] } : {}) })], { stopReason: "toolUse" });
		} };
}
