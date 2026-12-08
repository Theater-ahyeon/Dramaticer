import type { StoryPath } from "@dramaticer/protocol";
import {
	type MutableRefObject,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { api } from "../api";
import {
	type PlayPathState,
	createPlayPathPaginator,
} from "./play-path-paging";
import { errorText } from "./ui";

/** 游玩页分页路径 React 状态封装：衔接单次 bootstrap 灌入、乐观回合追加与向上翻页保滚。 */
export function usePlayPathState(input: {
	readonly storyId: string;
	readonly consumeInitialPath: (
		storyId: string,
	) => Promise<StoryPath | null> | null;
	readonly toastRef: MutableRefObject<(message: string) => void>;
}) {
	const { storyId, consumeInitialPath, toastRef } = input;
	const [pathState, setPathState] = useState<PlayPathState>(() => ({
		storyId,
		data: null,
		error: null,
		loading: true,
		loadingOlder: false,
	}));
	const olderRef = useRef(false);
	const prevScrollHeightRef = useRef<number | null>(null);
	const clearPendingFloorRef = useRef<() => void>(() => {});
	const paginatorRef = useRef<ReturnType<
		typeof createPlayPathPaginator
	> | null>(null);
	if (paginatorRef.current === null) {
		paginatorRef.current = createPlayPathPaginator({
			getPath: (targetStoryId, options) => api.getPath(targetStoryId, options),
			formatError: errorText,
			onStateChange: setPathState,
			onOlderError: (error) => {
				olderRef.current = false;
				prevScrollHeightRef.current = null;
				clearPendingFloorRef.current();
				toastRef.current(errorText(error));
			},
		});
	}
	const paginator = paginatorRef.current;

	useEffect(() => {
		paginator.mount();
		return () => paginator.unmount();
	}, [paginator]);

	useEffect(() => {
		olderRef.current = false;
		prevScrollHeightRef.current = null;
		let active = true;
		const pending = consumeInitialPath(storyId);
		if (pending !== null) {
			void pending.then((initialPath) => {
				if (!active) return;
				if (initialPath !== null) paginator.seed(storyId, initialPath);
				else void paginator.resetForStory(storyId);
			});
		} else {
			void paginator.resetForStory(storyId);
		}
		return () => {
			active = false;
		};
	}, [consumeInitialPath, paginator, storyId]);

	const reloadPath = useCallback(() => paginator.reload(), [paginator]);
	const loadOlderPage = useCallback(
		async (options?: {
			readonly limit?: number;
			readonly preserveScroll?: boolean;
		}): Promise<boolean> => {
			const current = paginator.state;
			if (current.storyId !== storyId || current.data?.hasMore !== true) {
				return false;
			}
			olderRef.current = true;
			if (options?.preserveScroll !== false) {
				prevScrollHeightRef.current = document.documentElement.scrollHeight;
			}
			const loaded = await paginator.loadOlder(
				options?.limit === undefined ? {} : { limit: options.limit },
			);
			if (!loaded) {
				olderRef.current = false;
				prevScrollHeightRef.current = null;
			}
			return loaded;
		},
		[paginator, storyId],
	);
	const loadOlder = useCallback(() => {
		void loadOlderPage();
	}, [loadOlderPage]);
	const loadAroundNode = useCallback(
		(nodeId: string) => paginator.loadAround(nodeId),
		[paginator],
	);

	const pathData = pathState.storyId === storyId ? pathState.data : null;
	const pathError = pathState.storyId === storyId ? pathState.error : null;
	const pathLoading = pathState.storyId === storyId ? pathState.loading : true;
	const path = useMemo(
		() => ({
			data: pathData,
			error: pathError,
			loading: pathLoading,
			reload: reloadPath,
		}),
		[pathData, pathError, pathLoading, reloadPath],
	);

	return {
		paginator,
		path,
		reloadPath,
		loadOlder,
		loadOlderPage,
		loadAroundNode,
		olderRef,
		prevScrollHeightRef,
		clearPendingFloorRef,
	};
}
