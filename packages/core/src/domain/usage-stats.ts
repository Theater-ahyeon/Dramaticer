import { createTokenEstimator } from "../tokens.js";
import type { LlmMessage, LlmUsage } from "./llm.js";

/** 全局用量统计按模型调用角色分项的封闭枚举（领域中性，严守 I1 / I15）。 */
export const LLM_USAGE_ROLES = [
	"writer",
	"settler",
	"planner",
	"assistant",
	"other",
] as const;

export type LlmUsageRole = (typeof LLM_USAGE_ROLES)[number];

const LLM_USAGE_ROLE_SET: ReadonlySet<string> = new Set(LLM_USAGE_ROLES);

export function isLlmUsageRole(value: unknown): value is LlmUsageRole {
	return typeof value === "string" && LLM_USAGE_ROLE_SET.has(value);
}

/** 写法口径（与协议层 `WritingMode` 同构，独立于 L2/L3）。 */
export type UsageWritingMode = "fast" | "plan" | "deep";

export function isUsageWritingMode(value: unknown): value is UsageWritingMode {
	return value === "fast" || value === "plan" || value === "deep";
}

/** 单次模型调用落库输入（严守 I2：不含故事标题、角色名、楼层正文或任何凭据）。 */
export interface LlmUsageEventInput {
	readonly createdAt?: string | number;
	readonly role: LlmUsageRole;
	/** 内部来源分类（如 `turn`、`rewrite`、`scene_log`、`plan_phase`、`assistant`、`worldsmith`）。 */
	readonly source: string;
	/** 前台正文写法；非正文调用省略或传 null。 */
	readonly mode?: UsageWritingMode | null;
	readonly model: string;
	readonly channel?: string | null;
	/** 本条记录对应的实际模型请求次数；默认 1。 */
	readonly calls?: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly totalTokens?: number;
	/** 渠道明确报告缓存命中字段时的命中 token 数；未报告时为 null。 */
	readonly cachedTokens?: number | null;
	readonly firstTokenMs?: number | null;
	readonly durationMs?: number | null;
	/** true 表示渠道未回报用量，由本地 token 估算器兜底补齐。 */
	readonly estimated?: boolean;
	/** 可选幂等去重键（例如 `trace:<nodeId>`），仅内部去重使用，绝不对外暴露。 */
	readonly sourceRef?: string | null;
	/** 关联的后台任务行 id（用于与旧 `background_jobs` 汇总列去重）。 */
	readonly backgroundJobId?: number | null;
	/** 可选内部故事/会话归属标识（仅用于稳态缓存命中率排除首轮冷启动，绝不对外暴露，严守 I2）。 */
	readonly storyId?: string | null;
}

export interface LlmUsageEventRecord {
	readonly id: number;
	readonly createdAt: string;
	readonly role: LlmUsageRole;
	readonly source: string;
	readonly mode: UsageWritingMode | null;
	readonly model: string;
	readonly channel: string | null;
	readonly calls: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly totalTokens: number;
	readonly cachedTokens: number | null;
	readonly firstTokenMs: number | null;
	readonly durationMs: number | null;
	readonly estimated: boolean;
}

export interface QueryUsageStatsOptions {
	readonly days?: number;
	readonly nowMs?: number;
	readonly storyId?: string;
}
export interface CoreUsageStatsSummary {
	readonly calls: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly totalTokens: number;
	readonly cachedTokens: number;
	readonly cacheMeasuredPromptTokens: number;
	readonly cacheHitRate: number | null;
	/** 排除冷启动首轮（每个 storyId + role 首次且 cachedTokens === 0 的调用）后的稳态缓存命中率。 */
	readonly steadyCacheHitRate: number | null;
	readonly avgFirstTokenMs: number | null;
	readonly avgTokensPerSec: number | null;
	readonly backgroundCalls: number;
	readonly backgroundTokens: number;
	readonly assistantCalls: number;
	readonly assistantTokens: number;
	readonly allCalls: number;
	readonly allPromptTokens: number;
	readonly allCompletionTokens: number;
	readonly allTokens: number;
}

export interface CoreUsageStatsDayEntry {
	readonly date: string;
	readonly calls: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly cachedTokens: number;
	readonly measuredPromptTokens: number;
	readonly cacheHitRate: number | null;
	readonly avgFirstTokenMs: number | null;
	readonly avgTokensPerSec: number | null;
	readonly backgroundCalls: number;
	readonly backgroundTokens: number;
	readonly assistantCalls: number;
	readonly assistantTokens: number;
}

export interface CoreUsageStatsModelEntry {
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

export interface CoreUsageStatsModeEntry {
	readonly mode: UsageWritingMode;
	readonly calls: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly cachedTokens: number;
	readonly cacheHitRate: number | null;
	readonly avgFirstTokenMs: number | null;
	readonly avgTokensPerSec: number | null;
}

export interface CoreUsageStatsRoleEntry {
	readonly role: LlmUsageRole;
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

export interface CoreUsageStatsView {
	readonly days: number;
	readonly since: string;
	readonly generatedAt: string;
	readonly totalCalls: number;
	readonly totalInputTokens: number;
	readonly totalOutputTokens: number;
	readonly totalTokens: number;
	readonly totals: CoreUsageStatsSummary;
	readonly byDay: readonly CoreUsageStatsDayEntry[];
	readonly byModel: readonly CoreUsageStatsModelEntry[];
	readonly byMode: readonly CoreUsageStatsModeEntry[];
	readonly byRole: readonly CoreUsageStatsRoleEntry[];
}

export interface CoreStoryCacheHistoryPoint {
	readonly id: string;
	readonly nodeId: string | null;
	readonly floorNo: number | null;
	readonly createdAt: string;
	readonly role: LlmUsageRole;
	readonly promptTokens: number;
	readonly cachedTokens: number | null;
	readonly cacheHitRate: number | null;
	readonly prefixStabilityRate: number | null;
	readonly rebuildReason: string | null;
	readonly degradationReason: string | null;
	readonly degraded: boolean;
}

export interface CoreStoryCacheBreakReason {
	readonly code: string;
	readonly label: string;
	readonly count: number;
}

export interface CoreStoryCacheHistoryView {
	readonly storyId: string;
	readonly limit: number;
	readonly totalMeasuredCalls: number;
	readonly totalPromptTokens: number;
	readonly totalCachedTokens: number;
	readonly savedInputTokens: number;
	readonly avgCacheHitRate: number | null;
	readonly avgPrefixStabilityRate: number | null;
	readonly points: readonly CoreStoryCacheHistoryPoint[];
	readonly topBreakReasons: readonly CoreStoryCacheBreakReason[];
}

export interface QueryStoryCacheHistoryOptions {
	readonly limit?: number;
}

export interface ResolvedUsageTokens {
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly totalTokens: number;
	readonly cachedTokens: number | null;
	readonly estimated: boolean;
}

const estimateTokens = createTokenEstimator();

const PLANNER_JOB_KINDS: ReadonlySet<string> = new Set([
	"plan_prepare",
	"plan_review",
	"director_plan",
	"chapter_plan",
	"blueprint_suggestions",
	"candidate_actions",
	"opening_candidates",
	"scene_archive",
]);

/** 按后台任务类型归类用量统计角色：规划/导演类记入 `planner`，其余记入 `settler`。 */
export function resolveBackgroundJobRole(kind: string): LlmUsageRole {
	return PLANNER_JOB_KINDS.has(kind) ? "planner" : "settler";
}

function nonNegInt(value: unknown): number | null {
	if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
		return null;
	}
	return Math.round(value);
}

/**
 * 将各种常见时间戳（UTC ISO-8601、带偏移 ISO、SQLite `YYYY-MM-DD HH:MM:SS`、
 * Unix 秒或毫秒数字/数字字符串）统一解析为 UTC 毫秒，避免字符串比较口径失配。
 */
export function normalizeUsageTimestampMs(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) {
		if (value <= 0) return null;
		return value < 1e11 ? Math.round(value * 1000) : Math.round(value);
	}
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (trimmed.length === 0) return null;
	if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
		const num = Number(trimmed);
		if (!Number.isFinite(num) || num <= 0) return null;
		return num < 1e11 ? Math.round(num * 1000) : Math.round(num);
	}
	// SQLite datetime('now') 使用空格分隔且省略 Z；按 UTC 解析，防止 `' ' < 'T'` 漏查。
	const sqliteMatch =
		/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/.exec(trimmed);
	const isoCandidate =
		sqliteMatch !== null ? `${sqliteMatch[1]}T${sqliteMatch[2]}Z` : trimmed;
	const parsed = Date.parse(isoCandidate);
	return Number.isFinite(parsed) ? parsed : null;
}

/** 将时间戳输入规范化为 UTC ISO-8601 字符串。 */
export function formatUsageIsoTimestamp(
	value: string | number | undefined,
	now: () => number = Date.now,
): string {
	if (value === undefined) return new Date(now()).toISOString();
	const ms = normalizeUsageTimestampMs(value);
	if (ms === null) return new Date(now()).toISOString();
	return new Date(ms).toISOString();
}

/** 估算一组 LLM 请求消息的输入 token 数，仅在渠道未返回用量时兜底。 */
export function estimateLlmMessagesTokens(
	messages: readonly Pick<LlmMessage, "content">[],
): number {
	let total = 0;
	for (const message of messages) {
		if (typeof message.content === "string" && message.content.length > 0) {
			total += estimateTokens(message.content);
		}
		// 每条消息角色与封包开销约 4 tokens
		total += 4;
	}
	return total;
}

/** 估算输出正文与思考链的 token 数，仅在渠道未返回用量时兜底。 */
export function estimateLlmOutputTokens(text: string, reasoning = ""): number {
	const combined = reasoning.length > 0 ? `${reasoning}\n${text}` : text;
	return combined.length > 0 ? estimateTokens(combined) : 0;
}

/**
 * 统一解析一次模型调用的 token 消耗：
 * 1. 优先采用渠道实报值，并自动补全缺失的 `totalTokens` 或单一缺失侧；
 * 2. 若渠道未返回用量（全 null 或全 0）但提供了非零本地估算兜底，标记 `estimated: true` 并记入估算值。
 */
export function resolveLlmUsageTokens(
	usage: Partial<LlmUsage> | null | undefined,
	fallback?: {
		readonly promptTokens?: number | null;
		readonly completionTokens?: number | null;
	},
): ResolvedUsageTokens {
	const reportedPrompt = nonNegInt(usage?.promptTokens);
	const reportedCompletion = nonNegInt(usage?.completionTokens);
	const reportedTotal = nonNegInt(usage?.totalTokens);
	const reportedCached = nonNegInt(usage?.cachedTokens);

	const hasReportedPositive =
		(reportedPrompt ?? 0) > 0 ||
		(reportedCompletion ?? 0) > 0 ||
		(reportedTotal ?? 0) > 0;

	if (hasReportedPositive) {
		let promptTokens =
			reportedPrompt ??
			(reportedTotal !== null && reportedCompletion !== null
				? Math.max(0, reportedTotal - reportedCompletion)
				: 0);
		let completionTokens =
			reportedCompletion ??
			(reportedTotal !== null ? Math.max(0, reportedTotal - promptTokens) : 0);
		let estimated = false;
		if (
			reportedPrompt === null &&
			promptTokens === 0 &&
			(nonNegInt(fallback?.promptTokens) ?? 0) > 0
		) {
			promptTokens = nonNegInt(fallback?.promptTokens) ?? 0;
			estimated = true;
		}
		if (
			reportedCompletion === null &&
			completionTokens === 0 &&
			(nonNegInt(fallback?.completionTokens) ?? 0) > 0
		) {
			completionTokens = nonNegInt(fallback?.completionTokens) ?? 0;
			estimated = true;
		}
		const sum = promptTokens + completionTokens;
		const totalTokens =
			reportedTotal !== null && reportedTotal > 0
				? Math.max(reportedTotal, sum)
				: sum;
		const cachedTokens =
			reportedCached === null
				? null
				: promptTokens > 0
					? Math.min(reportedCached, promptTokens)
					: reportedCached;
		return {
			promptTokens,
			completionTokens,
			totalTokens,
			cachedTokens,
			estimated,
		};
	}

	const fbPrompt = nonNegInt(fallback?.promptTokens) ?? 0;
	const fbCompletion = nonNegInt(fallback?.completionTokens) ?? 0;
	if (fbPrompt > 0 || fbCompletion > 0) {
		return {
			promptTokens: fbPrompt,
			completionTokens: fbCompletion,
			totalTokens: fbPrompt + fbCompletion,
			cachedTokens: null,
			estimated: true,
		};
	}

	return {
		promptTokens: 0,
		completionTokens: 0,
		totalTokens: 0,
		cachedTokens: reportedCached,
		estimated: false,
	};
}
