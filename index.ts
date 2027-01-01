import { VERSION, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MINIMUM_PI_VERSION, supportsStablePi } from "#tsgw/models/capabilities";
import { registerAgentInstallCommand } from "#tsgw/agents/command";
import { registerPrompts } from "#tsgw/prompts";
import { registerEmail } from "#tsgw/email/index";
import { registerDav } from "#tsgw/dav/index";
import { registerImageTools } from "#tsgw/images/tools";
import { registerDelegation } from "#tsgw/delegation/index";
import { readTsgwSettings } from "#tsgw/provider/config";
import { registerTsgwProvider } from "#tsgw/provider/index";

/** 插件总入口：保持能力注册顺序，实现由各模块维护。 */
export default async function registerTsgw(pi: ExtensionAPI): Promise<void> {
	if (!supportsStablePi(VERSION)) {
		pi.on("session_start", (_event, ctx) => {
			ctx.ui.notify(`pi-tsgw 需要 Pi ${MINIMUM_PI_VERSION} 或以上稳定版。`, "warning");
		});
		return;
	}
	registerAgentInstallCommand(pi);
	await registerEmail(pi);
	registerDav(pi);
	registerImageTools(pi);
	registerDelegation(pi);
	registerPrompts(pi);
	const settings = readTsgwSettings();
	await registerTsgwProvider(pi, settings);
}
