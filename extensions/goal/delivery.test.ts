import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { HostSandbox } from "#tsgw/host-test-support.test";
import { setup } from "./host-test-support.test.ts";

const notice = { customType: "pi-web:subagent-notification", content: "已完成", display: true,
	details: { sessionId: "job", createdAt: "start", completedAt: "end" } };

for (const failed of [true, false]) test(`主动取回终态清除作业，失败结果不能用于验收，failed=${failed}`, async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const { provider, session, reply, call, set } = f;
		provider.setResponses([
			reply([call("Agent", {})], { stopReason: "toolUse" }),
			reply([call("get_subagent_result", { failed })], { stopReason: "toolUse" }),
			() => {
				const ref = session.sessionManager.getBranch().find(e => e.type === "message" && e.message.role === "toolResult" && e.message.toolName === "get_subagent_result");
				assert.ok(ref);
				return set({ status: "completed", evidence: [ref.id] })();
			}, reply("核实失败"),
		]);
		const g = await f.run();
		assert.equal(g?.status, failed ? "blocked" : "completed");
		assert.ok(!g.pending);
		assert.equal(g.evidence.length, failed ? 0 : 1);
	} finally { f.session.dispose(); box.restore(); }
});

test("同一目标刚进入等待时收到排队结果，继续当前执行", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const { session, provider, reply, call, set } = f;
		provider.setResponses([reply([call("Agent", {})], { stopReason: "toolUse" }),
			async () => {
				await session.sendCustomMessage(notice, { triggerTurn: true, deliverAs: "followUp" });
				return set({ status: "waiting", job: "job" })();
			}, set({ status: "blocked", note: "已接续目标" })]);
		await f.run();
		assert.equal(f.latest()?.note, "已接续目标");
	} finally { f.session.dispose(); box.restore(); }
});

test("空闲匹配通知缺少变更工具时不注入目标指令", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const { session, provider, reply, call, set } = f;
		let owned: boolean | undefined;
		provider.setResponses([reply([call("Agent", {})], { stopReason: "toolUse" }), set({ status: "waiting", job: "job" }),
			ctx => { owned = JSON.stringify(ctx).includes("当前 Goal"); return reply("已收到"); }]);
		assert.equal((await f.run())?.status, "waiting");
		session.setActiveToolsByName(session.getActiveToolNames().filter(n => n !== "goal_set"));
		await session.sendCustomMessage(notice, { triggerTurn: true });
		assert.equal(owned, false);
		assert.equal(f.latest()?.status, "blocked");
	} finally { f.session.dispose(); box.restore(); }
});

test("等待期间普通对话写入，旧证据不能在返回后复用", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const path = join(box.cwd, "check.txt");
		await writeFile(path, "原始");
		const { session, provider, reply, call, set } = f;
		provider.setResponses([reply([call("Agent", {})], { stopReason: "toolUse" }),
			reply([call("read", { path })], { stopReason: "toolUse" }), set({ status: "waiting", job: "job" }),
			reply([call("write", { path, content: "变更" })], { stopReason: "toolUse" }), reply("已变更"),
			() => {
				const ref = session.sessionManager.getBranch().find(e => e.type === "message" && e.message.role === "toolResult" && e.message.toolName === "read");
				assert.ok(ref);
				return set({ status: "completed", evidence: [ref.id] })();
			}, reply("需要复核"),
		]);
		assert.equal((await f.run())?.status, "waiting");
		await session.prompt("写入新内容");
		assert.equal(f.latest()?.status, "waiting");
		await session.sendCustomMessage(notice, { triggerTurn: true });
		assert.equal(f.latest()?.status, "blocked");
		assert.ok(session.messages.some(m => m.role === "toolResult" && m.toolName === "goal_set" && m.isError));
	} finally { f.session.dispose(); box.restore(); }
});
