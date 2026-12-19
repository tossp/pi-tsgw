import assert from "node:assert/strict";
import { test } from "node:test";
import { HostSandbox } from "#tsgw/host-test-support.test";
import { setup, until } from "./host-test-support.test.ts";

test("自然语言开关只接受当前用户确认，扩展代发和拒绝均不启动", async () => {
	const f = await setup(new HostSandbox());
	try {
		const { session, provider, reply, call } = f;
		let accept = false, confirms = 0;
		const runner = session.extensionRunner;
		runner.setUIContext({ ...runner.getUIContext(), confirm: async () => { confirms++; return accept; } }, "tui");
		const ask = () => reply([call("goal_set", { enabled: true, objective: "检查" })], { stopReason: "toolUse" });
		provider.setResponses([ask(), reply("未开"), ask(), reply("拒绝"), ask(), reply("已完成"), reply("总结")]);
		f.answers.push("stop");
		await session.sendUserMessage("开启目标");
		assert.equal(confirms, 0);
		await session.prompt("开启目标", { source: "rpc" });
		assert.equal(confirms, 1);
		assert.equal(f.states().length, 0);
		accept = true;
		await session.prompt("开启目标", { source: "rpc" });
		await until(() => f.notices().includes("tsgw:goal-summary"));
		assert.equal(confirms, 2);
		assert.deepEqual(f.states().map(g => g.enabled), [true, false]);
	} finally { f.dispose(); }
});

test("混合调用整体拦截，不能顺带执行操作", async () => {
	const f = await setup(new HostSandbox());
	try {
		f.provider.setResponses([f.reply([f.call("fixture", {}), f.call("goal_set", { enabled: true, objective: "测试" })], { stopReason: "toolUse" })]);
		await f.session.prompt("开启");
		assert.equal(f.effects(), 0);
		assert.equal(f.states().length, 0);
	} finally { f.dispose(); }
});

test("旧面板操作无效，重载只保留正文，查询不追加记录", async () => {
	const f = await setup(new HostSandbox());
	try {
		const panel = await f.openPanel();
		const revision = panel.props().revision;
		f.activity.subagentsActive = true;
		f.provider.setResponses([f.reply("等待")]);
		panel.act({ revision, enabled: true, objective: "测试" });
		await until(() => panel.props().note.startsWith("等待"));
		panel.act({ revision, enabled: false });
		assert.ok(panel.props().error);
		assert.equal(panel.props().enabled, true);
		await panel.close();
		await f.session.reload();
		const reopened = await f.openPanel();
		assert.equal(reopened.props().objective, "测试");
		assert.equal(reopened.props().enabled, false);
		assert.equal(f.states().length, 1);
		await reopened.close();
	} finally { f.dispose(); }
});

test("返回原分支不加载另一分支的目标", async () => {
	const f = await setup(new HostSandbox());
	try {
		const sm = f.session.sessionManager;
		const first = sm.appendCustomEntry("tsgw:goal:v3", { enabled: true, objective: "原目标" });
		sm.appendCustomEntry("tsgw:goal:v3", { enabled: true, objective: "另一目标" });
		sm.branch(first);
		await f.session.reload();
		const panel = await f.openPanel();
		assert.equal(panel.props().objective, "原目标");
		assert.equal(panel.props().enabled, false);
		await panel.close();
	} finally { f.dispose(); }
});

for (const version of ["v1", "v2"]) test(`只读兼容 ${version}，保留用户条件和审批，忽略旧作业与用量`, async () => {
	const f = await setup(new HostSandbox());
	try {
		const sm = f.session.sessionManager;
		sm.appendCustomEntry(`tsgw:goal:${version}`, { objective: "原目标", criteria: ["通过测试"], status: "waiting", manual: true,
			session: sm.getSessionId(), cwd: sm.getCwd(), pending: "job", used: 60, budget: 50 });
		await f.session.reload();
		const panel = await f.openPanel();
		assert.equal(panel.props().enabled, false);
		assert.match(panel.props().objective, /原目标\n通过测试\n最终验收须由用户确认/);
		assert.doesNotMatch(JSON.stringify(panel.props()), /pending|job|budget|used/);
		assert.equal(f.states().length, 0);
		assert.equal(f.inputs.length, 0);
		await panel.close();
	} finally { f.dispose(); }
});
