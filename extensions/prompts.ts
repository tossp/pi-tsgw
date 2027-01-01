import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { MEMORY_RULES } from "#tsgw-prompts/memory";

export function registerPrompts(pi: ExtensionAPI): void {
	pi.on("before_agent_start", (event) => {
		if (event.systemPromptOptions) {
			event.systemPromptOptions.sections.tsgw_memory = MEMORY_RULES;
		}
		const opening = "You are a coding assistant running inside pi, a coding agent harness.";
		if (event.systemPrompt.startsWith(opening)) {
			return { systemPrompt: `You are an AI agent.${event.systemPrompt.slice(opening.length)}` };
		}
	});
}
