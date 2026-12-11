/**
 * D14 楼层级重卡 LRU 视口池（K = 4–6）：
 * - 仅保留最近活跃的 K 个楼层 iframe 实例；
 * - 离屏驱逐时触发快照落盘（交由服务端/本地 `sandbox_storage` 持久化）；
 * - 再次滚入视口时从快照恢复，并记录 `contain-intrinsic-size` 高度避免 CLS 抖动。
 */

export const MIN_HEAVY_CARD_POOL_CAPACITY = 4;
export const MAX_HEAVY_CARD_POOL_CAPACITY = 6;
export const DEFAULT_HEAVY_CARD_POOL_CAPACITY = 5;
export const DEFAULT_HEAVY_CARD_HEIGHT_PX = 240;

export type HeavyCardStorageSnapshot = Readonly<Record<string, string>>;

export interface HeavyCardPoolEntry {
	readonly floorId: string;
	readonly mounted: boolean;
	readonly inViewport: boolean;
	readonly lastUsedSeq: number;
	readonly measuredHeightPx: number;
	readonly storageSnapshot: HeavyCardStorageSnapshot;
}

export interface HeavyCardEvictionEvent {
	readonly floorId: string;
	readonly storageSnapshot: HeavyCardStorageSnapshot;
	readonly measuredHeightPx: number;
}

export interface HeavyCardPoolOptions {
	/** 视口池最大活跃 iframe 数量，强制钳制在 4..6 之间（D14）。 */
	readonly capacity?: number;
	readonly onEvict?: (event: HeavyCardEvictionEvent) => void;
	readonly onRestore?: (
		floorId: string,
		snapshot: HeavyCardStorageSnapshot,
	) => void;
}

export interface AntiClsIntrinsicStyle {
	readonly contentVisibility: "auto";
	readonly containIntrinsicSize: string;
}

interface MutableEntry {
	readonly floorId: string;
	mounted: boolean;
	inViewport: boolean;
	lastUsedSeq: number;
	measuredHeightPx: number;
	storageSnapshot: HeavyCardStorageSnapshot;
}

export function clampHeavyCardPoolCapacity(capacity?: number): number {
	const raw = capacity ?? DEFAULT_HEAVY_CARD_POOL_CAPACITY;
	if (!Number.isFinite(raw)) return DEFAULT_HEAVY_CARD_POOL_CAPACITY;
	const n = Math.trunc(raw);
	return Math.max(
		MIN_HEAVY_CARD_POOL_CAPACITY,
		Math.min(MAX_HEAVY_CARD_POOL_CAPACITY, n),
	);
}

export class HeavyCardPoolManager {
	readonly capacity: number;
	readonly #entries = new Map<string, MutableEntry>();
	readonly #onEvict?: (event: HeavyCardEvictionEvent) => void;
	readonly #onRestore?: (
		floorId: string,
		snapshot: HeavyCardStorageSnapshot,
	) => void;
	#seq = 0;

	constructor(options: HeavyCardPoolOptions = {}) {
		this.capacity = clampHeavyCardPoolCapacity(options.capacity);
		this.#onEvict = options.onEvict;
		this.#onRestore = options.onRestore;
	}

	/** 激活/进入楼层重卡：命中池内刷新 LRU；重新进入时恢复 `sandbox_storage` 快照；超限时驱逐 LRU 离屏项。 */
	activate(
		floorId: string,
		options: {
			readonly estimatedHeightPx?: number;
			readonly initialSnapshot?: HeavyCardStorageSnapshot;
		} = {},
	): {
		readonly entry: HeavyCardPoolEntry;
		readonly restoredFromStorage: boolean;
		readonly evicted: readonly HeavyCardEvictionEvent[];
	} {
		this.#seq += 1;
		const existing = this.#entries.get(floorId);
		let restoredFromStorage = false;
		if (existing !== undefined) {
			const wasEvicted = !existing.mounted;
			existing.mounted = true;
			existing.inViewport = true;
			existing.lastUsedSeq = this.#seq;
			if (
				options.estimatedHeightPx !== undefined &&
				options.estimatedHeightPx > 0 &&
				existing.measuredHeightPx === DEFAULT_HEAVY_CARD_HEIGHT_PX
			) {
				existing.measuredHeightPx = Math.round(options.estimatedHeightPx);
			}
			if (wasEvicted) {
				restoredFromStorage = true;
				this.#onRestore?.(floorId, existing.storageSnapshot);
			}
		} else {
			const height =
				options.estimatedHeightPx !== undefined && options.estimatedHeightPx > 0
					? Math.round(options.estimatedHeightPx)
					: DEFAULT_HEAVY_CARD_HEIGHT_PX;
			this.#entries.set(floorId, {
				floorId,
				mounted: true,
				inViewport: true,
				lastUsedSeq: this.#seq,
				measuredHeightPx: height,
				storageSnapshot: options.initialSnapshot ?? {},
			});
		}

		const evicted = this.#evictOverflow(floorId);
		const current = this.#entries.get(floorId);
		if (current === undefined) {
			throw new Error(`重卡池状态异常：缺少 ${floorId}`);
		}
		return {
			entry: this.#freezeEntry(current),
			restoredFromStorage,
			evicted,
		};
	}

	/** 更新楼层是否在当前视口内；离屏项在容量紧张时优先被驱逐。 */
	setViewportVisibility(floorId: string, inViewport: boolean): void {
		const entry = this.#entries.get(floorId);
		if (entry === undefined) return;
		entry.inViewport = inViewport;
		if (inViewport && entry.mounted) {
			this.#seq += 1;
			entry.lastUsedSeq = this.#seq;
		}
	}

	/** 记录楼层实测高度，用于驱逐后的 `contain-intrinsic-size` 占位防 CLS。 */
	recordMeasuredHeight(floorId: string, heightPx: number): void {
		if (!Number.isFinite(heightPx) || heightPx <= 0) return;
		const entry = this.#entries.get(floorId);
		if (entry === undefined) return;
		entry.measuredHeightPx = Math.round(heightPx);
	}

	/** 更新该楼层的 `sandbox_storage` 快照（驱逐与重入时自动保留）。 */
	saveStorageSnapshot(
		floorId: string,
		snapshot: HeavyCardStorageSnapshot,
	): void {
		const entry = this.#entries.get(floorId);
		if (entry === undefined) return;
		entry.storageSnapshot = { ...snapshot };
	}

	getEntry(floorId: string): HeavyCardPoolEntry | null {
		const entry = this.#entries.get(floorId);
		return entry === undefined ? null : this.#freezeEntry(entry);
	}

	listMountedFloorIds(): readonly string[] {
		return [...this.#entries.values()]
			.filter((e) => e.mounted)
			.sort((a, b) => b.lastUsedSeq - a.lastUsedSeq)
			.map((e) => e.floorId);
	}

	/** 显式驱逐某个楼层 iframe，同时保留高度与 `sandbox_storage` 快照。 */
	evict(floorId: string): HeavyCardEvictionEvent | null {
		const entry = this.#entries.get(floorId);
		if (entry === undefined || !entry.mounted) return null;
		entry.mounted = false;
		entry.inViewport = false;
		const event: HeavyCardEvictionEvent = {
			floorId: entry.floorId,
			storageSnapshot: { ...entry.storageSnapshot },
			measuredHeightPx: entry.measuredHeightPx,
		};
		this.#onEvict?.(event);
		return event;
	}

	/** 返回防 CLS 的 CSS `content-visibility` 与 `contain-intrinsic-size` 样式。 */
	getIntrinsicSizeStyle(floorId: string): AntiClsIntrinsicStyle {
		const height =
			this.#entries.get(floorId)?.measuredHeightPx ??
			DEFAULT_HEAVY_CARD_HEIGHT_PX;
		return {
			contentVisibility: "auto",
			containIntrinsicSize: `auto ${height}px`,
		};
	}

	clear(): void {
		for (const entry of this.#entries.values()) {
			if (entry.mounted) this.evict(entry.floorId);
		}
		this.#entries.clear();
	}

	#evictOverflow(protectedFloorId: string): HeavyCardEvictionEvent[] {
		const evicted: HeavyCardEvictionEvent[] = [];
		const countMounted = () => {
			let count = 0;
			for (const e of this.#entries.values()) {
				if (e.mounted) count += 1;
			}
			return count;
		};
		while (countMounted() > this.capacity) {
			const candidates = [...this.#entries.values()].filter(
				(e) => e.mounted && e.floorId !== protectedFloorId,
			);
			if (candidates.length === 0) break;
			// 优先驱逐离屏项，其次按最久未使用（LRU）顺序驱逐。
			candidates.sort((a, b) => {
				if (a.inViewport !== b.inViewport) return a.inViewport ? 1 : -1;
				return a.lastUsedSeq - b.lastUsedSeq;
			});
			const victim = candidates[0];
			if (victim === undefined) break;
			const event = this.evict(victim.floorId);
			if (event !== null) evicted.push(event);
		}
		return evicted;
	}

	#freezeEntry(entry: MutableEntry): HeavyCardPoolEntry {
		return {
			floorId: entry.floorId,
			mounted: entry.mounted,
			inViewport: entry.inViewport,
			lastUsedSeq: entry.lastUsedSeq,
			measuredHeightPx: entry.measuredHeightPx,
			storageSnapshot: { ...entry.storageSnapshot },
		};
	}
}
