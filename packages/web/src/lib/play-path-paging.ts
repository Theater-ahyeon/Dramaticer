import type { TimelineNode } from "@dramaticer/core";
import type { StoryPath, StoryPathNode } from "@dramaticer/protocol";
import type { StoryPathOptions } from "../api";

/** 首屏与默认分页楼层数。 */
export const PLAY_PATH_DEFAULT_PAGE = 60;

/** 与服务端 `PATH_MAX_LIMIT` 一致，单次路径请求绝不超过该上限。 */
export const PATH_MAX_LIMIT = 200;

export function clampPathPageLimit(limit: number): number {
	if (!Number.isFinite(limit)) return PLAY_PATH_DEFAULT_PAGE;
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
 * - 首屏与刷新始终请求 `limit = PLAY_PATH_DEFAULT_PAGE`（不超过 `PATH_MAX_LIMIT`）；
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
				limit: clampPathPageLimit(PLAY_PATH_DEFAULT_PAGE),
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

		/** 切换或首次进入故事：彻底复位分页缓存、游标与页大小并拉取最新一页。 */
		resetForStory(storyId: string): Promise<void> {
			return loadLatest(storyId, true);
		},

		/** 使用单次 bootstrap 返回的首屏路径直接灌入缓存，避免重复请求 `GET /path`。 */
		seed(storyId: string, initial: StoryPath): void {
			epoch += 1;
			activeStoryId = storyId;
			olderInFlight = null;
			emit({
				storyId,
				data: initial,
				error: null,
				loading: false,
				loadingOlder: false,
			});
		},

		/**
		 * 乐观摄入 `turn.completed` 事件里的新楼层，避免每轮结束后再整页重拉 `GET /path`。
		 * 无法确认与当前尾节点衔接时返回 `false`，交由调用方回退到 `reload()`。
		 */
		appendCompletedTurn(
			storyId: string,
			userNode: TimelineNode,
			assistantNode: TimelineNode,
		): boolean {
			if (
				!mounted ||
				activeStoryId !== storyId ||
				state.storyId !== storyId ||
				state.data === null
			) {
				return false;
			}
			const prev = state.data;
			if (prev.nodes.some((node) => node.id === assistantNode.id)) {
				return true;
			}
			const toPathNode = (
				node: TimelineNode,
				candidateCount = 1,
				candidateIndex = 1,
			): StoryPathNode => ({
				...node,
				images: [],
				candidateCount,
				candidateIndex,
			});
			const last = prev.nodes.at(-1);
			// 常规回合：userNode 紧接在当前尾节点后，assistantNode 紧接在 userNode 后。
			if (
				assistantNode.parentId === userNode.id &&
				((last === undefined && userNode.parentId === null) ||
					(last !== undefined && userNode.parentId === last.id))
			) {
				const nextNodes = [
					...prev.nodes,
					toPathNode(userNode),
					toPathNode(assistantNode),
				];
				emit({
					...state,
					data: {
						...prev,
						headNodeId: assistantNode.id,
						...(prev.headRevision === undefined
							? {}
							: { headRevision: prev.headRevision + 2 }),
						nodes: nextNodes,
					},
					error: null,
					loading: false,
				});
				return true;
			}
			// 重 roll：替换当前尾部的兄弟助手楼层（同一 userNode 父节点）。
			if (
				last !== undefined &&
				last.role === "assistant" &&
				last.parentId === userNode.id &&
				assistantNode.parentId === userNode.id
			) {
				const nextCount = (last.candidateCount ?? 1) + 1;
				const nextNodes = [
					...prev.nodes.slice(0, -1),
					toPathNode(assistantNode, nextCount, nextCount),
				];
				emit({
					...state,
					data: {
						...prev,
						headNodeId: assistantNode.id,
						...(prev.headRevision === undefined
							? {}
							: { headRevision: prev.headRevision + 1 }),
						nodes: nextNodes,
					},
					error: null,
					loading: false,
				});
				return true;
			}
			// 重试：尾节点本身就是 userNode，追加新的 assistantNode。
			if (
				last !== undefined &&
				last.id === userNode.id &&
				assistantNode.parentId === userNode.id
			) {
				const nextNodes = [...prev.nodes, toPathNode(assistantNode)];
				emit({
					...state,
					data: {
						...prev,
						headNodeId: assistantNode.id,
						...(prev.headRevision === undefined
							? {}
							: { headRevision: prev.headRevision + 1 }),
						nodes: nextNodes,
					},
					error: null,
					loading: false,
				});
				return true;
			}
			return false;
		},

		/** 重新拉取当前故事最新一页并无损并入已有更早楼层缓存；返回可等待的 Promise。 */
		reload(): Promise<void> {
			return loadLatest(activeStoryId, false);
		},

		/** 围绕目标深楼层居中取一页，实现搜索/书签/目录单次直达任意历史楼层。 */
		async loadAround(
			targetNodeId: string,
			options: LoadOlderPathOptions = {},
		): Promise<boolean> {
			const targetStoryId = activeStoryId;
			if (targetStoryId === "") return false;
			const targetEpoch = ++epoch;
			olderInFlight = null;
			const limit = clampPathPageLimit(options.limit ?? PLAY_PATH_DEFAULT_PAGE);
			emit({ ...state, loading: true });
			try {
				const centered = await deps.getPath(targetStoryId, {
					around: targetNodeId,
					limit,
				});
				if (
					!mounted ||
					epoch !== targetEpoch ||
					activeStoryId !== targetStoryId
				) {
					return false;
				}
				emit({
					storyId: targetStoryId,
					data: centered,
					error: null,
					loading: false,
					loadingOlder: false,
				});
				return centered.nodes.some((node) => node.id === targetNodeId);
			} catch (error) {
				if (
					!mounted ||
					epoch !== targetEpoch ||
					activeStoryId !== targetStoryId
				) {
					return false;
				}
				emit({ ...state, loading: false });
				deps.onOlderError?.(error);
				return false;
			}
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
			const limit = clampPathPageLimit(options.limit ?? PLAY_PATH_DEFAULT_PAGE);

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

export {
	type AutoScrollMetrics,
	type AutoScrollTracker,
	createAutoScrollTracker,
} from "./play-auto-scroll";
