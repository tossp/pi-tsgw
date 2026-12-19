import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { HostSandbox } from "#tsgw/host-test-support.test";
import { setup, until } from "./host-test-support.test.ts";

test("停止后继续一次，先关闭再总结，普通输入无残留", async () => {
	const f = await setup(new HostSandbox());
	try {
		const { provider, session, reply, call } = f;
		const contexts: string[] = [];
		f.answers.push("continue", "stop");
		provider.setResponses([reply("只给了计划"), ctx => {
			contexts.push(JSON.stringify(ctx));
			return reply([call("fixture", {})], { stopReason: "toolUse" });
		}, reply("已跑测试"), ctx => {
			contexts.push(JSON.stringify(ctx));
			assert.equal(f.states().at(-1)?.enabled, false);
			return reply("总结");
		}, ctx => { contexts.push(JSON.stringify(ctx)); return reply("普通回复"); }]);
		await session.prompt("/goal 核实临时项目");
		await until(() => contexts.length === 2 && session.isIdle);
		await session.prompt("普通输入");
		assert.deepEqual(f.inputs.map(i => i.latest), ["只给了计划", "已跑测试"]);
		assert.match(f.inputs[1].results.at(-1)!, /验证通过/);
		assert.match(contexts[0], /核实临时项目/);
		assert.match(contexts[1], /下一步建议/);
		assert.doesNotMatch(contexts[2], /核实临时项目|下一步建议/);
		assert.deepEqual(f.states(), [{ enabled: true, objective: "核实临时项目" }, { enabled: false, objective: "核实临时项目" }]);
		assert.deepEqual(f.notices(), ["tsgw:goal-start", "tsgw:goal-continue", "tsgw:goal-summary"]);
	} finally { f.dispose(); }
});

for (const choice of [undefined, "unexpected"]) test(`分类失败或越界时关闭，不补发、不总结：${choice}`, async () => {
	const f = await setup(new HostSandbox());
	try {
		if (choice) f.answers.push(choice);
		f.provider.setResponses([f.reply("检查结果")]);
		await f.session.prompt("/goal 验证");
		await until(() => f.states().length === 2);
		assert.equal(f.inputs.length, 1);
		assert.equal(f.states().at(-1)?.enabled, false);
		assert.equal(f.notices().length, 1);
	} finally { f.dispose(); }
});

test("相同结果反复要求续跑时关闭", async () => {
	const f = await setup(new HostSandbox());
	try {
		f.answers.push("continue", "continue");
		f.provider.setResponses([f.reply("重复"), f.reply("重复")]);
		await f.session.prompt("/goal 核实");
		await until(() => f.states().length === 2);
		assert.equal(f.inputs.length, 2);
		assert.equal(f.notices().length, 2);
	} finally { f.dispose(); }
});

test("主模型报错不触发分类", async () => {
	const f = await setup(new HostSandbox());
	try {
		f.provider.setResponses([f.reply("错误", { stopReason: "error", errorMessage: "模拟错误" })]);
		await f.session.prompt("/goal 核实");
		await until(() => f.states().length === 2);
		assert.equal(f.inputs.length, 0);
	} finally { f.dispose(); }
});

test("关闭记录写入失败时不发送总结，后续对话不再判断", async () => {
	const f = await setup(new HostSandbox());
	try {
		const sm = f.session.sessionManager;
		const original = sm.appendCustomEntry.bind(sm);
		sm.appendCustomEntry = (type, data) => {
			if (type === "tsgw:goal:v3" && !(data as { enabled: boolean }).enabled) throw new Error("写入失败");
			return original(type, data);
		};
		const panel = await f.openPanel();
		f.answers.push("stop");
		f.provider.setResponses([f.reply("已结束"), f.reply("普通回复")]);
		panel.act({ enabled: true, objective: "确认结果", revision: panel.props().revision });
		await until(() => panel.props().note.includes("保存失败"));
		assert.equal(panel.props().enabled, false);
		await panel.close();
		await f.session.prompt("普通输入");
		await delay(25);
		assert.equal(f.inputs.length, 1);
		assert.equal(f.notices().length, 1);
	} finally { f.dispose(); }
});
