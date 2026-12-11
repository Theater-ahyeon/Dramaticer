/**
 * 全仓唯一响应式断点常量源（D6）：720 / 1200 / 1360。
 * TS 运行时判断与 CSS 自定义属性均由此模块派生，避免各处漂移。
 */

export const BREAKPOINTS = Object.freeze({
	mobile: 720,
	tablet: 1200,
	wide: 1360,
} as const);

export type BreakpointName = keyof typeof BREAKPOINTS;
export type ViewportTier = "mobile" | "tablet" | "desktop" | "wide";

export const MEDIA_QUERIES = Object.freeze({
	mobile: `(max-width: ${BREAKPOINTS.mobile - 1}px)`,
	tabletUp: `(min-width: ${BREAKPOINTS.mobile}px)`,
	tabletOnly: `(min-width: ${BREAKPOINTS.mobile}px) and (max-width: ${BREAKPOINTS.tablet - 1}px)`,
	desktopUp: `(min-width: ${BREAKPOINTS.tablet}px)`,
	wideUp: `(min-width: ${BREAKPOINTS.wide}px)`,
	belowTablet: `(max-width: ${BREAKPOINTS.tablet - 1}px)`,
	belowWide: `(max-width: ${BREAKPOINTS.wide - 1}px)`,
} as const);

export type MediaQueryName = keyof typeof MEDIA_QUERIES;

export function getViewportTier(width: number): ViewportTier {
	if (width < BREAKPOINTS.mobile) return "mobile";
	if (width < BREAKPOINTS.tablet) return "tablet";
	if (width < BREAKPOINTS.wide) return "desktop";
	return "wide";
}

export function isMobileWidth(width: number): boolean {
	return width < BREAKPOINTS.mobile;
}

export function isTabletWidth(width: number): boolean {
	return width >= BREAKPOINTS.mobile && width < BREAKPOINTS.tablet;
}

export function isWideWidth(width: number): boolean {
	return width >= BREAKPOINTS.wide;
}

export interface MediaQueryMatchResult {
	readonly matches: boolean;
}

export function matchBreakpoint(
	query: MediaQueryName,
	matchMediaFn?: (queryText: string) => MediaQueryMatchResult,
): boolean {
	const fn =
		matchMediaFn ??
		(typeof window !== "undefined" && typeof window.matchMedia === "function"
			? (q: string) => window.matchMedia(q)
			: null);
	if (fn === null) return false;
	return fn(MEDIA_QUERIES[query]).matches;
}

export function subscribeMediaQuery(
	query: string,
	listener: (matches: boolean) => void,
	matchMediaFn?: (queryText: string) => MediaQueryList,
): () => void {
	const fn =
		matchMediaFn ??
		(typeof window !== "undefined" && typeof window.matchMedia === "function"
			? (q: string) => window.matchMedia(q)
			: null);
	if (fn === null) return () => {};
	const mql = fn(query);
	const handle = (event: MediaQueryListEvent) => listener(event.matches);
	if (typeof mql.addEventListener === "function") {
		mql.addEventListener("change", handle);
		return () => mql.removeEventListener("change", handle);
	}
	return () => {};
}

/** 导出供 CSS 令牌校验与注入使用的自定义属性文本。 */
export function formatBreakpointCssVars(): string {
	return [
		`--bp-mobile: ${BREAKPOINTS.mobile}px;`,
		`--bp-tablet: ${BREAKPOINTS.tablet}px;`,
		`--bp-wide: ${BREAKPOINTS.wide}px;`,
	].join("\n");
}
