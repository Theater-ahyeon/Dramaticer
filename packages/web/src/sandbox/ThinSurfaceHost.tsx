import type {
	FloorRenderView,
	SandboxBridgeCapability,
	SandboxDomainGroups,
} from "@dramaticer/protocol";
import {
	type ReactNode,
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import {
	FLOOR_SANDBOX_ATTRIBUTES,
	buildFloorSandboxDocument,
	parseFloorSandboxMessage,
	readFloorSandboxTheme,
} from "./floor-sandbox";
import { MIN_SANDBOX_HEIGHT, clampSandboxHeight } from "./sandbox";
import {
	DEFAULT_RENDER_WINDOW_BATCH,
	THIN_SURFACE_LIVE_LIMIT,
	ThinSurfaceLruPool,
	selectWindowedFloorRenderIds,
} from "./surface-lru-pool";
import {
	sanitizeFrozenSurfaceCss,
	sanitizeFrozenSurfaceHtml,
} from "./surface-snapshot-sanitizer";

const ThinSurfacePoolContext = createContext<ThinSurfaceLruPool | null>(null);

export interface ThinSurfacePoolProviderProps {
	readonly capacity?: number;
	readonly pool?: ThinSurfaceLruPool;
	readonly children: ReactNode;
}

/**
 * 为故事内所有楼层前端提供共享的 3 活体 iframe LRU 窗口池（S-C3）：
 * 保证任意时刻同时挂载的活跃沙箱 iframe ≤ 3 个，其余历史楼冻结为零 JS 静态快照并支持点击按需唤醒。
 */
export function ThinSurfacePoolProvider({
	capacity = THIN_SURFACE_LIVE_LIMIT,
	pool: externalPool,
	children,
}: ThinSurfacePoolProviderProps) {
	const ownedPool = useMemo(
		() => externalPool ?? new ThinSurfaceLruPool({ capacity }),
		[externalPool, capacity],
	);
	return (
		<ThinSurfacePoolContext.Provider value={ownedPool}>
			{children}
		</ThinSurfacePoolContext.Provider>
	);
}

export function useThinSurfacePool(): ThinSurfaceLruPool {
	const existing = useContext(ThinSurfacePoolContext);
	const fallbackRef = useRef<ThinSurfaceLruPool | null>(null);
	if (existing !== null) return existing;
	if (fallbackRef.current === null) {
		fallbackRef.current = new ThinSurfaceLruPool({
			capacity: THIN_SURFACE_LIVE_LIMIT,
		});
	}
	return fallbackRef.current;
}

export interface ThinSurfaceFloorProps {
	readonly render: FloorRenderView;
	readonly allowedDomainGroups?: SandboxDomainGroups;
	readonly allowDynamicEval?: boolean;
	readonly grantedCapabilities?: readonly SandboxBridgeCapability[];
	readonly inViewport?: boolean;
	/** 初始是否主动激活进入活体窗口，默认 true。 */
	readonly autoActivate?: boolean;
	readonly onWake?: (floorId: string, wakeDurationMs: number) => void;
}

/**
 * 单个楼层的薄沙箱表面宿主：
 * - 活体态：挂载严格 `sandbox="allow-scripts"` 的隔离 iframe（零同源，G10），并缓存最新静态快照与高度；
 * - 冻结态：彻底卸载 iframe，渲染 DOMPurify 清洗后的零 JS 静态快照 + 点击唤醒按钮，消除内存膨胀与 CLS 抖动。
 */
export function ThinSurfaceFloor({
	render,
	allowedDomainGroups,
	allowDynamicEval = false,
	inViewport = true,
	autoActivate = true,
	onWake,
}: ThinSurfaceFloorProps) {
	const pool = useThinSurfacePool();
	const floorId = render.nodeId;
	const frameRef = useRef<HTMLIFrameElement | null>(null);
	const themeRef = useRef(readFloorSandboxTheme());

	const version = useSyncExternalStore(
		pool.subscribe,
		pool.getVersion,
		pool.getVersion,
	);
	const entry = useMemo(() => {
		void version;
		return pool.getEntry(floorId);
	}, [pool, floorId, version]);

	useEffect(() => {
		if (!autoActivate) return;
		if (pool.getEntry(floorId) === null) {
			pool.activate(floorId, {
				inViewport,
				fallbackHtml: render.html ?? "",
				fallbackStyle: render.style ?? "",
			});
		}
	}, [pool, floorId, autoActivate, inViewport, render.html, render.style]);

	useEffect(() => {
		pool.setViewportVisibility(floorId, inViewport);
	}, [pool, floorId, inViewport]);

	const isLive = entry?.state === "live";

	useEffect(() => {
		if (!isLive) return;
		const frame = frameRef.current;
		if (frame === null) return;
		const onMessage = (event: MessageEvent): void => {
			if (event.source !== frame.contentWindow || event.origin !== "null") {
				return;
			}
			const msg = parseFloorSandboxMessage(event.data);
			if (msg === null) return;
			if (msg.kind === "height") {
				pool.recordHeight(floorId, clampSandboxHeight(msg.height));
			} else if (msg.kind === "snapshot") {
				pool.updateSnapshot(floorId, {
					html: msg.html,
					style: render.style ?? "",
					heightPx: clampSandboxHeight(msg.height),
				});
			}
		};
		window.addEventListener("message", onMessage);
		return () => {
			window.removeEventListener("message", onMessage);
		};
	}, [isLive, pool, floorId, render.style]);

	const handleWake = useCallback(() => {
		const res = pool.wake(floorId);
		onWake?.(floorId, res.wakeDurationMs);
	}, [pool, floorId, onWake]);

	const groups: SandboxDomainGroups = useMemo(
		() => allowedDomainGroups ?? { media: [], cdn: [], api: [] },
		[allowedDomainGroups],
	);

	const srcDoc = useMemo(() => {
		if (!isLive) return "";
		return buildFloorSandboxDocument({
			html: render.html ?? "",
			script: render.script,
			style: render.style,
			allowedDomainGroups: groups,
			allowDynamicEval,
			theme: themeRef.current,
			permissions: render.permissions,
			bootNonce: render.bootNonce ?? null,
			vendorAssets: render.vendorAssets ?? null,
			externalAssets: render.externalAssets ?? [],
		});
	}, [isLive, render, groups, allowDynamicEval]);

	const heightPx = Math.max(
		MIN_SANDBOX_HEIGHT,
		entry?.measuredHeightPx ?? MIN_SANDBOX_HEIGHT,
	);
	const frozenHtml = useMemo(() => {
		if (isLive) return "";
		const raw = entry?.snapshot?.html ?? render.html ?? "";
		return sanitizeFrozenSurfaceHtml(raw);
	}, [isLive, entry?.snapshot?.html, render.html]);
	const frozenCss = useMemo(() => {
		if (isLive) return "";
		return sanitizeFrozenSurfaceCss(entry?.snapshot?.style ?? render.style);
	}, [isLive, entry?.snapshot?.style, render.style]);

	if (isLive) {
		return (
			<div
				className="thin-surface-floor live"
				data-testid={`thin-surface-floor-${floorId}`}
				data-surface-state="live"
			>
				<iframe
					ref={frameRef}
					title={`楼层渲染：${render.name ?? render.renderer ?? floorId}`}
					sandbox={FLOOR_SANDBOX_ATTRIBUTES}
					srcDoc={srcDoc}
					style={{ height: `${heightPx}px` }}
				/>
			</div>
		);
	}

	return (
		<div
			className="thin-surface-floor frozen"
			data-testid={`thin-surface-floor-${floorId}`}
			data-surface-state="frozen"
			style={{ minHeight: `${heightPx}px` }}
		>
			{frozenCss.length > 0 ? <style>{frozenCss}</style> : null}
			<div
				className="thin-surface-frozen-snapshot"
				// 已经过 DOMPurify + 危险 CSS 清洗，严格零 <script>、零 on* 事件、零嵌套 iframe。
				// biome-ignore lint/security/noDangerouslySetInnerHtml: 冻结历史楼零 JS 静态快照均由 DOMPurify 白名单清洗
				dangerouslySetInnerHTML={{ __html: frozenHtml }}
			/>
			<div className="thin-surface-wake-bar">
				<button
					type="button"
					className="btn ghost sm"
					data-testid={`thin-surface-wake-${floorId}`}
					onClick={handleWake}
				>
					唤醒交互
				</button>
			</div>
		</div>
	);
}

export interface UseWindowedFloorRendersOptions {
	readonly storyId: string | null;
	readonly floorIds: readonly string[];
	readonly enabled: boolean;
	readonly visibleRange?: readonly [number, number] | null;
	readonly anchorIndex?: number;
	readonly batchSize?: number;
	readonly fetchBatch: (
		storyId: string,
		ids: readonly string[],
	) => Promise<readonly FloorRenderView[]>;
}

/**
 * 可视/最近窗口驱动的楼层渲染拉取 Hook：
 * 自动按可视区或最新楼层窗口分页补齐渲染结果，彻底根治长故事第 61 楼之后被截断的问题。
 */
export function useWindowedFloorRenders(
	options: UseWindowedFloorRendersOptions,
): ReadonlyMap<string, FloorRenderView> {
	const [renders, setRenders] = useState<ReadonlyMap<string, FloorRenderView>>(
		() => new Map(),
	);
	const rendersRef = useRef(renders);
	rendersRef.current = renders;
	const inFlightRef = useRef<Set<string>>(new Set());
	const fetchRef = useRef(options.fetchBatch);
	fetchRef.current = options.fetchBatch;

	const idsKey = options.floorIds.join(",");
	const rangeStart = options.visibleRange?.[0] ?? -1;
	const rangeEnd = options.visibleRange?.[1] ?? -1;

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切故事或关闭时清空缓存
	useEffect(() => {
		inFlightRef.current.clear();
		setRenders(new Map());
	}, [options.storyId, options.enabled]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 依赖 idsKey/窗口范围变化按需拉取未缓存批次
	useEffect(() => {
		if (!options.enabled || !options.storyId || options.floorIds.length === 0) {
			return;
		}
		const skipSet = new Set<string>(rendersRef.current.keys());
		for (const id of inFlightRef.current) skipSet.add(id);
		const batch = selectWindowedFloorRenderIds(options.floorIds, {
			cachedIds: skipSet,
			visibleRange:
				rangeStart >= 0 && rangeEnd >= 0 ? [rangeStart, rangeEnd] : null,
			anchorIndex: options.anchorIndex,
			batchSize: options.batchSize ?? DEFAULT_RENDER_WINDOW_BATCH,
		});
		if (batch.length === 0) return;

		let cancelled = false;
		for (const id of batch) inFlightRef.current.add(id);
		const targetStoryId = options.storyId;
		void fetchRef
			.current(targetStoryId, batch)
			.then((floors) => {
				if (cancelled) return;
				setRenders((prev) => {
					const next = new Map(prev);
					for (const floor of floors) {
						next.set(floor.nodeId, floor);
					}
					return next;
				});
			})
			.catch((error) => {
				console.error("[thin-surface] 楼层窗口渲染拉取失败", error);
			})
			.finally(() => {
				for (const id of batch) inFlightRef.current.delete(id);
			});
		return () => {
			cancelled = true;
		};
	}, [
		options.enabled,
		options.storyId,
		idsKey,
		rangeStart,
		rangeEnd,
		options.anchorIndex,
		options.batchSize,
	]);

	return renders;
}
