import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { HostSandbox } from "#tsgw/host-test-support.test";
import { setup, until } from "./host-test-support.test.ts";

for (const kind of ["subagentsActive", "wakeupsPending"] as const) test(`等待宿主回报，期间没有分类和过程记录：${kind}`, async () => {
	const f = await setup(new HostSandbox());
	try {
		const panel = await f.openPanel();
		f.activity[kind] = true;
		f.answers.push("stop");
		let received = false;
		f.provider.setResponses([f.reply("等待中"), ctx => {
			received = JSON.stringify(ctx).includes("核查回报");
			return f.reply("已核对结果");
		}, f.reply("总结")]);
		panel.act({ enabled: true, objective: "核查回报", revision: panel.props().revision });
		await until(() => panel.props().note.startsWith("等待"));
		assert.equal(f.inputs.length, 0);
		assert.equal(f.states().length, 1);
		f.activity[kind] = false;
		await f.session.sendCustomMessage({ customType: kind === "subagentsActive" ? "pi-web:subagent-notification" : "pi-web:wakeup-notification", content: "任务回报", display: true }, { triggerTurn: true });
		await until(() => f.notices().length === 2 && f.session.isIdle);
		assert.equal(f.inputs.length, 1);
		assert.equal(received, true);
		assert.match(f.inputs[0].results.join(""), /任务回报/);
		assert.equal(panel.props().enabled, false);
		await panel.close();
	} finally { f.dispose(); }
});

test("总结期间排队的用户消息不继承总结限制", async () => {
	const f = await setup(new HostSandbox());
	try {
		const { session, provider, reply, call } = f;
		let clean = false;
		f.answers.push("stop");
		provider.setResponses([reply("结果"), async () => {
			await session.followUp("检查新请求");
			return reply("已总结");
		}, ctx => {
			clean = !JSON.stringify(ctx).includes("只输出本次工作总结");
			return reply([call("fixture", {})], { stopReason: "toolUse" });
		}, reply("新请求结果")]);
		await session.prompt("/goal 核实");
		await until(() => f.effects() === 1 && session.isIdle);
		assert.equal(clean, true);
		assert.equal(f.inputs.length, 1);
	} finally { f.dispose(); }
});

test("唤醒的临时目标在关闭后不再注入，不吞掉宿主工具结果", async () => {
	const f = await setup(new HostSandbox());
	try {
		const panel = await f.openPanel();
		const { reply, call, provider } = f;
		const targetSeen: boolean[] = [];
		f.activity.wakeupsPending = true;
		provider.setResponses([reply("稍后"), ctx => {
			targetSeen.push(JSON.stringify(ctx).includes("等待目标"));
			panel.act({ enabled: false, revision: panel.props().revision });
			return reply([call("fixture", {})], { stopReason: "toolUse" });
		}, ctx => {
			targetSeen.push(JSON.stringify(ctx).includes("等待目标"));
			return reply("已返回");
		}]);
		panel.act({ enabled: true, revision: panel.props().revision, objective: "等待目标" });
		await until(() => panel.props().note.startsWith("等待"));
		f.activity.wakeupsPending = false;
		await f.session.sendCustomMessage({ customType: "pi-web:wakeup-notification", content: "回报", display: true }, { triggerTurn: true });
		assert.deepEqual(targetSeen, [true, false]);
		assert.equal(f.effects(), 1);
		assert.equal(f.inputs.length, 0);
		await panel.close();
	} finally { f.dispose(); }
});

test("宿主状态未知不得当作空闲", async () => {
	const f = await setup(new HostSandbox());
	try {
		f.activity.wakeupsPending = null;
		f.provider.setResponses([f.reply("结果")]);
		await f.session.prompt("/goal 核实");
		await until(() => f.states().length === 2);
		assert.equal(f.states().at(-1)?.enabled, false);
		assert.deepEqual(f.inputs, []);
	} finally { f.dispose(); }
});

for (const action of ["新输入", "宿主停止", "用户关闭", "新增后台工作"]) test(`分类期间${action}使旧结果失效`, async () => {
	const f = await setup(new HostSandbox());
	let release!: (value: string) => void;
	try {
		f.answers.push(new Promise<string>(resolve => { release = resolve; }), "stop");
		f.provider.setResponses([f.reply("准备继续"), f.reply("已收到新要求"), f.reply("总结")]);
		await f.session.prompt("/goal 测试");
		await until(() => f.inputs.length === 1);
		if (action === "宿主停止") f.stop();
		if (action === "用户关闭") await f.session.prompt("/goal off");
		if (action === "新增后台工作") f.activity.subagentsActive = true;
		if (action === "新输入") await f.session.prompt("只提供建议");
		release("continue");
		if (action === "新输入") {
			await until(() => f.notices().includes("tsgw:goal-summary"));
			assert.equal(f.inputs[1].user, "只提供建议");
		}
		await delay(40);
		assert.ok(!f.notices().includes("tsgw:goal-continue"));
		assert.equal(f.states().at(-1)?.enabled, action === "新增后台工作");
	} finally { release?.("stop"); f.dispose(); }
});
