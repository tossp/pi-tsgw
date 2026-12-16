import assert from "node:assert/strict";
import { join } from "node:path";
import type { AgentSession, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { HostSandbox, TEST_KEY, TEST_ROOT } from "#tsgw/host-test-support.test";
import { modelsForRoot } from "#tsgw/models/catalog";

export async function withMediaHost(register: (pi: ExtensionAPI, root: string) => void,
	run: (host: AgentSession, cwd: string) => Promise<void>) {
	const sandbox = new HostSandbox();
	let session: AgentSession | undefined;
	try {
		const sdk = await import("@earendil-works/pi-coding-agent");
		const settingsManager = sdk.SettingsManager.inMemory({ packages: [], extensions: [] });
		const { cwd, agentDir } = sandbox;
		const resourceLoader = new sdk.DefaultResourceLoader({ cwd, agentDir, settingsManager,
			noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
			extensionFactories: [sdk.createCodemodeExtension(), pi => {
				pi.registerProvider("tsgw", { baseUrl: `${TEST_ROOT}/v1`, api: "openai-responses", apiKey: "$TSGW_API_KEY",
					models: modelsForRoot(TEST_ROOT, { include: ["gpt-6-luna"], exclude: ["*"] }) });
				register(pi, TEST_ROOT);
			}],
		});
		await resourceLoader.reload();
		assert.deepEqual(resourceLoader.getExtensions().errors, []);
		const modelRuntime = await sdk.ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: join(agentDir, "models.json"),
			modelsStorePath: join(agentDir, "models-store.json"), refreshOnCreate: false, allowModelNetwork: false });
		await modelRuntime.setRuntimeApiKey("tsgw", TEST_KEY);
		const { session: host } = await sdk.createAgentSession({ cwd, agentDir, modelRuntime, resourceLoader, settingsManager,
			sessionManager: sdk.SessionManager.inMemory(cwd), tools: ["+codemode"] });
		session = host;
		await host.setModel(modelRuntime.getModel("tsgw", "gpt-6-luna")!);
		await host.bindExtensions({ mode: "print" });
		await host.prompt("离线媒体工具测试");
		await run(host, cwd);
		assert.deepEqual(sandbox.blocked, []);
	} finally {
		session?.dispose();
		sandbox.restore();
	}
}
