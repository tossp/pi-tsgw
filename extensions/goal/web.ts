import type { Action, View } from "./state.ts";

type Card = { el: HTMLElement; props: View; send(message: Action): void };
const css = `
*{box-sizing:border-box}main{color:var(--text);font:14px/1.65 var(--font-ui,system-ui);padding:16px;overflow-wrap:anywhere}
h2{font-size:18px;line-height:1.45;margin:14px 0}small{color:var(--accent);font-weight:600;letter-spacing:.06em}
section{border:1px solid color-mix(in srgb,currentColor 17%,transparent);border-radius:12px;padding:14px;margin:14px 0}
p{margin:6px 0;white-space:pre-wrap}label{display:block;margin:12px 0}textarea,input,button{font:inherit;color:inherit;background:transparent;border:1px solid color-mix(in srgb,currentColor 25%,transparent);border-radius:7px;padding:7px 10px}
textarea,input{width:100%;display:block;margin-top:5px}textarea{resize:vertical;min-height:82px}button{cursor:pointer;margin:3px 6px 3px 0}button:hover,button[aria-pressed=true]{border-color:var(--accent);color:var(--accent)}
.primary{background:var(--accent);color:var(--bg);border-color:transparent;font-weight:600}.primary:hover{color:var(--bg);opacity:.85}.warn{color:var(--error,#d66)}.meta{font-size:12px;opacity:.78}
nav{display:flex;flex-wrap:wrap}nav button{border:0;border-bottom:2px solid transparent;border-radius:0;padding:7px 4px;margin-right:16px}button:focus-visible{outline:2px solid var(--accent)}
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
	const manual = element("input");
	manual.type = "checkbox";
	manual.style.cssText = "display:inline;width:auto;margin-left:8px";
	const objective = element("textarea"), criteria = element("textarea"), budget = element("input");
	objective.placeholder = "要交付什么？可直接引用项目任务清单。";
	objective.maxLength = 3000;
	criteria.placeholder = "每行一项，留空时按目标正文验收。";
	criteria.maxLength = 2000;
	budget.type = "number";
	budget.min = "0";
	budget.placeholder = "不限制";
	let tab = "进度", previous = "", id = "", fresh = false;
	function render(card: Card) {
		const v = card.props, g = v.goal;
		if (id !== (g?.id ?? "")) {
			id = g?.id ?? "";
			fresh = false;
			tab = "进度";
			objective.value = criteria.value = budget.value = "";
			manual.checked = false;
		}
		const rev = g?.rev ?? 0;
		const needsBudget = g && g.budget > 0 && g.used >= g.budget;
		function send(action: string, data: Partial<Action> = {}) {
			card.send({ id, rev, action, ...data });
		}
		function confirm(action: string, prompt: string) {
			const box = element("section");
			const limit = needsBudget ? Number(budget.value) : g?.budget;
			if (action === "resume" && needsBudget && (!limit || !Number.isSafeInteger(limit) || limit <= g.used)) {
				budget.setCustomValidity(`请输入大于 ${g.used} 的整数上限`);
				budget.reportValidity();
				budget.oninput = () => budget.setCustomValidity("");
				return;
			}
			box.append(element("p", prompt), button("确认", () => send(action, { budget: limit, confirmedJob: action === "resume" ? g?.pending : undefined }), "primary"), button("返回", () => render(card)));
			main.replaceChildren(element("h2", g?.objective), box);
		}
		main.replaceChildren(element("small", `GOAL　·　${fresh ? "新建目标" : v.label}`));
		if (v.error) main.append(element("p", v.error, "warn"));
		if (!g || fresh) {
			main.append(field("开发目标", objective), field("验收条件", criteria), field("主会话 Token 预算（0 表示不限）", budget),
				field("完成前需要我确认", manual),
				element("p", `模型 ${v.model} · 普通推理 · 沿用现有授权`, "meta"),
				button("开始执行", () => send("create", { objective: objective.value, criteria: criteria.value, manual: manual.checked, budget: Number(budget.value) }), "primary"));
			return;
		}
		main.append(element("h2", g.objective), element("p", g.note), element("p", g.manual ? "完成前需用户确认" : "按证据自主验收", "meta"));
		const controls = element("section");
		if (["completed", "cancelled"].includes(g.status)) {
			controls.append(button("新建目标", () => { fresh = true; render(card); }));
		} else {
			if (g.phase || ["active", "waiting"].includes(g.status)) controls.append(button("暂停", () => send("pause"), "primary"));
			else {
				if (g.reason === "review") controls.append(button("核对验收", () => { tab = "验收"; render(card); }));
				if (g.unknownUsage) controls.append(element("p", "旧记录用量或上限未知，无法安全恢复。", "warn"));
				if (needsBudget) controls.append(field(`新的累计 Token 上限（已用 ${g.used}）`, budget));
				if (!g.unknownUsage) controls.append(button("恢复", () => confirm("resume", g.pending ? `请先核实后台作业 ${g.pending}。确认已查明最终结果且不会重复执行？结果未知请返回。` : "请先核实项目与外部结果。确认当前分支可继续，且不会重复已完成的操作？")));
			}
			controls.append(button("取消目标", () => confirm("cancel", "停止后续推进并保留已有成果。已启动的外部任务可能继续运行。"), "warn"));
		}
		main.append(controls);
		const nav = element("nav");
		for (const name of ["进度", "验收", "记录", "设置"]) {
			const item = button(name, () => { tab = name; render(card); });
			item.setAttribute("aria-pressed", String(name === tab));
			nav.append(item);
		}
		main.append(nav);
		if (tab === "验收") {
			g.criteria.forEach((text, i) => {
				const row = element("section");
				row.append(element("p", text), element("p", g.evidence[i] ?? "待验证", "meta"));
				main.append(row);
			});
			if (g.reason === "review") main.append(button("确认全部通过", () => confirm("approve", "已逐项核实结果，确认完成目标？"), "primary"));
		} else if (tab === "记录") {
			for (const item of v.history) main.append(element("section", item));
			if (v.page) main.append(button("较新", () => send("newer")));
			if (v.older) main.append(button("较早", () => send("older")));
		} else if (tab === "设置") {
			main.append(element("p", `当前模型　${v.model}`), element("p", "持续推理　未验证，沿用普通档位"),
				element("p", `累计预算　${g.budget || "未设置"}`), element("p", "仅统计目标主会话可归属用量，工具和外部作业另计。", "meta"));
		} else {
			main.append(element("p", g.unknownUsage ? "旧记录用量或预算未知" : `主会话用量　${g.used.toLocaleString()} Token`), element("p", `最近更新　${new Date(g.updated).toLocaleString("zh-CN")}`, "meta"));
		}
	}
	function update(card: Card) {
		const json = JSON.stringify(card.props);
		if (previous !== json) { previous = json; render(card); }
	}
	update(initial);
	return { update };
}
