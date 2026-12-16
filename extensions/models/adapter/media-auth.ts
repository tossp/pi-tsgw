import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { normalizeRoot, PROVIDER_ID } from "../catalog.ts";
import { abortable } from "./abortable.ts";

/** 按次取得宿主生效的网关与认证。宿主提供的 null 头表示删除。 */
export async function mediaAuth(registry: ExtensionContext["modelRegistry"], root: string, signal: AbortSignal) {
	const auth = (await abortable(signal, () => registry.getProviderAuth(PROVIDER_ID)))?.auth;
	if (!auth?.apiKey) return undefined;
	const headers = new Headers({ Authorization: `Bearer ${auth.apiKey}` });
	for (const [key, value] of Object.entries(auth.headers ?? {})) {
		if (value === null) headers.delete(key);
		else if (value !== undefined) headers.set(key, value);
	}
	return { base: normalizeRoot(auth.baseUrl ?? root), headers };
}
