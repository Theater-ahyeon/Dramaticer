import type {
	BackgroundHealthView,
	DirectionView,
	FloorMetaView,
	StoryBootstrapView,
	StoryCompatDiagnosticView,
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
import { VIRTUAL_FLOOR_THRESHOLD } from "../lib/virtual-window";
import type { ComposerAttachment, QueuedTurnMessage } from "./NextPlayComposer";
import { extractBootstrapEntities } from "./play-actions";
import {
	type TurnPushKind,
	executePlayTurnStream,
	resumeActiveTurnStream,
} from "./play-controller";

export interface UsePlaySessionOptions {
	readonly storyId: string;
	readonly active: boolean;
	readonly onActivateStory: (storyId: string) => void;
}

const CARD_FRONTEND_SWITCH_IDS = [
	"compat.st-card-sandbox",
	"compat.st-helper-host",
	"compat.st-mvu",
] as const;

/** 动态判定当前故事是否启用原卡前端沙箱能力（兼顾引导插件列表与实时热切换开关）。 */
export function resolveHasCardFrontend(
	plugins: readonly { readonly id: string; readonly enabled: boolean }[],
	settings: StorySettings | null,
): boolean {
	const switches = settings?.pluginOverrides?.switches;
	if (switches) {
		for (const id of CARD_FRONTEND_SWITCH_IDS) {
			if (switches[id] === true) return true;
		}
	}
	return plugins.some((p) => {
		const isFrontendPlugin =
			p.id.includes("sandbox") ||
			p.id.includes("card-frontend") ||
			p.id.includes("floor-renderer") ||
			p.id === "compat.st-helper-host" ||
			p.id === "compat.st-mvu";
		if (!isFrontendPlugin) return false;
		const override = switches?.[p.id];
		return typeof override === "boolean" ? override : p.enabled;
	});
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
	const [cardId, setCardId] = useState<string | null>(null);
	const [settings, setSettings] = useState<StorySettings | null>(null);
	const [direction, setDirection] = useState<DirectionView | null>(null);
	const [health, setHealth] = useState<BackgroundHealthView | null>(null);
	const [dock, setDock] = useState<StoryDockView | null>(null);
	const activeStory = useRef(storyId);
	activeStory.current = storyId;
	const [scope, setScope] = useState<{
		storyId: string;
		scopeRevision: number;
		plugins: NonNullable<StoryCompatDiagnosticView["resolvedPlugins"]>;
		sandboxEnabled?: boolean;
	} | null>(null);
	const currentScope = scope?.storyId === storyId ? scope : null;
	const plugins = currentScope?.plugins ?? [];
	const stagePanelEnabled = plugins.some(
		(p) => p.enabled && p.id === "native.stage-panel",
	);
	const hasCardFrontend =
		currentScope !== null &&
		(currentScope.sandboxEnabled ??
			plugins.find((plugin) => plugin.id === "compat.st-card-sandbox")
				?.enabled ??
			resolveHasCardFrontend(plugins, settings));
	const applyProfile = useCallback((view: StoryCompatDiagnosticView) => {
		if (activeStory.current !== view.storyId) return;
		setScope((prev) => {
			const current = prev?.storyId === view.storyId ? prev : null;
			if (current && view.scopeRevision < current.scopeRevision) return prev;
			return {
				storyId: view.storyId,
				scopeRevision: view.scopeRevision,
				plugins: view.resolvedPlugins ?? current?.plugins ?? [],
				sandboxEnabled: view.sandboxEnabled,
			};
		});
	}, []);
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
	const [queuedMessage, setQueueState] = useState<QueuedTurnMessage | null>(
		null,
	);
	const [showScrollPill, setShowScrollPill] = useState(false);

	const abortRef = useRef<AbortController | null>(null);
	const scrollTrackerRef = useRef(createAutoScrollTracker());
	const stageRef = useRef<HTMLElement>(null);
	const queuedRef = useRef<QueuedTurnMessage | null>(null);
	const setQueuedMessage = useCallback((message: QueuedTurnMessage | null) => {
		queuedRef.current = message;
		setQueueState(message);
	}, []);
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

	const getPath = useCallback(() => pathDataRef.current, []);
	const getSettings = useCallback(() => settingsRef.current, []);
	const getIsStreaming = useCallback(() => isStreamingRef.current, []);

	/** 记录当前可续接的活跃回合：切回前台时据此决定是否续传。 */
	const resumableRef = useRef<{
		readonly runId: string | null;
		readonly mode: WritingMode;
	} | null>(null);

	const onFloorMeta = useCallback((meta: FloorMetaView) => {
		setFloorMetaById((prev) => new Map(prev).set(meta.nodeId, meta));
	}, []);

	const beginStreamAbort = useCallback((): AbortSignal => {
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		return controller.signal;
	}, []);

	const endStreamAbort = useCallback(() => {
		abortRef.current = null;
	}, []);

	const hydrateBootstrap = useCallback(
		(boot: StoryBootstrapView) => {
			setTitle(boot.story.title);
			setCardId(boot.story.cardId ?? null);
			setSettings(boot.settings);
			setDirection(boot.direction);
			setHealth(boot.backgroundHealth);
			setDock(boot.dock);
			setScope((prev) =>
				prev?.storyId === boot.story.id &&
				prev.scopeRevision >= (boot.plugins.scopeRevision ?? 0)
					? prev
					: {
							storyId: boot.story.id,
							scopeRevision: boot.plugins.scopeRevision ?? 0,
							plugins: boot.plugins.plugins,
						},
			);
			paginator.seed(boot.story.id, boot.path);
			setFloorMetaById(new Map(boot.floors.floors.map((f) => [f.nodeId, f])));
			setEntities(extractBootstrapEntities(boot));
		},
		[paginator],
	);

	useEffect(() => {
		abortRef.current?.abort();
		abortRef.current = null;
		streamingStore.set(null);
		setQueuedMessage(null);
		scrollTrackerRef.current.reset();
		setShowScrollPill(false);
		if (!storyId) return;
		let cancelled = false;
		onActivateStory(storyId);
		setLoadError(null);
		api
			.getStoryBootstrap(storyId, { limit: PLAY_PATH_DEFAULT_PAGE })
			.then((boot) => {
				if (cancelled) return;
				hydrateBootstrap(boot);
				if (boot.activeTurn.active && boot.activeTurn.status === "running") {
					const controller = new AbortController();
					abortRef.current = controller;
					const mode = boot.activeTurn.mode ?? boot.settings.turnMode ?? "fast";
					resumableRef.current = { runId: boot.activeTurn.runId, mode };
					void resumeActiveTurnStream({
						storyId: boot.story.id,
						mode,
						runId: boot.activeTurn.runId,
						signal: controller.signal,
						streamingStore,
						paginator,
						onFloorMeta,
						onCompleted: () => {
							resumableRef.current = null;
							setShowScrollPill(false);
						},
					}).finally(() => {
						if (abortRef.current === controller) {
							abortRef.current = null;
						}
					});
				} else {
					resumableRef.current = null;
				}
			})
			.catch((err) => {
				if (!cancelled) setLoadError(err);
			});
		return () => {
			cancelled = true;
			abortRef.current?.abort();
			abortRef.current = null;
			streamingStore.set(null);
		};
	}, [
		storyId,
		onActivateStory,
		setQueuedMessage,
		hydrateBootstrap,
		onFloorMeta,
		paginator,
		streamingStore,
	]);

	useEffect(() => {
		if (!active || !storyId || typeof window === "undefined") return;
		const onFloorsMutated = (event: Event) => {
			const detail = (event as CustomEvent<{ readonly storyId?: string }>)
				.detail;
			if (!detail?.storyId || detail.storyId === storyId) {
				void paginator.reload();
			}
		};
		window.addEventListener("dramaticer:floors-mutated", onFloorsMutated);
		return () => {
			window.removeEventListener("dramaticer:floors-mutated", onFloorsMutated);
		};
	}, [active, paginator, storyId]);

	// 切回前台时续接仍在进行中的生成流：只回放已收到序号之后的事件，正文与阶段接续累加。
	useEffect(() => {
		if (!active || !storyId || typeof document === "undefined") return;
		let resuming = false;
		const onVisibilityChange = () => {
			if (document.visibilityState !== "visible") return;
			if (resuming) return;
			const resumable = resumableRef.current;
			if (resumable === null) return;
			const snapshot = streamingStore.getSnapshot();
			if (snapshot !== null && snapshot.error !== null) return;
			resuming = true;
			const controller = new AbortController();
			abortRef.current?.abort();
			abortRef.current = controller;
			void resumeActiveTurnStream({
				storyId,
				mode: snapshot?.mode ?? resumable.mode,
				runId: snapshot?.runId ?? resumable.runId,
				fromSeq: snapshot?.lastEventSeq ?? 0,
				...(snapshot !== null ? { initialText: snapshot.text } : {}),
				...(snapshot?.thinking !== undefined
					? { initialThinking: snapshot.thinking }
					: {}),
				...(snapshot !== null ? { initialStages: snapshot.stages } : {}),
				signal: controller.signal,
				streamingStore,
				paginator,
				onFloorMeta,
				onCompleted: () => {
					resumableRef.current = null;
					setShowScrollPill(false);
				},
			}).finally(() => {
				resuming = false;
				if (abortRef.current === controller) {
					abortRef.current = null;
				}
			});
		};
		document.addEventListener("visibilitychange", onVisibilityChange);
		return () => {
			document.removeEventListener("visibilitychange", onVisibilityChange);
		};
	}, [active, storyId, streamingStore, paginator, onFloorMeta]);

	// 长开场、流式正文和沙箱都可能在提交后改变高度。首楼从头读，虚拟窗口自行维护锚点。
	const floorCount = pathState.data?.nodes.length ?? 0;
	const followTail =
		active &&
		pathState.storyId === storyId &&
		(isStreaming || floorCount > 1) &&
		floorCount <= VIRTUAL_FLOOR_THRESHOLD;
	useEffect(() => {
		const stage = stageRef.current;
		if (!followTail || !stage || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => {
			if (scrollTrackerRef.current.pinned && stage.clientHeight > 0) {
				window.scrollTo({ top: document.documentElement.scrollHeight });
			}
		});
		observer.observe(stage);
		return () => observer.disconnect();
	}, [followTail]);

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
		const onTouchStart = (event: TouchEvent) => {
			const touch = event.changedTouches[0];
			if (touch) tracker.onTouchStart(touch.clientY);
		};
		const onTouchMove = (event: TouchEvent) => {
			const touch = event.changedTouches[0];
			if (!touch) return;
			const { unpinnedNow } = tracker.onTouchMove(touch.clientY);
			if (unpinnedNow) {
				setShowScrollPill(isStreamingRef.current);
			}
		};
		const onTouchEnd = () => tracker.onTouchEnd();
		window.addEventListener("scroll", onScroll, { passive: true });
		window.addEventListener("wheel", onWheel, { passive: true });
		window.addEventListener("touchstart", onTouchStart, { passive: true });
		window.addEventListener("touchmove", onTouchMove, { passive: true });
		window.addEventListener("touchend", onTouchEnd, { passive: true });
		window.addEventListener("touchcancel", onTouchEnd, { passive: true });
		return () => {
			window.removeEventListener("scroll", onScroll);
			window.removeEventListener("wheel", onWheel);
			window.removeEventListener("touchstart", onTouchStart);
			window.removeEventListener("touchmove", onTouchMove);
			window.removeEventListener("touchend", onTouchEnd);
			window.removeEventListener("touchcancel", onTouchEnd);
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
			resumableRef.current = {
				runId: null,
				mode: settingsRef.current?.turnMode ?? "fast",
			};
			scrollTrackerRef.current.pinToBottom();
			let completed = false;
			try {
				completed = await executePlayTurnStream({
					storyId,
					mode: settingsRef.current?.turnMode ?? "fast",
					text: input.text,
					sendKind: input.sendKind,
					oocNote: input.oocNote,
					push: input.push,
					attachments: input.attachments,
					headNodeId: paginator.state.data?.headNodeId ?? null,
					headRevision: paginator.state.data?.headRevision,
					signal: controller.signal,
					streamingStore,
					paginator,
					onFloorMeta,
					onCompleted: () => setShowScrollPill(false),
					onRetry: () => void runTurnStream(input),
					// 旧流被续传接管时不清空已收到的增量。
					preserveOnAbort: () => abortRef.current !== controller,
				});
			} finally {
				if (abortRef.current === controller) {
					abortRef.current = null;
					resumableRef.current = null;
				}
				const nextQueued = queuedRef.current;
				if (
					completed &&
					activeStory.current === storyId &&
					nextQueued &&
					streamingStore.getSnapshot() === null
				) {
					setQueuedMessage(null);
					void runTurnStream({
						text: nextQueued.text,
						attachments: nextQueued.attachments,
						sendKind: nextQueued.sendKind,
						oocNote: nextQueued.oocNote,
					});
				}
			}
		},
		[onFloorMeta, paginator, storyId, streamingStore, setQueuedMessage],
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
		stageRef,
		streamingStore,
		isStreaming,
		isStreamingRef,
		title,
		cardId,
		settings,
		setSettings,
		settingsRef,
		direction,
		directionRef,
		health,
		dock,
		hasCardFrontend,
		applyProfile,
		stagePanelEnabled,
		plugins,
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
		onFloorMeta,
		getPath,
		getSettings,
		getIsStreaming,
		beginStreamAbort,
		endStreamAbort,
	};
}
