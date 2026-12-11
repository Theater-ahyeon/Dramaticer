import type { LlmModelProbe, LlmModelRole } from "@dramaticer/core";

export interface RoleChoice {
	readonly value: LlmModelRole;
	readonly label: string;
	readonly fallback: string;
}

export const MODEL_ROLE_CHOICES: readonly RoleChoice[] = [
	{ value: "writer", label: "正文写作", fallback: "main" },
	{ value: "settler", label: "结算与抽取", fallback: "background" },
	{ value: "planner", label: "导演与条件判断", fallback: "background" },
	{ value: "judge", label: "评测裁判", fallback: "background" },
];

const SUPPORT_TEXT: Readonly<Record<string, string>> = {
	supported: "支持",
	unsupported: "不支持",
	unknown: "未知",
};

const STREAMING_TEXT: Readonly<Record<string, string>> = {
	streaming: "流式",
	buffered: "缓冲",
	unknown: "未知",
};

export interface ProbeRow {
	readonly label: string;
	readonly value: string;
}

/** 体检结果的中文展示行；密钥与请求细节不在这里出现。 */
export function describeProbe(probe: LlmModelProbe): readonly ProbeRow[] {
	return [
		{
			label: "流式",
			value: STREAMING_TEXT[probe.streaming] ?? probe.streaming,
		},
		{
			label: "函数调用",
			value: SUPPORT_TEXT[probe.functionCalling] ?? probe.functionCalling,
		},
		{ label: "思考", value: SUPPORT_TEXT[probe.thinking] ?? probe.thinking },
		{ label: "预填充", value: SUPPORT_TEXT[probe.prefill] ?? probe.prefill },
		{ label: "用量", value: SUPPORT_TEXT[probe.usage] ?? probe.usage },
		{
			label: "缓存统计",
			value: SUPPORT_TEXT[probe.cacheStats] ?? probe.cacheStats,
		},
		{
			label: "结构化输出",
			value:
				probe.structuredOutput === "function-call" ? "工具调用" : "文本标签",
		},
	];
}

const FIELD_LABELS: Readonly<Record<string, string>> = {
	id: "id",
	api: "接口类型",
	baseUrl: "服务地址",
	apiKeyEnv: "密钥变量",
	requestsPerMinute: "每分钟请求数",
	maxRetries: "重试次数",
	retryBaseDelayMs: "重试间隔",
	timeoutMs: "超时",
	cacheRetention: "缓存保鲜",
	autoContinueOnTruncation: "截断自动续写",
	vertexProject: "Vertex 项目 ID",
	vertexLocation: "Vertex 区域",
	vertexCredentialsPath: "Vertex 凭证路径",
	contextWindow: "上下文窗口",
	maxTokens: "输出上限",
	reasoning: "思考",
	enabled: "启用",
	channels: "渠道优先级",
	model: "模型名",
	dimensions: "向量维度",
	batchSize: "批大小",
};

const SECTION_LABELS: Readonly<Record<string, string>> = {
	channels: "渠道",
	models: "模型",
	embeddings: "嵌入提供方",
};

/** 服务端字段路径转成界面上的中文名字。 */
export function describeChannelsPath(path: string): string {
	const parts = path.split(".");
	if (parts[0] === "roles" && parts[1] !== undefined) {
		const choice = MODEL_ROLE_CHOICES.find((item) => item.value === parts[1]);
		return `岗位 ${choice?.label ?? parts[1]}`;
	}
	const section = parts[0] === undefined ? undefined : SECTION_LABELS[parts[0]];
	if (section !== undefined) {
		if (parts[1] === undefined) return section;
		const label = parts[2] === undefined ? "" : FIELD_LABELS[parts[2]];
		return label === undefined
			? `${section} ${parts[1]}`
			: `${section} ${parts[1]} 的${label}`;
	}
	return path;
}
