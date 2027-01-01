import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerEmailTools } from "./tools.ts";

export async function registerEmail(pi: ExtensionAPI, options: { agentDir?: string } = {}): Promise<void> {
	registerEmailTools(pi, undefined, options.agentDir);
}
