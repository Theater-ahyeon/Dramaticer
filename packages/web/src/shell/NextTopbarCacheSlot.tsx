import { type ReactNode, memo } from "react";
import type { TopbarCacheStats } from "./next-play-aces";
import { NEXT_TESTIDS } from "./testids";

export type CacheSavingsCurrency = "CNY" | "USD";

export type CacheBreakpointLevel = "stable" | "warm" | "cold";

export interface CacheBreakpointState {
	readonly bp1: CacheBreakpointLevel;
	readonly bp2: CacheBreakpointLevel;
	readonly bp3: CacheBreakpointLevel;
	readonly label: string;
	readonly detail: string;
}

export interface CacheSavingsSummary {
	readonly hitRatePct: number;
	readonly hitTokens: number;
	readonly promptTokens: number;
	readonly savedUsd: number;
	readonly savedCny: number;
	readonly formattedSavings: string;
	readonly headline: string;
}

export interface NextTopbarCacheSlotProps {
	readonly stats?: TopbarCacheStats | null;
	readonly isMobile?: boolean;
	readonly currency?: CacheSavingsCurrency;
	/** 基准输入单价（美元 / 百万 token，默认 3.0，缓存命中按 90% 折扣折算省费）。 */
	readonly inputPricePerMillionUsd?: number;
	readonly onOpenInspector?: () => void;
	readonly children?: ReactNode;
}

const DEFAULT_INPUT_USD_PER_M = 3.0;
const CACHE_READ_DISCOUNT = 0.9;
const USD_TO_CNY = 7.2;

function formatTokenShort(tokens: number | null): string {
	if (tokens === null || !Number.isFinite(tokens)) return "0";
	if (tokens >= 1000) {
		const k = tokens / 1000;
		return `${k >= 10 ? Math.round(k) : Number(k.toFixed(1))}k`;
	}
	return String(Math.round(tokens));
}

function resolveHitRatio(stats: TopbarCacheStats): number {
	if (
		stats.hitTokens !== null &&
		stats.promptTokens !== null &&
		stats.promptTokens > 0
	) {
		return Math.max(0, Math.min(1, stats.hitTokens / stats.promptTokens));
	}
	if (
		stats.cachedTokensRate !== null &&
		Number.isFinite(stats.cachedTokensRate)
	) {
		return Math.max(0, Math.min(1, stats.cachedTokensRate));
	}
	return 0;
}

/** 基于真实 `cachedTokens / promptTokens` 计算命中率与估算省钱金额。 */
export function estimateCacheSavings(
	stats: TopbarCacheStats,
	options?: {
		readonly currency?: CacheSavingsCurrency;
		readonly inputPricePerMillionUsd?: number;
	},
): CacheSavingsSummary {
	const promptTokens = Math.max(0, Math.round(stats.promptTokens ?? 0));
	const hitRatio = resolveHitRatio(stats);
	const hitTokens = Math.max(
		0,
		Math.round(stats.hitTokens ?? promptTokens * hitRatio),
	);
	const hitRatePct = Math.round(hitRatio * 100);
	const pricePerM = Math.max(
		0,
		options?.inputPricePerMillionUsd ?? DEFAULT_INPUT_USD_PER_M,
	);
	const savedUsd = (hitTokens / 1_000_000) * pricePerM * CACHE_READ_DISCOUNT;
	const savedCny = savedUsd * USD_TO_CNY;
	const currency = options?.currency ?? "CNY";
	const formattedSavings =
		currency === "USD" ? `$${savedUsd.toFixed(2)}` : `¥${savedCny.toFixed(2)}`;
	return {
		hitRatePct,
		hitTokens,
		promptTokens,
		savedUsd,
		savedCny,
		formattedSavings,
		headline: `缓存命中 ${hitRatePct}% · 省约 ${formattedSavings}`,
	};
}

/** 推导三段式 KV-Cache 断点稳定态（BP1 冷前缀 / BP2 章节与台账 / BP3 滑动历史）。 */
export function deriveCacheBreakpoints(
	stats: TopbarCacheStats,
): CacheBreakpointState {
	const hitRatio = resolveHitRatio(stats);
	const prefix =
		stats.prefixStabilityRate !== null &&
		Number.isFinite(stats.prefixStabilityRate)
			? Math.max(0, Math.min(1, stats.prefixStabilityRate))
			: null;

	const bp1: CacheBreakpointLevel =
		(prefix !== null && prefix >= 0.3) || hitRatio > 0
			? "stable"
			: stats.promptTokens && stats.promptTokens > 0
				? "warm"
				: "cold";
	const bp2: CacheBreakpointLevel =
		(prefix !== null && prefix >= 0.7) || hitRatio >= 0.45
			? "stable"
			: hitRatio >= 0.15 || (prefix !== null && prefix >= 0.3)
				? "warm"
				: "cold";
	const bp3: CacheBreakpointLevel =
		(prefix !== null && prefix >= 0.95 && hitRatio >= 0.6) || hitRatio >= 0.75
			? "stable"
			: hitRatio >= 0.4 || (prefix !== null && prefix >= 0.7)
				? "warm"
				: "cold";

	const mark = (lvl: CacheBreakpointLevel) =>
		lvl === "stable" ? "✓" : lvl === "warm" ? "◐" : "○";
	const text = (lvl: CacheBreakpointLevel) =>
		lvl === "stable" ? "稳定命中" : lvl === "warm" ? "预热中" : "未命中";

	return {
		bp1,
		bp2,
		bp3,
		label: `BP1${mark(bp1)} BP2${mark(bp2)} BP3${mark(bp3)}`,
		detail: `BP1(冷前缀):${text(bp1)} · BP2(归档):${text(bp2)} · BP3(历史):${text(bp3)}`,
	};
}

export function formatCacheMicroBadgeText(stats: TopbarCacheStats): string {
	const hit = stats.hitTokens;
	const prompt = stats.promptTokens;
	if (stats.cachedTokensRate !== null) {
		const pct = Math.max(
			0,
			Math.min(100, Math.round(stats.cachedTokensRate * 100)),
		);
		if (prompt !== null && prompt > 0) {
			return `缓存 ${pct}% · ${formatTokenShort(hit ?? 0)}/${formatTokenShort(prompt)}`;
		}
		return `缓存 ${pct}%`;
	}
	if (stats.prefixStabilityRate !== null) {
		const pct = Math.max(
			0,
			Math.min(100, Math.round(stats.prefixStabilityRate * 100)),
		);
		return prompt !== null && prompt > 0
			? `前缀 ${pct}% · 0/${formatTokenShort(prompt)}`
			: `前缀 ${pct}%`;
	}
	return `输入 ${formatTokenShort(prompt)} · 缓存 0%`;
}

/**
 * 王牌 ① 顶栏实时 KV-Cache 省钱账单徽章：
 * - 基于真实 `cachedTokens / promptTokens` 展示「缓存命中 XX% · 省约 ¥/$X.XX」与 BP1/BP2/BP3 稳定态；
 * - 桌面端内嵌「看原文」直达工作台检视器；
 * - 移动端严守 `<header>` 内 `<button>` 总数 <= 4，不额外渲染按钮。
 */
export const NextTopbarCacheSlot = memo(function NextTopbarCacheSlot({
	stats = null,
	isMobile = false,
	currency = "CNY",
	inputPricePerMillionUsd,
	onOpenInspector,
	children,
}: NextTopbarCacheSlotProps) {
	if (!stats && !children) return null;

	if (!stats && children) {
		return (
			<span data-testid={NEXT_TESTIDS.topbarCacheSlot} className="next-badge">
				{children}
			</span>
		);
	}
	if (!stats) return null;

	const summaryText = formatCacheMicroBadgeText(stats);
	const savings = estimateCacheSavings(stats, {
		currency,
		inputPricePerMillionUsd,
	});
	const bp = deriveCacheBreakpoints(stats);
	const tooltip = `${savings.headline}（${summaryText}）｜${bp.detail}`;

	if (isMobile) {
		return (
			<span
				data-testid={NEXT_TESTIDS.topbarCacheSlot}
				className="next-badge next-badge-accent"
				title={tooltip}
				style={{ fontVariantNumeric: "tabular-nums" }}
			>
				<span data-testid={NEXT_TESTIDS.topbarCacheSavingsBadge}>
					{savings.headline}
				</span>
				<span
					className="next-muted next-cache-summary"
					title={summaryText}
					style={{ marginLeft: "4px" }}
				>
					{summaryText}
				</span>
				<span
					data-testid={NEXT_TESTIDS.topbarCacheBpBadge}
					data-bp1={bp.bp1}
					data-bp2={bp.bp2}
					data-bp3={bp.bp3}
					style={{ marginLeft: "4px", fontFamily: "var(--f-data)" }}
				>
					{bp.label}
				</span>
			</span>
		);
	}

	return (
		<span
			data-testid={NEXT_TESTIDS.topbarCacheSlot}
			className="next-badge"
			title={tooltip}
			style={{ gap: "6px", fontVariantNumeric: "tabular-nums" }}
		>
			{onOpenInspector ? (
				<button
					type="button"
					className="next-btn next-btn-ghost"
					style={{
						minHeight: "20px",
						padding: "0 4px",
						fontSize: "var(--t-xs)",
						flexShrink: 0,
					}}
					data-testid={NEXT_TESTIDS.topbarCacheOpenBtn}
					onClick={onOpenInspector}
				>
					看原文
				</button>
			) : null}
			<span
				data-testid={NEXT_TESTIDS.topbarCacheSavingsBadge}
				className="next-cache-savings"
				title={savings.headline}
				style={{ color: "var(--ok)", fontWeight: 600 }}
			>
				{savings.headline}
			</span>
			<span
				data-testid={NEXT_TESTIDS.topbarCacheBpBadge}
				data-bp1={bp.bp1}
				data-bp2={bp.bp2}
				data-bp3={bp.bp3}
				style={{
					fontFamily: "var(--f-data)",
					fontSize: "11px",
					color: bp.bp3 === "stable" ? "var(--ok)" : "var(--muted)",
				}}
			>
				{bp.label}
			</span>
			<span className="next-muted next-cache-summary" title={summaryText}>
				{summaryText}
			</span>
		</span>
	);
});
