import type {
	ChannelProbeResult,
	ContextBreakdownResponse,
	FloorCost,
	FloorCostCacheSummary,
	FloorCostPlanSummary,
	NodeContextCacheSummary,
	SandboxRejectionsView,
	StoryCacheHistoryView,
	UsageStatsRole,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../api";
import { CacheSparkline, type CacheSparklinePoint } from "./CacheSparkline";
import { ContextFullModal } from "./ContextFullModal";
import { RerollStats } from "./RerollStats";
import { describePrefixRebuildReason, describeTurnMode } from "./director-view";
import { formatFriendlyModelError } from "./model-errors";
import { type RunTimelineView, buildRunTimeline } from "./run-timeline";
import {
	TLink,
	errorText,
	formatTokens,
	onStoryMutated,
	sp,
	useLoad,
	useToast,
} from "./ui";
import { useServerEvents } from "./useServerEvents";
import "./panels.css";

// 检视器：研发与排障用的数字都在这里，一级界面不放（v5 §8.1）。

interface FloorCostRow {
	readonly nodeId: string;
	readonly no: number;
	readonly cost: FloorCost | null;
}

interface Rejection {
	readonly id: number;
	readonly kind: string;
	readonly text: string;
	readonly reason: string;
}

const CTX_COLOR: Readonly<Record<string, string>> = {
	pref: "--ctx-pref",
	timeline: "--ctx-timeline",
	raw: "--ctx-raw",
	state: "--ctx-state",
	record: "--ctx-record",
	wiki: "--ctx-wiki",
	lore: "--ctx-lore",
	director: "--ctx-director",
	other: "--ctx-other",
};

export function InspectorError({
	message,
	onRetry,
}: {
	readonly message: string;
	readonly onRetry: () => void;
}) {
	return (
		<div className="v4err insp-err" role="alert">
			<span>{message}</span>
			<button type="button" className="btn ghost sm" onClick={onRetry}>
				重试
			</button>
		</div>
	);
}

const CACHE_ZONES = [
	{ key: "coldPrefix", label: "冷前缀", color: "--ctx-lore" },
	{ key: "chapterArchives", label: "章归档", color: "--ctx-timeline" },
	{ key: "historyBlocks", label: "历史", color: "--ctx-raw" },
	{ key: "hotSuffix", label: "热后缀", color: "--ctx-state" },
	{ key: "contract", label: "契约", color: "--ctx-other" },
] as const;

/** 检视器五区缓存健康条与重建原因诊断。 */
export function InspectorCacheHealthBar({
	cache,
	storyId = null,
	onJumpToFloor,
}: {
	readonly cache: FloorCostCacheSummary | NodeContextCacheSummary;
	readonly storyId?: string | null;
	readonly onJumpToFloor?: () => void;
}) {
	const zones = cache.zoneTokens ?? null;
	const zoneItems =
		zones === null
			? []
			: CACHE_ZONES.map((item) => ({
					...item,
					tokens: zones[item.key],
				}));
	const zoneTotal = zoneItems.reduce((sum, item) => sum + item.tokens, 0);
	const nonZeroZones = zoneItems.filter((item) => item.tokens > 0);
	const rebuildLabel = describePrefixRebuildReason(cache.prefixRebuildReason);
	const degraded = cache.degraded === true;
	const breakFloorHref =
		storyId !== null &&
		storyId.length > 0 &&
		cache.breakFloor != null &&
		cache.breakFloor > 0
			? `/stories/${encodeURIComponent(storyId)}/play?floor=${cache.breakFloor}`
			: null;

	return (
		<div
			className="insp-cache-box"
			data-degraded={degraded}
			aria-label="Prompt 缓存五区健康"
		>
			<div className="insp-cache-head">
				<strong>Prompt 缓存五区</strong>
				{degraded ? (
					<span className="pill bad">
						布局降级
						{cache.breakFloor != null ? ` · 第 ${cache.breakFloor} 楼击穿` : ""}
					</span>
				) : cache.prefixRebuildReason &&
					cache.prefixRebuildReason !== "initial" ? (
					<span className="pill mute">{rebuildLabel}</span>
				) : (
					<span className="pill teal">
						{cache.prefixRebuildReason === "initial"
							? "首轮基准"
							: "冷热分离正常"}
					</span>
				)}
			</div>
			{nonZeroZones.length > 0 && zoneTotal > 0 ? (
				<>
					<div
						className="insp-ctx-bar"
						role="img"
						aria-label={`缓存五区分布：${nonZeroZones
							.map(
								(item) =>
									`${item.label} ${Math.round((item.tokens / zoneTotal) * 100)}%`,
							)
							.join("、")}`}
					>
						{nonZeroZones.map((item) => {
							const pct = Math.round((item.tokens / zoneTotal) * 100);
							return (
								<span
									key={item.key}
									className="insp-ctx-seg"
									style={{
										flex: item.tokens,
										background: `var(${item.color})`,
									}}
									title={`${item.label}：${formatTokenCount(item.tokens)}（${pct}%）`}
								/>
							);
						})}
					</div>
					<div className="insp-cache-legend">
						{zoneItems.map((item) => (
							<span key={item.key} className="insp-ctx-label">
								<i
									className="insp-ctx-dot"
									style={{ background: `var(${item.color})` }}
								/>
								{item.label} {formatTokens(item.tokens)}
							</span>
						))}
					</div>
				</>
			) : null}
			<p className="insp-cache-diag muted">
				重建原因：{rebuildLabel}
				{cache.prefixStabilityRate != null
					? ` · 前缀稳定 ${Math.round(cache.prefixStabilityRate * 100)}%`
					: ""}
				{cache.cachedTokensRate != null
					? ` · 实测命中 ${Math.round(cache.cachedTokensRate * 100)}%`
					: ""}
			</p>
			{degraded && (cache.degradationReason || cache.breakFloor != null) ? (
				<p className="v4err insp-cache-degrade">
					{cache.degradationReason ?? rebuildLabel}
					{cache.breakFloor != null ? `（第 ${cache.breakFloor} 楼击穿）` : ""}
					{breakFloorHref !== null ? (
						<>
							{" · "}
							<TLink
								className="mem-floor-link"
								to={breakFloorHref}
								onClick={onJumpToFloor}
							>
								直跳第 {cache.breakFloor} 楼
							</TLink>
						</>
					) : null}
				</p>
			) : null}
		</div>
	);
}

/** 规划写法固定阶段明细。 */
export function InspectorPlanPhasesSection({
	plan,
	totalMs,
}: {
	readonly plan: FloorCostPlanSummary;
	readonly totalMs: number | null;
}) {
	return (
		<section aria-label="规划阶段">
			<div className="insp-cache-head">
				<h3 style={{ margin: 0 }}>规划阶段</h3>
				<span className="pill mute">
					{plan.prepared ? "提前备好" : "回合内规划"}
				</span>
			</div>
			{plan.phases.length === 0 ? (
				<p className="muted">本轮未记录准备阶段调用。</p>
			) : (
				<ol className="insplist run-steps">
					{plan.phases.map((phase) => {
						const tokenNote =
							phase.promptTokens !== null || phase.completionTokens !== null
								? ` · 输入 ${formatTokens(phase.promptTokens ?? 0)} / 输出 ${formatTokens(phase.completionTokens ?? 0)}`
								: "";
						return (
							<li key={phase.name}>
								<b>{phase.name}</b> {(phase.durationMs / 1000).toFixed(1)} 秒
								{tokenNote}
							</li>
						);
					})}
				</ol>
			)}
			{totalMs !== null ? (
				<p className="muted" style={{ margin: "6px 0 0", fontSize: 12 }}>
					本轮总耗时（含规划与正文）：{(totalMs / 1000).toFixed(1)} 秒
				</p>
			) : null}
		</section>
	);
}

const CACHE_HISTORY_ROLE_LABELS: Readonly<Record<UsageStatsRole, string>> = {
	writer: "正文",
	settler: "记忆整理",
	planner: "规划",
	assistant: "助手",
	other: "后台",
};

/** 检视器上下文顶部的单故事近 15 轮缓存稳定率折线与断缓存归因提示。 */
export function InspectorStoryCacheTrend({
	history,
}: {
	readonly history: StoryCacheHistoryView;
}) {
	const recent = history.points.slice(-15);
	const sparkPoints: readonly CacheSparklinePoint[] = recent.map((point) => {
		const roleLabel = CACHE_HISTORY_ROLE_LABELS[point.role] ?? point.role;
		const floorLabel =
			point.floorNo !== null ? `第 ${point.floorNo} 楼` : roleLabel;
		const rate = point.cacheHitRate ?? point.prefixStabilityRate;
		const detailParts = [
			roleLabel,
			point.cachedTokens !== null
				? `命中 ${formatTokens(point.cachedTokens)} / ${formatTokens(point.promptTokens)}`
				: `输入 ${formatTokens(point.promptTokens)}`,
			point.prefixStabilityRate !== null
				? `前缀稳定 ${Math.round(point.prefixStabilityRate * 100)}%`
				: null,
			point.degraded
				? (point.degradationReason ?? "缓存布局降级")
				: point.rebuildReason !== null
					? describePrefixRebuildReason(point.rebuildReason)
					: null,
		].filter((part): part is string => part !== null);
		return {
			id: point.id,
			label: floorLabel,
			value: rate,
			detail: detailParts.join(" · "),
			highlightBreak:
				point.degraded ||
				(point.rebuildReason !== null && point.rebuildReason !== "initial") ||
				(point.cacheHitRate === 0 && point.promptTokens > 0),
		};
	});

	if (recent.length === 0 && history.topBreakReasons.length === 0) {
		return null;
	}

	return (
		<div
			className="insp-cache-box"
			data-testid="inspector-cache-history"
			aria-label="本故事缓存趋势"
			style={{
				display: "flex",
				flexDirection: "column",
				gap: "6px",
				marginBottom: "10px",
			}}
		>
			<div className="insp-cache-head">
				<strong>本故事近 {recent.length} 轮缓存趋势</strong>
				<span className="pill teal">
					累计省 {formatTokens(history.savedInputTokens)} token
				</span>
			</div>
			<CacheSparkline
				points={sparkPoints}
				ariaLabel={`本故事近 ${recent.length} 轮缓存稳定率与命中率折线图`}
				emptyText="尚无缓存稳定率或命中率采样。"
				height={68}
				testId="inspector-cache-sparkline"
			/>
			<div
				className="muted"
				style={{
					display: "flex",
					flexWrap: "wrap",
					gap: "8px",
					fontSize: "12px",
				}}
			>
				<span>
					均命中{" "}
					{history.avgCacheHitRate !== null
						? `${Math.round(history.avgCacheHitRate * 100)}%`
						: "—"}
				</span>
				<span>
					均稳定{" "}
					{history.avgPrefixStabilityRate !== null
						? `${Math.round(history.avgPrefixStabilityRate * 100)}%`
						: "—"}
				</span>
				<span>实测 {history.totalMeasuredCalls} 次</span>
			</div>
			{history.topBreakReasons.length > 0 ? (
				<div
					data-testid="inspector-cache-break-reasons"
					style={{
						display: "flex",
						flexWrap: "wrap",
						alignItems: "center",
						gap: "6px",
						fontSize: "12px",
					}}
				>
					<span className="muted">断缓存归因：</span>
					{history.topBreakReasons.map((reason) => (
						<span
							key={reason.code}
							className={reason.code === "initial" ? "pill mute" : "pill bad"}
						>
							{reason.label} ×{reason.count}
						</span>
					))}
				</div>
			) : history.totalMeasuredCalls > 0 ? (
				<p className="muted" style={{ margin: 0, fontSize: "12px" }}>
					近期前缀保持连续稳定，未发现断缓存击穿。
				</p>
			) : null}
		</div>
	);
}

/** 检视器上下文分层占比条与明细，纯 CSS 令牌驱动，便于复用与单测。 */
export function InspectorContextSection({
	data,
	cache = null,
	cacheHistory = null,
	storyId = null,
	onJumpToFloor,
	error,
	onRetry,
}: {
	readonly data: ContextBreakdownResponse | null;
	readonly cache?: FloorCostCacheSummary | NodeContextCacheSummary | null;
	readonly cacheHistory?: StoryCacheHistoryView | null;
	readonly storyId?: string | null;
	readonly onJumpToFloor?: () => void;
	readonly error: string | null;
	readonly onRetry: () => void;
}) {
	const breakdown = data?.breakdown ?? null;
	const categories = breakdown?.categories ?? [];
	const catTotal = categories.reduce((sum, item) => sum + item.tokens, 0);
	const budgetTokens = breakdown?.budgetTokens ?? 0;
	const budgetPct =
		breakdown !== null && budgetTokens > 0
			? Math.min(100, Math.round((breakdown.totalTokens / budgetTokens) * 100))
			: null;
	const droppedCount = data?.droppedCount ?? 0;
	const nonZeroCategories = categories.filter((item) => item.tokens > 0);

	return (
		<section aria-label="上下文">
			<h3>
				上下文
				{breakdown === null
					? ""
					: ` · ${formatTokenCount(breakdown.totalTokens)}`}
			</h3>
			{error !== null ? (
				<InspectorError message={error} onRetry={onRetry} />
			) : breakdown === null ? (
				<>
					{cacheHistory !== null ? (
						<InspectorStoryCacheTrend history={cacheHistory} />
					) : null}
					{cache !== null ? (
						<InspectorCacheHealthBar
							cache={cache}
							storyId={storyId}
							onJumpToFloor={onJumpToFloor}
						/>
					) : null}
					<p className="muted">暂无</p>
				</>
			) : (
				<>
					{cacheHistory !== null ? (
						<InspectorStoryCacheTrend history={cacheHistory} />
					) : null}
					{cache !== null ? (
						<InspectorCacheHealthBar
							cache={cache}
							storyId={storyId}
							onJumpToFloor={onJumpToFloor}
						/>
					) : null}
					<div className="insp-ctx-meta">
						<span>
							{budgetPct !== null
								? `总预算使用率 ${budgetPct}%（${formatTokens(breakdown.totalTokens)} / ${formatTokens(budgetTokens)} token）`
								: `共 ${formatTokenCount(breakdown.totalTokens)}`}
						</span>
						<span
							style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
						>
							{budgetPct !== null && budgetPct >= 90 ? (
								<span className="pill bad">接近上限</span>
							) : null}
							{droppedCount > 0 ? (
								<span className="pill mute">未带入 {droppedCount} 项</span>
							) : null}
						</span>
					</div>
					{nonZeroCategories.length > 0 && catTotal > 0 ? (
						<div
							className="insp-ctx-bar"
							role="img"
							aria-label={`上下文各分层 token 占比：${nonZeroCategories
								.map(
									(item) =>
										`${item.label} ${Math.round((item.tokens / catTotal) * 100)}%`,
								)
								.join("、")}`}
						>
							{nonZeroCategories.map((item) => {
								const pct = Math.round((item.tokens / catTotal) * 100);
								return (
									<span
										key={item.id}
										className="insp-ctx-seg"
										style={{
											flex: item.tokens,
											background: `var(${CTX_COLOR[item.id] ?? "--soft"})`,
										}}
										title={`${item.label}：${formatTokenCount(item.tokens)}（${pct}%）`}
									/>
								);
							})}
						</div>
					) : null}
					<dl>
						{categories.map((item) => {
							const pct =
								catTotal > 0 ? Math.round((item.tokens / catTotal) * 100) : 0;
							return (
								<div key={item.id}>
									<dt className="insp-ctx-label">
										<i
											className="insp-ctx-dot"
											style={{
												background: `var(${CTX_COLOR[item.id] ?? "--soft"})`,
											}}
										/>
										{item.label}
									</dt>
									<dd className="num">
										{formatTokenCount(item.tokens)}
										{catTotal > 0 ? ` · ${pct}%` : ""}
									</dd>
								</div>
							);
						})}
					</dl>
				</>
			)}
		</section>
	);
}

const ROLES = [
	{ role: "writer", label: "正文" },
	{ role: "settler", label: "记忆整理" },
	{ role: "planner", label: "规划" },
] as const;

const EXTRACTION_LABELS: Readonly<Record<string, string>> = {
	idle: "未开始",
	running: "抽取中",
	paused: "已暂停",
	done: "已完成",
	failed: "有失败章",
};

const COMPILATION_LABELS: Readonly<Record<string, string>> = {
	idle: "未汇编",
	running: "汇编中",
	done: "已汇编",
	failed: "汇编失败",
};

const SUPPORT: Readonly<Record<string, string>> = {
	supported: "支持",
	unsupported: "不支持",
	unknown: "未知",
	streaming: "流式",
	buffered: "整段",
};

function average(count: number, floors: number): string {
	return floors === 0 ? "—" : (count / floors).toFixed(1);
}

function formatTokenCount(value: number | null | undefined): string {
	if (value === null || value === undefined) return "—";
	return `${formatTokens(value)} token`;
}

export function Inspector({
	storyId,
	focusSection = null,
	onClose,
}: {
	readonly storyId: string | null;
	readonly focusSection?: "context" | null;
	readonly onClose: () => void;
}) {
	const toast = useToast();
	const [refreshTick, setRefreshTick] = useState(0);
	const [contextModalNodeId, setContextModalNodeId] = useState<string | null>(
		null,
	);
	const asideRef = useRef<HTMLElement | null>(null);
	const closeBtnRef = useRef<HTMLButtonElement | null>(null);
	const modalReturnFocusRef = useRef<HTMLElement | null>(null);

	// 开板移入焦点，关板还原焦点到触发元素。
	useEffect(() => {
		const previous =
			typeof document !== "undefined" &&
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		(closeBtnRef.current ?? asideRef.current)?.focus({ preventScroll: true });
		return () => {
			if (previous?.isConnected && typeof previous.focus === "function") {
				previous.focus({ preventScroll: true });
			}
		};
	}, []);

	// 切换故事时收起嵌套的完整上下文弹窗。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 仅在故事变更时重置嵌套弹窗
	useEffect(() => {
		setContextModalNodeId(null);
	}, [storyId]);

	useEffect(() => {
		const close = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape") {
				// 嵌套的完整上下文弹窗打开时优先由弹窗自己响应 Esc。
				if (contextModalNodeId !== null) return;
				event.preventDefault();
				onClose();
			}
		};
		window.addEventListener("keydown", close);
		return () => window.removeEventListener("keydown", close);
	}, [onClose, contextModalNodeId]);

	const openContextFull = useCallback((nodeId: string) => {
		if (
			typeof document !== "undefined" &&
			document.activeElement instanceof HTMLElement
		) {
			modalReturnFocusRef.current = document.activeElement;
		}
		setContextModalNodeId(nodeId);
	}, []);

	const closeContextFull = useCallback(() => {
		setContextModalNodeId(null);
		const target = modalReturnFocusRef.current;
		modalReturnFocusRef.current = null;
		if (target?.isConnected && typeof target.focus === "function") {
			target.focus({ preventScroll: true });
		} else {
			closeBtnRef.current?.focus({ preventScroll: true });
		}
	}, []);

	const triggerRefresh = () => {
		setRefreshTick((n) => n + 1);
		toast("已刷新检视器数据");
	};

	return (
		<>
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在窗口上处理 */}
			<div className="inspscrim" aria-hidden="true" onClick={onClose} />
			<aside
				ref={asideRef}
				tabIndex={-1}
				className="inspector"
				// biome-ignore lint/a11y/useSemanticElements: 抽屉随状态挂载，不用 dialog 元素的开合接口
				role="dialog"
				aria-modal="true"
				aria-label="检视器"
			>
				<header>
					<h2>检视器</h2>
					<div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
						<button
							type="button"
							className="btn ghost sm"
							aria-label="刷新检视器数据"
							onClick={triggerRefresh}
						>
							刷新
						</button>
						<button
							ref={closeBtnRef}
							type="button"
							className="btn ghost sm"
							aria-label="关闭检视器"
							onClick={onClose}
						>
							✕
						</button>
					</div>
				</header>
				{storyId === null ? null : (
					<StoryInspector
						storyId={storyId}
						refreshTick={refreshTick}
						focusSection={focusSection}
						onOpenContextFull={openContextFull}
						onClose={onClose}
					/>
				)}
				<CanonExtractionSection
					onNavigate={onClose}
					refreshTick={refreshTick}
				/>
				<ProbeSection onNavigate={onClose} refreshTick={refreshTick} />
			</aside>
			{storyId !== null && contextModalNodeId !== null ? (
				<ContextFullModal
					open
					storyId={storyId}
					nodeId={contextModalNodeId}
					onClose={closeContextFull}
					onReinjectChanged={() => setRefreshTick((n) => n + 1)}
				/>
			) : null}
		</>
	);
}

function StoryInspector({
	storyId,
	refreshTick,
	focusSection = null,
	onOpenContextFull,
	onClose,
}: {
	readonly storyId: string;
	readonly refreshTick: number;
	readonly focusSection?: "context" | null;
	readonly onOpenContextFull: (nodeId: string) => void;
	readonly onClose: () => void;
}) {
	const toast = useToast();
	const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
	const contextSectionRef = useRef<HTMLDivElement | null>(null);
	const floors = useLoad<{ floors: readonly FloorCostRow[] }>(
		() => api.get(sp(storyId, "/floors")),
		[storyId, refreshTick],
	);
	const context = useLoad<ContextBreakdownResponse>(
		() =>
			api.get(
				sp(
					storyId,
					selectedNodeId === null
						? "/context"
						: `/context?nodeId=${encodeURIComponent(selectedNodeId)}`,
				),
			),
		[storyId, selectedNodeId, refreshTick],
	);
	const jobs = useLoad(() => api.getJobs(storyId), [storyId, refreshTick]);
	const memory = useLoad<{ rejections: readonly Rejection[] }>(
		() => api.get(sp(storyId, "/memory")),
		[storyId, refreshTick],
	);
	const sandbox = useLoad<SandboxRejectionsView>(
		() => api.getSandboxRejections(storyId),
		[storyId, refreshTick],
	);
	const cacheHistory = useLoad<StoryCacheHistoryView>(
		() => api.getStoryCacheHistory(storyId, { limit: 20 }),
		[storyId, refreshTick],
	);

	// 切换故事时重置已选楼层，回到最新楼层。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 仅在切换故事时重置选中楼层
	useEffect(() => {
		setSelectedNodeId(null);
	}, [storyId]);

	useEffect(() => {
		if (focusSection !== "context") return;
		const timer = window.setTimeout(() => {
			contextSectionRef.current?.scrollIntoView({
				behavior: "smooth",
				block: "start",
			});
		}, 60);
		return () => window.clearTimeout(timer);
	}, [focusSection]);

	// 订阅故事级变更事件（如助手批准改写/台账变更、楼层变更），自动刷新检视器。
	useEffect(
		() =>
			onStoryMutated(storyId, () => {
				floors.reload();
				context.reload();
				jobs.reload();
				memory.reload();
				sandbox.reload();
				cacheHistory.reload();
			}),
		[
			storyId,
			floors.reload,
			context.reload,
			jobs.reload,
			memory.reload,
			sandbox.reload,
			cacheHistory.reload,
		],
	);

	const costFloors = (floors.data?.floors ?? []).filter(
		(floor) => floor.cost !== null,
	);
	const latestFloor = costFloors.at(-1);
	const activeFloor =
		(selectedNodeId !== null
			? costFloors.find((floor) => floor.nodeId === selectedNodeId)
			: undefined) ?? latestFloor;
	const cost = activeFloor?.cost ?? null;
	const prefixStabilityRate = cost?.prefixStabilityRate ?? null;
	const cachedTokensRate =
		cost === null
			? null
			: cost.cachedTokensRate !== undefined
				? cost.cachedTokensRate
				: cost.cached !== null && cost.input !== null && cost.input > 0
					? Math.min(1, cost.cached / cost.input)
					: null;
	const fullContextNodeId = activeFloor?.nodeId ?? context.data?.nodeId ?? null;
	const calls = jobs.data?.calls;
	const counts = jobs.data?.counts;
	const budget = jobs.data?.budget;
	const staleVectorCount = jobs.data?.staleVectorCount ?? 0;
	const driftedEmbeddingModel = jobs.data?.driftedEmbeddingModel ?? null;
	const [rebuildingVectors, setRebuildingVectors] = useState(false);

	const triggerVectorRebuild = async () => {
		setRebuildingVectors(true);
		try {
			await api.rebuildEmbeddings(storyId);
			jobs.reload();
			toast("已排入后台重建记忆向量");
		} catch (error) {
			toast(errorText(error));
		} finally {
			setRebuildingVectors(false);
		}
	};

	return (
		<>
			<section aria-label="本轮">
				<div
					style={{
						display: "flex",
						justifyContent: "space-between",
						alignItems: "center",
						gap: 8,
						marginBottom: 8,
					}}
				>
					<h3 style={{ margin: 0 }}>
						本轮{activeFloor === undefined ? "" : ` · 第 ${activeFloor.no} 楼`}
					</h3>
					<div className="insp-turn-acts">
						{costFloors.length > 1 ? (
							<select
								className="v4in"
								aria-label="切换查看楼层"
								style={{ width: "auto", padding: "3px 8px", fontSize: 12 }}
								value={activeFloor?.nodeId ?? ""}
								onChange={(event) => setSelectedNodeId(event.target.value)}
							>
								{[...costFloors].reverse().map((floor) => (
									<option key={floor.nodeId} value={floor.nodeId}>
										第 {floor.no} 楼
										{floor.nodeId === latestFloor?.nodeId ? "（最新）" : ""}
									</option>
								))}
							</select>
						) : null}
						{fullContextNodeId !== null ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => onOpenContextFull(fullContextNodeId)}
							>
								查看完整上下文
							</button>
						) : null}
					</div>
				</div>
				{floors.error !== null ? (
					<InspectorError message={floors.error} onRetry={floors.reload} />
				) : cost === null ? (
					<p className="muted">暂无</p>
				) : (
					<dl>
						<dt>写法</dt>
						<dd>{describeTurnMode(cost.mode)}</dd>
						<dt>输入</dt>
						<dd className="num">{formatTokenCount(cost.input)}</dd>
						<dt>输出</dt>
						<dd className="num">{formatTokenCount(cost.output)}</dd>
						<dt>前缀稳定率</dt>
						<dd className="num">
							{prefixStabilityRate !== null
								? `${Math.round(prefixStabilityRate * 100)}%`
								: "—"}
						</dd>
						<dt>实测缓存命中</dt>
						<dd className="num">
							{cachedTokensRate !== null
								? `${Math.round(cachedTokensRate * 100)}%`
								: "—"}
						</dd>
						<dt>耗时</dt>
						<dd className="num">
							{(() => {
								const elapsedMs =
									cost.mode === "plan"
										? (cost.totalMs ?? cost.waitMs)
										: (cost.waitMs ?? cost.totalMs ?? null);
								if (elapsedMs === null) return "—";
								if (
									cost.mode === "plan" &&
									cost.firstTokenMs != null &&
									cost.firstTokenMs !== elapsedMs
								) {
									return `${(elapsedMs / 1000).toFixed(1)} 秒（正文首字 ${(cost.firstTokenMs / 1000).toFixed(1)} 秒）`;
								}
								return `${(elapsedMs / 1000).toFixed(1)} 秒`;
							})()}
						</dd>
					</dl>
				)}
			</section>
			{cost?.plan != null ? (
				<InspectorPlanPhasesSection
					plan={cost.plan}
					totalMs={cost.totalMs ?? cost.waitMs}
				/>
			) : null}
			{activeFloor === undefined ||
			cost === null ||
			cost.mode !== "deep" ? null : (
				<RunSection key={activeFloor.nodeId} nodeId={activeFloor.nodeId} />
			)}
			<div
				ref={contextSectionRef}
				id="insp-context-section"
				data-testid="inspector-context-section"
				data-focused={focusSection === "context" ? "true" : undefined}
				style={
					focusSection === "context"
						? {
								outline: "1px solid var(--gold)",
								borderRadius: 10,
								padding: 8,
							}
						: undefined
				}
			>
				{focusSection === "context" ? (
					<div
						className="mem-between"
						data-testid="inspector-explain-banner"
						style={{ marginBottom: 8 }}
					>
						<span className="pill gold">
							解释这一楼 · 本轮 Prompt 与缓存明细
						</span>
						{fullContextNodeId !== null ? (
							<button
								type="button"
								className="btn sm"
								onClick={() => onOpenContextFull(fullContextNodeId)}
							>
								查看完整 Prompt
							</button>
						) : null}
					</div>
				) : null}
				<InspectorContextSection
					data={context.data}
					cache={cost?.cache ?? null}
					cacheHistory={cacheHistory.data}
					storyId={storyId}
					onJumpToFloor={onClose}
					error={context.error}
					onRetry={context.reload}
				/>
			</div>
			<section aria-label="后台任务">
				<h3>后台任务</h3>
				{jobs.error !== null ? (
					<InspectorError message={jobs.error} onRetry={jobs.reload} />
				) : counts === undefined || calls === undefined ? (
					<p className="muted">暂无</p>
				) : (
					<>
						<dl>
							<dt>等待 / 进行</dt>
							<dd className="num">
								{counts.pending} / {counts.running}
							</dd>
							<dt>完成 / 失败</dt>
							<dd className="num">
								{counts.done} / {counts.failed}
							</dd>
							<dt>每楼调用</dt>
							<dd className="num">
								{average(calls.perFloor, calls.floors)}（{calls.floors} 楼）
							</dd>
							{budget === undefined ? null : (
								<>
									<dt>常规配额</dt>
									<dd className="num">
										{budget.regularUsed} / {budget.regularLimit}
									</dd>
								</>
							)}
							<dt>每楼 token</dt>
							<dd className="num">
								{calls.floors === 0
									? "—"
									: formatTokenCount(
											Math.round(calls.perFloorTokens / calls.floors),
										)}
							</dd>
							<dt>一次性导入</dt>
							<dd className="num">
								{budget?.exemptUsed.import ?? calls.oneTime}
							</dd>
							<dt>插图</dt>
							<dd className="num">
								{budget?.exemptUsed.illustration ?? calls.images}
							</dd>
							{budget === undefined ? null : (
								<>
									<dt>回放重算</dt>
									<dd className="num">{budget.exemptUsed.replay}</dd>
								</>
							)}
						</dl>
						{(budget?.recentEvents ?? []).length > 0 ? (
							<ul className="insplist">
								{budget?.recentEvents.slice(-5).map((item, idx) => (
									<li key={`${item.at}-${item.kind}-${idx}`}>
										<b>{item.kind}</b> {item.reason}
									</li>
								))}
							</ul>
						) : null}
						{staleVectorCount > 0 ? (
							<div className="inspdrift">
								<p className="v4err">
									嵌入模型已变更（{driftedEmbeddingModel ?? "旧版本"}），尚有{" "}
									{staleVectorCount} 条向量待重建
								</p>
								<button
									type="button"
									className="btn ghost sm"
									disabled={rebuildingVectors}
									onClick={() => void triggerVectorRebuild()}
								>
									{rebuildingVectors ? "已入队…" : "重建向量"}
								</button>
							</div>
						) : null}
						{(jobs.data?.recentErrors ?? []).length > 0 ? (
							<ul className="insplist">
								{jobs.data?.recentErrors.map((item) => (
									<li key={item.jobId}>
										<b>{item.kind}</b> {item.error}
									</li>
								))}
							</ul>
						) : null}
					</>
				)}
			</section>
			<section aria-label="拒收">
				<h3>拒收</h3>
				{memory.error !== null ? (
					<InspectorError message={memory.error} onRetry={memory.reload} />
				) : (memory.data?.rejections ?? []).length === 0 ? (
					<p className="muted">无</p>
				) : (
					<ul className="insplist">
						{memory.data?.rejections.map((item) => (
							<li key={item.id}>
								<b>{item.reason}</b> {item.text}
							</li>
						))}
					</ul>
				)}
			</section>
			<section aria-label="沙箱拒绝">
				<h3>沙箱拒绝</h3>
				{sandbox.error !== null ? (
					<InspectorError message={sandbox.error} onRetry={sandbox.reload} />
				) : (sandbox.data?.rejections ?? []).length === 0 ? (
					<p className="muted">无</p>
				) : (
					<ul className="insplist">
						{sandbox.data?.rejections.map((item) => (
							<li key={item.id}>
								<b>{item.kind === "bridge" ? "交互桥" : "联网"}</b>{" "}
								{item.renderer} · {item.target}：{item.reason}
								<span className="label">
									{" · "}
									{new Date(item.createdAt).toLocaleString()}
								</span>
							</li>
						))}
					</ul>
				)}
			</section>
			<section aria-label="重写率" className="insprr">
				<RerollStats storyId={storyId} />
			</section>
		</>
	);
}

/** 这一楼的运行记录：模型请求、工具调用、草稿与追加要求。快速写法不写运行记录。 */
function RunSection({ nodeId }: { readonly nodeId: string }) {
	const [view, setView] = useState<RunTimelineView | "none" | string | null>(
		null,
	);
	useEffect(() => {
		let active = true;
		api
			.getNodeRun(nodeId)
			.then((run) => {
				if (active) setView(buildRunTimeline(run));
			})
			.catch((error: unknown) => {
				if (!active) return;
				setView(
					error instanceof ApiError && error.status === 404
						? "none"
						: errorText(error),
				);
			});
		return () => {
			active = false;
		};
	}, [nodeId]);
	if (view === null || view === "none") return null;
	return (
		<section aria-label="运行记录">
			<h3>运行记录 · {typeof view === "string" ? "" : view.statusLabel}</h3>
			{typeof view === "string" ? (
				<p className="v4err" role="alert">
					{view}
				</p>
			) : (
				<ol className="insplist run-steps">
					{view.rows.map((row) => (
						<li key={row.seq}>
							<b>{row.label}</b> {row.detail}
						</li>
					))}
				</ol>
			)}
		</section>
	);
}

/** 原著抽取总览：一次性导入，不算进每楼后台调用预算。 */
function CanonExtractionSection({
	onNavigate,
	refreshTick,
}: {
	readonly onNavigate: () => void;
	readonly refreshTick: number;
}) {
	const overview = useLoad(
		() => api.getCanonExtractionOverview(),
		[refreshTick],
	);
	const books = overview.data?.books ?? [];
	const running = books.some(
		(item) =>
			item.compilation?.status === "running" ||
			item.extraction?.status === "running",
	);
	const sseActive = useServerEvents(
		null,
		(event) => {
			if (event.kind === "canon.updated" || event.kind === "jobs.updated") {
				overview.reload();
			}
		},
		running,
	);
	useEffect(() => {
		if (!running || sseActive) return;
		const timer = setInterval(() => overview.reload(), 15_000);
		return () => clearInterval(timer);
	}, [running, sseActive, overview.reload]);
	return (
		<section aria-label="原著抽取">
			<div
				style={{
					display: "flex",
					justifyContent: "space-between",
					alignItems: "center",
					gap: 8,
				}}
			>
				<h3>原著抽取与全书汇编</h3>
				<TLink className="btn ghost sm" to="/canon" onClick={onNavigate}>
					管理原著 ›
				</TLink>
			</div>
			<p className="muted">一次性导入，不计入每楼后台预算。</p>
			{overview.error !== null ? (
				<InspectorError message={overview.error} onRetry={overview.reload} />
			) : books.length === 0 ? (
				<p className="muted">还没有原著</p>
			) : (
				<ul className="insplist">
					{books.map(({ book, extraction, compilation }) => (
						<li key={book.id}>
							<b>{book.title}</b> {book.hasText ? "" : "原著包（不含原文） · "}
							{extraction === null
								? "未开始"
								: `${
										EXTRACTION_LABELS[extraction.status] ?? extraction.status
									} · ${extraction.doneChapters}/${extraction.totalChapters} 章${
										extraction.failedChapters === 0
											? ""
											: ` · 失败 ${extraction.failedChapters}`
									} · ${extraction.llmCalls} 次 · ${formatTokens(
										extraction.llmTokens,
									)} token`}
							<span className="label">
								{" · "}
								{compilation === null
									? "未汇编"
									: `汇编：${
											COMPILATION_LABELS[compilation.status] ??
											compilation.status
										} · ${compilation.llmCalls} 次 · ${formatTokens(
											compilation.llmTokens,
										)} token`}
							</span>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}

function ProbeSection({
	onNavigate,
	refreshTick,
}: {
	readonly onNavigate: () => void;
	readonly refreshTick: number;
}) {
	const [results, setResults] = useState<
		Readonly<Record<string, ChannelProbeResult | string>>
	>({});
	const [busy, setBusy] = useState<string | null>(null);
	const channels = useLoad(
		() => api.getChannels().catch(() => null),
		[refreshTick],
	);
	const needsModel =
		channels.data !== null && channels.data.roles.writer === null;

	const probe = async (role: (typeof ROLES)[number]["role"]) => {
		setBusy(role);
		try {
			const result = await api.probeChannel({ role });
			setResults((current) => ({ ...current, [role]: result }));
		} catch (error) {
			const friendly = formatFriendlyModelError(errorText(error));
			setResults((current) => ({ ...current, [role]: friendly.summary }));
		} finally {
			setBusy(null);
		}
	};

	return (
		<section aria-label="渠道体检">
			<div
				style={{
					display: "flex",
					justifyContent: "space-between",
					alignItems: "center",
					gap: 8,
				}}
			>
				<h3>渠道体检</h3>
				<TLink className="btn ghost sm" to="/settings" onClick={onNavigate}>
					模型设置 ›
				</TLink>
			</div>
			{needsModel ? (
				<p className="muted" style={{ marginBottom: 8 }}>
					尚未连接模型；请先前往「全局设置」配置模型渠道后再体检。
				</p>
			) : null}
			{ROLES.map(({ role, label }) => {
				const result = results[role];
				const unconfigured =
					channels.data !== null && channels.data.roles[role] === null;
				return (
					<div className="insprobe" key={role}>
						<div>
							<span>
								{label}
								{unconfigured ? (
									<span className="muted" style={{ marginLeft: 6 }}>
										（未配置）
									</span>
								) : null}
							</span>
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy !== null || unconfigured}
								title={
									unconfigured
										? "请先在全局设置配置该岗位模型后再体检"
										: undefined
								}
								onClick={() => void probe(role)}
							>
								{busy === role ? "体检中…" : "体检"}
							</button>
						</div>
						{result === undefined ? null : typeof result === "string" ? (
							<p className="v4err" role="alert">
								{result}
							</p>
						) : (
							<dl>
								<dt>模型</dt>
								<dd>
									{result.alias} · {result.channel}
								</dd>
								<dt>流式</dt>
								<dd>{SUPPORT[result.probe.streaming]}</dd>
								<dt>工具调用</dt>
								<dd>{SUPPORT[result.probe.functionCalling]}</dd>
								<dt>思考</dt>
								<dd>{SUPPORT[result.probe.thinking]}</dd>
								<dt>缓存统计</dt>
								<dd>{SUPPORT[result.probe.cacheStats]}</dd>
							</dl>
						)}
					</div>
				);
			})}
		</section>
	);
}
