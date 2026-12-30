import type { ModelThinkingLevel } from "@earendil-works/pi-ai";

export interface CandidateKnowledge {
	readonly id: string;
	readonly level: ModelThinkingLevel;
	readonly suitability: string;
	readonly effort: string;

	readonly note: string;
}

export type AihotDomainScores = readonly [
	coding: number, research: number, professional: number, knowledge: number, blindPreference?: number,
];

// AIHOT 模型详情，2026-12-30 20:05（北京时间）。
// https://aihot.news/leaderboard.md · https://aihot.news/leaderboard/rules
// 领域分取各来源的代表配置，可能高于本地可用档位（如 Opus 5.5 的部分评测使用 Max）。
export const DELEGATION_MODEL_SCORES: Readonly<Partial<Record<string, AihotDomainScores>>> = {
	"gpt-6-luna": [61.1, 59.6, 60.2, 60.1, 58.3],
	// AIHOT 将 Hy4 flash 标为历史型号，实际可用性由宿主目录决定。
	"hy4-flash": [60.4, 57.8, 60.0, 54.9, 58.7],
	"glm-5.4": [65.7, 64.2, 66.3, 63.3, 66.5],
	"gpt-6.1-terra": [71.8, 71.7, 64.0, 68.6, 67.8],
	"gpt-6.2-sol": [73.1, 73.7, 67.3, 72.0, 70.5],
	// 官方 deepseek-flash 已指向 V4.1 Flash 1214：https://api-docs.deepseek.com/updates/#deepseek-v41-flash-1214-update
	"deepseek-flash": [69.1, 68.7, 68.8, 68.0, 68.8],
	"gpt-6.3-astra": [78.5, 77.7, 73.2, 78.1, 82.8],
	"gemini-helium": [73.5, 73.9, 72.7, 75.1, 73.2],
	"gemini-4-neon": [75.4, 74.4, 75.1, 78.8, 75.5],
	"gemini-4-carbon": [75.1, 74.8, 73.1, 75.2, 75.4],
	"claude-opus-5-5": [76.6, 72.5, 71.1, 73.1, 75.3],
	"claude-sonnet-5-5": [74.0, 71.3, 69.2, 71.1, 71.2],
};

// GPT-6 定位与选型依据（2026-10-27）：https://developers.openai.com/api/docs/guides/model-selection
// https://developers.openai.com/api/docs/guides/latest-model
// GPT-6.3 Astra 与 GPT-6.2 Sol 接替各自同系列旧候选，档位依据 vendors/openai.ts 的登记。
// 任务定位沿用同系列分工，不据此推断网关表现或跨厂商排名。
// 仅登记候选知识与档位；排列顺序不代表能力、推荐或派遣优先级。
export const DELEGATION_KNOWLEDGE: readonly CandidateKnowledge[] = [
	{
		id: "gpt-6-luna", level: "high",
		suitability: "范围明确的提取、分类、结构化摘要与局部修改",
		effort: "聚焦任务的 high 档",
		note: "适用于约束清楚、结果易验证的局部工作；开放式根因调查选择具备相应工程判断能力的候选。",
	},
	{
		id: "hy4-flash", level: "high",
		suitability: "范围明确的文本或图文资料提取、整理与核对",
		effort: "原生 high 档",
		note: "支持文本与图片输入；按实际输入和可核对的交付要求选用。",
	},
	// 档位和图像输入依据智谱 Coding Plan 文档与网关目录。
	{
		id: "glm-5.4", level: "low",
		suitability: "通用工程，范围清楚且易于验证的修改",
		effort: "原生 low 档",
		note: "可结合实际图片输入核对界面或截图。",
	},
	{
		id: "glm-5.4", level: "high",
		suitability: "需要常规工程判断的修改，或需要结合截图的界面工作",
		effort: "原生 high 档",
		note: "按任务所需的推理深度与可用输入选择。",
	},
	{
		id: "glm-5.4", level: "max",
		suitability: "需要较深推理的通用工程任务",
		effort: "原生 max 档",
		note: "复杂专项工作与正式审阅按各自要求选择。",
	},
	{
		id: "gpt-6-luna", level: "max",
		suitability: "范围明确且结果可验证的工程子任务，需要较深推理",
		effort: "聚焦任务的深思考档",
		note: "适用于范围明确的聚焦任务；开放式排障与跨模块架构判断选择具备相应能力的候选，档位按各型号含义评估。",
	},
	{
		// GPT 6.1 Terra：https://developers.openai.com/api/docs/models/gpt-6.1-terra
		// 官方页 2026-10-27 核验：reasoning 支持 none/low/medium(默认)/high/xhigh/max。
		// 官方规格与定位未经网关实测，不据此承诺延迟或长期工程能力。
		id: "gpt-6.1-terra", level: "medium",
		suitability: "视觉资料核对、界面操作、自然写作，以及范围明确的代码修复",
		effort: "medium 思考档",
		note: "适用于输入、要求与验收方法清晰的任务；视觉或界面任务配备实际图片输入或操作工具，开放式复杂编程按专门候选的适用条件选择。",
	},
	{
		id: "gpt-6.2-sol", level: "medium",
		suitability: "复杂编码与跨步骤专业交付，范围较清楚且允许迭代修订",
		effort: "medium 思考档",
		note: "适用于复杂工作中 medium 档可满足实际推理需求的任务。",
	},
	{
		id: "deepseek-flash", level: "max",
		suitability: "实现、代码修改、补充测试与问题调查",
		effort: "工程任务统一使用 max 档",
		note: "按任务适用性选择，并通过实际验收判断结果质量。",
	},
	{
		id: "gpt-6.2-sol", level: "high",
		suitability: "复杂编码、电脑操作与跨步骤专业交付，需要较深工程判断",
		effort: "较深思考档",
		note: "需要比 medium 更深的推理时选 high。",
	},
	{
		id: "gpt-6.2-sol", level: "xhigh",
		suitability: "复杂项目中需综合冲突证据、协调关联交付物的高难工作",
		effort: "更深思考档",
		note: "仅在高难任务确需更深推理时使用。",
	},
	{
		id: "gpt-6.3-astra", level: "high",
		suitability: "跨领域判断、较大不确定性或严格质量要求的工作，以及局部检查与定向复审",
		effort: "较深思考档",
		note: "此档用于上述任务；正式设计审阅默认使用 max。",
	},
	{
		id: "gpt-6.3-astra", level: "xhigh",
		suitability: "多源证据冲突、跨领域复杂分析与严格交付，以及定向复审",
		effort: "更深思考档",
		note: "此档用于上述任务；正式设计审阅默认使用 max。",
	},
	{
		id: "gpt-6.2-sol", level: "max",
		suitability: "复杂编码与专业项目中确需最深推理的高难交付",
		effort: "最高思考档",
		note: "仅在极难任务确需最深推理时使用。",
	},
	{
		id: "gpt-6.3-astra", level: "max",
		suitability: "高不确定性、跨领域且确需最深推理的严格交付，以及正式架构方案或设计文档的独立审阅",
		effort: "最高思考档",
		note: "正式架构或设计文档独立审阅的指定档位。",
	},
	{
		id: "gemini-helium", level: "high",
		suitability: "常规工程实现、代码分析、资料调研和多源信息整理",
		effort: "较深思考档",
		note: "适合目标明确、需要综合多份材料并核对结果的任务。",
	},
	{
		id: "gemini-helium", level: "xhigh",
		suitability: "跨模块实现、复杂调用链分析及多源证据交叉核验",
		effort: "更深思考档",
		note: "在依赖关系复杂或证据冲突需要更深推理时使用。",
	},
	{
		id: "gemini-4-neon", level: "high",
		suitability: "复杂工程、架构分析、科学问题和独立分析的高难工作",
		effort: "较深思考档",
		note: "适合需要较深推理和独立分析的复杂任务。",
	},
	{
		id: "gemini-4-neon", level: "xhigh",
		suitability: "多源证据冲突、复杂方案比较和需要更深推理的工作",
		effort: "更深思考档",
		note: "仅在任务确实需要更深推理时使用。"
	},
	{
		id: "gemini-4-carbon", level: "high",
		suitability: "数学科学、复杂工程、关键架构判断和高准确性要求的工作",
		effort: "最高可用思考档",
		note: "适合高价值、强推理和严格准确性要求的任务。"
	},
	{
		id: "claude-opus-5-5", level: "high",
		suitability: "复杂工程实现与重构、疑难故障分析、架构设计和独立代码审阅",
		effort: "当前登记的最高思考档",
		note: "适合需要权衡多项工程约束、判断根因或评估跨模块影响的任务。",
	},
	{
		id: "claude-sonnet-5-5", level: "high",
		suitability: "范围明确的工程实现、缺陷修复、代码阅读和局部审查",
		effort: "当前登记的最高思考档",
		note: "适合修改边界清楚、能够通过具体用例验证的任务。",
	},
];
