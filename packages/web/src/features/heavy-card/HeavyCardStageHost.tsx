import {
	type CSSProperties,
	type ReactNode,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { createPortal } from "react-dom";
import {
	BREAKPOINTS,
	MEDIA_QUERIES,
	isMobileWidth,
	subscribeMediaQuery,
} from "../../lib/breakpoints";
import type {
	CircuitBreakerSnapshot,
	JitInterceptRequest,
	MvuStatusBarGateSnapshot,
} from "./heavy-card-circuit";

export type HeavyCardHostMode = "floor-breakout" | "story-stage";
export type HeavyCardDrawerHeight = "65dvh" | "fullscreen";

export const FLOOR_BREAKOUT_MAX_WIDTH_PX = 1040;
/** 绝不放宽同源隔离（守 D11 / G10 / I18）。 */
export const HEAVY_CARD_SANDBOX_ATTR = "allow-scripts" as const;

export interface HeavyCardStageHostProps {
	readonly storyId: string;
	readonly title: string;
	readonly active: boolean;
	readonly mode: HeavyCardHostMode;
	readonly srcDoc: string;
	/** 楼层级 breakout 的定位锚点元素（桌面优先 CSS Anchor Positioning，不支持时退回 rAF 几何同步）。 */
	readonly anchorElement?: HTMLElement | null;
	/** 可选 CSS Anchor 名称（形如 `--hc-floor-1`）。 */
	readonly anchorName?: string;
	/** 顶部吸顶栏与底部写作台高度，用于楼层裁剪防遮挡（D14）。 */
	readonly stickyHeaderHeightPx?: number;
	readonly composerHeightPx?: number;
	/** 桌面 `[stage 1fr][prose 64ch]` 伴随正文内容与「查看原文」逃生舱内容（I4）。 */
	readonly proseNode?: ReactNode;
	readonly rawProseText?: string;
	/** 故事级回退纸墨时直接展示的服务端 `mvu.*` 状态只读摘要（不丢状态）。 */
	readonly serverMvuState?: Readonly<Record<string, unknown>>;
	/** 熔断器快照；tripped 时自动降级纸墨并展示不可退隐告警条。 */
	readonly circuitSnapshot?: CircuitBreakerSnapshot;
	/** U13 原子 MVU 状态栏刷新门快照（展示被拒写入告警条与沙箱拒绝诊断）。 */
	readonly mvuGateSnapshot?: MvuStatusBarGateSnapshot;
	/** 当前等待决策的 JIT 运行时权限拦截请求。 */
	readonly pendingJitIntercept?: JitInterceptRequest | null;
	/** 强制指定视口宽度（供单测与响应式验证使用，省略时读 `window.innerWidth`）。 */
	readonly viewportWidthOverride?: number;
	readonly onFallbackPaperAndInk?: () => void;
	readonly onRecoverSandbox?: () => void;
	readonly onJitDecision?: (
		requestId: string,
		decision: "allow-once" | "allow-always" | "deny",
	) => void;
	readonly onClose?: () => void;
}

function supportsCssAnchorPositioning(): boolean {
	return (
		typeof CSS !== "undefined" &&
		typeof CSS.supports === "function" &&
		CSS.supports("anchor-name", "--hc-test")
	);
}

/**
 * D14 & R2 中立重卡宿主（单 `createPortal(..., document.body)` 永不 reparent）：
 * - 严格位于 `features/heavy-card/`，零导入 `v4/` 或 `shell/`（D2）；
 * - 楼层级：`max-width: 1040px` breakout，桌面优先 CSS Anchor Positioning，回退 rAF 合成层变量；
 * - 故事级原卡舞台：桌面 `[stage 1fr][prose 64ch]`；`< 720px` 手机端强制 `65dvh`/全屏底屉且零 inline-slot 几何追随（R2）；
 * - 配「查看原文」逃生舱（I4）与故事级「回退纸墨」（直读服务端 `mvu.*` 不丢状态）。
 */
export function HeavyCardStageHost(props: HeavyCardStageHostProps) {
	const {
		storyId,
		title,
		active,
		mode,
		srcDoc,
		anchorElement = null,
		anchorName,
		stickyHeaderHeightPx = 56,
		composerHeightPx = 88,
		proseNode,
		rawProseText,
		serverMvuState,
		circuitSnapshot,
		mvuGateSnapshot,
		pendingJitIntercept = null,
		viewportWidthOverride,
		onFallbackPaperAndInk,
		onRecoverSandbox,
		onJitDecision,
		onClose,
	} = props;

	const portalRef = useRef<HTMLDivElement | null>(null);
	const [showRawEscape, setShowRawEscape] = useState(false);
	const [paperFallback, setPaperFallback] = useState(false);
	const [drawerHeight, setDrawerHeight] =
		useState<HeavyCardDrawerHeight>("65dvh");
	const [isMobile, setIsMobile] = useState<boolean>(() => {
		if (viewportWidthOverride !== undefined) {
			return isMobileWidth(viewportWidthOverride);
		}
		if (typeof window !== "undefined") {
			return isMobileWidth(window.innerWidth);
		}
		return false;
	});

	useEffect(() => {
		if (!active) return;
		if (viewportWidthOverride !== undefined) {
			setIsMobile(isMobileWidth(viewportWidthOverride));
			return;
		}
		const sync = () => {
			if (typeof window !== "undefined") {
				setIsMobile(isMobileWidth(window.innerWidth));
			}
		};
		sync();
		const unsub = subscribeMediaQuery(MEDIA_QUERIES.mobile, (matches) => {
			setIsMobile(matches);
		});
		window.addEventListener("resize", sync, { passive: true });
		return () => {
			unsub();
			window.removeEventListener("resize", sync);
		};
	}, [active, viewportWidthOverride]);

	const useAnchorCss =
		mode === "floor-breakout" &&
		!isMobile &&
		anchorName !== undefined &&
		supportsCssAnchorPositioning();

	// R2 硬性约束：`< 720px` 禁止任何 inline-slot rAF 几何追随，统一走底屉。
	const shouldTrackAnchorViaRaf =
		active &&
		mode === "floor-breakout" &&
		!isMobile &&
		!useAnchorCss &&
		anchorElement !== null;

	useEffect(() => {
		if (!active) return;
		const portal = portalRef.current;
		if (!shouldTrackAnchorViaRaf || portal === null || anchorElement === null) {
			return;
		}
		let rafId = 0;
		const syncRect = () => {
			rafId = 0;
			if (!anchorElement.isConnected) return;
			const rect = anchorElement.getBoundingClientRect();
			const width = Math.min(
				FLOOR_BREAKOUT_MAX_WIDTH_PX,
				Math.round(rect.width),
			);
			const clipTop = Math.max(0, Math.round(stickyHeaderHeightPx - rect.top));
			const viewportH =
				typeof window !== "undefined" ? window.innerHeight : 900;
			const clipBottom = Math.max(
				0,
				Math.round(rect.bottom - (viewportH - composerHeightPx)),
			);
			portal.style.setProperty("--hc-top", `${Math.round(rect.top)}px`);
			portal.style.setProperty("--hc-left", `${Math.round(rect.left)}px`);
			portal.style.setProperty("--hc-width", `${width}px`);
			portal.style.setProperty("--hc-height", `${Math.round(rect.height)}px`);
			portal.style.setProperty("--hc-clip-top", `${clipTop}px`);
			portal.style.setProperty("--hc-clip-bottom", `${clipBottom}px`);
		};
		const schedule = () => {
			if (rafId !== 0) return;
			rafId = window.requestAnimationFrame(syncRect);
		};
		syncRect();
		window.addEventListener("scroll", schedule, {
			passive: true,
			capture: true,
		});
		window.addEventListener("resize", schedule, { passive: true });
		return () => {
			if (rafId !== 0) window.cancelAnimationFrame(rafId);
			window.removeEventListener("scroll", schedule, true);
			window.removeEventListener("resize", schedule);
		};
	}, [
		active,
		shouldTrackAnchorViaRaf,
		anchorElement,
		stickyHeaderHeightPx,
		composerHeightPx,
	]);

	const isTripped = circuitSnapshot?.state === "tripped";
	const inPaperFallback = isTripped || paperFallback;
	const layoutKind =
		mode === "story-stage"
			? isMobile
				? "mobile-bottom-drawer"
				: "desktop-split-stage"
			: isMobile
				? "mobile-bottom-drawer"
				: useAnchorCss
					? "floor-breakout-anchor"
					: "floor-breakout-raf";

	const containerStyle = useMemo<CSSProperties>(() => {
		if (layoutKind === "mobile-bottom-drawer") {
			return {
				position: "fixed",
				insetInline: 0,
				bottom: 0,
				height: drawerHeight === "fullscreen" ? "100dvh" : "65dvh",
				zIndex: 40,
			};
		}
		if (layoutKind === "desktop-split-stage") {
			return {
				position: "fixed",
				inset: 0,
				display: "grid",
				gridTemplateColumns: "1fr minmax(0, 64ch)",
				zIndex: 30,
			};
		}
		if (layoutKind === "floor-breakout-anchor" && anchorName !== undefined) {
			return {
				position: "fixed",
				maxWidth: `${FLOOR_BREAKOUT_MAX_WIDTH_PX}px`,
				// CSS Anchor Positioning 属性（不支持时已走 rAF 分支）
				...({ positionAnchor: anchorName } as CSSProperties),
				zIndex: 20,
			};
		}
		return {
			position: "fixed",
			top: "var(--hc-top, 0px)",
			left: "var(--hc-left, 0px)",
			width: "var(--hc-width, 100%)",
			maxWidth: `${FLOOR_BREAKOUT_MAX_WIDTH_PX}px`,
			height: "var(--hc-height, auto)",
			clipPath:
				"inset(var(--hc-clip-top, 0px) 0px var(--hc-clip-bottom, 0px) 0px)",
			zIndex: 20,
		};
	}, [layoutKind, drawerHeight, anchorName]);

	const portalTarget = typeof document !== "undefined" ? document.body : null;
	if (!active || portalTarget === null) return null;

	const mvuDisplayState =
		mvuGateSnapshot?.committedState ?? serverMvuState ?? {};
	const mvuEntries = Object.entries(mvuDisplayState);
	const alerts = [
		...(isTripped && circuitSnapshot?.trippedReason
			? [circuitSnapshot.trippedReason]
			: []),
		...(mvuGateSnapshot?.alerts ?? []),
	];

	return createPortal(
		<div
			ref={portalRef}
			key={storyId}
			data-testid="heavy-card-stage-host"
			data-story-id={storyId}
			data-mode={mode}
			data-layout={layoutKind}
			data-breakpoint-mobile={String(BREAKPOINTS.mobile)}
			data-inline-geometry-tracking={shouldTrackAnchorViaRaf ? "raf" : "none"}
			data-fallback={inPaperFallback ? "paper-and-ink" : "sandbox"}
			role={layoutKind === "mobile-bottom-drawer" ? "dialog" : "region"}
			aria-modal={layoutKind === "mobile-bottom-drawer" ? true : undefined}
			aria-label={title}
			style={containerStyle}
		>
			<div data-testid="heavy-card-stage-column">
				<header data-testid="heavy-card-toolbar">
					<span>{title}</span>
					<div>
						{layoutKind === "mobile-bottom-drawer" ? (
							<button
								type="button"
								data-testid="heavy-card-drawer-toggle"
								onClick={() =>
									setDrawerHeight((prev) =>
										prev === "65dvh" ? "fullscreen" : "65dvh",
									)
								}
							>
								{drawerHeight === "65dvh" ? "展开全屏" : "收为 65dvh"}
							</button>
						) : null}
						<button
							type="button"
							data-testid="heavy-card-view-raw"
							onClick={() => setShowRawEscape((v) => !v)}
						>
							查看原文
						</button>
						<button
							type="button"
							data-testid="heavy-card-fallback-paper"
							onClick={() => {
								setPaperFallback(true);
								onFallbackPaperAndInk?.();
							}}
						>
							回退纸墨
						</button>
						{inPaperFallback && !isTripped ? (
							<button
								type="button"
								data-testid="heavy-card-restore-stage"
								onClick={() => {
									setPaperFallback(false);
									onRecoverSandbox?.();
								}}
							>
								恢复原卡舞台
							</button>
						) : null}
						{onClose !== undefined ? (
							<button
								type="button"
								data-testid="heavy-card-close"
								onClick={onClose}
							>
								关闭
							</button>
						) : null}
					</div>
				</header>

				{alerts.length > 0 ? (
					<div role="alert" data-testid="heavy-card-alert-bar">
						{alerts.map((msg, idx) => (
							<p key={`${idx}-${msg}`}>{msg}</p>
						))}
					</div>
				) : null}

				{pendingJitIntercept !== null ? (
					<section
						aria-label="运行时权限拦截"
						data-testid="heavy-card-jit-bar"
						data-forbidden={pendingJitIntercept.forbidden ? "true" : "false"}
					>
						<span>
							{pendingJitIntercept.forbidden
								? `已拦截越权调用：${pendingJitIntercept.method}（${pendingJitIntercept.detail}）`
								: `原卡请求权限「${pendingJitIntercept.capability}」：${pendingJitIntercept.method}`}
						</span>
						{!pendingJitIntercept.forbidden ? (
							<div>
								<button
									type="button"
									onClick={() =>
										onJitDecision?.(pendingJitIntercept.id, "allow-once")
									}
								>
									允许一次
								</button>
								<button
									type="button"
									onClick={() =>
										onJitDecision?.(pendingJitIntercept.id, "allow-always")
									}
								>
									始终允许
								</button>
								<button
									type="button"
									onClick={() =>
										onJitDecision?.(pendingJitIntercept.id, "deny")
									}
								>
									拒绝
								</button>
							</div>
						) : null}
					</section>
				) : null}

				{inPaperFallback ? (
					<section data-testid="heavy-card-paper-fallback">
						<p>已回退纸墨模式，以下直读服务端 mvu.* 状态（原文与状态零损）：</p>
						<dl data-testid="heavy-card-server-mvu-state">
							{mvuEntries.length === 0 ? (
								<dd>暂无结构化变量</dd>
							) : (
								mvuEntries.map(([key, val]) => (
									<div key={key}>
										<dt>{key}</dt>
										<dd>
											{typeof val === "object" && val !== null
												? JSON.stringify(val)
												: String(val)}
										</dd>
									</div>
								))
							)}
						</dl>
					</section>
				) : (
					<iframe
						title={title}
						data-testid="heavy-card-iframe"
						sandbox={HEAVY_CARD_SANDBOX_ATTR}
						srcDoc={srcDoc}
					/>
				)}

				{showRawEscape ? (
					<section aria-label="原文逃生舱" data-testid="heavy-card-raw-escape">
						<pre>{rawProseText ?? ""}</pre>
					</section>
				) : null}

				{mvuGateSnapshot !== undefined &&
				mvuGateSnapshot.diagnostics.length > 0 ? (
					<section
						aria-label="沙箱拒绝"
						data-testid="heavy-card-sandbox-rejections"
					>
						<ul>
							{mvuGateSnapshot.diagnostics.map((d) => (
								<li key={d.id}>
									{d.path}: {d.reason}
								</li>
							))}
						</ul>
					</section>
				) : null}
			</div>

			{layoutKind === "desktop-split-stage" && proseNode !== undefined ? (
				<aside data-testid="heavy-card-prose-column">{proseNode}</aside>
			) : null}
		</div>,
		portalTarget,
	);
}
