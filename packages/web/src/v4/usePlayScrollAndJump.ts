import {
	type MutableRefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useSearchParams } from "react-router-dom";
import {
	type FloorBookmark,
	loadBookmarks,
	removeBookmark,
	toggleBookmark,
	updateBookmarkNote,
} from "./play-bookmarks";
import {
	type AutoScrollTracker,
	PATH_MAX_LIMIT,
	createAutoScrollTracker,
} from "./play-path-paging";
import type { StreamingStore } from "./streamingStore";

function readViewportHeight(): number {
	if (typeof window === "undefined") return 0;
	return window.visualViewport?.height ?? window.innerHeight;
}

/** 解析路由查询参数 `?floor=<n>`：仅接受正整数，其余返回 null。 */
export function parseFloorSearchParam(raw: string | null): number | null {
	if (raw === null) return null;
	const trimmed = raw.trim();
	if (!/^[1-9]\d*$/.test(trimmed)) return null;
	const parsed = Number(trimmed);
	return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null;
}

/**
 * 在当前已加载路径里按 1-based 楼层号定位节点。
 * 服务端 `/floors` 仅返回末尾 80 楼元数据；对更早楼层依据末尾节点偏移确定性推算精确楼层号，
 * 确保跨 >200 楼分页拉取后仍能精确命中目标楼层。
 */
export function resolveFloorNodeByNo(
	nodes: readonly { readonly id: string }[],
	metaById: ReadonlyMap<string, { readonly no: number }>,
	hasMore: boolean,
	floorNo: number,
):
	| { readonly status: "found"; readonly nodeId: string }
	| { readonly status: "load-older" }
	| { readonly status: "not-found" } {
	if (!Number.isInteger(floorNo) || floorNo < 1) {
		return { status: "not-found" };
	}
	for (const node of nodes) {
		if (metaById.get(node.id)?.no === floorNo) {
			return { status: "found", nodeId: node.id };
		}
	}
	let baseFloorNo: number | null = null;
	for (let idx = nodes.length - 1; idx >= 0; idx -= 1) {
		const node = nodes[idx];
		const no = node === undefined ? undefined : metaById.get(node.id)?.no;
		if (no !== undefined) {
			baseFloorNo = no - idx;
			break;
		}
	}
	if (baseFloorNo === null && !hasMore && nodes.length > 0) {
		baseFloorNo = 1;
	}
	if (baseFloorNo !== null) {
		const targetIdx = floorNo - baseFloorNo;
		const hit = targetIdx >= 0 ? nodes[targetIdx] : undefined;
		if (hit !== undefined) {
			return { status: "found", nodeId: hit.id };
		}
		if (floorNo < baseFloorNo && hasMore) {
			return { status: "load-older" };
		}
		return { status: "not-found" };
	}
	return hasMore ? { status: "load-older" } : { status: "not-found" };
}

/** 协调游玩页贴底自动跟随、加载旧楼滚动补偿、`?node=`/`?floor=` 直跳与书签管理。 */
export function usePlayScrollAndJump(input: {
	readonly storyId: string;
	readonly nodes: readonly { readonly id: string }[];
	readonly metaById: ReadonlyMap<string, { readonly no: number }>;
	readonly hasMore: boolean;
	readonly pathLoading: boolean;
	readonly floorsLoading: boolean;
	readonly floorsError: string | null;
	readonly streamingStore?: StreamingStore;
	readonly active?: boolean;
	readonly olderRef: MutableRefObject<boolean>;
	readonly prevScrollHeightRef: MutableRefObject<number | null>;
	readonly clearPendingFloorRef: MutableRefObject<() => void>;
	readonly loadOlderPage: (options?: {
		readonly limit?: number;
		readonly preserveScroll?: boolean;
	}) => Promise<boolean>;
	readonly loadAroundNode?: (nodeId: string) => Promise<boolean>;
	readonly onCloseDock: () => void;
	readonly toast: (message: string) => void;
	readonly toastRef: MutableRefObject<(message: string) => void>;
}) {
	const {
		storyId,
		nodes,
		metaById,
		hasMore,
		pathLoading,
		floorsLoading,
		floorsError,
		streamingStore,
		active = true,
		olderRef,
		prevScrollHeightRef,
		clearPendingFloorRef,
		loadOlderPage,
		loadAroundNode,
		onCloseDock,
		toast,
		toastRef,
	} = input;

	const [search, setSearch] = useSearchParams();
	const focusNode = search.get("node");
	const rawFloorParam = search.get("floor");
	const focusFloor = parseFloorSearchParam(rawFloorParam);

	const failedFocusNodeRef = useRef<string | null>(null);
	const pendingFloorNoRef = useRef<number | null>(null);
	const handledFloorParamRef = useRef<string | null>(null);
	clearPendingFloorRef.current = () => {
		pendingFloorNoRef.current = null;
	};

	const [bookmarks, setBookmarks] = useState<readonly FloorBookmark[]>(() =>
		loadBookmarks(storyId),
	);
	const [jumpedNodeId, setJumpedNodeId] = useState<string | null>(null);
	const jumpTimerRef = useRef<number | undefined>(undefined);
	const lastRef = useRef<HTMLElement | null>(null);
	const bottomRef = useRef<HTMLDivElement | null>(null);
	const pinnedToBottomRef = useRef(true);
	const scrollTrackerRef = useRef<AutoScrollTracker | null>(null);
	if (scrollTrackerRef.current === null) {
		scrollTrackerRef.current = createAutoScrollTracker(
			typeof window === "undefined" ? 0 : window.scrollY,
			readViewportHeight(),
		);
	}
	const scrollRafRef = useRef<number | null>(null);
	const [showJumpBottom, setShowJumpBottom] = useState(false);

	const cancelPendingAutoScroll = useCallback(() => {
		if (scrollRafRef.current !== null) {
			window.cancelAnimationFrame(scrollRafRef.current);
			scrollRafRef.current = null;
		}
	}, []);

	const scheduleAutoScroll = useCallback(() => {
		if (!pinnedToBottomRef.current) return;
		if (scrollRafRef.current !== null) return;
		scrollRafRef.current = window.requestAnimationFrame(() => {
			scrollRafRef.current = null;
			if (!pinnedToBottomRef.current) return;
			const target = bottomRef.current ?? lastRef.current;
			target?.scrollIntoView({ block: "end" });
		});
	}, []);

	useEffect(() => {
		pendingFloorNoRef.current = null;
		handledFloorParamRef.current = null;
		failedFocusNodeRef.current = null;
		setJumpedNodeId(null);
		pinnedToBottomRef.current = true;
		cancelPendingAutoScroll();
		scrollTrackerRef.current?.reset(
			typeof window === "undefined" ? 0 : window.scrollY,
			readViewportHeight(),
		);
		setShowJumpBottom(false);
		setBookmarks(loadBookmarks(storyId));
	}, [storyId, cancelPendingAutoScroll]);

	useEffect(() => {
		return () => {
			if (jumpTimerRef.current !== undefined) {
				window.clearTimeout(jumpTimerRef.current);
			}
		};
	}, []);

	// 从上下文或后台失败定位跳过来时，直接翻到这一条对应的楼层；更早楼层尚未加载时沿 before 游标继续加载。
	useEffect(() => {
		if (focusNode === null) {
			failedFocusNodeRef.current = null;
			return;
		}
		const node = nodes.find((item) => item.id === focusNode);
		if (node !== undefined) {
			failedFocusNodeRef.current = null;
			document
				.getElementById(`floor-${node.id}`)
				?.scrollIntoView({ block: "center" });
			return;
		}
		if (hasMore && failedFocusNodeRef.current !== focusNode) {
			if (loadAroundNode !== undefined) {
				void loadAroundNode(focusNode).then((loaded) => {
					if (!loaded) failedFocusNodeRef.current = focusNode;
				});
			} else {
				void loadOlderPage({
					limit: PATH_MAX_LIMIT,
					preserveScroll: false,
				}).then((loaded) => {
					if (!loaded) failedFocusNodeRef.current = focusNode;
				});
			}
		}
	}, [focusNode, nodes, hasMore, loadOlderPage, loadAroundNode]);

	const flashNode = useCallback((nodeId: string) => {
		setJumpedNodeId(nodeId);
		if (jumpTimerRef.current !== undefined) {
			window.clearTimeout(jumpTimerRef.current);
		}
		jumpTimerRef.current = window.setTimeout(() => {
			setJumpedNodeId((current) => (current === nodeId ? null : current));
		}, 1500);
	}, []);

	const jumpToNode = useCallback(
		(nodeId: string) => {
			onCloseDock();
			pinnedToBottomRef.current = false;
			cancelPendingAutoScroll();
			setSearch(
				(previous) => {
					const next = new URLSearchParams(previous);
					next.set("node", nodeId);
					next.delete("floor");
					return next;
				},
				{ replace: true },
			);
			if (nodes.some((item) => item.id === nodeId)) {
				document
					.getElementById(`floor-${nodeId}`)
					?.scrollIntoView({ behavior: "smooth", block: "center" });
				flashNode(nodeId);
				return;
			}
			if (hasMore) {
				failedFocusNodeRef.current = null;
				if (loadAroundNode !== undefined) {
					void loadAroundNode(nodeId);
				} else {
					void loadOlderPage({
						limit: PATH_MAX_LIMIT,
						preserveScroll: false,
					});
				}
			}
		},
		[
			onCloseDock,
			setSearch,
			nodes,
			hasMore,
			flashNode,
			loadOlderPage,
			loadAroundNode,
			cancelPendingAutoScroll,
		],
	);

	// 追踪用户是否在页面底部：监听向上滚轮/触控立即解除贴底锁，并结合 visualViewport 避免移动软键盘弹起误判。
	useEffect(() => {
		const tracker = scrollTrackerRef.current;
		if (tracker === null) return;
		const isNestedScrollTarget = (target: EventTarget | null): boolean =>
			target instanceof Element &&
			target.closest(
				'.dockwrap, [role="dialog"], .assistant-drawer, textarea',
			) !== null;

		const onWheel = (event: WheelEvent) => {
			if (isNestedScrollTarget(event.target)) return;
			const res = tracker.onWheel(event.deltaY);
			if (res.unpinnedNow) {
				pinnedToBottomRef.current = false;
				cancelPendingAutoScroll();
			}
		};
		const onTouchStart = (event: TouchEvent) => {
			if (isNestedScrollTarget(event.target)) return;
			const y = event.touches[0]?.clientY;
			if (y !== undefined) tracker.onTouchStart(y);
		};
		const onTouchMove = (event: TouchEvent) => {
			if (isNestedScrollTarget(event.target)) return;
			const y = event.touches[0]?.clientY;
			if (y === undefined) return;
			const res = tracker.onTouchMove(y);
			if (res.unpinnedNow) {
				pinnedToBottomRef.current = false;
				cancelPendingAutoScroll();
			}
		};
		const onTouchEnd = () => {
			tracker.onTouchEnd();
		};
		const onViewportResize = () => {
			const res = tracker.onViewportResize(readViewportHeight());
			if (res.keepPinned) {
				pinnedToBottomRef.current = true;
				scheduleAutoScroll();
			}
		};
		const onScroll = () => {
			const doc = document.documentElement;
			const res = tracker.onScroll({
				scrollHeight: doc.scrollHeight,
				scrollY: window.scrollY,
				viewportHeight: readViewportHeight(),
			});
			pinnedToBottomRef.current = res.pinned;
			if (!res.pinned) cancelPendingAutoScroll();
			setShowJumpBottom(res.showJumpBottom);
		};

		window.addEventListener("wheel", onWheel, { passive: true });
		window.addEventListener("touchstart", onTouchStart, { passive: true });
		window.addEventListener("touchmove", onTouchMove, { passive: true });
		window.addEventListener("touchend", onTouchEnd, { passive: true });
		window.addEventListener("touchcancel", onTouchEnd, { passive: true });
		window.addEventListener("scroll", onScroll, { passive: true });
		window.visualViewport?.addEventListener("resize", onViewportResize, {
			passive: true,
		});
		return () => {
			cancelPendingAutoScroll();
			window.removeEventListener("wheel", onWheel);
			window.removeEventListener("touchstart", onTouchStart);
			window.removeEventListener("touchmove", onTouchMove);
			window.removeEventListener("touchend", onTouchEnd);
			window.removeEventListener("touchcancel", onTouchEnd);
			window.removeEventListener("scroll", onScroll);
			window.visualViewport?.removeEventListener("resize", onViewportResize);
		};
	}, [cancelPendingAutoScroll, scheduleAutoScroll]);

	// 向上加载更早楼层时保持视口位置不跳动。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 仅在楼层数变化后修正滚动偏移
	useLayoutEffect(() => {
		const prevHeight = prevScrollHeightRef.current;
		if (prevHeight === null) return;
		prevScrollHeightRef.current = null;
		const delta = document.documentElement.scrollHeight - prevHeight;
		if (delta > 0) window.scrollBy(0, delta);
	}, [nodes.length]);

	// 新楼层出现时：尊重 ?node= / ?floor= 定位，仅当页面可见且用户贴近底部时按 rAF 合帧跟随。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 按楼层增量跟随底部
	useEffect(() => {
		if (!active) return;
		if (olderRef.current) {
			olderRef.current = false;
			return;
		}
		if (
			focusNode !== null ||
			focusFloor !== null ||
			pendingFloorNoRef.current !== null
		)
			return;
		if (!pinnedToBottomRef.current) return;
		scheduleAutoScroll();
	}, [nodes.length, active, focusNode, focusFloor, scheduleAutoScroll]);

	// 细粒度订阅流式吐字存储触发贴底跟随，避免每帧触发 Play 顶层 React 重绘。
	useEffect(() => {
		if (!active || streamingStore === undefined) return;
		return streamingStore.subscribeFine(() => {
			if (
				focusNode !== null ||
				focusFloor !== null ||
				pendingFloorNoRef.current !== null
			) {
				return;
			}
			if (!pinnedToBottomRef.current) return;
			if (streamingStore.getSnapshot() === null) return;
			scheduleAutoScroll();
		});
	}, [active, streamingStore, focusNode, focusFloor, scheduleAutoScroll]);

	const clearFloorParam = useCallback(() => {
		setSearch(
			(previous) => {
				if (!previous.has("floor")) return previous;
				const next = new URLSearchParams(previous);
				next.delete("floor");
				return next;
			},
			{ replace: true },
		);
	}, [setSearch]);

	const jumpToFloorNo = useCallback(
		(floorNo: number): boolean => {
			const resolved = resolveFloorNodeByNo(nodes, metaById, hasMore, floorNo);
			if (resolved.status === "found") {
				pendingFloorNoRef.current = null;
				jumpToNode(resolved.nodeId);
				return true;
			}
			if (resolved.status === "load-older") {
				pendingFloorNoRef.current = floorNo;
				void loadOlderPage({
					limit: PATH_MAX_LIMIT,
					preserveScroll: false,
				}).then((loaded) => {
					if (!loaded) {
						pendingFloorNoRef.current = null;
						clearFloorParam();
					}
				});
				return true;
			}
			pendingFloorNoRef.current = null;
			return false;
		},
		[nodes, metaById, hasMore, jumpToNode, loadOlderPage, clearFloorParam],
	);

	// 响应记忆出处直跳 `?floor=<n>`：等待路径与楼层编号加载就绪后自动定位并高亮，并清理查询参数避免重复跳转。
	useEffect(() => {
		if (rawFloorParam === null) {
			handledFloorParamRef.current = null;
			return;
		}
		if (focusFloor === null) {
			clearFloorParam();
			return;
		}
		if (pathLoading || (floorsLoading && floorsError === null)) return;
		const token = `${storyId}:${focusFloor}`;
		if (handledFloorParamRef.current === token) return;
		handledFloorParamRef.current = token;
		pinnedToBottomRef.current = false;
		cancelPendingAutoScroll();
		const started = jumpToFloorNo(focusFloor);
		if (!started) {
			clearFloorParam();
			toastRef.current(`未找到第 ${focusFloor} 楼`);
		}
	}, [
		storyId,
		rawFloorParam,
		focusFloor,
		pathLoading,
		floorsLoading,
		floorsError,
		jumpToFloorNo,
		clearFloorParam,
		cancelPendingAutoScroll,
		toastRef,
	]);

	useEffect(() => {
		const targetNo = pendingFloorNoRef.current;
		if (targetNo === null) return;
		const resolved = resolveFloorNodeByNo(nodes, metaById, hasMore, targetNo);
		if (resolved.status === "found") {
			pendingFloorNoRef.current = null;
			jumpToNode(resolved.nodeId);
			return;
		}
		if (resolved.status === "not-found") {
			pendingFloorNoRef.current = null;
			clearFloorParam();
			toastRef.current(`未找到第 ${targetNo} 楼`);
			return;
		}
		void loadOlderPage({
			limit: PATH_MAX_LIMIT,
			preserveScroll: false,
		}).then((loaded) => {
			if (!loaded) {
				pendingFloorNoRef.current = null;
				clearFloorParam();
			}
		});
	}, [
		nodes,
		metaById,
		hasMore,
		jumpToNode,
		loadOlderPage,
		clearFloorParam,
		toastRef,
	]);

	const toggleFloorBookmark = useCallback(
		(nodeId: string, floorNo: number | null, raw: string) => {
			const res = toggleBookmark(storyId, { nodeId, floorNo, raw });
			setBookmarks(res.bookmarks);
			toast(res.added ? "已收藏至书签" : "已取消书签");
		},
		[storyId, toast],
	);

	const updateFloorBookmarkNote = useCallback(
		(nodeId: string, note: string) => {
			setBookmarks(updateBookmarkNote(storyId, nodeId, note));
		},
		[storyId],
	);

	const removeFloorBookmark = useCallback(
		(nodeId: string) => {
			setBookmarks(removeBookmark(storyId, nodeId));
			toast("已移除书签");
		},
		[storyId, toast],
	);

	const scrollToBottom = useCallback(() => {
		scrollTrackerRef.current?.pinToBottom();
		pinnedToBottomRef.current = true;
		setShowJumpBottom(false);
		const target = bottomRef.current ?? lastRef.current;
		target?.scrollIntoView({ behavior: "smooth", block: "end" });
	}, []);

	return {
		focusNode,
		bookmarks,
		jumpedNodeId,
		lastRef,
		bottomRef,
		showJumpBottom,
		jumpToNode,
		jumpToFloorNo,
		toggleFloorBookmark,
		updateFloorBookmarkNote,
		removeFloorBookmark,
		scrollToBottom,
	};
}
