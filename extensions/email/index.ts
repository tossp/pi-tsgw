import { VERSION, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MINIMUM_PI_VERSION, supportsStablePi } from "#tsgw/models/capabilities";
import { registerEmailTools } from "./tools.ts";

export const supportsEmailTools = supportsStablePi;

export async function registerEmail(pi: ExtensionAPI, options: { agentDir?: string; version?: string } = {}): Promise<void> {
	if (!supportsEmailTools(options.version ?? VERSION)) {
		pi.on("session_start", (_event, ctx) => {
			ctx.ui.notify(`邮件功能需要 Pi ${MINIMUM_PI_VERSION} 或以上稳定版。`, "warning");
		});
		return;
	}
	registerEmailTools(pi, undefined, options.agentDir);
}
