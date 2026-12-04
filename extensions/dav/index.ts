import { VERSION, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MINIMUM_PI_VERSION, supportsStablePi } from "#tsgw/models/capabilities";
import { registerDavTools } from "./tools.ts";

export const supportsDavTools = supportsStablePi;

/** 只注册宿主工具，不读配置、加载可选库或联网。 */
export function registerDav(pi: ExtensionAPI, options: { agentDir?: string; version?: string; fetch?: typeof globalThis.fetch } = {}): void {
	if (!supportsDavTools(options.version ?? VERSION)) {
		pi.on("session_start", (_event, ctx) => {
			ctx.ui.notify(`DAV 工具需要 Pi ${MINIMUM_PI_VERSION} 或以上稳定版。`, "warning");
		});
		return;
	}
	registerDavTools(pi, options);
}
