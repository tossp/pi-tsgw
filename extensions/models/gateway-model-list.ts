import type { FetchGatewayModelIdsResult } from "./gateway-catalog.ts";
import { TYPESAFE_CLASSIFIER_MODEL_IDS } from "./vendors/typesafe.ts";

export interface GatewayModelList {
	ids: string[];
	/** 缺省表示旧目录，只有原有 Jev 别名允许从无类型列表恢复。 */
	decisionIds?: string[];
	magpie?: true;
}

export function copyModelList(list: GatewayModelList): GatewayModelList {
	return {
		ids: [...list.ids],
		...(list.decisionIds ? { decisionIds: [...list.decisionIds] } : {}),
		...(list.magpie ? { magpie: list.magpie } : {}),
	};
}

export function sameIds(left?: readonly string[], right?: readonly string[]): boolean {
	return left === right || (!!left && !!right && left.length === right.length && left.every((id, i) => id === right[i]));
}

/** 只用目录项的 Magpie 特征做简单识别，不承担网关身份认证。 */
export function parseGatewayModelList(payload: unknown): FetchGatewayModelIdsResult {
	if (!payload || typeof payload !== "object") return { ok: false, reason: "invalid-data" };
	const data = (payload as { data?: unknown }).data;
	if (!Array.isArray(data)) return { ok: false, reason: "invalid-data" };
	const ids = new Set<string>();
	const decisions = new Set<string>();
	let typed = false;
	let magpie: true | undefined;
	for (const item of data) {
		if (!item || typeof item !== "object") continue;
		const { id, kind, magpie_label: label } = item as Record<string, unknown>;
		if (typeof id !== "string" || !id.trim()) continue;
		const name = id.trim();
		const legacy = kind === undefined && TYPESAFE_CLASSIFIER_MODEL_IDS.some(alias => name === alias || name.endsWith(`/${alias}`));
		if (kind !== undefined || legacy) typed = true;
		if (kind === "decision" || legacy) decisions.add(name);
		else ids.add(name);
		if (typeof label === "string") magpie = true;
	}
	if (!ids.size && !decisions.size) return { ok: false, reason: "empty" };
	return { ok: true, ids: [...ids], ...(typed ? { decisionIds: [...decisions] } : {}), ...(magpie ? { magpie } : {}) };
}
