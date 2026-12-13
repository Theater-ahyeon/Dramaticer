import { type ReactNode, memo } from "react";
import type { TopbarCacheStats } from "./next-play-aces";
import { NEXT_TESTIDS } from "./testids";

export interface NextTopbarCacheSlotProps {
	readonly stats?: TopbarCacheStats | null;
	readonly isMobile?: boolean;
	readonly onOpenInspector?: () => void;
	readonly children?: ReactNode;
}

function formatTokenShort(tokens: number | null): string {
	if (tokens === null || !Number.isFinite(tokens)) return "0";
	if (tokens >= 1000) {
		const k = tokens / 1000;
		return `${k >= 10 ? Math.round(k) : Number(k.toFixed(1))}k`;
	}
	return String(Math.round(tokens));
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
 * W1-M3 顶栏提示词缓存微徽标：
 * - 展示 `缓存 XX% · Xk/Yk · 看原文`；
 * - 桌面端内嵌「看原文」按钮直达工作台检视器；
 * - 移动端保持 `<header>` 内 `<button>` 总数 <= 4，使用可键盘访问的徽标触发检视器。
 */
export const NextTopbarCacheSlot = memo(function NextTopbarCacheSlot({
	stats = null,
	isMobile = false,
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

	if (isMobile) {
		return (
			<span
				data-testid={NEXT_TESTIDS.topbarCacheSlot}
				className="next-badge next-badge-accent"
			>
				{summaryText}
			</span>
		);
	}

	return (
		<span data-testid={NEXT_TESTIDS.topbarCacheSlot} className="next-badge">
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
			<span style={{ fontVariantNumeric: "tabular-nums" }}>{summaryText}</span>
		</span>
	);
});
