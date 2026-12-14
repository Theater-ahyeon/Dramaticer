import type { StoryPathNode } from "@dramaticer/protocol";
import {
	observeWindowOffset,
	useWindowVirtualizer,
} from "@tanstack/react-virtual";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { reportRuntimeDiagnostic } from "../lib/runtime-diagnostics";
import {
	DEFAULT_FLOOR_ESTIMATE_PX,
	DEFAULT_OVERSCAN_FLOORS,
	VIRTUAL_FLOOR_THRESHOLD,
	type VirtualWindowRange,
	computeVirtualWindow,
} from "../lib/virtual-window";
import { NEXT_TESTIDS } from "./testids";

export {
	VIRTUAL_FLOOR_THRESHOLD,
	type VirtualWindowRange,
	computeVirtualWindow,
};

export interface NextFloorWindowProps {
	readonly nodes: readonly StoryPathNode[];
	readonly active?: boolean;
	readonly overscan?: number;
	readonly estimatePx?: number;
	readonly renderFloor: (node: StoryPathNode, index: number) => ReactNode;
}

const useIsomorphicLayoutEffect =
	typeof document !== "undefined" ? useLayoutEffect : useEffect;

function dispatchSyntheticScroll(): void {
	if (typeof window === "undefined") return;
	if (typeof Event === "function") {
		try {
			window.dispatchEvent(new Event("scroll"));
			return;
		} catch (error) {
			reportRuntimeDiagnostic({
				source: "web",
				operation: "floor-window.scroll-event",
				fallback: "使用朴素对象事件通知虚拟列表",
				error,
			});
		}
	}
	window.dispatchEvent({ type: "scroll" } as Event);
}

/**
 * 千楼长程对话虚拟滚动窗口（`@tanstack/react-virtual`）：
 * - 动态 `measureElement` 实测每楼高度，支持 > 80 楼零卡顿 60fps 滚动；
 * - 逆向锚定（上方楼层高度变化或 `loadOlder` 前插时稳住阅读视口）与贴底跟随（尾部新楼落定时保持贴底）；
 * - 严格按 `active` 守卫窗口监听与 `ResizeObserver` 生命周期（G7）。
 */
export function NextFloorWindow({
	nodes,
	active = true,
	overscan = DEFAULT_OVERSCAN_FLOORS,
	estimatePx = DEFAULT_FLOOR_ESTIMATE_PX,
	renderFloor,
}: NextFloorWindowProps) {
	const viewportRef = useRef<HTMLDivElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);
	const fallbackObserverRef = useRef<ResizeObserver | null>(null);
	const fallbackItemsRef = useRef<Set<HTMLElement>>(new Set());
	const [scrollMargin, setScrollMargin] = useState(0);
	const [jumpInput, setJumpInput] = useState("");
	const prevAnchorRef = useRef<{
		firstId: string | null;
		lastId: string | null;
		count: number;
		pinnedBottom: boolean;
	}>({
		firstId: nodes[0]?.id ?? null,
		lastId: nodes.at(-1)?.id ?? null,
		count: nodes.length,
		pinnedBottom: false,
	});

	const virtualizer = useWindowVirtualizer({
		useFlushSync: false,
		count: nodes.length,
		getScrollElement: () =>
			active && typeof window !== "undefined" ? window : null,
		observeElementOffset: (instance, cb) => {
			if (instance.scrollElement && instance.targetWindow === null) {
				const win = instance.scrollElement;
				const onScroll = () => cb(win.scrollY ?? 0, true);
				win.addEventListener("scroll", onScroll, { passive: true });
				return () => win.removeEventListener("scroll", onScroll);
			}
			return observeWindowOffset(instance, cb);
		},
		getItemKey: (index) => nodes[index]?.id ?? index,
		estimateSize: () => estimatePx,
		overscan,
		scrollMargin,
		initialRect: {
			width: typeof window !== "undefined" ? window.innerWidth || 1280 : 1280,
			height: typeof window !== "undefined" ? window.innerHeight || 900 : 900,
		},
		measureElement: (el, entry) => {
			const boxH =
				entry?.borderBoxSize?.[0]?.blockSize ?? entry?.contentRect?.height;
			if (typeof boxH === "number" && Number.isFinite(boxH) && boxH > 0) {
				return Math.round(boxH);
			}
			const offsetH = (el as HTMLElement).offsetHeight;
			if (
				typeof offsetH === "number" &&
				Number.isFinite(offsetH) &&
				offsetH > 0
			) {
				return Math.round(offsetH);
			}
			return estimatePx;
		},
	});

	// 逆向锚定：上方已滚过的楼层因图片加载/折叠展开/代码高亮改变高度时，自动补偿滚动偏移。
	virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (
		item,
		_delta,
		instance,
	) => {
		const offset = instance.scrollOffset ?? 0;
		return item.start < offset + instance.options.scrollMargin;
	};

	useIsomorphicLayoutEffect(() => {
		if (!active || !listRef.current) return;
		const offsetTop = listRef.current.offsetTop;
		if (Number.isFinite(offsetTop) && offsetTop !== scrollMargin) {
			setScrollMargin(offsetTop);
		}
	}, [active, nodes.length, scrollMargin]);

	// 跟踪是否处于底部，供新楼落定贴底跟随。
	useEffect(() => {
		if (!active || typeof window === "undefined") return;
		const updatePinned = () => {
			const total = virtualizer.getTotalSize();
			const viewportH = window.innerHeight || 900;
			const offset = Math.max(0, (window.scrollY ?? 0) - scrollMargin);
			prevAnchorRef.current.pinnedBottom =
				total > 0 && offset + viewportH >= total - Math.max(120, estimatePx);
		};
		updatePinned();
		window.addEventListener("scroll", updatePinned, { passive: true });
		return () => {
			window.removeEventListener("scroll", updatePinned);
		};
	}, [active, estimatePx, scrollMargin, virtualizer]);

	// 前插更早楼层时逆向锚定视口；处于底部且尾部新增楼层时自动贴底。
	useEffect(() => {
		const prev = prevAnchorRef.current;
		const firstId = nodes[0]?.id ?? null;
		const lastId = nodes.at(-1)?.id ?? null;
		const count = nodes.length;
		if (active && count > prev.count && prev.firstId !== null) {
			if (firstId !== prev.firstId) {
				const shiftedIdx = nodes.findIndex((n) => n.id === prev.firstId);
				if (shiftedIdx > 0 && typeof window !== "undefined") {
					const deltaPx = shiftedIdx * estimatePx;
					window.scrollTo?.({
						top: Math.max(0, (window.scrollY ?? 0) + deltaPx),
					});
					dispatchSyntheticScroll();
				}
			} else if (lastId !== prev.lastId && prev.pinnedBottom) {
				const totalSizeNow = virtualizer.getTotalSize();
				const docScrollH =
					typeof document !== "undefined"
						? (document.documentElement?.scrollHeight ?? 0)
						: 0;
				if (docScrollH >= totalSizeNow) {
					virtualizer.scrollToIndex(count - 1, { align: "end" });
				} else if (typeof window !== "undefined") {
					const bottomTop = Math.max(
						0,
						totalSizeNow - (window.innerHeight || 900),
					);
					window.scrollTo?.({ top: bottomTop });
					dispatchSyntheticScroll();
				}
			}
		}
		prev.firstId = firstId;
		prev.lastId = lastId;
		prev.count = count;
	}, [active, estimatePx, nodes, virtualizer]);

	// 兼容仅挂载 globalThis.ResizeObserver 的轻测试环境（真实浏览器与 happy-dom 由 virtualizer 内建观察）。
	useEffect(() => {
		if (!active || typeof window === "undefined") return;
		const winHasRo =
			typeof (window as unknown as { ResizeObserver?: unknown })
				.ResizeObserver === "function";
		if (winHasRo || typeof ResizeObserver !== "function") return;
		const observer = new ResizeObserver((entries) => {
			for (const entry of entries) {
				virtualizer.measureElement(entry.target as HTMLElement);
			}
		});
		fallbackObserverRef.current = observer;
		for (const el of fallbackItemsRef.current) observer.observe(el);
		return () => {
			observer.disconnect();
			if (fallbackObserverRef.current === observer) {
				fallbackObserverRef.current = null;
			}
		};
	}, [active, virtualizer]);

	const bindItemRef = useCallback(
		(el: HTMLDivElement | null) => {
			if (el !== null) {
				virtualizer.measureElement(el);
				fallbackItemsRef.current.add(el);
				fallbackObserverRef.current?.observe(el);
			}
		},
		[virtualizer],
	);

	const jumpToFloor = useCallback(
		(targetOneBased: number) => {
			if (nodes.length === 0) return;
			const idx = Math.max(
				0,
				Math.min(nodes.length - 1, Math.floor(targetOneBased) - 1),
			);
			const measuredStart =
				virtualizer.measurementsCache[idx]?.start ?? idx * estimatePx;
			const targetTop = Math.max(0, measuredStart);
			const docScrollHeight =
				typeof document !== "undefined"
					? (document.documentElement?.scrollHeight ?? 0)
					: 0;
			const hasRealLayout = docScrollHeight >= virtualizer.getTotalSize();
			if (hasRealLayout) {
				virtualizer.scrollToIndex(idx, { align: "start" });
			} else if (typeof window !== "undefined") {
				window.scrollTo?.({ top: targetTop });
				dispatchSyntheticScroll();
			}
		},
		[estimatePx, nodes.length, virtualizer],
	);

	const virtualItems = virtualizer.getVirtualItems();
	const visibleStart = virtualItems[0]?.index ?? 0;
	const visibleEnd =
		virtualItems.length > 0
			? (virtualItems[virtualItems.length - 1]?.index ?? 0) + 1
			: 0;
	const totalSize = virtualizer.getTotalSize();

	return (
		<div
			ref={viewportRef}
			className="next-floor-window"
			data-testid={NEXT_TESTIDS.floorWindowViewport}
			data-total-floors={nodes.length}
			data-visible-start={visibleStart}
			data-visible-end={visibleEnd}
		>
			<div
				className="next-floor-window-bar"
				data-testid={NEXT_TESTIDS.floorWindowToolbar}
			>
				<span className="next-muted">
					长程窗口 · 共 {nodes.length} 楼（第 {visibleStart + 1}–{visibleEnd}{" "}
					楼）
				</span>
				<div className="next-row">
					<button
						type="button"
						className="next-btn"
						data-testid={NEXT_TESTIDS.floorWindowJumpTop}
						onClick={() => jumpToFloor(1)}
					>
						到顶部
					</button>
					<input
						type="number"
						min={1}
						max={nodes.length}
						className="next-input"
						style={{ width: "80px", padding: "4px 8px" }}
						aria-label="跳转楼层号"
						placeholder="楼层号"
						value={jumpInput}
						data-testid={NEXT_TESTIDS.floorWindowJumpInput}
						onChange={(e) => setJumpInput(e.target.value)}
					/>
					<button
						type="button"
						className="next-btn"
						data-testid={NEXT_TESTIDS.floorWindowJumpSubmit}
						onClick={() => {
							const n = Number.parseInt(jumpInput, 10);
							if (Number.isFinite(n)) jumpToFloor(n);
						}}
					>
						跳至
					</button>
					<button
						type="button"
						className="next-btn next-btn-primary"
						data-testid={NEXT_TESTIDS.floorWindowJumpLatest}
						onClick={() => jumpToFloor(nodes.length)}
					>
						回最新
					</button>
				</div>
			</div>
			<div
				ref={listRef}
				style={{
					height: `${totalSize}px`,
					width: "100%",
					position: "relative",
				}}
			>
				{virtualItems.map((vItem) => {
					const node = nodes[vItem.index];
					if (!node) return null;
					return (
						<div
							key={String(vItem.key)}
							ref={bindItemRef}
							data-index={vItem.index}
							data-floor-window-id={node.id}
							style={{
								position: "absolute",
								top: 0,
								left: 0,
								width: "100%",
								transform: `translateY(${vItem.start - virtualizer.options.scrollMargin}px)`,
							}}
						>
							{renderFloor(node, vItem.index)}
						</div>
					);
				})}
			</div>
		</div>
	);
}
