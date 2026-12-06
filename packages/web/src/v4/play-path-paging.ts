import type { StoryPath } from "@dramaticer/protocol";
import type { StoryPathOptions } from "../api";
import { PAGE } from "./play-session-types";

/** 与服务端 `PATH_MAX_LIMIT` 一致，单次路径请求绝不超过该上限。 */
export const PATH_MAX_LIMIT = 200;

export function clampPathPageLimit(limit: number): number {
	if (!Number.isFinite(limit)) return PAGE;
	return Math.max(1, Math.min(PATH_MAX_LIMIT, Math.floor(limit)));
}

/**
 * 将最新一页路径合并回已有分页缓存：
 * - 换故事、空路径或最新页已触顶（`hasMore === false`）时直接以最新页为准；
 * - 最新页首节点与已有缓存重叠或直接衔接其父节点时，保留更早前缀并按 nodeId 去重，避免滚页时漏楼；
 * - 分支切换导致路径不连续时自动丢弃旧缓存，避免拼接出跨分支残缺路径。
 */
export function mergeLatestPathPage(
	prev: StoryPath | null,
	latest: StoryPath,
): StoryPath {
	if (prev === null || prev.storyId !== latest.storyId) {
		return latest;
	}
	if (!latest.hasMore || latest.nodes.length === 0) {
		return {
			...latest,
			hasMore: false,
		};
	}
	const firstLatest = latest.nodes[0];
	if (firstLatest === undefined) return latest;

	const overlapIdx = prev.nodes.findIndex((node) => node.id === firstLatest.id);
	if (overlapIdx >= 0) {
		const latestIds = new Set(latest.nodes.map((node) => node.id));
		const prefix = prev.nodes
			.slice(0, overlapIdx)
			.filter((node) => !latestIds.has(node.id));
		return {
			...latest,
			nodes: [...prefix, ...latest.nodes],
			hasMore: prev.hasMore,
		};
	}

	if (firstLatest.parentId !== null) {
		const parentIdx = prev.nodes.findIndex(
			(node) => node.id === firstLatest.parentId,
		);
		if (parentIdx >= 0) {
			const latestIds = new Set(latest.nodes.map((node) => node.id));
			const prefix = prev.nodes
				.slice(0, parentIdx + 1)
				.filter((node) => !latestIds.has(node.id));
			return {
				...latest,
				nodes: [...prefix, ...latest.nodes],
				hasMore: prev.hasMore,
			};
		}
	}

	return latest;
}

/**
 * 将通过 `before` 游标拉取的更早一页前插到已有路径前面，按 nodeId 去重并同步 `hasMore`。
 * 若并发期间最旧锚点已经变化（如切换了分支），则忽略过期响应。
 */
export function prependOlderPathPage(
	prev: StoryPath,
	older: StoryPath,
	expectedBeforeId?: string,
): StoryPath {
	if (prev.storyId !== older.storyId) return prev;
	if (
		expectedBeforeId !== undefined &&
		prev.nodes[0]?.id !== expectedBeforeId
	) {
		return prev;
	}
	if (older.nodes.length === 0) {
		return {
			...prev,
			hasMore: older.hasMore,
		};
	}
	const existingIds = new Set(prev.nodes.map((node) => node.id));
	const uniqueOlder = older.nodes.filter((node) => !existingIds.has(node.id));
	return {
		...prev,
		nodes: [...uniqueOlder, ...prev.nodes],
		hasMore: older.hasMore,
	};
}

export interface PlayPathState {
	readonly storyId: string;
	readonly data: StoryPath | null;
	readonly error: string | null;
	readonly loading: boolean;
	readonly loadingOlder: boolean;
}

export interface LoadOlderPathOptions {
	readonly limit?: number;
}

export interface PlayPathPaginatorDeps {
	readonly getPath: (
		storyId: string,
		options: StoryPathOptions,
	) => Promise<StoryPath>;
	readonly formatError: (error: unknown) => string;
	readonly onStateChange: (next: PlayPathState) => void;
	readonly onOlderError?: (error: unknown) => void;
}

/**
 * 与 React 解耦的长对话路径分页控制器：
 * - 首屏与刷新始终请求 `limit = PAGE`（不超过 `PATH_MAX_LIMIT`）；
 * - 向上翻页与深楼层跳转使用 `before` 游标向前拉取并按 nodeId 去重拼接，支持 500–2000+ 楼长程对话；
 * - 切换故事立即递增代际并彻底复位缓存与游标，丢弃旧故事在途响应。
 */
export function createPlayPathPaginator(deps: PlayPathPaginatorDeps) {
	let mounted = true;
	let epoch = 0;
	let activeStoryId = "";
	let olderInFlight: Promise<boolean> | null = null;
	let state: PlayPathState = {
		storyId: "",
		data: null,
		error: null,
		loading: true,
		loadingOlder: false,
	};

	const emit = (next: PlayPathState): void => {
		state = next;
		if (mounted) deps.onStateChange(next);
	};

	const loadLatest = async (
		storyId: string,
		resetBeforeFetch: boolean,
	): Promise<void> => {
		const targetEpoch = resetBeforeFetch ? ++epoch : epoch;
		if (resetBeforeFetch) {
			activeStoryId = storyId;
			olderInFlight = null;
			emit({
				storyId,
				data: null,
				error: null,
				loading: true,
				loadingOlder: false,
			});
		} else {
			if (storyId !== activeStoryId) return;
			emit({
				...state,
				loading: true,
			});
		}
		if (storyId === "") {
			if (mounted && epoch === targetEpoch) {
				emit({
					storyId: "",
					data: null,
					error: null,
					loading: false,
					loadingOlder: false,
				});
			}
			return;
		}
		try {
			const latest = await deps.getPath(storyId, {
				limit: clampPathPageLimit(PAGE),
			});
			if (!mounted || epoch !== targetEpoch || activeStoryId !== storyId) {
				return;
			}
			const merged = mergeLatestPathPage(
				state.storyId === storyId ? state.data : null,
				latest,
			);
			emit({
				storyId,
				data: merged,
				error: null,
				loading: false,
				loadingOlder: state.loadingOlder,
			});
		} catch (error) {
			if (!mounted || epoch !== targetEpoch || activeStoryId !== storyId) {
				return;
			}
			emit({
				...state,
				storyId,
				error: deps.formatError(error),
				loading: false,
			});
		}
	};

	return {
		mount(): void {
			mounted = true;
		},

		unmount(): void {
			mounted = false;
			epoch += 1;
			olderInFlight = null;
		},

		get state(): PlayPathState {
			return state;
		},

		/** 切换或首次进入故事：彻底复位分页缓存、游标与页大小到 PAGE 并拉取最新一页。 */
		resetForStory(storyId: string): Promise<void> {
			return loadLatest(storyId, true);
		},

		/** 重新拉取当前故事最新一页并无损并入已有更早楼层缓存；返回可等待的 Promise。 */
		reload(): Promise<void> {
			return loadLatest(activeStoryId, false);
		},

		/** 按 `before` 游标加载更早一页并去重前插；并发调用自动合并为单次请求。 */
		loadOlder(options: LoadOlderPathOptions = {}): Promise<boolean> {
			if (olderInFlight !== null) return olderInFlight;
			const current = state;
			if (
				current.storyId === "" ||
				current.storyId !== activeStoryId ||
				current.data === null ||
				current.data.hasMore !== true
			) {
				return Promise.resolve(false);
			}
			const earliest = current.data.nodes[0];
			if (earliest === undefined) return Promise.resolve(false);

			const targetStoryId = current.storyId;
			const targetEpoch = epoch;
			const beforeId = earliest.id;
			const limit = clampPathPageLimit(options.limit ?? PAGE);

			emit({
				...state,
				loadingOlder: true,
			});

			const run = (async (): Promise<boolean> => {
				try {
					const older = await deps.getPath(targetStoryId, {
						limit,
						before: beforeId,
					});
					if (
						!mounted ||
						epoch !== targetEpoch ||
						activeStoryId !== targetStoryId
					) {
						return false;
					}
					const latestState = state;
					if (
						latestState.data === null ||
						latestState.storyId !== targetStoryId
					) {
						emit({ ...latestState, loadingOlder: false });
						return false;
					}
					const nextData = prependOlderPathPage(
						latestState.data,
						older,
						beforeId,
					);
					emit({
						...latestState,
						data: nextData,
						loadingOlder: false,
					});
					return older.nodes.length > 0;
				} catch (error) {
					if (
						!mounted ||
						epoch !== targetEpoch ||
						activeStoryId !== targetStoryId
					) {
						return false;
					}
					emit({
						...state,
						loadingOlder: false,
					});
					const status =
						typeof error === "object" &&
						error !== null &&
						"status" in error &&
						typeof (error as { readonly status?: unknown }).status === "number"
							? (error as { readonly status: number }).status
							: null;
					if (status === 404) {
						// 游标节点因并发切分支不再位于主线：清缓存并重拉最新页。
						void loadLatest(targetStoryId, true);
					} else {
						deps.onOlderError?.(error);
					}
					return false;
				} finally {
					if (epoch === targetEpoch) {
						olderInFlight = null;
					}
				}
			})();

			olderInFlight = run;
			return run;
		},
	};
}

export interface AutoScrollMetrics {
	readonly scrollHeight: number;
	readonly scrollY: number;
	readonly viewportHeight: number;
	readonly nowMs?: number;
}

export interface AutoScrollTracker {
	readonly pinned: boolean;
	readonly userUnpinned: boolean;
	onWheel(deltaY: number): { readonly unpinnedNow: boolean };
	onTouchStart(clientY: number): void;
	onTouchMove(clientY: number): { readonly unpinnedNow: boolean };
	onTouchEnd(): void;
	onViewportResize(
		nextHeight: number,
		nowMs?: number,
	): { readonly keepPinned: boolean };
	onScroll(metrics: AutoScrollMetrics): {
		readonly pinned: boolean;
		readonly showJumpBottom: boolean;
	};
	pinToBottom(): void;
	reset(scrollY?: number, viewportHeight?: number): void;
}

const NEAR_BOTTOM_PX = 110;
const REPIN_SCROLL_DOWN_PX = 80;
const REPIN_ABSOLUTE_BOTTOM_PX = 16;
const JUMP_BOTTOM_THRESHOLD_PX = 260;
const TOUCH_DIRECTION_THRESHOLD_PX = 6;
const VIEWPORT_SHRINK_THRESHOLD_PX = 40;
const KEYBOARD_RESIZE_GRACE_MS = 400;

/**
 * 流式贴底滚动状态机：
 * - 监听向上滚轮（`deltaY < 0`）与触屏下拉翻阅旧内容（`clientY` 增大）立即解除贴底锁，防止高速吐字抢滚；
 * - 结合 `visualViewport` 高度骤减保护窗口，防止移动软键盘弹起被误判为用户上滑；
 * - 内容块撑高而 `scrollY` 未上移时维持贴底锁，不误断跟。
 */
export function createAutoScrollTracker(
	initialScrollY = 0,
	initialViewportHeight = 0,
): AutoScrollTracker {
	let pinned = true;
	let userUnpinned = false;
	let lastScrollY = initialScrollY;
	let lastViewportHeight = initialViewportHeight;
	let touchLastY: number | null = null;
	let keyboardGraceUntil = 0;

	return {
		get pinned(): boolean {
			return pinned;
		},

		get userUnpinned(): boolean {
			return userUnpinned;
		},

		onWheel(deltaY: number): { readonly unpinnedNow: boolean } {
			if (deltaY < 0) {
				pinned = false;
				userUnpinned = true;
				return { unpinnedNow: true };
			}
			if (deltaY > 0) {
				userUnpinned = false;
			}
			return { unpinnedNow: false };
		},

		onTouchStart(clientY: number): void {
			touchLastY = clientY;
		},

		onTouchMove(clientY: number): { readonly unpinnedNow: boolean } {
			if (touchLastY === null) {
				touchLastY = clientY;
				return { unpinnedNow: false };
			}
			const dy = clientY - touchLastY;
			// 触屏上向下拖动手指（clientY 增大）表示向上翻阅更早楼层。
			if (dy > TOUCH_DIRECTION_THRESHOLD_PX) {
				touchLastY = clientY;
				pinned = false;
				userUnpinned = true;
				return { unpinnedNow: true };
			}
			if (dy < -TOUCH_DIRECTION_THRESHOLD_PX) {
				touchLastY = clientY;
				userUnpinned = false;
			}
			return { unpinnedNow: false };
		},

		onTouchEnd(): void {
			touchLastY = null;
		},

		onViewportResize(
			nextHeight: number,
			nowMs: number = Date.now(),
		): { readonly keepPinned: boolean } {
			const shrunk =
				lastViewportHeight > 0 &&
				nextHeight > 0 &&
				nextHeight < lastViewportHeight - VIEWPORT_SHRINK_THRESHOLD_PX;
			if (nextHeight > 0) {
				lastViewportHeight = nextHeight;
			}
			if (shrunk && pinned && !userUnpinned) {
				keyboardGraceUntil = nowMs + KEYBOARD_RESIZE_GRACE_MS;
				return { keepPinned: true };
			}
			return { keepPinned: false };
		},

		onScroll(metrics: AutoScrollMetrics): {
			readonly pinned: boolean;
			readonly showJumpBottom: boolean;
		} {
			const nowMs = metrics.nowMs ?? Date.now();
			const viewportShrank =
				lastViewportHeight > 0 &&
				metrics.viewportHeight > 0 &&
				metrics.viewportHeight <
					lastViewportHeight - VIEWPORT_SHRINK_THRESHOLD_PX;
			if (viewportShrank && pinned && !userUnpinned) {
				keyboardGraceUntil = Math.max(
					keyboardGraceUntil,
					nowMs + KEYBOARD_RESIZE_GRACE_MS,
				);
			}
			const dist = Math.max(
				0,
				metrics.scrollHeight - (metrics.scrollY + metrics.viewportHeight),
			);
			const movedUp = metrics.scrollY < lastScrollY - 2;
			const movedDown = metrics.scrollY > lastScrollY + 2;
			lastScrollY = metrics.scrollY;
			if (metrics.viewportHeight > 0) {
				lastViewportHeight = metrics.viewportHeight;
			}

			if (movedUp) {
				pinned = false;
				userUnpinned = true;
			} else if (nowMs <= keyboardGraceUntil && pinned && !userUnpinned) {
				pinned = true;
			} else if (userUnpinned) {
				if (
					(movedDown && dist < REPIN_SCROLL_DOWN_PX) ||
					dist <= REPIN_ABSOLUTE_BOTTOM_PX
				) {
					pinned = true;
					userUnpinned = false;
				}
			} else if (dist < NEAR_BOTTOM_PX) {
				pinned = true;
			} else if (movedDown) {
				pinned = false;
			}

			return {
				pinned,
				showJumpBottom: !pinned && dist > JUMP_BOTTOM_THRESHOLD_PX,
			};
		},

		pinToBottom(): void {
			pinned = true;
			userUnpinned = false;
		},

		reset(scrollY = 0, viewportHeight = 0): void {
			pinned = true;
			userUnpinned = false;
			lastScrollY = scrollY;
			if (viewportHeight > 0) {
				lastViewportHeight = viewportHeight;
			}
			touchLastY = null;
			keyboardGraceUntil = 0;
		},
	};
}
