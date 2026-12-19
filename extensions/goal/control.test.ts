import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { HostSandbox } from "#tsgw/host-test-support.test";
import { setup } from "./host-test-support.test.ts";
import type { Goal } from "./state.ts";

type Fixture = Awaited<ReturnType<typeof setup>>;
function proof(f: Fixture, tool: string) {
	const e = f.session.sessionManager.getBranch().find(entry => entry.type === "message" &&
		entry.message.role === "toolResult" && entry.message.toolName === tool);
	assert.ok(e);
	return e.id;
}

test("明确授权并恢复只接管当前主运行，可核实已完成事项后结束而不重复操作", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const { reply, call, set, provider, session } = f;
		const path = join(box.cwd, "receipt.txt");
		await writeFile(path, "原审阅已通过");
		provider.setResponses([set({ status: "blocked", note: "需核实原审阅" })]);
		const blocked = await f.run();
		assert.equal(blocked?.status, "blocked");
		for (const source of ["extension", "custom", "query", "quote"]) {
			provider.setResponses([set({ status: "active" }), reply("没有操作")]);
			if (source === "extension") await session.sendUserMessage("授权并恢复");
			else if (source === "custom") await session.sendCustomMessage({ customType: "other", content: "授权并恢复", display: true }, { triggerTurn: true });
			else await session.prompt(source === "query" ? "现在什么状态？" : "解释‘授权并恢复’的含义", { source: "rpc" });
			assert.deepEqual(f.latest(), blocked);
		}
		const runner = session.extensionRunner;
		let confirms = 0;
		runner.setUIContext({ ...runner.getUIContext(), confirm: async (_title, detail) => {
			confirms++;
			return !!detail?.includes("需核实原审阅") && detail.includes("授权并恢复");
		} }, "tui");
		provider.setResponses([
			reply([call("goal_get", {})], { stopReason: "toolUse" }),
			set({ status: "active" }),
			reply([call("read", { path })], { stopReason: "toolUse" }),
			set({ checked: "本次只读核实审阅结果已存在" }),
			() => set({ status: "completed", note: "已核实", evidence: [proof(f, "read")] })(),
		]);
		await session.prompt("授权并恢复", { source: "rpc" });
		assert.equal(confirms, 1);
		assert.equal(f.latest()?.status, "completed", f.latest()?.note);
		assert.equal(f.effects(), 0);
		assert.deepEqual(box.blocked, []);
	} finally { f.session.dispose(); box.restore(); }
});

test("查询后计量不导致业务修订过期，旧修订不能覆盖，面板与模型只接管一次", async () => {
	const box = new HostSandbox();
	const f = await setup(box, undefined, 10);
	try {
		const { reply, call, set, provider } = f;
		let observed: Goal | undefined;
		provider.setResponses([
			() => { observed = f.latest(); return reply([call("goal_get", {})], { stopReason: "toolUse" }); },
			() => set({ rev: observed!.rev, note: "有效进展", next: "核对" })(),
			reply([call("fixture", {})], { stopReason: "toolUse" }),
			() => set({ rev: observed!.rev, status: "blocked", note: "过期写入" })(),
			() => {
				assert.equal(f.latest()?.note, "有效进展");
				return set({ status: "blocked", note: "等待授权" })();
			},
		]);
		const g = await f.run();
		assert.equal(g?.status, "blocked");
		assert.ok(observed);
		assert.equal(g.used, 50);
		assert.equal(g.rev, observed.rev + 2);
		assert.equal(g.note, "等待授权");
		const panel = await f.openPanel();
		let accepted = 0;
		provider.setResponses([set({ status: "active" }), () => {
			accepted++;
			assert.equal(f.latest()?.phase, "checking");
			assert.match(panel.act("resume", { rev: g.rev }).error, /状态已变化/);
			return set({ status: "blocked", note: "等待" })();
		}]);
		await f.session.prompt("恢复执行", { source: "rpc" });
		assert.equal(f.latest()?.note, "等待");
		assert.equal(accepted, 1);
		await panel.close();
	} finally { f.session.dispose(); box.restore(); }
});

test("纯查询保留等待及授权，恢复子代理的旧通知不能接管", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const { provider, reply, call, set, session } = f;
		provider.setResponses([reply([call("background_fixture", {})], { stopReason: "toolUse" }),
			set({ status: "waiting", job: "job" }), reply([call("goal_get", {})], { stopReason: "toolUse" }), reply("等待中"),
			reply([call("Agent", { resume: "job" })], { stopReason: "toolUse" }), set({ status: "waiting", job: "job" }),
			set({ status: "blocked", note: "需手动核实" }), reply("迟到通知")]);
		const g = await f.run();
		assert.equal(g?.status, "waiting");
		await session.prompt("目前进展如何？");
		assert.deepEqual(f.latest(), g);
		const notify = () => session.sendCustomMessage({ customType: "pi-web:subagent-notification", content: "原执行返回", display: true,
			details: { sessionId: "job", createdAt: "start", completedAt: "end" } }, { triggerTurn: true });
		await notify();
		const blocked = f.latest();
		assert.equal(blocked?.status, "blocked");
		assert.equal(blocked.pending, "job");
		await notify();
		assert.deepEqual(f.latest(), blocked);
	} finally { f.session.dispose(); box.restore(); }
});

test("核查条目或证据不匹配时保留未决事项，不允许继续写入", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const { reply, call, set, provider } = f;
		const panel = await f.openPanel();
		const path = join(box.cwd, "other.txt");
		await writeFile(path, "无关材料");
		provider.setResponses([reply([call("background_fixture", {})], { stopReason: "toolUse" }),
			set({ status: "blocked", note: "核实外部结果" }),
			reply([call("read", { path })], { stopReason: "toolUse" }),
			() => set({ checked: [{ item: "另一个任务", result: "已读取", evidence: proof(f, "read") }] })(),
			reply([call("fixture", {})], { stopReason: "toolUse" })]);
		panel.act("create", { objective: "核查" });
		for (let i = 0; i < 120 && (f.latest()?.status === "active" || !f.session.isIdle); i++) await delay(5);
		assert.equal(panel.act("resume", { confirmedJob: "job" }).goal?.phase, "checking");
		for (let i = 0; i < 120 && (f.latest()?.phase || !f.session.isIdle); i++) await delay(5);
		assert.equal(f.latest()?.status, "blocked");
		assert.equal(f.latest()?.pending, "job");
		assert.ok(f.session.messages.some(m => m.role === "toolResult" && m.toolName === "goal_set" && m.isError));
		assert.equal(f.effects(), 0);
		await panel.close();
	} finally { f.session.dispose(); box.restore(); }
});

test("前台子代理超时仍有待办，提前到达的结果清除最后一条登记", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const { reply, call, provider, session } = f;
		provider.setResponses([reply([call("Agent", {})], { stopReason: "toolUse" }),
			async () => {
				assert.equal(f.latest()?.pending, "job");
				await session.sendCustomMessage({ customType: "pi-web:subagent-notification", content: "已完成", display: true,
					details: { sessionId: "job", createdAt: "start", completedAt: "end" } }, { triggerTurn: true });
				return reply("现场核实");
			}, reply("等待确认")]);
		const g = await f.run();
		assert.equal(g?.status, "blocked");
		assert.ok(!g.pending);
		assert.equal(session.messages.filter(m => m.role === "custom" && m.customType === "pi-web:subagent-notification").length, 1);
	} finally { f.session.dispose(); box.restore(); }
});

test("重复查询不能延长停滞窗口", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		f.provider.setResponses([1, 2, 3].map(() => f.reply([f.call("goal_get", {})], { stopReason: "toolUse" })));
		assert.equal((await f.run())?.status, "blocked");
		assert.equal(f.session.messages.filter(m => m.role === "toolResult" && m.toolName === "goal_get").length, 2);
	} finally { f.session.dispose(); box.restore(); }
});

test("保留审批不能由模型移除，查询不作废已有验收证据", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const panel = await f.openPanel();
		const { reply, call, set, provider } = f;
		provider.setResponses([reply([call("fixture", {})], { stopReason: "toolUse" }),
			() => set({ status: "completed", manual: false, evidence: [proof(f, "fixture")] })(),
			() => set({ status: "completed", evidence: [proof(f, "fixture")] })(),
			reply([call("goal_get", {})], { stopReason: "toolUse" }), reply("待确认")]);
		panel.act("create", { objective: "保留审批", manual: true });
		for (let i = 0; i < 100 && (f.latest()?.status === "active" || !f.session.isIdle); i++) await delay(5);
		assert.equal(f.latest()?.reason, "review");
		assert.ok(f.session.messages.some(m => m.role === "toolResult" && m.toolName === "goal_set" && m.isError));
		await f.session.prompt("检查验收项");
		assert.equal(panel.act("approve").goal?.status, "completed");
		await panel.close();
	} finally { f.session.dispose(); box.restore(); }
});

test("后续失败时拒绝此前的成功结果", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const { reply, call, set, provider } = f;
		provider.setResponses([reply([call("fixture", {})], { stopReason: "toolUse" }),
			reply([call("read", { path: join(box.cwd, "missing") })], { stopReason: "toolUse" }),
			() => set({ status: "completed", evidence: [proof(f, "fixture")] })()]);
		assert.equal((await f.run())?.status, "blocked");
		assert.ok(f.session.messages.some(m => m.role === "toolResult" && m.toolName === "goal_set" && m.isError));
	} finally { f.session.dispose(); box.restore(); }
});

for (const budget of [20, 21]) test(`完成当轮先计量再提交，累计上限 ${budget}`, async () => {
	const box = new HostSandbox();
	const f = await setup(box, undefined, 10);
	try {
		const panel = await f.openPanel();
		f.provider.setResponses([f.reply([f.call("fixture", {})], { stopReason: "toolUse" }),
			() => f.set({ status: "completed", note: "已核实", evidence: [proof(f, "fixture")] })()]);
		panel.act("create", { objective: "验证", budget });
		for (let i = 0; i < 120 && f.latest()?.status === "active"; i++) await delay(5);
		assert.equal(f.latest()?.used, 20);
		assert.equal(f.latest()?.status, budget === 20 ? "blocked" : "completed");
		assert.equal(f.latest()?.evidence.length, 1);
		if (budget === 20) assert.equal(f.latest()?.reason, "limited");
		await panel.close();
	} finally { f.session.dispose(); box.restore(); }
});

test("旧版检查点逐态重载，保留人工审批、用量、证据和未决作业，不发新请求", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const sm = f.session.sessionManager;
		let calls = 0;
		f.provider.setResponses([() => { calls++; return f.reply("不可自动恢复"); }]);
		const states = { starting: "paused", checking: "paused", active: "paused", waiting: "paused", blocked: "blocked",
			paused: "paused", interrupted: "paused", limited: "blocked", review: "blocked", complete: "completed", cancelled: "cancelled" };
		for (const [status, expected] of Object.entries(states)) {
			sm.appendCustomEntry("tsgw:goal:v1", { id: status, rev: 8, session: sm.getSessionId(), cwd: sm.getCwd(), status,
				objective: "旧任务", criteria: ["旧条件"], budget: 88, used: 23, evidence: ["旧结果"], pending: "job", updated: 1, started: 1, note: "旧记录" });
			await f.session.reload();
			const panel = await f.openPanel();
			const g = panel.act("newer").goal;
			assert.equal(g?.id, status);
			assert.equal(g.status, expected);
			assert.equal(g.manual, true);
			assert.deepEqual([g.used, g.budget, g.pending, g.evidence], [23, 88, "job", ["旧结果"]]);
			await panel.close();
		}
		sm.appendCustomEntry("tsgw:goal:v1", { id: "missing", rev: 4, session: sm.getSessionId(), cwd: sm.getCwd(),
			objective: "缺少用量", criteria: ["旧条件"], status: "blocked", updated: 2, note: "不完整记录" });
		await f.session.reload();
		const panel = await f.openPanel();
		const snapshot = panel.act("resume");
		assert.match(snapshot.error, /用量/);
		assert.equal(snapshot.goal?.pending, "旧记录未决事项未知");
		await panel.close();
		assert.equal(calls, 0);
	} finally { f.session.dispose(); box.restore(); }
});
