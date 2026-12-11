import type {
	BackgroundHealthView,
	DirectionView,
	FloorMetaView,
	StoryBootstrapView,
	StoryDockView,
	StorySettings,
	WritingMode,
} from "@dramaticer/protocol";
import {
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { api } from "../api";
import type { MatchableEntity } from "../lib/entity-matcher";
import { createAutoScrollTracker } from "../lib/play-auto-scroll";
import {
	PLAY_PATH_DEFAULT_PAGE,
	type PlayPathState,
	createPlayPathPaginator,
} from "../lib/play-path-paging";
import { createStreamingStore } from "../lib/streaming-store";
import { useToast } from "../lib/toast";
import type { ComposerAttachment, QueuedTurnMessage } from "./NextPlayComposer";
import { extractBootstrapEntities } from "./play-actions";
import { type TurnPushKind, executePlayTurnStream } from "./play-controller";

export interface UsePlaySessionOptions {
	readonly storyId: string;
	readonly active: boolean;
	readonly onActivateStory: (storyId: string) => void;
}

/** 管理新壳故事页单次 bootstrap、流式回合、贴底滚动锁与待发队列。 */
export function usePlaySession({
	storyId,
	active,
	onActivateStory,
}: UsePlaySessionOptions) {
	const toast = useToast();
	const streamingStore = useMemo(() => createStreamingStore(), []);
	const coarseStreaming = useSyncExternalStore(
		streamingStore.subscribeCoarse,
		streamingStore.getCoarseSnapshot,
		streamingStore.getCoarseSnapshot,
	);
	const isStreaming =
		coarseStreaming !== null && coarseStreaming.error === null;

	const [title, setTitle] = useState("故事");
	const [settings, setSettings] = useState<StorySettings | null>(null);
	const [direction, setDirection] = useState<DirectionView | null>(null);
	const [health, setHealth] = useState<BackgroundHealthView | null>(null);
	const [dock, setDock] = useState<StoryDockView | null>(null);
	const [hasCardFrontend, setHasCardFrontend] = useState(false);
	const [entities, setEntities] = useState<readonly MatchableEntity[]>([]);
	const [floorMetaById, setFloorMetaById] = useState<
		ReadonlyMap<string, FloorMetaView>
	>(() => new Map());
	const [pathState, setPathState] = useState<PlayPathState>({
		storyId: "",
		data: null,
		error: null,
		loading: true,
		loadingOlder: false,
	});
	const [loadError, setLoadError] = useState<unknown>(null);
	const [queuedMessage, setQueuedMessage] = useState<QueuedTurnMessage | null>(
		null,
	);
	const [showScrollPill, setShowScrollPill] = useState(false);

	const abortRef = useRef<AbortController | null>(null);
	const scrollTrackerRef = useRef(createAutoScrollTracker());
	const queuedRef = useRef<QueuedTurnMessage | null>(null);
	queuedRef.current = queuedMessage;
	const settingsRef = useRef<StorySettings | null>(null);
	settingsRef.current = settings;
	const pathDataRef = useRef(pathState.data);
	pathDataRef.current = pathState.data;
	const directionRef = useRef(direction);
	directionRef.current = direction;
	const isStreamingRef = useRef(isStreaming);
	isStreamingRef.current = isStreaming;

	const paginator = useMemo(
		() =>
			createPlayPathPaginator({
				getPath: (id, opts) => api.getPath(id, opts),
				formatError: (err) =>
					err instanceof Error ? err.message : String(err),
				onStateChange: setPathState,
			}),
		[],
	);

	useEffect(() => {
		paginator.mount();
		return () => {
			paginator.unmount();
			streamingStore.dispose();
		};
	}, [paginator, streamingStore]);

	const hydrateBootstrap = useCallback(
		(boot: StoryBootstrapView) => {
			setTitle(boot.story.title);
			setSettings(boot.settings);
			setDirection(boot.direction);
			setHealth(boot.backgroundHealth);
			setDock(boot.dock);
			setHasCardFrontend(
				boot.plugins.plugins.some(
					(p) =>
						p.enabled &&
						(p.id.includes("sandbox") ||
							p.id.includes("card-frontend") ||
							p.id.includes("floor-renderer")),
				),
			);
			paginator.seed(boot.story.id, boot.path);
			setFloorMetaById(new Map(boot.floors.floors.map((f) => [f.nodeId, f])));
			setEntities(extractBootstrapEntities(boot));
		},
		[paginator],
	);

	useEffect(() => {
		if (!storyId) return;
		let cancelled = false;
		onActivateStory(storyId);
		setLoadError(null);
		api
			.getStoryBootstrap(storyId, { limit: PLAY_PATH_DEFAULT_PAGE })
			.then((boot) => {
				if (!cancelled) hydrateBootstrap(boot);
			})
			.catch((err) => {
				if (!cancelled) setLoadError(err);
			});
		return () => {
			cancelled = true;
		};
	}, [storyId, onActivateStory, hydrateBootstrap]);

	// U9 贴底与上滑锁视口（G7 门禁：按 active 守卫全局监听）。
	useEffect(() => {
		if (!active || typeof window === "undefined") return;
		const tracker = scrollTrackerRef.current;
		const onScroll = () => {
			const res = tracker.onScroll({
				scrollHeight: document.documentElement.scrollHeight,
				scrollY: window.scrollY,
				viewportHeight: window.innerHeight,
			});
			setShowScrollPill(res.showJumpBottom && isStreamingRef.current);
		};
		const onWheel = (event: WheelEvent) => {
			tracker.onWheel(event.deltaY);
		};
		window.addEventListener("scroll", onScroll, { passive: true });
		window.addEventListener("wheel", onWheel, { passive: true });
		return () => {
			window.removeEventListener("scroll", onScroll);
			window.removeEventListener("wheel", onWheel);
		};
	}, [active]);

	const runTurnStream = useCallback(
		async (input: {
			readonly text: string;
			readonly sendKind?: "ic" | "ooc" | "note";
			readonly oocNote?: string;
			readonly push?: TurnPushKind;
			readonly attachments?: readonly ComposerAttachment[];
		}) => {
			if (!storyId) return;
			const controller = new AbortController();
			abortRef.current = controller;
			scrollTrackerRef.current.pinToBottom();
			try {
				await executePlayTurnStream({
					storyId,
					mode: settingsRef.current?.turnMode ?? "fast",
					text: input.text,
					sendKind: input.sendKind,
					oocNote: input.oocNote,
					push: input.push,
					attachments: input.attachments,
					headNodeId: pathDataRef.current?.headNodeId ?? null,
					headRevision: pathDataRef.current?.headRevision,
					signal: controller.signal,
					streamingStore,
					paginator,
					onFloorMeta: (meta) =>
						setFloorMetaById((prev) => new Map(prev).set(meta.nodeId, meta)),
					onCompleted: () => setShowScrollPill(false),
					onRetry: () => void runTurnStream(input),
				});
			} finally {
				abortRef.current = null;
				const nextQueued = queuedRef.current;
				if (nextQueued !== null && streamingStore.getSnapshot() === null) {
					setQueuedMessage(null);
					void runTurnStream({
						text: nextQueued.text,
						sendKind: nextQueued.sendKind,
						oocNote: nextQueued.oocNote,
					});
				}
			}
		},
		[paginator, storyId, streamingStore],
	);

	const handleStop = useCallback((): boolean => {
		const coarse = streamingStore.getCoarseSnapshot();
		if (coarse === null || coarse.error !== null) return false;
		abortRef.current?.abort();
		const targetRun = coarse.streamId ?? coarse.runId;
		if (targetRun && storyId) {
			void api.abortTurn(storyId, targetRun).catch(() => {});
		}
		streamingStore.set(null);
		setShowScrollPill(false);
		return true;
	}, [storyId, streamingStore]);

	const handleSteer = useCallback(
		async (text: string) => {
			const coarse = streamingStore.getCoarseSnapshot();
			const mode: WritingMode | undefined = settingsRef.current?.turnMode;
			if (!storyId || !coarse?.runId || (mode !== "plan" && mode !== "deep")) {
				return;
			}
			try {
				await api.steerTurn(storyId, coarse.runId, { text });
				toast("已将即时引导送入当前回合");
			} catch (err) {
				toast(err instanceof Error ? err.message : "发送引导失败");
			}
		},
		[storyId, streamingStore, toast],
	);

	const handleJumpBottom = useCallback(() => {
		scrollTrackerRef.current.pinToBottom();
		setShowScrollPill(false);
		window.scrollTo({
			top: document.documentElement.scrollHeight,
			behavior: "smooth",
		});
	}, []);

	return {
		streamingStore,
		isStreaming,
		isStreamingRef,
		title,
		settings,
		setSettings,
		settingsRef,
		direction,
		directionRef,
		health,
		dock,
		hasCardFrontend,
		entities,
		floorMetaById,
		pathState,
		pathDataRef,
		loadError,
		paginator,
		queuedMessage,
		setQueuedMessage,
		showScrollPill,
		runTurnStream,
		handleStop,
		handleSteer,
		handleJumpBottom,
	};
}
