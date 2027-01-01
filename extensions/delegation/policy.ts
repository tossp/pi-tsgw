import type {
	Api,
	ClassifierContext,
	Model,
	ModelThinkingLevel,
} from "@earendil-works/pi-ai";
import { type AihotDomainScores, type CandidateKnowledge } from "./knowledge.ts";

const TSGW_PROVIDER = "tsgw";

export const DELEGATION_KINDS = [
	"inspect",
	"implement",
	"debug",
	"design_review",
	"dual_review",
] as const;

type DelegationKind = (typeof DELEGATION_KINDS)[number];

const KIND_CRITERIA = {
	inspect: "资料核对、检索、代码阅读、局部审查或非正式检查，以信息核验或局部意见为主要交付物",
	implement: "代码实现、修改、补充测试或文档写作",
	debug: "调查故障、定位根因并形成修复建议",
	design_review: "明确要求独立审阅架构方案或正式设计文档，以审阅结论为主要交付物",
	dual_review: "明确要求对同一份材料进行两次独立复核（同时满足正式审阅时优先归为此类）",
} satisfies Record<DelegationKind, string>;

export interface DelegationCandidate {
	key: string;
	/** provider/id:level */
	model: string;
	provider: string;
	id: string;
	level: ModelThinkingLevel;
	instructions: string;
	scores?: AihotDomainScores;
}

function modelScoreTable(candidates: readonly DelegationCandidate[]): string[] {
	const byModel = new Map<string, AihotDomainScores>();
	for (const { id, scores } of candidates) {
		if (scores) byModel.set(id, scores);
	}
	if (!byModel.size) return [];
	return [
		"AIHOT 领域分按型号列出，同一型号的不同思考档位共用一组分数；前四列为任务领域分，`真人盲选` 仅作综合偏好参考，不用于审阅门槛；榜单分数取代表配置，可能高于本地可用档位。",
		"| 型号 | 编程 | 科研 | 专业办公 | 知识问答 | 真人盲选 |",
		"| --- | --- | --- | --- | --- | --- |",
		...Array.from(byModel, ([id, scores]) => {
			const domains = Array.from({ length: 5 }, (_, index) => scores[index]?.toFixed(1) ?? "—");
			return `| ${[id, ...domains].join(" | ")} |`;
		}),
	];
}

/**
 * 将候选知识与宿主可用目录、会话范围和支持档位取交集；只接受 tsgw 文本聊天模型。
 * 型号与档位仅来自传入的候选知识，目录或 scope 不能补入未登记组合。
 */
export function buildDelegationCandidates(
	knowledge: readonly CandidateKnowledge[],
	models: readonly Model<Api>[],
	supportedLevels: (model: Model<Api>) => readonly ModelThinkingLevel[],
	scope: readonly { model: Pick<Model<Api>, "provider" | "id">; thinkingLevel?: ModelThinkingLevel }[] = [],
	scoresByModel: Readonly<Partial<Record<string, AihotDomainScores>>> = {},
): DelegationCandidate[] {
	const available = new Map<string, Model<Api>>();
	for (const model of models) {
		if (model.provider !== TSGW_PROVIDER) continue;
		if (model.type !== undefined && model.type !== "chat") continue;
		if (!model.input.includes("text")) continue;
		if (!available.has(model.id)) available.set(model.id, model);
	}

	const candidates: DelegationCandidate[] = [];
	for (const row of knowledge) {
		const model = available.get(row.id);
		if (!model) continue;
		if (!supportedLevels(model).includes(row.level)) continue;
		if (scope.length && !scope.some(entry => entry.model.provider === model.provider &&
			entry.model.id === row.id && (!entry.thinkingLevel || entry.thinkingLevel === row.level))) continue;
		candidates.push({
			key: `option_${candidates.length}`,
			model: `${model.provider}/${row.id}:${row.level}`,
			provider: model.provider,
			id: row.id,
			level: row.level,
			instructions: `模型：${row.id}，思考档位：${row.level}，输入：${model.input.includes("image") ? "文本、图片" : "文本"}。任务适用性：${row.suitability}。思考投入：${row.effort}。${row.note}`,
			scores: scoresByModel[row.id],
		});
	}
	return candidates;
}

const KIND_INSTRUCTIONS =
	"依据主要交付物选择任务类别。同时要求两次独立复核与正式设计审阅时优先归入 dual_review；" +
	"架构方案或正式设计文档已拆分好的单次独立审阅归入 design_review；代码、提示词或局部改动的单次审查归入 inspect。";

const SELECTION_GUIDELINES = [
	"根据任务类型、交付要求、输入能力和领域评分选择适用的模型与思考档位。",
	"仅在明确要求独立审阅架构方案或正式设计文档时，按以下顺序筛选：先按原任务在编程／科研／专业办公／知识问答四列中的所属领域及最低够用候选的领域分确定基准分，将审核门槛设为基准分加 6 分；在对应领域评分达到该门槛、满足适用条件且具备审阅所需思考深度（不因材料短降档，避免落入轻量档）的可用候选中任选适用项，不要求选最高分；若无候选达标，则选择该领域评分最高且满足适用条件与思考深度的可用候选。",
	"普通任务比较候选时，AIHOT 评分相差 3 分以内视为无显著差异；此规则不用于正式审阅门槛判断或最高分回退。",
].join("");

const GUIDE_CONSTRAINTS =
	"用户显式指定的模型与档位优先执行；指定项不可用或信息不足以判断时先核实，不自行替换。" +
	"若原任务要求双审，须拆分为两次独立复核分别显式指定 Agent.model 调用，勿将双审原样重复派发。";

const SELECTION_INSTRUCTIONS =
	"从下方候选中选择一个 key。" +
	"优先级：若任务明确要求两次独立复核（dual_review），选择 unresolved；若任务明确要求本次执行使用特定模型与档位（不含待处理材料中被提及或被审查的型号名），优先匹配该项，不可用时选择 unresolved。" +
	SELECTION_GUIDELINES +
	"设计正文位于 input_files 时按已给出的任务描述评估领域与基准；仅当没有匹配候选、可用候选均不具备基本胜任能力，或任务目标与范围完全缺失以致无法判断时选择 unresolved，交回主代理处理。";

/** 只呈现本次有效候选，说明直接复用提交分类器的材料，不回查静态知识补行。 */
export function buildDelegationGuide(candidates: readonly DelegationCandidate[] | undefined): string {
	if (candidates === undefined) return "本次未完成有效候选核验，请先检查目录读取和宿主状态。";
	if (!candidates.length) return "当前没有符合策略的可选模型，请先检查模型目录、会话范围和已登记档位。";
	const scoreTable = modelScoreTable(candidates);
	return [
		"选型指导（本次已核验的有效候选）",
		SELECTION_GUIDELINES,
		GUIDE_CONSTRAINTS,
		...(scoreTable.length ? ["", ...scoreTable, ""] : []),
		"从下方候选表选择符合任务与约束的档位，将首列完整值（provider/modelId:level）填入 Agent.model；单次任务保留原任务参数并在既有授权内直接调用 Agent，双审按两次独立复核分别调用。无匹配项或约束不清时先查证。",
		"| 模型与思考档位（Agent.model） | 适用条件与思考投入 |",
		"| --- | --- |",
		...candidates.map(candidate => `| ${candidate.model} | ${candidate.instructions} |`),
	].join("\n");
}

/**
 * 构造一次分类调用所需的上下文：state 只包含调用方已给出的任务与元数据，
 * 不读取文件、历史或会话内容；kind 与 selection 在同一组问题中回答。
 */
export function buildDelegationContext(
	input: {
		prompt: string;
		description?: string;
		subagent_type?: string;
		input_files?: string[];
		run_in_background?: boolean;
	},
	candidates: readonly DelegationCandidate[],
): ClassifierContext {
	const task: Record<string, string | boolean | string[]> = { prompt: input.prompt };
	if (input.description !== undefined) task.description = input.description;
	if (input.subagent_type !== undefined) task.subagent_type = input.subagent_type;
	if (input.input_files !== undefined) task.input_files = [...input.input_files];
	if (input.run_in_background !== undefined) task.run_in_background = input.run_in_background;

	const selectionCriteria: Record<string, string> = {};
	for (const candidate of candidates) selectionCriteria[candidate.key] = candidate.instructions;
	selectionCriteria.unresolved = "需要双审、明确指定的执行模型不可用、没有胜任候选或任务目标完全缺失无法判断时选择。";

	return {
		state: { task },
		questions: {
			kind: {
				type: "choice",
				instructions: KIND_INSTRUCTIONS,
				criteria: { ...KIND_CRITERIA },
			},
			selection: {
				type: "choice",
				instructions: [SELECTION_INSTRUCTIONS, ...modelScoreTable(candidates)].join("\n"),
				criteria: selectionCriteria,
			},
		},
	};
}

/** 校验候选键、档位和双审交接约束。 */
export function resolveDelegationKeys(
	kind: unknown,
	selection: unknown,
	candidates: readonly DelegationCandidate[],
): DelegationCandidate | undefined {
	if (typeof kind !== "string" || !(DELEGATION_KINDS as readonly string[]).includes(kind)) return undefined;
	if (kind === "dual_review" || selection === "unresolved") return undefined;
	const selected = candidates.find(candidate => candidate.key === selection);
	if (!selected) return undefined;
	return selected;
}
