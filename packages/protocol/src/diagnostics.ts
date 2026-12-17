import type {
	SandboxBridgeCapability,
	StoryPluginProfileId,
} from "@dramaticer/core";
import type { WritingMode } from "./settings.js";

/** 全局用量统计按模型调用角色分项。 */
export type UsageStatsRole =
	| "writer"
	| "settler"
	| "planner"
	| "assistant"
	| "other";

/** 用量统计汇总口径（跨故事全局只读聚合，不含任何故事正文或敏感信息）。 */
export interface UsageStatsSummary {
	/** 正文写作调用次数（兼容旧口径）。 */
	readonly calls: number;
	/** 正文写作输入 token（兼容旧口径）。 */
	readonly promptTokens: number;
	/** 正文写作输出 token（兼容旧口径）。 */
	readonly completionTokens: number;
	/** 正文写作总 token（兼容旧口径）。 */
	readonly totalTokens: number;
	readonly cachedTokens: number;
	/** 渠道报告了缓存字段时的输入 token 分母，用于精确计算命中率。 */
	readonly cacheMeasuredPromptTokens: number;
	/** 实测前缀缓存命中率（0..1）；无渠道缓存上报时为 null。 */
	readonly cacheHitRate: number | null;
	/** 稳态前缀缓存命中率（0..1，排除每个 storyId + role 首次且 cachedTokens === 0 的冷启动调用）；无稳态样本时为 null。 */
	readonly steadyCacheHitRate: number | null;
	/** 平均首字延迟（毫秒）；无有效样本时为 null。 */
	readonly avgFirstTokenMs: number | null;
	/** 平均生成速度（tok/s）；无有效样本时为 null。 */
	readonly avgTokensPerSec: number | null;
	readonly backgroundCalls: number;
	readonly backgroundTokens: number;
	readonly assistantCalls: number;
	readonly assistantTokens: number;
	/** 全部角色（正文 + 后台 + 规划 + 助手 + 其他）总调用次数。 */
	readonly allCalls: number;
	/** 全部角色总输入 token。 */
	readonly allPromptTokens: number;
	/** 全部角色总输出 token。 */
	readonly allCompletionTokens: number;
	/** 全部角色总 token。 */
	readonly allTokens: number;
}

/** 按自然日（UTC `YYYY-MM-DD`）聚合的用量条目。 */
export interface UsageStatsDayEntry {
	readonly date: string;
	readonly calls: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly cachedTokens: number;
	/** 当日带缓存上报字段的输入 token 分母，用于精确核对按日命中率与节省量。 */
	readonly measuredPromptTokens: number;
	readonly cacheHitRate: number | null;
	readonly avgFirstTokenMs: number | null;
	readonly avgTokensPerSec: number | null;
	readonly backgroundCalls: number;
	readonly backgroundTokens: number;
	readonly assistantCalls: number;
	readonly assistantTokens: number;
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

/** 按模型调用角色（正文 / 记忆整理 / 规划 / 助手 / 其他）聚合的用量条目。 */
export interface UsageStatsRoleEntry {
	readonly role: UsageStatsRole;
	readonly calls: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly totalTokens: number;
	readonly cachedTokens: number;
	readonly cacheHitRate: number | null;
	/** 排除冷启动首轮（每个 storyId + role 首次且 cachedTokens === 0 的调用）后的稳态缓存命中率。 */
	readonly steadyCacheHitRate: number | null;
	readonly avgFirstTokenMs: number | null;
	readonly avgTokensPerSec: number | null;
}

/** `GET /api/stats/usage?days=30` 的响应视图。 */
export interface UsageStatsView {
	readonly days: number;
	readonly since: string;
	readonly generatedAt: string;
	/** 全部角色总调用次数。 */
	readonly totalCalls: number;
	/** 全部角色总输入 token。 */
	readonly totalInputTokens: number;
	/** 全部角色总输出 token。 */
	readonly totalOutputTokens: number;
	/** 全部角色总 token。 */
	readonly totalTokens: number;
	readonly totals: UsageStatsSummary;
	readonly byDay: readonly UsageStatsDayEntry[];
	readonly byModel: readonly UsageStatsModelEntry[];
	readonly byMode: readonly UsageStatsModeEntry[];
	readonly byRole: readonly UsageStatsRoleEntry[];
}

/** 单个故事单次主写手或后台调用的缓存观测采样点。 */
export interface StoryCacheHistoryPoint {
	readonly id: string;
	readonly nodeId: string | null;
	readonly floorNo: number | null;
	readonly createdAt: string;
	readonly role: UsageStatsRole;
	readonly promptTokens: number;
	readonly cachedTokens: number | null;
	readonly cacheHitRate: number | null;
	readonly prefixStabilityRate: number | null;
	readonly rebuildReason: string | null;
	readonly degradationReason: string | null;
	readonly degraded: boolean;
}

/** 从 Trace 与缓存元数据中提炼的断缓存原因聚合项。 */
export interface StoryCacheBreakReason {
	readonly code: string;
	readonly label: string;
	readonly count: number;
}

/** `GET /api/stories/:id/cache-history` 的只读响应视图。 */
export interface StoryCacheHistoryView {
	readonly storyId: string;
	readonly limit: number;
	readonly totalMeasuredCalls: number;
	readonly totalPromptTokens: number;
	readonly totalCachedTokens: number;
	/** 累计缓存命中免重复输入的 Token 数。 */
	readonly savedInputTokens: number;
	readonly avgCacheHitRate: number | null;
	readonly avgPrefixStabilityRate: number | null;
	readonly points: readonly StoryCacheHistoryPoint[];
	readonly topBreakReasons: readonly StoryCacheBreakReason[];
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

/** 近期 Trace 脱敏摘要（不含 nodeId、storyId、正文预览或本机路径，守 I2）。 */
export interface DiagnosticsTraceSummaryItem {
	readonly createdAt: string;
	readonly turnMode: string;
	readonly profile: string;
	readonly totalTokens: number;
	readonly cachedTokens: number | null;
	readonly durationMs: number | null;
	readonly degraded: boolean;
}

export interface DiagnosticsHealthCounts {
	readonly pending: number;
	readonly running: number;
	readonly done: number;
	readonly failed: number;
	readonly discarded: number;
	readonly stale: number;
	readonly sandboxRejectionsTotal: number;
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
	readonly healthCounts: DiagnosticsHealthCounts;
	readonly recentTraceSummaries: readonly DiagnosticsTraceSummaryItem[];
	readonly channels: DiagnosticsChannelsSummary;
	readonly plugins: {
		readonly globalSwitches: Readonly<Record<string, boolean>>;
		readonly activePluginIds: readonly string[];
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

/** W1-M2 卡片导入兼容三层诊断等级。 */
export type CardCompatTier = "tier1_ok" | "tier2_limited" | "tier3_blocked";

/** W1-M2 三套常用运行档位（映射到底层 Cordis StoryPluginProfileId）。 */
export type StoryCompatProfileId =
	| "next-gen-native"
	| "native-brain-st-ui"
	| "st-full-compat";

export type CompatActionHintKind =
	| "authorize-sandbox"
	| "trust-public-assets"
	| "configure-channel"
	| "switch-profile";

export interface CompatActionHint {
	readonly kind: CompatActionHintKind;
	readonly label: string;
	readonly description: string;
	readonly targetProfileId?: StoryCompatProfileId;
	readonly capability?: SandboxBridgeCapability;
	readonly domains?: readonly string[];
}

export interface CompatUnsupportedItem {
	readonly code: string;
	readonly title: string;
	readonly detail: string;
	readonly severity: "info" | "warning" | "blocking";
}

/** `GET /api/stories/:id/diagnostics` 与热切换档位后的三层诊断卡视图。 */
export interface StoryCompatDiagnosticView {
	readonly storyId: string;
	readonly tier: CardCompatTier;
	readonly tierLabel: string;
	readonly summaryLines: readonly string[];
	readonly currentProfileId: StoryCompatProfileId;
	readonly rawCordisProfileId: StoryPluginProfileId | null;
	/** 与 scopeRevision 同次解析的生效值；旧服务仅返回 sandboxEnabled。 */
	readonly resolvedPlugins?: readonly {
		readonly id: string;
		readonly enabled: boolean;
	}[];
	readonly recommendedProfileId: StoryCompatProfileId;
	readonly scopeRevision: number;
	readonly hasCardFrontend: boolean;
	readonly sandboxEnabled: boolean;
	readonly regexRuleCount: number;
	readonly scriptCount: number;
	readonly unsupportedItems: readonly CompatUnsupportedItem[];
	readonly actionHints: readonly CompatActionHint[];
	readonly pendingPublicDomains: readonly string[];
	readonly pendingApiDomains: readonly string[];
	readonly missingCapabilities: readonly SandboxBridgeCapability[];
	readonly channelsConfigured: boolean;
	readonly updatedAt: string;
}

/** `PUT /api/stories/:id/diagnostics/profile` 热切换请求体。 */
export interface SwitchStoryCompatProfileRequest {
	readonly profileId: StoryCompatProfileId;
}
