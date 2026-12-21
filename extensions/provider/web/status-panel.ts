import type { WebStatusPanelProps } from "../status-panel.ts";

const css = `:where(h2,h3,p,ul) { margin: 0; }
main { display: grid; gap: 16px; padding: 12px; color: var(--text); }
section { min-width: 0; }
h2 { font-size: 15px; margin-bottom: 8px; }
h3 { font-size: 13px; color: var(--text-muted); margin: 12px 0 7px; }
.meta { color: var(--text-muted); }
.catalog { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr)); gap: 6px 12px; }
.catalog > div { padding: 5px 0; border-bottom: 1px solid var(--border); }
.catalog dt { color: var(--text-muted); }
.catalog dd { margin: 2px 0 0; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.vendor { padding: 10px 0 4px; border-top: 1px solid var(--border); }
.pills { display: flex; flex-wrap: wrap; gap: 7px; }
.pill { border: 1px solid var(--border); border-radius: 999px; padding: 5px 10px; background: var(--bg-subtle); font-size: 13px; }
.pill.unavailable { color: var(--text-muted); border-style: dashed; background: transparent; }
.pill::before { content: "🟢 "; }
.pill.unavailable::before { content: "⚪ "; }
.summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 150px), 1fr)); gap: 8px; }
.summary article { padding: 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-subtle); }
.summary strong { display: block; margin-top: 4px; font-size: 16px; font-variant-numeric: tabular-nums; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }`;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (text !== undefined) node.textContent = text;
	if (className) node.className = className;
	return node;
}

function updatePage(main: HTMLElement, props: WebStatusPanelProps, send: (message: unknown) => void): void {
	const directory = element("section");
	const directoryHeader = element("div");
	directoryHeader.append(element("h2", "目录状态"));
	const refresh = element("button", "刷新模型");
	refresh.type = "button";
	refresh.addEventListener("click", () => send({ type: "refresh-models" }));
	directoryHeader.append(refresh);
	directory.append(directoryHeader);
	const fields = element("dl", undefined, "catalog");
	for (const { label, value } of props.catalog) {
		const field = element("div");
		field.append(element("dt", label), element("dd", value));
		fields.append(field);
	}
	directory.append(fields);

	const models = element("section");
	models.append(element("h2", "模型目录"));
	for (const group of props.models) {
		const vendor = element("div", undefined, "vendor");
		const available = group.models.filter(model => model.available).length;
		vendor.append(element("h3", `${group.vendor} · ${available}/${group.models.length}`));
		const pills = element("div", undefined, "pills");
		for (const model of group.models) {
			const pill = element("span", model.name, `pill${model.available ? "" : " unavailable"}`);
			pill.title = model.id;
			pills.append(pill);
		}
		vendor.append(pills);
		models.append(vendor);
	}

	const magpie = element("section");
	if (props.magpie) {
		magpie.append(element("h2", "Magpie 用量"));
		const summary = element("div", undefined, "summary");
		const info = props.magpie.info;
		for (const line of info) {
			const [label, value] = line.split("：", 2);
			const card = element("article");
			card.append(element("span", label, "meta"), element("strong", value ?? label));
			summary.append(card);
		}
		magpie.append(summary);
	}
	main.replaceChildren(directory, models, magpie);
}

export default function statusCard(card: { el: HTMLElement; props: WebStatusPanelProps; send: (message: unknown) => void }) {
	const main = element("main");
	card.el.replaceChildren(element("style", css), main);
	let previous = "";
	function update(next: { props: WebStatusPanelProps }): void {
		const json = JSON.stringify(next.props);
		if (json === previous) return;
		previous = json;
		updatePage(main, next.props, card.send);
	}
	update(card);
	return { update };
}
