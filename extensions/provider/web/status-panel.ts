import type { WebStatusPanelProps } from "../status-panel.ts";

interface Card {
	el: HTMLElement;
	props: WebStatusPanelProps;
}

type Quota = NonNullable<WebStatusPanelProps["quota"]>;
type Account = Quota["groups"][number]["accounts"][number];
const percent = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });

const css = `:where(h2,h3,h4,p,ul,dl,dd) { margin: 0; }
main { display: grid; gap: 18px; padding: 8px; }
section, article { min-width: 0; }
h2 { font-size: 15px; margin-bottom: 7px; }
h3 { font-size: 13px; margin-bottom: 7px; }
h4 { font-size: 13px; overflow-wrap: anywhere; }
p, li { overflow-wrap: anywhere; }
ul { list-style: none; padding: 0; }
.catalog { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr)); gap: 5px 12px; }
.catalog > div { min-width: 0; padding: 4px 0; border-bottom: 1px solid var(--border); }
.catalog dt { color: var(--text-muted); }
.catalog dd { overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.meta { color: var(--text-muted); }
.group { margin-top: 12px; }
.accounts { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 190px), 1fr)); gap: 8px; }
article { padding: 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-subtle); }
article > p { margin-top: 3px; }
.windows { display: grid; gap: 8px; margin-top: 8px; }
.window-label { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.window-label span:first-child { min-width: 0; }
.window-label span:last-child { text-align: end; font-variant-numeric: tabular-nums; }
meter { width: 100%; height: 8px; accent-color: var(--accent); }
summary { cursor: pointer; color: var(--accent); }
details { margin-top: 8px; }
details li { margin-top: 4px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }`;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	if (text !== undefined) node.textContent = text;
	if (className) node.className = className;
	return node;
}

function lines(text: string[], className?: string): HTMLUListElement {
	const list = element("ul", undefined, className);
	list.append(...text.map(line => element("li", line)));
	return list;
}

function meterFor(name: string, remaining: number): HTMLMeterElement {
	const meter = element("meter");
	meter.min = 0;
	meter.max = 100;
	meter.value = remaining;
	meter.setAttribute("aria-label", `${name} 剩余额度`);
	return meter;
}

function accountCard(account: Account, key: string, expanded: Set<string>): HTMLElement {
	const card = element("article");
	card.append(element("h4", account.label));
	const reading = [`读数时间 ${account.readAt ?? "未知"}`, ...account.readingNotes];
	card.append(element("p", reading.join(" · "), "meta"));
	if (account.balance) card.append(element("p", `余额 ${account.balance}`));
	const windows = element("ul", undefined, "windows");
	for (const window of account.windows) {
		const row = element("li");
		const label = element("div", undefined, "window-label");
		const reading = window.remaining;
		const measured = reading !== undefined && reading !== "unlimited";
		let value = window.display?.trim() || "读数未知";
		if (measured) value = `剩余 ${percent.format(reading)}%`;
		else if (reading === "unlimited") value = "无限额";
		label.append(element("span", window.name), element("span", value));
		row.append(label);
		if (measured) row.append(meterFor(window.name, reading));
		if (window.resetsAt) row.append(element("p", `重置 ${window.resetsAt}`, "meta"));
		windows.append(row);
	}
	if (account.windows.length) card.append(windows);
	const details = element("details");
	details.dataset.account = key;
	details.open = expanded.has(key);
	details.append(element("summary", "账户详情"), lines(account.details));
	card.append(details);
	return card;
}

function quotaSection(quota: Quota, expanded: Set<string>): HTMLElement {
	const section = element("section");
	section.append(element("h2", "Magpie 额度"), lines(quota.info, "meta"));
	for (const group of quota.groups) {
		const container = element("section", undefined, "group");
		const accounts = element("div", undefined, "accounts");
		for (const account of group.accounts) accounts.append(accountCard(account, JSON.stringify([group.name, account.label]), expanded));
		container.append(element("h3", group.name), accounts);
		section.append(container);
	}
	return section;
}

export default function statusCard(card: Card) {
	const style = element("style", css);
	const main = element("main");
	card.el.append(style, main);
	let previous = "";
	function update(next: Card) {
		const { catalog, quota, quotaTooLarge } = next.props;
		const json = JSON.stringify(next.props);
		if (json === previous) return;
		previous = json;
		const expanded = new Set(Array.from(main.querySelectorAll<HTMLDetailsElement>("details[open]"), node => node.dataset.account ?? ""));
		const directory = element("section");
		const fields = element("dl", undefined, "catalog");
		for (const { label, value } of catalog) {
			const field = element("div");
			field.append(element("dt", label), element("dd", value));
			fields.append(field);
		}
		directory.append(element("h2", "目录状态"), fields);
		main.replaceChildren(directory);
		if (quota) main.append(quotaSection(quota, expanded));
		if (quotaTooLarge) main.append(element("p", "额度记录超出面板容量，可在 /tsgw 菜单按厂商逐组查看。", "meta"));
	}
	update(card);
	return { update };
}
