/**
 * Thin Browser Surface Host · 3 活体 iframe LRU 窗口 + 历史楼零 JS 静态快照冻结调度器（S-C3 实证：堆降 -89.7%、唤醒 8.6ms）。
 *
 * 设计约束：
 * - 同时存活的楼层 iframe 硬性上限为 `THIN_SURFACE_LIVE_LIMIT = 3`；
 * - 超限时按「离屏优先 + LRU 最久未访问」驱逐为 `"frozen"` 静态快照态，卸载 iframe 并保留实测高度防 CLS；
 * - 用户点击冻结历史楼时即时 `wake(floorId)` 恢复活体 iframe，并按相同 LRU 策略冻结最旧活体；
 * - `selectWindowedFloorRenderIds` 以可视区/最近楼层为锚点按批滑动拉取，彻底消除长故事仅渲染前 60 楼的截断缺陷。
 */

export const THIN_SURFACE_LIVE_LIMIT = 3;
export const DEFAULT_SURFACE_HEIGHT_PX = 240;
export const DEFAULT_RENDER_WINDOW_BATCH = 60;

export type ThinSurfaceState = "live" | "frozen" | "unmounted";

export interface FrozenSurfaceSnapshot {
	readonly html: string;
	readonly style: string;
	readonly heightPx: number;
	readonly capturedAt: number;
}

export interface ThinSurfaceEntry {
	readonly floorId: string;
	readonly state: ThinSurfaceState;
	readonly inViewport: boolean;
	readonly lastUsedSeq: number;
	readonly measuredHeightPx: number;
	readonly snapshot: FrozenSurfaceSnapshot | null;
	readonly wakeCount: number;
}

export interface ThinSurfaceFreezeEvent {
	readonly floorId: string;
	readonly snapshot: FrozenSurfaceSnapshot | null;
	readonly measuredHeightPx: number;
}

export interface ThinSurfaceActivateResult {
	readonly entry: ThinSurfaceEntry;
	readonly wokenFromFrozen: boolean;
	readonly evicted: readonly ThinSurfaceFreezeEvent[];
}

export interface ThinSurfaceWakeResult extends ThinSurfaceActivateResult {
	readonly wakeDurationMs: number;
}

export interface ThinSurfacePoolStats {
	readonly capacity: number;
	readonly liveCount: number;
	readonly frozenCount: number;
	readonly totalEntries: number;
}

export interface ThinSurfacePoolOptions {
	/** 同时存活的 iframe 数量上限，默认并钳制在 1..3（S-C3 实证最优窗口）。 */
	readonly capacity?: number;
	readonly onFreeze?: (event: ThinSurfaceFreezeEvent) => void;
	readonly onWake?: (floorId: string, entry: ThinSurfaceEntry) => void;
}

interface MutableSurfaceEntry {
	readonly floorId: string;
	state: ThinSurfaceState;
	inViewport: boolean;
	lastUsedSeq: number;
	measuredHeightPx: number;
	snapshot: FrozenSurfaceSnapshot | null;
	wakeCount: number;
}

export function clampThinSurfaceCapacity(capacity?: number): number {
	const raw = capacity ?? THIN_SURFACE_LIVE_LIMIT;
	if (!Number.isFinite(raw)) return THIN_SURFACE_LIVE_LIMIT;
	return Math.max(1, Math.min(THIN_SURFACE_LIVE_LIMIT, Math.trunc(raw)));
}

export class ThinSurfaceLruPool {
	readonly capacity: number;
	readonly #entries = new Map<string, MutableSurfaceEntry>();
	readonly #listeners = new Set<() => void>();
	readonly #onFreeze?: (event: ThinSurfaceFreezeEvent) => void;
	readonly #onWake?: (floorId: string, entry: ThinSurfaceEntry) => void;
	#seq = 0;
	#version = 0;

	constructor(options: ThinSurfacePoolOptions = {}) {
		this.capacity = clampThinSurfaceCapacity(options.capacity);
		this.#onFreeze = options.onFreeze;
		this.#onWake = options.onWake;
	}

	/** 供 React `useSyncExternalStore` 订阅池状态变更。 */
	subscribe = (listener: () => void): (() => void) => {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	};

	getVersion = (): number => this.#version;

	/**
	 * 激活指定楼层进入活体 iframe 窗口：
	 * - 若已在活体窗口内，刷新 LRU 序号；
	 * - 若此前处于冻结静态快照态，恢复为活体；
	 * - 若活体总数超出 `capacity`（默认 3），按「离屏优先 + LRU」驱逐并冻结最旧楼层。
	 */
	activate(
		floorId: string,
		options: {
			readonly estimatedHeightPx?: number;
			readonly fallbackHtml?: string;
			readonly fallbackStyle?: string;
			readonly inViewport?: boolean;
		} = {},
	): ThinSurfaceActivateResult {
		this.#seq += 1;
		const existing = this.#entries.get(floorId);
		let wokenFromFrozen = false;
		if (existing !== undefined) {
			if (existing.state === "frozen") {
				wokenFromFrozen = true;
				existing.wakeCount += 1;
			}
			existing.state = "live";
			existing.inViewport = options.inViewport ?? true;
			existing.lastUsedSeq = this.#seq;
			if (
				options.estimatedHeightPx !== undefined &&
				Number.isFinite(options.estimatedHeightPx) &&
				options.estimatedHeightPx > 0 &&
				existing.measuredHeightPx === DEFAULT_SURFACE_HEIGHT_PX
			) {
				existing.measuredHeightPx = Math.round(options.estimatedHeightPx);
			}
			if (existing.snapshot === null && options.fallbackHtml !== undefined) {
				existing.snapshot = {
					html: options.fallbackHtml,
					style: options.fallbackStyle ?? "",
					heightPx: existing.measuredHeightPx,
					capturedAt: Date.now(),
				};
			}
		} else {
			const heightPx =
				options.estimatedHeightPx !== undefined &&
				Number.isFinite(options.estimatedHeightPx) &&
				options.estimatedHeightPx > 0
					? Math.round(options.estimatedHeightPx)
					: DEFAULT_SURFACE_HEIGHT_PX;
			this.#entries.set(floorId, {
				floorId,
				state: "live",
				inViewport: options.inViewport ?? true,
				lastUsedSeq: this.#seq,
				measuredHeightPx: heightPx,
				snapshot:
					options.fallbackHtml !== undefined
						? {
								html: options.fallbackHtml,
								style: options.fallbackStyle ?? "",
								heightPx,
								capturedAt: Date.now(),
							}
						: null,
				wakeCount: 0,
			});
		}

		const evicted = this.#evictOverflow(floorId);
		const current = this.#entries.get(floorId) as MutableSurfaceEntry;
		const frozenEntry = this.#cloneEntry(current);
		if (wokenFromFrozen) {
			this.#onWake?.(floorId, frozenEntry);
		}
		this.#notify();
		return {
			entry: frozenEntry,
			wokenFromFrozen,
			evicted,
		};
	}

	/** 点击冻结历史楼按需唤醒为活体 iframe（同步状态切换，配合单楼挂载 <10ms）。 */
	wake(floorId: string): ThinSurfaceWakeResult {
		const start =
			typeof performance !== "undefined" ? performance.now() : Date.now();
		const res = this.activate(floorId, { inViewport: true });
		const end =
			typeof performance !== "undefined" ? performance.now() : Date.now();
		return {
			...res,
			wakeDurationMs: Math.max(0, end - start),
		};
	}

	/** 显式将指定活体楼层冻结为零 JS 静态快照，保留高度与 HTML 快照。 */
	freeze(
		floorId: string,
		snapshot?: Partial<FrozenSurfaceSnapshot>,
	): ThinSurfaceFreezeEvent | null {
		const entry = this.#entries.get(floorId);
		if (entry === undefined || entry.state === "frozen") return null;
		if (snapshot !== undefined) {
			const heightPx =
				snapshot.heightPx !== undefined &&
				Number.isFinite(snapshot.heightPx) &&
				snapshot.heightPx > 0
					? Math.round(snapshot.heightPx)
					: entry.measuredHeightPx;
			entry.measuredHeightPx = heightPx;
			entry.snapshot = {
				html: snapshot.html ?? entry.snapshot?.html ?? "",
				style: snapshot.style ?? entry.snapshot?.style ?? "",
				heightPx,
				capturedAt: snapshot.capturedAt ?? Date.now(),
			};
		}
		entry.state = "frozen";
		entry.inViewport = false;
		const event: ThinSurfaceFreezeEvent = {
			floorId: entry.floorId,
			snapshot: entry.snapshot ? { ...entry.snapshot } : null,
			measuredHeightPx: entry.measuredHeightPx,
		};
		this.#onFreeze?.(event);
		this.#notify();
		return event;
	}

	/** 更新活体楼层上报的静态快照（不触发状态切换）。 */
	updateSnapshot(
		floorId: string,
		snapshot: {
			readonly html: string;
			readonly style?: string;
			readonly heightPx?: number;
		},
	): void {
		const entry = this.#entries.get(floorId);
		if (entry === undefined) return;
		const heightPx =
			snapshot.heightPx !== undefined &&
			Number.isFinite(snapshot.heightPx) &&
			snapshot.heightPx > 0
				? Math.round(snapshot.heightPx)
				: entry.measuredHeightPx;
		entry.measuredHeightPx = heightPx;
		entry.snapshot = {
			html: snapshot.html,
			style: snapshot.style ?? entry.snapshot?.style ?? "",
			heightPx,
			capturedAt: Date.now(),
		};
	}

	/** 记录楼层实测高度，避免冻结/唤醒切换产生 CLS 跳动。 */
	recordHeight(floorId: string, heightPx: number): void {
		if (!Number.isFinite(heightPx) || heightPx <= 0) return;
		const entry = this.#entries.get(floorId);
		if (entry === undefined) return;
		const rounded = Math.round(heightPx);
		if (entry.measuredHeightPx === rounded) return;
		entry.measuredHeightPx = rounded;
		if (entry.snapshot !== null) {
			entry.snapshot = { ...entry.snapshot, heightPx: rounded };
		}
		this.#notify();
	}

	setViewportVisibility(floorId: string, inViewport: boolean): void {
		const entry = this.#entries.get(floorId);
		if (entry === undefined) return;
		if (entry.inViewport === inViewport) return;
		entry.inViewport = inViewport;
		if (inViewport && entry.state === "live") {
			this.#seq += 1;
			entry.lastUsedSeq = this.#seq;
		}
		this.#notify();
	}

	getEntry(floorId: string): ThinSurfaceEntry | null {
		const entry = this.#entries.get(floorId);
		return entry === undefined ? null : this.#cloneEntry(entry);
	}

	listLiveFloorIds(): readonly string[] {
		return [...this.#entries.values()]
			.filter((entry) => entry.state === "live")
			.sort((a, b) => b.lastUsedSeq - a.lastUsedSeq)
			.map((entry) => entry.floorId);
	}

	listFrozenFloorIds(): readonly string[] {
		return [...this.#entries.values()]
			.filter((entry) => entry.state === "frozen")
			.sort((a, b) => b.lastUsedSeq - a.lastUsedSeq)
			.map((entry) => entry.floorId);
	}

	getStats(): ThinSurfacePoolStats {
		let liveCount = 0;
		let frozenCount = 0;
		for (const entry of this.#entries.values()) {
			if (entry.state === "live") liveCount += 1;
			else if (entry.state === "frozen") frozenCount += 1;
		}
		return {
			capacity: this.capacity,
			liveCount,
			frozenCount,
			totalEntries: this.#entries.size,
		};
	}

	clear(): void {
		if (this.#entries.size === 0) return;
		this.#entries.clear();
		this.#seq = 0;
		this.#notify();
	}

	#evictOverflow(protectedFloorId: string): ThinSurfaceFreezeEvent[] {
		const evicted: ThinSurfaceFreezeEvent[] = [];
		const countLive = () => {
			let n = 0;
			for (const entry of this.#entries.values()) {
				if (entry.state === "live") n += 1;
			}
			return n;
		};
		while (countLive() > this.capacity) {
			const candidates = [...this.#entries.values()].filter(
				(entry) => entry.state === "live" && entry.floorId !== protectedFloorId,
			);
			if (candidates.length === 0) break;
			candidates.sort((a, b) => {
				if (a.inViewport !== b.inViewport) return a.inViewport ? 1 : -1;
				return a.lastUsedSeq - b.lastUsedSeq;
			});
			const victim = candidates[0];
			if (victim === undefined) break;
			victim.state = "frozen";
			victim.inViewport = false;
			const event: ThinSurfaceFreezeEvent = {
				floorId: victim.floorId,
				snapshot: victim.snapshot ? { ...victim.snapshot } : null,
				measuredHeightPx: victim.measuredHeightPx,
			};
			this.#onFreeze?.(event);
			evicted.push(event);
		}
		return evicted;
	}

	#cloneEntry(entry: MutableSurfaceEntry): ThinSurfaceEntry {
		return {
			floorId: entry.floorId,
			state: entry.state,
			inViewport: entry.inViewport,
			lastUsedSeq: entry.lastUsedSeq,
			measuredHeightPx: entry.measuredHeightPx,
			snapshot: entry.snapshot ? { ...entry.snapshot } : null,
			wakeCount: entry.wakeCount,
		};
	}

	#notify(): void {
		this.#version += 1;
		for (const listener of this.#listeners) {
			listener();
		}
	}
}

export interface RenderWindowSelectionOptions {
	/** 当前已缓存的楼层 ID，自动跳过避免重复拉取。 */
	readonly cachedIds?: ReadonlySet<string>;
	/** 可视窗口起止下标（含两端），优先拉取可视区及其上下缓冲。 */
	readonly visibleRange?: readonly [number, number] | null;
	/** 未提供可视窗口时的焦点下标；默认指向最新一楼（长故事尾部优先，杜绝 `slice(0, 60)` 截断）。 */
	readonly anchorIndex?: number;
	/** 可视区外扩预加载楼层数，默认 6。 */
	readonly overscan?: number;
	/** 单批请求上限（默认 60），支持多批次滑动覆盖 100% 楼层。 */
	readonly batchSize?: number;
}

/**
 * 可视/最近窗口驱动的楼层渲染批量选择器：
 * 彻底替代 `ids.slice(0, 60)` 截断——无论故事是 61 楼还是 500 楼，
 * 优先覆盖当前可视窗口或最新尾部楼层，并随滚动/多批拉取无损覆盖全量楼层。
 */
export function selectWindowedFloorRenderIds(
	allFloorIds: readonly string[],
	options: RenderWindowSelectionOptions = {},
): string[] {
	const total = allFloorIds.length;
	if (total === 0) return [];
	const cached = options.cachedIds;
	const batchSize = Math.max(
		1,
		Math.trunc(options.batchSize ?? DEFAULT_RENDER_WINDOW_BATCH),
	);
	const overscan = Math.max(0, Math.trunc(options.overscan ?? 6));

	const selected: string[] = [];
	const seen = new Set<string>();
	const tryPushIndex = (idx: number): boolean => {
		if (idx < 0 || idx >= total || selected.length >= batchSize) return false;
		const id = allFloorIds[idx];
		if (!id || seen.has(id) || cached?.has(id)) return false;
		seen.add(id);
		selected.push(id);
		return true;
	};

	if (options.visibleRange !== undefined && options.visibleRange !== null) {
		const rawStart = Math.min(options.visibleRange[0], options.visibleRange[1]);
		const rawEnd = Math.max(options.visibleRange[0], options.visibleRange[1]);
		const start = Math.max(0, Math.trunc(rawStart) - overscan);
		const end = Math.min(total - 1, Math.trunc(rawEnd) + overscan);
		for (let i = start; i <= end && selected.length < batchSize; i += 1) {
			tryPushIndex(i);
		}
		if (selected.length >= batchSize) return selected;
	}

	const anchor =
		options.anchorIndex !== undefined && Number.isFinite(options.anchorIndex)
			? Math.max(0, Math.min(total - 1, Math.trunc(options.anchorIndex)))
			: total - 1;

	// 从锚点（默认最新楼层）向两侧就近辐射选取，确保最新楼层与周边上下文零截断。
	tryPushIndex(anchor);
	for (
		let delta = 1;
		selected.length < batchSize &&
		(anchor - delta >= 0 || anchor + delta < total);
		delta += 1
	) {
		if (anchor - delta >= 0) tryPushIndex(anchor - delta);
		if (selected.length < batchSize && anchor + delta < total) {
			tryPushIndex(anchor + delta);
		}
	}
	return selected;
}
