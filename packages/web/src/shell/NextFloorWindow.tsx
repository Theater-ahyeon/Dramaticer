import type { StoryPathNode } from "@dramaticer/protocol";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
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

/** 长程对话虚拟窗口（> 80 楼启用；ResizeObserver 高度缓存 + active 守卫监听 + 跳转控制）。 */
export function NextFloorWindow({
	nodes,
	active = true,
	overscan = DEFAULT_OVERSCAN_FLOORS,
	estimatePx = DEFAULT_FLOOR_ESTIMATE_PX,
	renderFloor,
}: NextFloorWindowProps) {
	const viewportRef = useRef<HTMLDivElement | null>(null);
	const heightsRef = useRef<Map<string, number>>(new Map());
	const itemsRef = useRef<Map<string, HTMLElement>>(new Map());
	const observerRef = useRef<ResizeObserver | null>(null);
	const [heights, setHeights] = useState<ReadonlyMap<string, number>>(
		() => new Map(),
	);
	const [scrollTop, setScrollTop] = useState(0);
	const [viewportHeight, setViewportHeight] = useState(() =>
		typeof window !== "undefined" ? window.innerHeight || 900 : 900,
	);
	const [jumpInput, setJumpInput] = useState("");

	useEffect(() => {
		if (!active || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver((entries) => {
			let changed = false;
			for (const entry of entries) {
				const target = entry.target as HTMLElement;
				const nodeId = target.dataset?.floorWindowId;
				const h = nodeId
					? Math.round(
							entry.contentRect?.height ??
								target.getBoundingClientRect().height,
						)
					: 0;
				const prev = nodeId ? heightsRef.current.get(nodeId) : undefined;
				if (
					nodeId &&
					h > 0 &&
					(prev === undefined || Math.abs(prev - h) >= 2)
				) {
					heightsRef.current.set(nodeId, h);
					changed = true;
				}
			}
			if (changed) setHeights(new Map(heightsRef.current));
		});
		observerRef.current = observer;
		for (const el of itemsRef.current.values()) observer.observe(el);
		return () => {
			observer.disconnect();
			if (observerRef.current === observer) observerRef.current = null;
		};
	}, [active]);

	// G7：全局监听必须受 active 守卫并放在 useEffect 内。
	useEffect(() => {
		if (!active || typeof window === "undefined") return;
		const valid = new Set(nodes.map((n) => n.id));
		for (const id of heightsRef.current.keys()) {
			if (!valid.has(id)) heightsRef.current.delete(id);
		}
		const sync = () => {
			const rect = viewportRef.current?.getBoundingClientRect?.();
			setScrollTop(
				rect && Number.isFinite(rect.top)
					? Math.max(0, -rect.top)
					: (window.scrollY ?? 0),
			);
			setViewportHeight(window.innerHeight || 900);
		};
		sync();
		window.addEventListener("scroll", sync, { passive: true });
		window.addEventListener("resize", sync, { passive: true });
		return () => {
			window.removeEventListener("scroll", sync);
			window.removeEventListener("resize", sync);
		};
	}, [active, nodes]);

	const range = useMemo(
		() =>
			computeVirtualWindow({
				nodes,
				heights,
				scrollTop,
				viewportHeight,
				estimatePx,
				overscan,
			}),
		[nodes, heights, scrollTop, viewportHeight, estimatePx, overscan],
	);

	const bindItemRef = useCallback(
		(nodeId: string) => (el: HTMLDivElement | null) => {
			const prev = itemsRef.current.get(nodeId);
			if (prev && prev !== el) {
				observerRef.current?.unobserve(prev);
				itemsRef.current.delete(nodeId);
			}
			if (el) {
				itemsRef.current.set(nodeId, el);
				observerRef.current?.observe(el);
			}
		},
		[],
	);

	const jumpToFloor = useCallback(
		(targetOneBased: number) => {
			if (nodes.length === 0) return;
			const idx = Math.max(
				0,
				Math.min(nodes.length - 1, Math.floor(targetOneBased) - 1),
			);
			const offset = range.offsets[idx] ?? 0;
			setScrollTop(offset);
			if (typeof window !== "undefined") {
				const rect = viewportRef.current?.getBoundingClientRect?.();
				const baseY =
					rect && Number.isFinite(rect.top)
						? (window.scrollY ?? 0) + rect.top
						: 0;
				window.scrollTo?.({ top: Math.max(0, baseY + offset) });
			}
		},
		[nodes.length, range.offsets],
	);

	const visibleNodes = nodes.slice(range.startIndex, range.endIndex);
	return (
		<div
			ref={viewportRef}
			className="next-floor-window"
			data-testid={NEXT_TESTIDS.floorWindowViewport}
			data-total-floors={nodes.length}
			data-visible-start={range.startIndex}
			data-visible-end={range.endIndex}
		>
			<div
				className="next-floor-window-bar"
				data-testid={NEXT_TESTIDS.floorWindowToolbar}
			>
				<span className="next-muted">
					长程窗口 · 共 {nodes.length} 楼（第 {range.startIndex + 1}–
					{range.endIndex} 楼）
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
			{range.topSpacerPx > 0 ? (
				<div
					aria-hidden="true"
					data-window-spacer="top"
					style={{ height: `${range.topSpacerPx}px` }}
				/>
			) : null}
			{visibleNodes.map((node, i) => (
				<div
					key={node.id}
					ref={bindItemRef(node.id)}
					data-floor-window-id={node.id}
				>
					{renderFloor(node, range.startIndex + i)}
				</div>
			))}
			{range.bottomSpacerPx > 0 ? (
				<div
					aria-hidden="true"
					data-window-spacer="bottom"
					style={{ height: `${range.bottomSpacerPx}px` }}
				/>
			) : null}
		</div>
	);
}
