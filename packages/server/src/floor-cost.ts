import type { ChatTurnResult } from "@dramaticer/core";
import type { FloorCost } from "@dramaticer/protocol";

/** 回合落定和重新读档使用同一份统计，只有渠道明确报告上限时才提示。 */
export function floorCostFromTrace(trace: ChatTurnResult["trace"]): FloorCost {
	const cache = trace.cache;
	const { promptTokens, completionTokens, cachedTokens } = trace.llm.usage;
	const cachedTokensRate =
		cache?.cachedTokensRate !== undefined
			? cache.cachedTokensRate
			: cachedTokens !== null && promptTokens !== null && promptTokens > 0
				? Math.min(1, cachedTokens / promptTokens)
				: null;
	const prefixStabilityRate = cache?.prefixStabilityRate ?? null;
	const effectiveMode = trace.plan !== undefined ? "plan" : trace.turnMode;
	const totalMs = trace.deep?.durationMs ?? trace.timing.durationMs;
	const firstTokenMs = trace.timing.firstTokenMs;
	const sharedCache = {
		...(cache?.prefixBytes === undefined
			? {}
			: { prefixBytes: cache.prefixBytes }),
		...(cache?.stablePrefixBytes === undefined
			? {}
			: { stablePrefixBytes: cache.stablePrefixBytes }),
		previousPrefixBytes: cache?.previousPrefixBytes ?? null,
		prefixRebuildReason: cache?.prefixRebuildReason ?? null,
		prefixStabilityRate,
		cachedTokensRate,
	};
	return {
		...(trace.llm.stopReason === "length" ? { outputLimitReached: true } : {}),
		input: promptTokens,
		output: completionTokens,
		cached: cachedTokens,
		waitMs: effectiveMode === "plan" ? totalMs : (firstTokenMs ?? totalMs),
		firstTokenMs,
		totalMs,
		mode: effectiveMode,
		...(trace.plan === undefined ? {} : { plan: trace.plan }),
		...sharedCache,
		cache: cache
			? {
					hitTokens: cache.hitTokens,
					promptTokens: cache.promptTokens,
					source: cache.source,
					...sharedCache,
					degraded: cache.degraded,
					degradationReason: cache.degradationReason ?? null,
					breakFloor: cache.breakFloor ?? null,
					coldPrefixHash: cache.coldPrefixHash ?? null,
					zoneTokens: cache.zoneTokens ?? null,
				}
			: null,
	};
}
