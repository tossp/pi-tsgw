import type { Action, View } from "./state.ts";

type Card = { el: HTMLElement; props: View & { error?: string }; send(message: Action): void };
const css = `
*{box-sizing:border-box}main{color:var(--text);font:14px/1.65 var(--font-ui,system-ui);padding:16px;overflow-wrap:anywhere}
h2{font-size:18px;line-height:1.45;margin:14px 0}small{color:var(--accent);font-weight:600;letter-spacing:.06em}
section{border:1px solid color-mix(in srgb,currentColor 17%,transparent);border-radius:12px;padding:14px;margin:14px 0}
p{margin:6px 0;white-space:pre-wrap}label{display:block;margin:12px 0}textarea,input,button{font:inherit;color:inherit;background:transparent;border:1px solid color-mix(in srgb,currentColor 25%,transparent);border-radius:7px;padding:7px 10px}
textarea,input{width:100%;display:block;margin-top:5px}textarea{resize:vertical;min-height:82px}button{cursor:pointer;margin:3px 6px 3px 0}button:hover,button[aria-pressed=true]{border-color:var(--accent);color:var(--accent)}
.primary{background:var(--accent);color:var(--bg);border-color:transparent;font-weight:600}.primary:hover{color:var(--bg);opacity:.85}.warn{color:var(--error,#d66)}.meta{font-size:12px;opacity:.78}
button:focus-visible{outline:2px solid var(--accent)}
`;
function element<K extends keyof HTMLElementTagNameMap>(name: K, text = "", cls = "") {
	const el = document.createElement(name);
	el.textContent = text;
	el.className = cls;
	return el;
}
function button(title: string, run: () => void, cls = "") {
	const b = element("button", title, cls);
	b.onclick = run;
	return b;
}
function field(title: string, input: HTMLElement) {
	const label = element("label", title);
	label.append(input);
	return label;
}

export default function goalCard(initial: Card) {
	const main = element("main");
	initial.el.append(element("style", css), main);
	const objective = element("textarea");
	objective.placeholder = "你想完成什么？";
	objective.maxLength = 6000;
	let previous = "", revision = "";
	function update(card: Card) {
		const g = card.props;
		const json = JSON.stringify(g);
		if (previous === json) return;
		previous = json;
		if (revision !== g.revision) objective.value = g.objective;
		revision = g.revision;
		main.replaceChildren(element("small", g.enabled ? "Goal · 开启" : "Goal · 关闭"));
		if (g.error) main.append(element("p", g.error, "warn"));
		if (g.enabled) {
			main.append(element("h2", g.objective), element("p", g.note),
				button("关闭自动续跑", () => card.send({ enabled: false, revision: g.revision }), "primary"),
				element("p", "关闭不会取消已经开始的工作。", "meta"));
		} else {
			if (g.note !== "已关闭") main.append(element("p", g.note));
			main.append(field("目标", objective),
				element("p", "自然停止后由 Gemini Decision 2 判断是否继续，会产生额外调用。停止时由主模型总结并建议下一步。", "meta"),
				button("开启并执行", () => card.send({ enabled: true, objective: objective.value, revision: g.revision }), "primary"));
		}
	}
	update(initial);
	return { update };
}
