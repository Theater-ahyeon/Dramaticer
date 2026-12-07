// 用量统计纯聚合器：把归一化后的模型调用样本汇总为全局/按日/按模型/按写法/按角色视图。
import {
	type CoreStoryCacheBreakReason,
	type CoreStoryCacheHistoryPoint,
	type CoreStoryCacheHistoryView,
	type CoreUsageStatsDayEntry,
	type CoreUsageStatsModeEntry,
	type CoreUsageStatsModelEntry,
	type CoreUsageStatsRoleEntry,
	type CoreUsageStatsSummary,
	type CoreUsageStatsView,
	LLM_USAGE_ROLES,
	type LlmUsageRole,
	type UsageWritingMode,
} from "../../domain/usage-stats.js";

export interface NormalizedUsageSample {
	readonly dayKey: string;
	readonly role: LlmUsageRole;
	readonly mode: UsageWritingMode | null;
	readonly model: string | null;
	readonly channel: string | null;
	readonly calls: number;
	readonly promptTokens: number;
	readonly completionTokens: number;
	readonly totalTokens: number;
	readonly cachedTokens: number | null;
	readonly firstTokenMs: number | null;
	readonly durationMs: number | null;
	/** 内部故事/会话归属标识，仅用于稳态命中率按 (storyId, role) 排除冷启动首轮，绝不输出。 */
	readonly storyId?: string | null;
	/** 可选 UTC 毫秒时间戳，存在时用于跨数据源按时间序准确识别冷启动首轮。 */
	readonly createdAtMs?: number;
}

interface MetricsAccumulator {
	calls: number;
	promptTokens: number;
	completionTokens: number;
	totalTokens: number;
	cachedTokens: number;
	cacheMeasuredPromptTokens: number;
	steadyCachedTokens: number;
	steadyCacheMeasuredPromptTokens: number;
	firstTokenSumMs: number;
	firstTokenSamples: number;
	speedTokensSum: number;
	speedSecondsSum: number;
	backgroundCalls: number;
	backgroundTokens: number;
	assistantCalls: number;
	assistantTokens: number;
}

function createAccumulator(): MetricsAccumulator {
	return {
		calls: 0,
		promptTokens: 0,
		completionTokens: 0,
		totalTokens: 0,
		cachedTokens: 0,
		cacheMeasuredPromptTokens: 0,
		steadyCachedTokens: 0,
		steadyCacheMeasuredPromptTokens: 0,
		firstTokenSumMs: 0,
		firstTokenSamples: 0,
		speedTokensSum: 0,
		speedSecondsSum: 0,
		backgroundCalls: 0,
		backgroundTokens: 0,
		assistantCalls: 0,
		assistantTokens: 0,
	};
}

function round1(value: number): number {
	return Math.round(value * 10) / 10;
}

function round4(value: number): number {
	return Math.round(value * 10_000) / 10_000;
}

function finalizeMetrics(acc: MetricsAccumulator): {
	readonly cacheHitRate: number | null;
	readonly steadyCacheHitRate: number | null;
	readonly avgFirstTokenMs: number | null;
	readonly avgTokensPerSec: number | null;
} {
	const cacheHitRate =
		acc.cacheMeasuredPromptTokens > 0
			? round4(
					Math.min(
						1,
						Math.max(0, acc.cachedTokens / acc.cacheMeasuredPromptTokens),
					),
				)
			: null;
	const steadyCacheHitRate =
		acc.steadyCacheMeasuredPromptTokens > 0
			? round4(
					Math.min(
						1,
						Math.max(
							0,
							acc.steadyCachedTokens / acc.steadyCacheMeasuredPromptTokens,
						),
					),
				)
			: null;
	const avgFirstTokenMs =
		acc.firstTokenSamples > 0
			? Math.round(acc.firstTokenSumMs / acc.firstTokenSamples)
			: null;
	const avgTokensPerSec =
		acc.speedSecondsSum > 0 && acc.speedTokensSum > 0
			? round1(acc.speedTokensSum / acc.speedSecondsSum)
			: null;
	return { cacheHitRate, steadyCacheHitRate, avgFirstTokenMs, avgTokensPerSec };
}

function addCacheAndTiming(
	acc: MetricsAccumulator,
	sample: Pick<
		NormalizedUsageSample,
		| "promptTokens"
		| "completionTokens"
		| "cachedTokens"
		| "firstTokenMs"
		| "durationMs"
	>,
	isColdStart: boolean,
): void {
	if (sample.cachedTokens !== null) {
		acc.cachedTokens += sample.cachedTokens;
		acc.cacheMeasuredPromptTokens += sample.promptTokens;
		if (!isColdStart) {
			acc.steadyCachedTokens += sample.cachedTokens;
			acc.steadyCacheMeasuredPromptTokens += sample.promptTokens;
		}
	}
	if (sample.firstTokenMs !== null) {
		acc.firstTokenSumMs += sample.firstTokenMs;
		acc.firstTokenSamples += 1;
	}
	if (
		sample.completionTokens > 0 &&
		sample.durationMs !== null &&
		sample.durationMs > 0
	) {
		const genMs =
			sample.firstTokenMs !== null && sample.durationMs > sample.firstTokenMs
				? sample.durationMs - sample.firstTokenMs
				: sample.durationMs;
		if (genMs > 0) {
			acc.speedTokensSum += sample.completionTokens;
			acc.speedSecondsSum += genMs / 1000;
		}
	}
}

function addSampleToBucket(
	acc: MetricsAccumulator,
	sample: Pick<
		NormalizedUsageSample,
		| "calls"
		| "promptTokens"
		| "completionTokens"
		| "totalTokens"
		| "cachedTokens"
		| "firstTokenMs"
		| "durationMs"
	>,
	isColdStart: boolean,
): void {
	acc.calls += sample.calls;
	acc.promptTokens += sample.promptTokens;
	acc.completionTokens += sample.completionTokens;
	acc.totalTokens += sample.totalTokens;
	addCacheAndTiming(acc, sample, isColdStart);
}

/** 将归一化样本列表聚合成完整 `CoreUsageStatsView`（兼容旧 `totals.*` 并输出全角色总计与 `byRole`）。 */
export function aggregateUsageSamples(
	samples: readonly NormalizedUsageSample[],
	meta: {
		readonly days: number;
		readonly since: string;
		readonly generatedAt: string;
	},
): CoreUsageStatsView {
	const fgTotals = createAccumulator();
	const allTotals = createAccumulator();
	const dayMap = new Map<string, MetricsAccumulator>();
	const modelMap = new Map<
		string,
		{
			readonly model: string;
			readonly channel: string | null;
			readonly acc: MetricsAccumulator;
		}
	>();
	const modeMap = new Map<UsageWritingMode, MetricsAccumulator>();
	const roleMap = new Map<LlmUsageRole, MetricsAccumulator>();

	const getDayAcc = (date: string): MetricsAccumulator => {
		let acc = dayMap.get(date);
		if (acc === undefined) {
			acc = createAccumulator();
			dayMap.set(date, acc);
		}
		return acc;
	};
	const getModeAcc = (mode: UsageWritingMode): MetricsAccumulator => {
		let acc = modeMap.get(mode);
		if (acc === undefined) {
			acc = createAccumulator();
			modeMap.set(mode, acc);
		}
		return acc;
	};
	const getRoleAcc = (role: LlmUsageRole): MetricsAccumulator => {
		let acc = roleMap.get(role);
		if (acc === undefined) {
			acc = createAccumulator();
			roleMap.set(role, acc);
		}
		return acc;
	};

	const orderedSamples = samples.some(
		(sample) => sample.createdAtMs !== undefined,
	)
		? samples
				.map((sample, index) => ({ sample, index }))
				.sort(
					(left, right) =>
						(left.sample.createdAtMs ?? Number.MAX_SAFE_INTEGER) -
							(right.sample.createdAtMs ?? Number.MAX_SAFE_INTEGER) ||
						left.index - right.index,
				)
				.map(({ sample }) => sample)
		: samples;
	const seenStoryRole = new Set<string>();

	for (const sample of orderedSamples) {
		const storyKey =
			typeof sample.storyId === "string" && sample.storyId.trim().length > 0
				? sample.storyId.trim()
				: "__default__";
		const storyRoleKey = `${storyKey}\u0000${sample.role}`;
		let isColdStart = false;
		if (sample.calls > 0 || sample.promptTokens > 0) {
			if (!seenStoryRole.has(storyRoleKey)) {
				seenStoryRole.add(storyRoleKey);
				if (sample.cachedTokens === 0) {
					isColdStart = true;
				}
			}
		}
		addSampleToBucket(allTotals, sample, isColdStart);
		addSampleToBucket(getRoleAcc(sample.role), sample, isColdStart);
		const dayAcc = getDayAcc(sample.dayKey);

		if (sample.role === "writer") {
			addSampleToBucket(fgTotals, sample, isColdStart);
			addSampleToBucket(dayAcc, sample, isColdStart);
			if (sample.mode !== null) {
				addSampleToBucket(getModeAcc(sample.mode), sample, isColdStart);
			}
		} else if (sample.role === "assistant") {
			fgTotals.assistantCalls += sample.calls;
			fgTotals.assistantTokens += sample.totalTokens;
			addCacheAndTiming(fgTotals, sample, isColdStart);
			dayAcc.assistantCalls += sample.calls;
			dayAcc.assistantTokens += sample.totalTokens;
			addCacheAndTiming(dayAcc, sample, isColdStart);
		} else {
			fgTotals.backgroundCalls += sample.calls;
			fgTotals.backgroundTokens += sample.totalTokens;
			addCacheAndTiming(fgTotals, sample, isColdStart);
			dayAcc.backgroundCalls += sample.calls;
			dayAcc.backgroundTokens += sample.totalTokens;
			addCacheAndTiming(dayAcc, sample, isColdStart);
		}

		if (sample.model !== null) {
			const modelKey = `${sample.model}\u0000${sample.channel ?? ""}`;
			let bucket = modelMap.get(modelKey);
			if (bucket === undefined) {
				bucket = {
					model: sample.model,
					channel: sample.channel,
					acc: createAccumulator(),
				};
				modelMap.set(modelKey, bucket);
			}
			addSampleToBucket(bucket.acc, sample, isColdStart);
		}
	}

	const fgMetrics = finalizeMetrics(fgTotals);
	const summary: CoreUsageStatsSummary = {
		calls: fgTotals.calls,
		promptTokens: fgTotals.promptTokens,
		completionTokens: fgTotals.completionTokens,
		totalTokens: fgTotals.totalTokens,
		cachedTokens: fgTotals.cachedTokens,
		cacheMeasuredPromptTokens: fgTotals.cacheMeasuredPromptTokens,
		cacheHitRate: fgMetrics.cacheHitRate,
		steadyCacheHitRate: fgMetrics.steadyCacheHitRate,
		avgFirstTokenMs: fgMetrics.avgFirstTokenMs,
		avgTokensPerSec: fgMetrics.avgTokensPerSec,
		backgroundCalls: fgTotals.backgroundCalls,
		backgroundTokens: fgTotals.backgroundTokens,
		assistantCalls: fgTotals.assistantCalls,
		assistantTokens: fgTotals.assistantTokens,
		allCalls: allTotals.calls,
		allPromptTokens: allTotals.promptTokens,
		allCompletionTokens: allTotals.completionTokens,
		allTokens: allTotals.totalTokens,
	};

	const byDay: CoreUsageStatsDayEntry[] = [...dayMap.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([date, acc]) => {
			const metrics = finalizeMetrics(acc);
			return {
				date,
				calls: acc.calls,
				promptTokens: acc.promptTokens,
				completionTokens: acc.completionTokens,
				cachedTokens: acc.cachedTokens,
				measuredPromptTokens: acc.cacheMeasuredPromptTokens,
				cacheHitRate: metrics.cacheHitRate,
				avgFirstTokenMs: metrics.avgFirstTokenMs,
				avgTokensPerSec: metrics.avgTokensPerSec,
				backgroundCalls: acc.backgroundCalls,
				backgroundTokens: acc.backgroundTokens,
				assistantCalls: acc.assistantCalls,
				assistantTokens: acc.assistantTokens,
			};
		});

	const byModel: CoreUsageStatsModelEntry[] = [...modelMap.values()]
		.sort((left, right) => {
			const tokenDiff = right.acc.totalTokens - left.acc.totalTokens;
			if (tokenDiff !== 0) return tokenDiff;
			return right.acc.calls - left.acc.calls;
		})
		.map(({ model, channel, acc }) => {
			const metrics = finalizeMetrics(acc);
			return {
				model,
				channel,
				calls: acc.calls,
				promptTokens: acc.promptTokens,
				completionTokens: acc.completionTokens,
				cachedTokens: acc.cachedTokens,
				cacheHitRate: metrics.cacheHitRate,
				avgFirstTokenMs: metrics.avgFirstTokenMs,
				avgTokensPerSec: metrics.avgTokensPerSec,
			};
		});

	const modeOrder: readonly UsageWritingMode[] = ["fast", "plan", "deep"];
	const byMode: CoreUsageStatsModeEntry[] = modeOrder
		.filter((mode) => modeMap.has(mode))
		.map((mode) => {
			const acc = modeMap.get(mode) ?? createAccumulator();
			const metrics = finalizeMetrics(acc);
			return {
				mode,
				calls: acc.calls,
				promptTokens: acc.promptTokens,
				completionTokens: acc.completionTokens,
				cachedTokens: acc.cachedTokens,
				cacheHitRate: metrics.cacheHitRate,
				avgFirstTokenMs: metrics.avgFirstTokenMs,
				avgTokensPerSec: metrics.avgTokensPerSec,
			};
		});

	const byRole: CoreUsageStatsRoleEntry[] = LLM_USAGE_ROLES.filter((role) =>
		roleMap.has(role),
	).map((role) => {
		const acc = roleMap.get(role) ?? createAccumulator();
		const metrics = finalizeMetrics(acc);
		return {
			role,
			calls: acc.calls,
			promptTokens: acc.promptTokens,
			completionTokens: acc.completionTokens,
			totalTokens: acc.totalTokens,
			cachedTokens: acc.cachedTokens,
			cacheHitRate: metrics.cacheHitRate,
			steadyCacheHitRate: metrics.steadyCacheHitRate,
			avgFirstTokenMs: metrics.avgFirstTokenMs,
			avgTokensPerSec: metrics.avgTokensPerSec,
		};
	});

	return {
		days: meta.days,
		since: meta.since,
		generatedAt: meta.generatedAt,
		totalCalls: allTotals.calls,
		totalInputTokens: allTotals.promptTokens,
		totalOutputTokens: allTotals.completionTokens,
		totalTokens: allTotals.totalTokens,
		totals: summary,
		byDay,
		byModel,
		byMode,
		byRole,
	};
}

export interface NormalizedStoryCacheSample {
	readonly id: string;
	readonly nodeId: string | null;
	readonly floorNo: number | null;
	readonly createdAt: string;
	readonly createdAtMs: number;
	readonly role: LlmUsageRole;
	readonly promptTokens: number;
	readonly cachedTokens: number | null;
	readonly cacheHitRate: number | null;
	readonly prefixStabilityRate: number | null;
	readonly rebuildReason: string | null;
	readonly degradationReason: string | null;
	readonly degraded: boolean;
}

const DEFAULT_CACHE_HISTORY_LIMIT = 20;
const MAX_CACHE_HISTORY_LIMIT = 50;

function classifyBreakReason(
	sample: NormalizedStoryCacheSample,
	isFirstForRole: boolean,
	hadPrevHitForRole: boolean,
): { readonly code: string; readonly label: string } | null {
	if (sample.degraded || sample.rebuildReason === "degraded_layout") {
		const raw = (sample.degradationReason ?? "").toLowerCase();
		if (/世界书|原样|深度|worldbook|lore/.test(raw)) {
			return {
				code: "worldbook_depth_degraded",
				label: "世界书深度注入降级",
			};
		}
		if (/历史中插|写作条目|in-history/.test(raw)) {
			return {
				code: "in_history_entry_degraded",
				label: "历史中插条目降级",
			};
		}
		return { code: "degraded_layout", label: "缓存布局降级" };
	}
	switch (sample.rebuildReason) {
		case "initial":
			return { code: "initial", label: "首次冷启动" };
		case "cold_prefix_changed":
			return { code: "cold_prefix_changed", label: "冷前缀变更" };
		case "chapter_archive_roll":
			return { code: "chapter_archive_roll", label: "章摘要滚动切换" };
		case "chapter_archive_changed":
			return { code: "chapter_archive_changed", label: "章摘要变更" };
		case "history_evicted":
			return { code: "history_evicted", label: "历史窗口截断" };
		case "history_mutated":
			return { code: "history_mutated", label: "历史楼层变更" };
		default:
			break;
	}
	if (sample.rebuildReason !== null && sample.rebuildReason.trim().length > 0) {
		return {
			code: sample.rebuildReason.trim(),
			label: sample.rebuildReason.trim(),
		};
	}
	if (sample.cachedTokens === 0 && sample.promptTokens > 0) {
		if (isFirstForRole) {
			return { code: "initial", label: "首次冷启动" };
		}
		if (hadPrevHitForRole) {
			return { code: "cache_miss_drop", label: "缓存过期或渠道未命中" };
		}
	}
	if (
		sample.prefixStabilityRate !== null &&
		sample.prefixStabilityRate < 0.85
	) {
		return { code: "prefix_drift", label: "前缀稳定率下降" };
	}
	return null;
}

/** 将单故事的缓存观测样本聚合为近期轨迹、累计节省输入 Token 与断缓存原因 Top 3。 */
export function aggregateStoryCacheHistory(
	storyId: string,
	samples: readonly NormalizedStoryCacheSample[],
	rawLimit?: number,
): CoreStoryCacheHistoryView {
	const limit = Math.max(
		1,
		Math.min(
			MAX_CACHE_HISTORY_LIMIT,
			Math.trunc(rawLimit ?? DEFAULT_CACHE_HISTORY_LIMIT),
		),
	);
	const ordered = samples
		.map((sample, index) => ({ sample, index }))
		.sort(
			(left, right) =>
				left.sample.createdAtMs - right.sample.createdAtMs ||
				left.index - right.index,
		)
		.map(({ sample }) => sample);

	let totalMeasuredCalls = 0;
	let totalPromptTokens = 0;
	let measuredPromptTokens = 0;
	let totalCachedTokens = 0;
	let stabilitySum = 0;
	let stabilityCount = 0;

	const seenRole = new Set<LlmUsageRole>();
	const prevHitByRole = new Map<LlmUsageRole, boolean>();
	const reasonCounts = new Map<
		string,
		{ readonly code: string; readonly label: string; count: number }
	>();
	const points: CoreStoryCacheHistoryPoint[] = [];

	for (const sample of ordered) {
		const promptTokens = Math.max(0, Math.round(sample.promptTokens));
		const cachedTokens =
			sample.cachedTokens === null
				? null
				: Math.max(
						0,
						promptTokens > 0
							? Math.min(Math.round(sample.cachedTokens), promptTokens)
							: Math.round(sample.cachedTokens),
					);
		const computedRate =
			sample.cacheHitRate !== null
				? round4(Math.min(1, Math.max(0, sample.cacheHitRate)))
				: cachedTokens !== null && promptTokens > 0
					? round4(Math.min(1, Math.max(0, cachedTokens / promptTokens)))
					: null;
		const stabilityRate =
			sample.prefixStabilityRate !== null
				? round4(Math.min(1, Math.max(0, sample.prefixStabilityRate)))
				: null;

		totalPromptTokens += promptTokens;
		if (cachedTokens !== null) {
			totalCachedTokens += cachedTokens;
			if (promptTokens > 0) {
				totalMeasuredCalls += 1;
				measuredPromptTokens += promptTokens;
			}
		}
		if (stabilityRate !== null) {
			stabilitySum += stabilityRate;
			stabilityCount += 1;
		}

		const isFirstForRole = !seenRole.has(sample.role);
		seenRole.add(sample.role);
		const hadPrevHit = prevHitByRole.get(sample.role) === true;
		const reason = classifyBreakReason(sample, isFirstForRole, hadPrevHit);
		if (reason !== null) {
			const existing = reasonCounts.get(reason.code);
			if (existing === undefined) {
				reasonCounts.set(reason.code, {
					code: reason.code,
					label: reason.label,
					count: 1,
				});
			} else {
				existing.count += 1;
			}
		}
		if (cachedTokens !== null) {
			prevHitByRole.set(sample.role, cachedTokens > 0);
		}

		points.push({
			id: sample.id,
			nodeId: sample.nodeId,
			floorNo: sample.floorNo,
			createdAt: sample.createdAt,
			role: sample.role,
			promptTokens,
			cachedTokens,
			cacheHitRate: computedRate,
			prefixStabilityRate: stabilityRate,
			rebuildReason: sample.rebuildReason,
			degradationReason: sample.degradationReason,
			degraded: sample.degraded,
		});
	}

	const topBreakReasons: CoreStoryCacheBreakReason[] = [
		...reasonCounts.values(),
	]
		.sort((left, right) => {
			const diff = right.count - left.count;
			if (diff !== 0) return diff;
			return left.code.localeCompare(right.code);
		})
		.slice(0, 3)
		.map(({ code, label, count }) => ({ code, label, count }));

	return {
		storyId,
		limit,
		totalMeasuredCalls,
		totalPromptTokens,
		totalCachedTokens,
		savedInputTokens: totalCachedTokens,
		avgCacheHitRate:
			measuredPromptTokens > 0
				? round4(
						Math.min(1, Math.max(0, totalCachedTokens / measuredPromptTokens)),
					)
				: null,
		avgPrefixStabilityRate:
			stabilityCount > 0 ? round4(stabilitySum / stabilityCount) : null,
		points: points.slice(-limit),
		topBreakReasons,
	};
}
