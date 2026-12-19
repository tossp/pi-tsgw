import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import type { ExtensionContext, ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const ENTRY = "tsgw:goal:v2";
const LEGACY = "tsgw:goal:v1";
export const labels = {
	active: "执行中", waiting: "等待中", blocked: "阻塞", paused: "已暂停", completed: "已完成", cancelled: "已取消",
};
export type Status = keyof typeof labels;
export type Goal = {
	id: string; session: string; cwd: string; rev: number; status: Status;
	phase?: "starting" | "checking"; reason?: "review" | "limited" | "interrupted" | "user" | "model";
	next?: string; checks?: string[]; unknownUsage?: boolean; manual: boolean; objective: string; criteria: string[]; budget: number; used: number; note: string;
	started: number; updated: number; job?: string; pending?: string; evidence: string[];
};
export type Action = { id: string; rev: number; action: string; objective?: string; criteria?: string; budget?: number; confirmedJob?: string; manual?: boolean };
export type View = {
	goal?: Goal; label: string; model: string; error: string; history: string[]; older: boolean; page: number;
};
export const ended = (g: Goal) => g.status === "completed" || g.status === "cancelled";
export const live = (g: Goal) => !!g.phase || g.status === "active" || g.status === "waiting";
export const exhausted = (g: Goal) => g.budget > 0 && g.used >= g.budget;
export function label(g: Goal) {
	if (g.phase) return g.phase === "starting" ? "待启动" : "恢复核查中";
	if (g.reason === "review") return "待验收";
	if (g.reason === "limited") return "预算耗尽";
	if (g.reason === "interrupted") return "已中断";
	return labels[g.status];
}

type Manager = ExtensionContext["sessionManager"];
function migrate(data: Goal): Goal {
	const unknownUsage = !Number.isSafeInteger(data.budget) || !Number.isSafeInteger(data.used);
	const goal = { ...data, manual: true, unknownUsage, used: data.used ?? 0, budget: data.budget ?? 0,
		evidence: data.evidence ?? [], pending: data.pending || data.job || (data.pending === undefined ? "旧记录未决事项未知" : undefined) };
	switch (String(data.status)) {
		case "complete": return { ...goal, status: "completed" };
		case "review": return { ...goal, status: "blocked", reason: "review" };
		case "limited": return { ...goal, status: "blocked", reason: "limited" };
		case "starting": case "checking": case "interrupted": return { ...goal, status: "paused", reason: "interrupted" };
		default: return goal;
	}
}
function records(manager: Manager) {
	return manager.getEntries().flatMap(entry => {
		if (entry.type !== "custom" || ![ENTRY, LEGACY].includes(entry.customType)) return [];
		const data = entry.data as Goal;
		if (data.session !== manager.getSessionId() || data.cwd !== manager.getCwd()) return [];
		return [{ goal: entry.customType === LEGACY ? migrate(data) : data, entry }];
	});
}

export function newGoal(manager: Manager, objective: string, criteria = "", budget = 0, manual = false): Goal {
	const checks = criteria.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
	if (!objective.trim() || objective.length > 3000 || criteria.length > 2000 || checks.length > 12)
		throw new Error("请填写目标（最多 3000 字），验收条件最多 12 项、共 2000 字。");
	if (!Number.isSafeInteger(budget) || budget < 0) throw new Error("Token 预算须为非负整数。");
	return {
		id: randomUUID(), session: manager.getSessionId(), cwd: manager.getCwd(), rev: 0, status: "active", manual,
		objective: objective.trim(), criteria: checks.length ? checks : [objective.trim()], budget, used: 0,
		started: Date.now(), updated: Date.now(), note: "目标已创建", evidence: [],
	};
}

export class GoalStore {
	goal?: Goal;
	error = "";
	private detached = false;
	private verified = false;
	private history: Goal[] = [];
	private lastId?: string;
	private manager!: Manager;
	private pi: ExtensionAPI;
	constructor(pi: ExtensionAPI) { this.pi = pi; }

	load(manager: Manager) {
		this.manager = manager;
		this.error = "";
		const saved = records(manager);
		const last = saved.at(-1);
		this.history = saved.filter((r, i) => r.goal.id === last?.goal.id && r.goal.rev !== saved[i + 1]?.goal.rev).map(r => r.goal);
		this.goal = last?.goal;
		this.lastId = last?.entry.id;
		this.detached = !!last && !ended(last.goal) && !manager.getBranch().some(e => e.id === last.entry.id);
		if (this.detached) this.error = "目标属于其他分支，请回到最新检查点。";
		if (this.goal && live(this.goal))
			this.goal = { ...this.goal, status: "paused", reason: "interrupted", phase: undefined };
		this.verified = false;
	}

	save(next: Goal, metering = false) {
		if (this.detached || this.error) throw new Error(this.error);
		const goal = { ...next, rev: next.rev + Number(!metering), updated: Date.now() };
		if (goal.status !== "active" || goal.phase) goal.next = undefined;
		try {
			this.pi.appendEntry(ENTRY, goal);
			this.lastId = this.manager.getLeafId() ?? undefined;
			if (goal.phase === "checking" && this.goal?.phase !== "checking") this.verified = false;
			if (goal.id !== this.goal?.id) {
				this.history = [];
				this.verified = false;
			}
			if (metering && this.history.length) this.history[this.history.length - 1] = goal;
			else this.history.push(goal);
			this.goal = goal;
		} catch {
			this.error = "检查点写入失败，已停止推进。请检查会话存储后重新加载。";
			throw new Error(this.error);
		}
	}

	async checkDisk() {
		if (this.verified) return;
		const file = this.manager.getSessionFile();
		const goal = this.goal;
		try {
			// 空白会话的自定义条目可能只存在内存中。异步核对，避免同步重开并重建整个会话。
			if (file && goal) {
				const handle = await open(file, "r");
				try {
					let latest: string | undefined;
					for await (const line of handle.readLines()) {
						if (!line.includes(ENTRY)) continue;
						const entry = JSON.parse(line);
						if (entry.type === "custom" && entry.customType === ENTRY && entry.data?.session === goal.session)
							latest = entry.id;
					}
					if (this.goal !== goal) return;
					if (latest && latest === this.lastId) {
						this.verified = true;
						return;
					}
				} finally { await handle.close(); }
			}
		} catch { /* 统一停止，避免泄露会话路径。 */ }
		this.error = "无法确认目标已保存，已停止推进。";
		throw new Error(this.error);
	}

	approve(): Goal {
		const g = this.goal;
		if (!g || g.unknownUsage || g.reason !== "review" || g.phase || !g.criteria.length || g.criteria.length !== g.evidence.length || g.pending || exhausted(g))
			throw new Error("缺少有效验收条件或存在未决事项。");
		const branch = this.manager.getBranch();
		const last = branch.findIndex(e => e.id === this.lastId);
		if (last < 0 || branch.slice(last + 1).some(e => e.type === "message" && e.message.role === "toolResult" && e.message.toolName !== "goal_get"))
			throw new Error("验收申请后已有其他工具运行，请恢复并重新核实。");
		if (!g.evidence.every(ref => branch.some(e => e.id === ref.split(" · ").at(-1) && e.type === "message" &&
			e.message.role === "toolResult" && !e.message.isError && e.message.toolName !== "goal_get")))
			throw new Error("验收证据已不在当前分支，请恢复并重新验证。");
		return { ...g, status: "completed", reason: undefined, note: "用户已逐项确认验收。" };
	}

	view(ctx: ExtensionContext, page: number): View {
		const goal = this.goal;
		const end = Math.max(0, this.history.length - page * 6);
		return {
			goal, label: goal ? label(goal) : "新建目标", error: this.error,
			model: ctx.model?.id ?? "未选择", page, older: end > 6,
			history: this.history.slice(Math.max(0, end - 6), end).reverse().map(g =>
				`${new Date(g.updated).toLocaleString("zh-CN")} · ${label(g)} · ${g.note.slice(0, 200)}`),
		};
	}
}
