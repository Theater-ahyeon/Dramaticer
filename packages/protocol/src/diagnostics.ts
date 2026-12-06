import type { WritingMode } from "./settings.js";

/** 用量统计汇总口径（跨故事全局只读聚合，不含任何故事正文或敏感信息）。 */
export interface UsageStatsSummary {
	readonly calls: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly totalTokens: number;
	readonly cachedTokens: number;
	/** 渠道报告了缓存字段时的输入 token 分母，用于精确计算命中率。 */
	readonly cacheMeasuredPromptTokens: number;
	/** 实测前缀缓存命中率（0..1）；无渠道缓存上报时为 null。 */
	readonly cacheHitRate: number | null;
	/** 平均首字延迟（毫秒）；无有效样本时为 null。 */
	readonly avgFirstTokenMs: number | null;
	/** 平均生成速度（tok/s）；无有效样本时为 null。 */
	readonly avgTokensPerSec: number | null;
	readonly backgroundCalls: number;
	readonly backgroundTokens: number;
}

/** 按自然日（UTC `YYYY-MM-DD`）聚合的用量条目。 */
export interface UsageStatsDayEntry {
	readonly date: string;
	readonly calls: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly cachedTokens: number;
	readonly cacheHitRate: number | null;
	readonly avgFirstTokenMs: number | null;
	readonly avgTokensPerSec: number | null;
	readonly backgroundCalls: number;
	readonly backgroundTokens: number;
}

/** 按模型与渠道聚合的用量条目。 */
export interface UsageStatsModelEntry {
	readonly model: string;
	readonly channel: string | null;
	readonly calls: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly cachedTokens: number;
	readonly cacheHitRate: number | null;
	readonly avgFirstTokenMs: number | null;
	readonly avgTokensPerSec: number | null;
}

/** 按写法（快速 / 规划 / 深度）聚合的用量条目。 */
export interface UsageStatsModeEntry {
	readonly mode: WritingMode;
	readonly calls: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly cachedTokens: number;
	readonly cacheHitRate: number | null;
	readonly avgFirstTokenMs: number | null;
	readonly avgTokensPerSec: number | null;
}

/** `GET /api/stats/usage?days=30` 的响应视图。 */
export interface UsageStatsView {
	readonly days: number;
	readonly since: string;
	readonly generatedAt: string;
	readonly totals: UsageStatsSummary;
	readonly byDay: readonly UsageStatsDayEntry[];
	readonly byModel: readonly UsageStatsModelEntry[];
	readonly byMode: readonly UsageStatsModeEntry[];
}

/** 脱敏渠道拓扑摘要（严禁包含密钥、环境变量值或完整含参 URL）。 */
export interface DiagnosticsChannelTopologyItem {
	readonly id: string;
	readonly api: string;
	/** 仅保留脱敏主机名或端口（不含路径参数与认证信息）。 */
	readonly host: string | null;
	readonly apiKeyConfigured: boolean;
	readonly timeoutMs: number;
	readonly maxRetries: number;
}

export interface DiagnosticsChannelsSummary {
	readonly configured: boolean;
	/** 配置解析失败时的脱敏错误摘要（已剥离绝对路径与环境变量值）。 */
	readonly configError: string | null;
	readonly channelCount: number;
	readonly modelCount: number;
	readonly embeddingCount: number;
	readonly channels: readonly DiagnosticsChannelTopologyItem[];
	readonly roles: Readonly<Record<string, string | null>>;
	readonly warningsCount: number;
}

/** 后台任务近期失败的脱敏分类统计（不含原始正文、故事名或绝对路径）。 */
export interface DiagnosticsJobErrorCategory {
	readonly kind: string;
	readonly errorType: string;
	readonly count: number;
	readonly lastOccurredAt: string;
}

export interface DiagnosticsSandboxRejectionCategory {
	readonly kind: string;
	readonly reasonCategory: string;
	readonly count: number;
}

/**
 * `GET /api/diagnostics/bundle` 的响应视图。
 * 严守 I2：绝不包含故事标题、角色卡名、楼层正文、台账内容、API 密钥、环境变量值或绝对用户路径。
 */
export interface DiagnosticsBundleView {
	readonly format: "dramaticer-diagnostics-bundle";
	readonly bundleVersion: 1;
	readonly generatedAt: string;
	readonly sanitized: true;
	readonly app: {
		readonly version: {
			readonly major: number;
			readonly minor: number;
			readonly patch: number;
		};
		readonly schemaVersion: number;
		readonly latestSchemaVersion: number;
	};
	readonly runtime: {
		readonly nodeVersion: string;
		readonly platform: string;
		readonly arch: string;
		readonly osRelease: string;
		readonly uptimeSeconds: number;
		readonly memoryRssMb: number;
		readonly memoryHeapUsedMb: number;
	};
	readonly database: {
		readonly storyCount: number;
		readonly archivedStoryCount: number;
		readonly nodeCount: number;
		readonly traceCount: number;
	};
	readonly channels: DiagnosticsChannelsSummary;
	readonly plugins: {
		readonly globalSwitches: Readonly<Record<string, boolean>>;
	};
	readonly backgroundJobs: {
		readonly counts: Readonly<Record<string, number>>;
		readonly recentErrorCategories: readonly DiagnosticsJobErrorCategory[];
	};
	readonly sandboxRejections: {
		readonly total: number;
		readonly byKind: Readonly<Record<string, number>>;
		readonly byReason: readonly DiagnosticsSandboxRejectionCategory[];
	};
	readonly usageSummary30d: UsageStatsSummary;
}
