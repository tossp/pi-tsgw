import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { HostSandbox } from "#tsgw/host-test-support.test";
import { setup } from "./host-test-support.test.ts";

test("输入预检期间取消，延迟返回的目标不能执行工具", async () => {
	const box = new HostSandbox();
	let release!: () => void;
	const pending = new Promise<void>(resolve => { release = resolve; });
	let started = false;
	const f = await setup(box, pi => pi.on("input", async e => {
		if (e.source === "extension") {
			started = true; await pending;
			return { action: "transform", text: `前缀 ${e.text} 后缀` };
		}
	}));
	try {
		const panel = await f.openPanel();
		f.provider.setResponses([f.reply([f.call("fixture", {})], { stopReason: "toolUse" })]);
		panel.act("create", { objective: "取消演示" });
		for (let i = 0; !started && i < 100; i++) await delay(5);
		assert.ok(started);
		assert.equal(panel.act("cancel").goal?.status, "cancelled");
		release();
		await delay(50);
		assert.equal(f.effects(), 0);
		assert.equal(f.latest()?.status, "cancelled");
		await panel.close();
	} finally { release(); f.session.dispose(); box.restore(); }
});

test("恢复核查前禁止写入，后台受理不能作为验收证据", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const panel = await f.openPanel();
		const { reply, call, set } = f;
		f.provider.setResponses([
			reply([call("background_fixture", {})], { stopReason: "toolUse" }),
			() => {
				const entry = f.session.sessionManager.getEntries().find(e => e.type === "message" && e.message.role === "toolResult");
				return set({ status: "completed", manual: true, note: "仅受理", evidence: [entry?.id ?? ""] })();
			},
			set({ status: "blocked", note: "需核实后台结果" }),
			reply([call("fixture", {})], { stopReason: "toolUse" }), reply("无法核实"),
		]);
		panel.act("create", { objective: "核实结果" });
		for (let i = 0; i < 100 && f.latest()?.status !== "blocked"; i++) await delay(5);
		assert.equal(f.latest()?.status, "blocked");
		assert.equal(f.effects(), 0);
		assert.match(panel.act("resume").error, /核实后台作业/);
		assert.equal(panel.act("resume", { confirmedJob: "job" }).goal?.phase, "checking");
		for (let i = 0; i < 100 && (f.latest()?.phase || !f.session.isIdle); i++) await delay(5);
		assert.equal(f.latest()?.phase, undefined);
		assert.equal(f.latest()?.pending, "job");
		assert.ok(f.session.messages.some(m => m.role === "toolResult" && m.toolName === "fixture" && m.isError));
		assert.equal(f.latest()?.status, "blocked");
		assert.equal(f.effects(), 0);
		await panel.close();
	} finally { f.session.dispose(); box.restore(); }
});

test("自然语言确认创建后首次保存失败不再调模型或执行工具", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const panel = await f.openPanel();
		await panel.close();
		const manager = f.session.sessionManager;
		const append = manager.appendCustomEntry.bind(manager);
		let attempted = false, extra = false;
		manager.appendCustomEntry = (key, data) => {
			if (key === "tsgw:goal:v2") { attempted = true; throw new Error("合成写盘失败"); }
			return append(key, data);
		};
		f.provider.setResponses([
			f.reply([f.call("goal_set", { objective: "合成任务" })], { stopReason: "toolUse" }),
			() => { extra = true; return f.reply([f.call("fixture", {})], { stopReason: "toolUse" }); },
		]);
		await f.session.prompt("请创建长期目标，完成离线验证");
		assert.ok(attempted);
		assert.equal(extra, false);
		assert.equal(f.effects(), 0);
	} finally { f.session.dispose(); box.restore(); }
});

test("验收后修改实现，即使决策返回合法 completed 也不能用旧证据批准", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const { reply, call, set } = f;
		f.provider.setResponses([
			reply([call("fixture", {})], { stopReason: "toolUse" }),
			() => {
				const result = f.session.sessionManager.getEntries().find(e => e.type === "message" && e.message.role === "toolResult");
				return set({ status: "completed", manual: true, note: "检查通过", evidence: [result?.id ?? ""] })();
			},
			reply([call("write", { path: join(box.cwd, "implementation.txt"), content: "修订后" })], { stopReason: "toolUse" }), reply("已修改"),
		]);
		assert.equal((await f.run())?.reason, "review");
		await f.session.prompt("修改实现");
		assert.equal(await readFile(join(box.cwd, "implementation.txt"), "utf8"), "修订后");
		// 仅在隔离测试里把决策建议交给现有审批入口，生产仍由用户审批。
		const { chooseWithChat } = await import("#tsgw/decision/choices");
		const registry = { streamSimple: () => ({ result: async () => ({
			stopReason: "stop", content: [{ type: "text", text: '{"decision":"completed"}' }],
		}) }) } as unknown as Parameters<typeof chooseWithChat>[0];
		const verdict = await chooseWithChat(registry, { ...f.session.model!, api: "openai-responses" }, {
			state: { changedAfterTest: true }, questions: { decision: { type: "choice", instructions: "判断是否完成",
				criteria: { completed: "完成", continue: "继续验证" } } },
		}, { name: "review_test", instructions: "按证据判断", signal: new AbortController().signal, timeoutMs: 1000, onUsage() {} });
		assert.equal(verdict?.decision, "completed");
		const panel = await f.openPanel();
		if (verdict?.decision === "completed") assert.match(panel.act("approve").error, /重新核实/);
		assert.equal(f.latest()?.reason, "review");
		await panel.close();
	} finally { f.session.dispose(); box.restore(); }
});

test("无关通知运行期间排入匹配通知，不接管其他运行", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const { session, provider, reply, call, set } = f;
		const ownership: boolean[] = [];
		provider.setResponses([
			reply([call("background_fixture", {})], { stopReason: "toolUse" }),
			set({ status: "waiting", job: "job", note: "等待" }),
			async ctx => {
				ownership.push(JSON.stringify(ctx).includes("当前 Goal"));
				await session.sendCustomMessage({ customType: "pi-web:subagent-notification", content: "后台返回", display: true,
					details: { sessionId: "job", createdAt: "start", completedAt: "end" } }, { deliverAs: "steer", triggerTurn: true });
				return reply("普通任务");
			},
			ctx => { ownership.push(JSON.stringify(ctx).includes("当前 Goal")); return reply("已收到"); },
		]);
		const waiting = await f.run();
		assert.equal(waiting?.status, "waiting");
		await session.sendCustomMessage({ customType: "other", content: "无关通知", display: true }, { triggerTurn: true });
		assert.deepEqual(ownership, [false, false]);
		assert.equal(f.latest()?.status, "blocked");
		assert.equal(f.latest()?.used, waiting?.used);
	} finally { f.session.dispose(); box.restore(); }
});

test("只读核查完成后可以启动后台作业并进入等待", async () => {
	const box = new HostSandbox();
	const f = await setup(box);
	try {
		const { provider, reply, call, set } = f;
		const panel = await f.openPanel();
		const path = join(box.cwd, "check.txt");
		await writeFile(path, "检查点");
		provider.setResponses([
			reply("等待用户确认"),
			reply([call("read", { path })], { stopReason: "toolUse" }),
			set({ checked: "现场已核实" }),
			reply([call("background_fixture", {})], { stopReason: "toolUse" }),
			set({ status: "waiting", job: "job", note: "等待" }),
		]);
		panel.act("create", { objective: "核实后等待" });
		for (let i = 0; i < 100 && f.latest()?.status !== "blocked"; i++) await delay(5);
		assert.equal(panel.act("resume").goal?.phase, "checking");
		for (let i = 0; i < 100 && f.latest()?.status !== "waiting"; i++) await delay(5);
		assert.equal(f.latest()?.status, "waiting", f.latest()?.note);
		assert.equal(f.latest()?.pending, "job");
		await panel.close();
	} finally { f.session.dispose(); box.restore(); }
});

for (const reload of [false, true]) {
	test(`后台结果只接续当前等待目标，重载=${reload}`, async () => {
		const box = new HostSandbox();
		let fixture: Awaited<ReturnType<typeof setup>> | undefined;
		try {
			fixture = await setup(box);
			const { session, provider, call, reply, run, set } = fixture;
			const ownership: boolean[] = [];
			provider.setResponses([
				reply([call("background_fixture", {})], { stopReason: "toolUse" }),
				set({ status: "waiting", job: "job", note: "等待结果" }),
				...Array.from({ length: 3 }, () => (ctx: unknown) => {
					const owned = JSON.stringify(ctx).includes("当前 Goal");
					ownership.push(owned);
					return owned ? set({ status: "blocked", note: "等待确认" })() : reply("已记录");
				}),
			]);
			assert.equal((await run())?.status, "waiting");
			if (reload) await session.reload();
			for (const createdAt of ["other", "start", "start"]) {
				await session.sendCustomMessage({ customType: "pi-web:subagent-notification", content: "合成通知", display: true,
					details: { sessionId: "job", createdAt, completedAt: "end" } }, { triggerTurn: true });
			}
			assert.deepEqual(ownership, [false, !reload, false]);
			assert.deepEqual(box.blocked, []);
		} finally { fixture?.session.dispose(); box.restore(); }
	});
}

for (const name of ["明确下一步只追加一次", "混合调用不得写入", "等待用户验收", "无关对话不接管目标"]) {
	test(`Goal 主会话：${name}`, async () => {
		const box = new HostSandbox();
		let fixture: Awaited<ReturnType<typeof setup>> | undefined;
		try {
			fixture = await setup(box);
			const { provider, run, session, effects, reply, call, set } = fixture;
			let requests = 0;
			const inputs: string[] = [];
			provider.setResponses(Array.from({ length: 4 }, () => ctx => {
				requests++;
				inputs.push(JSON.stringify(ctx));
				if (name === "明确下一步只追加一次" && requests === 1) return set({ next: "核对结果", note: "已定位" })();
				if (name === "混合调用不得写入") return reply([call("fixture", {}), call("goal_set", { status: "blocked", note: "混合" })], { stopReason: "toolUse" });
				if (name === "等待用户验收") {
					if (requests === 1) return reply([call("fixture", {})], { stopReason: "toolUse" });
					const result = session.sessionManager.getEntries().find(e => e.type === "message" && e.message.role === "toolResult");
					return set({ status: "completed", manual: true, note: "检查通过", evidence: [result?.id ?? ""] })();
				}
				return reply("合成收尾");
			}));
			const g = await run();
			assert.ok(g);
			assert.match(inputs[0], /当前 Goal/);
			if (name === "等待用户验收") {
				assert.equal(g.reason, "review", g.note);
				assert.equal(g.evidence.length, 1);
				assert.equal(effects(), 1);
			} else {
				assert.equal(g.status, "blocked", g.note);
				assert.equal(effects(), 0);
			}
			if (name === "等待用户验收") assert.equal(requests, 2);
			else assert.equal(requests, name === "明确下一步只追加一次" ? 3 : 1);
			if (name === "无关对话不接管目标") {
				await session.prompt("解释另一个问题");
				assert.equal(requests, 2);
				assert.doesNotMatch(inputs.at(-1)!, /当前 Goal/);
				assert.equal(session.getActiveToolNames().includes("goal_set"), true);
				assert.equal(fixture.latest()?.rev, g.rev);
				provider.setResponses([reply([call("fixture", {}), call("goal_set", { note: "迟到" })], { stopReason: "toolUse" })]);
				await session.prompt("普通聊天混合调用");
				assert.equal(effects(), 0);
			}
		} finally { fixture?.session.dispose(); box.restore(); }
	});
}
