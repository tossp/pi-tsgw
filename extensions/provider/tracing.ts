import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { PROVIDER_ID } from "#tsgw/models/catalog";

export function registerGatewayTracing(pi: ExtensionAPI, root: string): void {
	let active = false;

	pi.on("session_start", () => { active = true; });
	pi.on("session_shutdown", () => { active = false; });

	pi.on("before_provider_headers", (event, ctx) => {
		if (!active || !matchesGateway(ctx.model, root)) return;
		const sessionId = ctx.sessionManager.getSessionId();
		if (!sessionId) return;
		setMissingHeader(event.headers, "X-Magpie-Session", sessionId);
	});
}

function matchesGateway(
	model: ExtensionContext["model"], root: string,
): boolean {
	if (model?.provider !== PROVIDER_ID) return false;
	try {
		const url = new URL(model.baseUrl);
		const target = new URL(root);
		const rootPath = target.pathname.replace(/\/$/, "");
		return url.origin === target.origin &&
			(url.pathname === rootPath || url.pathname.startsWith(`${rootPath}/`));
	} catch {
		return false;
	}
}

function setMissingHeader(
	headers: Record<string, string | null>, name: string, value: string,
): void {
	if (!Object.keys(headers).some(key => key.toLowerCase() === name.toLowerCase()))
		headers[name] = value;
}
