import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerDavTools } from "./tools.ts";

/** 只注册宿主工具，不读配置、加载可选库或联网。 */
export function registerDav(pi: ExtensionAPI, options: { agentDir?: string; fetch?: typeof globalThis.fetch } = {}): void {
	registerDavTools(pi, options);
}
