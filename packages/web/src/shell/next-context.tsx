import type {
	ServerEventKind,
	ServerEventPayload,
	WritingMode,
} from "@dramaticer/protocol";
import {
	type ReactNode,
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { api, invalidateChannelsCache } from "../api";
import {
	BREAKPOINTS,
	type ViewportTier,
	getViewportTier,
} from "../lib/breakpoints";
import { type ComposerStore, createComposerStore } from "../lib/composer-store";
import { type ResourceStore, createResourceStore } from "../lib/resource-store";
import { reportRuntimeDiagnostic } from "../lib/runtime-diagnostics";
import {
	type ShellSnapshot,
	type ShellStore,
	attachVisualViewportKbdObserver,
	createShellStore,
} from "../lib/shell-store";
import {
	type UserAppearanceConfig,
	applyUserAppearance,
	loadUserAppearance,
	saveUserAppearance,
} from "./appearance";
import { type StoryUndoStack, createStoryUndoStack } from "./undo-stack";

export type StageLayoutMode = "book" | "theater";

export interface RegisteredPlayActions {
	readonly setTurnMode?: (mode: WritingMode) => void;
	readonly undo?: () => void;
	readonly stopGeneration?: () => boolean;
	readonly swipeFocused?: (delta: -1 | 1) => void;
	readonly jumpScene?: (delta: -1 | 1) => void;
	readonly editFocusedInline?: () => void;
	readonly fillDirection?: (index: 0 | 1 | 2) => void;
	readonly isPushDirectionsVisible?: () => boolean;
	readonly openAssistant?: (prompt?: string) => void;
}

export interface NextShellContextValue {
	readonly shellStore: ShellStore;
	readonly resourceStore: ResourceStore;
	readonly composerStore: ComposerStore;
	readonly undoStack: StoryUndoStack;
	readonly activeStoryId: string | null;
	readonly setActiveStoryId: (storyId: string | null) => void;
	readonly viewportTier: ViewportTier;
	readonly isMobile: boolean;
	readonly isDesktop: boolean;
	readonly sseDegraded: boolean;
	readonly stageMode: StageLayoutMode;
	readonly setStageMode: (mode: StageLayoutMode) => void;
	readonly zenMode: boolean;
	readonly setZenMode: (zen: boolean) => void;
	readonly entityUnderlines: boolean;
	readonly setEntityUnderlines: (enabled: boolean) => void;
	readonly paletteOpen: boolean;
	readonly setPaletteOpen: (open: boolean) => void;
	readonly appearance: UserAppearanceConfig;
	readonly updateAppearance: (patch: Partial<UserAppearanceConfig>) => void;
	readonly playActionsRef: { current: RegisteredPlayActions };
}

const NextShellContext = createContext<NextShellContextValue | null>(null);

const SUBSCRIBED_SSE_EVENTS: readonly Exclude<ServerEventKind, "connected">[] =
	[
		"turn.state",
		"jobs.updated",
		"story.updated",
		"ledger.settled",
		"channels.updated",
		"assistant.updated",
		"worldsmith.updated",
		"canon.updated",
	];

function readViewportWidth(): number {
	return typeof window !== "undefined" ? window.innerWidth : BREAKPOINTS.wide;
}

export function useNextShell(): NextShellContextValue {
	const value = useContext(NextShellContext);
	if (value === null) {
		throw new Error("useNextShell 必须在 NextShellProvider 内调用");
	}
	return value;
}

export function useShellSnapshot(): ShellSnapshot {
	const { shellStore } = useNextShell();
	return useSyncExternalStore(
		shellStore.subscribe,
		shellStore.getSnapshot,
		shellStore.getSnapshot,
	);
}

export interface NextShellProviderProps {
	readonly children: ReactNode;
	readonly active?: boolean;
	readonly initialStoryId?: string | null;
	readonly search?: string;
}

export function NextShellProvider({
	children,
	active = true,
	initialStoryId = null,
	search,
}: NextShellProviderProps) {
	const shellStore = useMemo(
		() => createShellStore({ initialUiMode: "next" }),
		[],
	);
	const resourceStore = useMemo(() => createResourceStore(), []);
	const composerStore = useMemo(
		() => createComposerStore({ initialStoryId: initialStoryId ?? "" }),
		[initialStoryId],
	);
	const undoStack = useMemo(() => createStoryUndoStack(), []);

	const [activeStoryId, setActiveStoryIdState] = useState<string | null>(
		initialStoryId,
	);
	const [viewportWidth, setViewportWidth] = useState<number>(readViewportWidth);
	const [sseDegraded, setSseDegraded] = useState(false);
	const [stageMode, setStageMode] = useState<StageLayoutMode>("book");
	const [zenMode, setZenMode] = useState(false);
	// U8：实体下划线默认关闭，正文零预包裹 DOM。
	const [entityUnderlines, setEntityUnderlines] = useState(false);
	const [paletteOpen, setPaletteOpen] = useState(false);
	const [appearance, setAppearance] = useState<UserAppearanceConfig>(() =>
		loadUserAppearance(),
	);
	const playActionsRef = useRef<RegisteredPlayActions>({});

	const setActiveStoryId = useCallback(
		(storyId: string | null) => {
			setActiveStoryIdState(storyId);
			composerStore.setStory(storyId ?? "");
		},
		[composerStore],
	);

	const updateAppearance = useCallback(
		(patch: Partial<UserAppearanceConfig>) => {
			const next = saveUserAppearance(patch, search);
			setAppearance(next);
		},
		[search],
	);

	useEffect(() => {
		applyUserAppearance(appearance, search);
	}, [appearance, search]);

	// D6：窗口尺寸响应断点（G7 门禁要求按 active 守卫全局监听器）。
	useEffect(() => {
		if (!active || typeof window === "undefined") return;
		const onResize = () => setViewportWidth(window.innerWidth);
		window.addEventListener("resize", onResize);
		const detachKbd = attachVisualViewportKbdObserver(shellStore);
		return () => {
			window.removeEventListener("resize", onResize);
			detachKbd();
		};
	}, [active, shellStore]);

	// 卸载时冲刷写作台防抖草稿。
	useEffect(() => () => composerStore.dispose(), [composerStore]);

	// X7/R1：订阅 `/api/events`，处理 `connected{bootId, versions}` 与各失效信号。
	useEffect(() => {
		if (
			!active ||
			typeof window === "undefined" ||
			typeof EventSource === "undefined"
		) {
			return;
		}
		let disposed = false;
		let retryMs = 1500;
		let source: EventSource | null = null;
		let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

		const connect = () => {
			if (disposed) return;
			try {
				source = new EventSource(api.eventsUrl(activeStoryId));
			} catch {
				setSseDegraded(true);
				return;
			}
			source.addEventListener("connected", (raw) => {
				retryMs = 1500;
				setSseDegraded(false);
				try {
					const data = JSON.parse(
						(raw as MessageEvent<string>).data,
					) as ServerEventPayload;
					if (data.kind === "connected" && typeof data.bootId === "string") {
						resourceStore.applyServerEvent(data);
					}
				} catch (error) {
					reportRuntimeDiagnostic({
						source: "web",
						operation: "sse.connected-event",
						fallback: "忽略无载荷或畸形的旧版连接帧",
						error,
					});
				}
			});
			for (const kind of SUBSCRIBED_SSE_EVENTS) {
				source.addEventListener(kind, (raw) => {
					try {
						const payload = JSON.parse(
							(raw as MessageEvent<string>).data,
						) as ServerEventPayload;
						if (payload.kind === "channels.updated") {
							invalidateChannelsCache();
						}
						resourceStore.applyServerEvent(payload);
					} catch (error) {
						reportRuntimeDiagnostic({
							source: "web",
							operation: "sse.server-event",
							fallback: "忽略畸形事件帧",
							error,
						});
					}
				});
			}
			source.onerror = () => {
				if (disposed) return;
				setSseDegraded(true);
				source?.close();
				source = null;
				const delay = retryMs;
				retryMs = Math.min(30_000, retryMs * 2);
				reconnectTimer = setTimeout(connect, delay);
			};
		};

		connect();
		return () => {
			disposed = true;
			source?.close();
			if (reconnectTimer !== null) clearTimeout(reconnectTimer);
		};
	}, [active, activeStoryId, resourceStore]);

	const viewportTier = getViewportTier(viewportWidth);
	const isMobile = viewportWidth < BREAKPOINTS.mobile;
	const isDesktop = viewportWidth >= BREAKPOINTS.tablet;

	const value = useMemo<NextShellContextValue>(
		() => ({
			shellStore,
			resourceStore,
			composerStore,
			undoStack,
			activeStoryId,
			setActiveStoryId,
			viewportTier,
			isMobile,
			isDesktop,
			sseDegraded,
			stageMode,
			setStageMode,
			zenMode,
			setZenMode,
			entityUnderlines,
			setEntityUnderlines,
			paletteOpen,
			setPaletteOpen,
			appearance,
			updateAppearance,
			playActionsRef,
		}),
		[
			shellStore,
			resourceStore,
			composerStore,
			undoStack,
			activeStoryId,
			setActiveStoryId,
			viewportTier,
			isMobile,
			isDesktop,
			sseDegraded,
			stageMode,
			zenMode,
			entityUnderlines,
			paletteOpen,
			appearance,
			updateAppearance,
		],
	);

	return (
		<NextShellContext.Provider value={value}>
			{children}
		</NextShellContext.Provider>
	);
}
