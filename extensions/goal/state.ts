import { randomUUID } from "node:crypto";
import { open } from "node:fs/promises";
import type { ExtensionContext, ExtensionAPI } from "@earendil-works/pi-coding-agent";

const ENTRY = "tsgw:goal:v1";
export const labels = {
	starting: "待启动", checking: "恢复核查中", active: "执行中", waiting: "等待中", blocked: "阻塞", paused: "已暂停", interrupted: "已中断",
	limited: "预算耗尽", review: "待验收", complete: "已完成", cancelled: "已取消",
};
export type Status = keyof typeof labels;
export type Goal = {
	id: string; session: string; cwd: string; rev: number; status: Status;
	objective: string; criteria: string[]; budget: number; used: number; note: string;
	started: number; updated: number; job?: string; pending?: string; evidence: string[];
};
export type Action = { id: string; rev: number; action: string; objective?: string; criteria?: string; budget?: number; confirmedJob?: string };
export type View = {
	goal?: Goal; label: string; model: string; error: string; history: string[]; older: boolean; page: number;
};
export const ended = (g: Goal) => g.status === "complete" || g.status === "cancelled";
export const live = (g: Goal) => ["starting", "checking", "active", "waiting"].includes(g.status);
export const exhausted = (g: Goal) => g.budget > 0 && g.used >= g.budget;

type Manager = ExtensionContext["sessionManager"];
function records(manager: Manager) {
	return manager.getEntries().flatMap(entry => {
		if (entry.type !== "custom" || entry.customType !== ENTRY) return [];
		const goal = entry.data as Goal;
		return goal.session === manager.getSessionId() && goal.cwd === manager.getCwd() ? [{ goal, entry }] : [];
	});
}

export function newGoal(manager: Manager, objective: string, criteria = "", budget = 0): Goal {
	const checks = criteria.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
	if (!objective.trim() || objective.length > 3000 || criteria.length > 2000 || checks.length > 12)
		throw new Error("请填写目标（最多 3000 字），验收条件最多 12 项、共 2000 字。");
	if (!Number.isSafeInteger(budget) || budget < 0) throw new Error("Token 预算须为非负整数。");
	return {
		id: randomUUID(), session: manager.getSessionId(), cwd: manager.getCwd(), rev: 0, status: "active",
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
	private manager!: Manager;
	private pi: ExtensionAPI;
	constructor(pi: ExtensionAPI) { this.pi = pi; }

	load(manager: Manager) {
		this.manager = manager;
		this.error = "";
		const saved = records(manager);
		const last = saved.at(-1);
		this.history = saved.filter(r => r.goal.id === last?.goal.id).map(r => r.goal);
		this.goal = last?.goal;
		this.detached = !!last && !ended(last.goal) && !manager.getBranch().some(e => e.id === last.entry.id);
		if (this.detached) this.error = "目标属于其他分支，请回到最新检查点。";
		if (this.goal && live(this.goal)) this.goal = { ...this.goal, status: "interrupted", note: "执行已中断，请核实现场后恢复。" };
		this.verified = false;
	}

	save(next: Goal) {
		if (this.detached || this.error) throw new Error(this.error);
		const goal = { ...next, rev: next.rev + 1, updated: Date.now() };
		try {
			this.pi.appendEntry(ENTRY, goal);
			if (goal.status === "checking" || this.goal?.status === "starting") this.verified = false;
			if (goal.id !== this.goal?.id) {
				this.history = [];
				this.verified = false;
			}
			this.history.push(goal);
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
					let latest: Goal | undefined;
					for await (const line of handle.readLines()) {
						if (!line.includes(ENTRY)) continue;
						const entry = JSON.parse(line);
						if (entry.type === "custom" && entry.customType === ENTRY && entry.data?.session === goal.session)
							latest = entry.data;
					}
					if (this.goal !== goal) return;
					if (latest?.id === goal.id && latest.rev === goal.rev && latest.status === goal.status) {
						this.verified = true;
						return;
					}
				} finally { await handle.close(); }
			}
		} catch { /* 统一停止，避免泄露会话路径。 */ }
		this.error = "无法确认目标已保存，已停止推进。";
		throw new Error(this.error);
	}

	view(ctx: ExtensionContext, page: number): View {
		const goal = this.goal;
		const end = Math.max(0, this.history.length - page * 6);
		return {
			goal, label: goal ? labels[goal.status] : "新建目标", error: this.error,
			model: ctx.model?.id ?? "未选择", page, older: end > 6,
			history: this.history.slice(Math.max(0, end - 6), end).reverse().map(g =>
				`${new Date(g.updated).toLocaleString("zh-CN")} · ${labels[g.status]} · ${g.note.slice(0, 200)}`),
		};
	}
}
