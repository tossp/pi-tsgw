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
	// hy4-flash 已于 2026-12-24 静默升级为 Hy4.1 flash，AIHOT 尚无对应新版评分，按约定留空。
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
		effort: "较深思考",
		note: "适用于约束清楚、结果易验证的局部工作。",
	},
	{
		id: "gpt-6-luna", level: "max",
		suitability: "范围明确且结果可验证、但推理步骤较多的聚焦子任务",
		effort: "最高思考",
		note: "同型号中推理最深的一档；不用于开放式跨模块架构判断。",
	},
	{
		id: "hy4-flash", level: "high",
		suitability: "范围明确的文本或图文资料提取、整理与核对",
		effort: "较深思考",
		note: "适合目标清楚、结果易核对的轻量资料处理任务。",
	},
	// 档位和图像输入依据智谱 Coding Plan 文档与网关目录。
	{
		id: "glm-5.4", level: "low",
		suitability: "通用工程与范围清楚、易于验证的修改",
		effort: "轻量思考",
		note: "适合改动局部、步骤直接的常规任务。",
	},
	{
		id: "glm-5.4", level: "high",
		suitability: "需要常规工程判断的修改、排查与界面核对",
		effort: "较深思考",
		note: "适合多步骤改动或需要结合上下文验证的常规任务。",
	},
	{
		id: "glm-5.4", level: "max",
		suitability: "依赖关系较复杂的通用工程任务",
		effort: "最高思考",
		note: "同型号中推理最深的一档，适合跨文件修改与较深排查。",
	},
	{
		// GPT 6.1 Terra：https://developers.openai.com/api/docs/models/gpt-6.1-terra
		// 官方页 2026-10-27 核验：reasoning 支持 none/low/medium(默认)/high/xhigh/max。
		// 官方规格与定位未经网关实测，不据此承诺延迟或长期工程能力。
		id: "gpt-6.1-terra", level: "medium",
		suitability: "视觉核对、界面操作、日常文案与常规代码修复",
		effort: "中等思考",
		note: "适合输入、目标与验收方法清晰的常规任务。",
	},
	{
		id: "deepseek-flash", level: "max",
		suitability: "代码实现、修改、补充测试与问题调查",
		effort: "最高思考",
		note: "适合常规工程实现与故障排查。",
	},
	{
		id: "gpt-6.2-sol", level: "medium",
		suitability: "工程编码与跨步骤专业交付",
		effort: "中等思考",
		note: "适合边界较清楚、允许迭代修订的工程任务。",
	},
	{
		id: "gpt-6.2-sol", level: "high",
		suitability: "复杂编码、工具操作与跨步骤专业交付",
		effort: "较深思考",
		note: "适合需要权衡多文件约束或连续工具调用的复杂任务。",
	},
	{
		id: "gpt-6.2-sol", level: "xhigh",
		suitability: "复杂项目中需协调关联交付物与长链路修改的工作",
		effort: "更深思考",
		note: "适合依赖复杂、需要跨模块一致性验证的高难工程任务。",
	},
	{
		id: "gpt-6.2-sol", level: "max",
		suitability: "复杂编码与专业项目中的深度多步交付",
		effort: "最高思考",
		note: "同型号中推理最深的一档，适合长链路、多轮约束的复杂工程交付。",
	},
	{
		id: "gpt-6.3-astra", level: "high",
		suitability: "高难编码、科研分析、跨领域判断与严格质量要求的工作",
		effort: "较深思考",
		note: "适合涉及多领域约束、复杂工程权衡或对准确性要求较高的任务。",
	},
	{
		id: "gpt-6.3-astra", level: "xhigh",
		suitability: "多源证据冲突、复杂系统推导与跨领域深度分析",
		effort: "更深思考",
		note: "适合证据存在矛盾或状态约束复杂、需要多角度交叉核验的任务。",
	},
	{
		id: "gpt-6.3-astra", level: "max",
		suitability: "高不确定性、跨领域架构决策与极高严谨度要求的任务",
		effort: "最高思考",
		note: "同型号中推理最深的一档，适合全局权衡与高风险综合分析。",
	},
	{
		id: "gemini-helium", level: "high",
		suitability: "工程实现、代码分析、资料调研与专业文档整理",
		effort: "较深思考",
		note: "适合需要综合多份材料、代码与文档并核对结果的任务。",
	},
	{
		id: "gemini-helium", level: "xhigh",
		suitability: "跨模块实现、复杂调用链分析与多源证据交叉核验",
		effort: "更深思考",
		note: "同型号中推理最深的一档，适合依赖关系复杂或证据冲突的深入核验。",
	},
	{
		id: "gemini-4-neon", level: "high",
		suitability: "复杂工程、架构分析、专业文档写作、科学问题与综合调研",
		effort: "较深思考",
		note: "适合需要跨领域综合判断、专业写作与独立分析的复杂任务。",
	},
	{
		id: "gemini-4-neon", level: "xhigh",
		suitability: "复杂方案比较、多约束权衡与高难综合判断",
		effort: "更深思考",
		note: "同型号中推理最深的一档，适合多方案对比或冲突约束下的深度分析。",
	},
	{
		id: "gemini-4-carbon", level: "high",
		suitability: "数学科学、复杂工程、关键架构判断与高准确性任务",
		effort: "较深思考（本型号最高可用档）",
		note: "适合强推理、严谨推导和严格准确性要求的任务。",
	},
	{
		id: "claude-opus-5-5", level: "high",
		suitability: "复杂工程实现与重构、疑难故障分析与架构设计",
		effort: "较深思考（本型号最高可用档）",
		note: "适合需要权衡多项工程约束、定位深层根因或评估跨模块影响的任务。",
	},
	{
		id: "claude-sonnet-5-5", level: "high",
		suitability: "工程实现、缺陷修复、代码分析与模块级改造",
		effort: "较深思考（本型号最高可用档）",
		note: "适合需求清晰、可通过具体用例验证的工程开发与改造任务。",
	},
];
