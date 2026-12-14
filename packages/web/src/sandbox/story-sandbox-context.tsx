import type { SandboxOverlayDescriptor } from "@dramaticer/protocol";
import {
	type ReactNode,
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useInRouterContext, useLocation } from "react-router-dom";
import { api } from "../api";
import { useToast } from "../lib/toast";
import {
	type StorySandboxOpenMode,
	type StorySandboxViewMode,
	extractActiveStoryIdFromPathname,
	normalizeNonFullscreenMode,
	readStoredSandboxPanelMode,
	resolveInitialPreferMode,
	supportsSplitSandboxViewport,
	useSplitSandboxViewport,
	writeStoredSandboxPanelMode,
} from "./sandbox-panel-mode";
import type {
	SandboxSlashExecutionResult,
	SandboxSlashExecutor,
} from "./sandbox-slash-bridge";
import { StorySandboxEventBus } from "./story-event-bus";
import type {
	SandboxChatSlot,
	SandboxFloatingWidget,
	SandboxScriptButton,
	SandboxStorageSnapshot,
} from "./story-sandbox-sync";
import {
	THIN_SURFACE_LIVE_LIMIT,
	ThinSurfaceLruPool,
} from "./surface-lru-pool";

export {
	type StorySandboxOpenMode,
	type StorySandboxViewMode,
	extractActiveStoryIdFromPathname,
	readStoredSandboxPanelMode,
	supportsSplitSandboxViewport,
	useSplitSandboxViewport,
	writeStoredSandboxPanelMode,
};

export interface StorySandboxHostContextValue {
	readonly storyId: string | null;
	readonly enabled: boolean;
	readonly openMode: StorySandboxOpenMode;
	readonly preferMode: StorySandboxViewMode;
	readonly hasVisibleUi: boolean;
	readonly diagnosticCount: number;
	readonly overlays: readonly SandboxOverlayDescriptor[];
	readonly activeOverlayId: string | null;
	readonly scriptButtons: readonly SandboxScriptButton[];
	readonly chatSlots: readonly SandboxChatSlot[];
	readonly floatingWidgets: readonly SandboxFloatingWidget[];
	readonly inlineSlotElement: HTMLElement | null;
	readonly storageSnapshot: SandboxStorageSnapshot | null;
	readonly eventBus: StorySandboxEventBus;
	readonly surfacePool: ThinSurfaceLruPool;
	readonly reloadTick: number;
	readonly openHost: (overlayId?: string, mode?: StorySandboxViewMode) => void;
	readonly closeHost: () => void;
	readonly setViewMode: (mode: StorySandboxViewMode) => void;
	readonly toggleMode: () => void;
	readonly toggleFullscreen: () => void;
	readonly disableSandbox: () => Promise<void>;
	readonly setOverlays: (overlays: readonly SandboxOverlayDescriptor[]) => void;
	readonly setScriptButtons: (buttons: readonly SandboxScriptButton[]) => void;
	readonly setChatSlots: (slots: readonly SandboxChatSlot[]) => void;
	readonly setFloatingWidgets: (
		widgets: readonly SandboxFloatingWidget[],
	) => void;
	readonly registerInlineSlotElement: (
		nodeId: string,
		el: HTMLElement | null,
	) => void;
	readonly focusFloatingWidget: (widgetId: string) => void;
	readonly triggerScriptButton: (scriptId: string, name: string) => void;
	readonly triggerSlash: (
		command: string,
	) => Promise<SandboxSlashExecutionResult>;
	readonly registerSlashExecutor: (
		executor: SandboxSlashExecutor | null,
	) => void;
	readonly setStorageSnapshot: (
		snapshot: SandboxStorageSnapshot | null,
	) => void;
	readonly setHostEnabled: (enabled: boolean) => void;
	readonly setHasVisibleUi: (mounted: boolean) => void;
	readonly setDiagnosticCount: (count: number) => void;
	readonly reloadHost: () => void;
	readonly onFloorMutated: () => void;
}

const DEFAULT_BUS = new StorySandboxEventBus();
const DEFAULT_SURFACE_POOL = new ThinSurfaceLruPool({
	capacity: THIN_SURFACE_LIVE_LIMIT,
});

export const StorySandboxHostContext =
	createContext<StorySandboxHostContextValue>({
		storyId: null,
		enabled: false,
		openMode: "closed",
		preferMode: "drawer",
		hasVisibleUi: false,
		diagnosticCount: 0,
		overlays: [],
		activeOverlayId: null,
		scriptButtons: [],
		chatSlots: [],
		floatingWidgets: [],
		inlineSlotElement: null,
		storageSnapshot: null,
		eventBus: DEFAULT_BUS,
		surfacePool: DEFAULT_SURFACE_POOL,
		reloadTick: 0,
		openHost: () => {},
		closeHost: () => {},
		setViewMode: () => {},
		toggleMode: () => {},
		toggleFullscreen: () => {},
		disableSandbox: async () => {},
		setOverlays: () => {},
		setScriptButtons: () => {},
		setChatSlots: () => {},
		setFloatingWidgets: () => {},
		registerInlineSlotElement: () => {},
		focusFloatingWidget: () => {},
		triggerScriptButton: () => {},
		triggerSlash: async () => ({
			ok: false,
			handledBySandbox: false,
			error: "当前故事未启用原卡沙箱",
		}),
		registerSlashExecutor: () => {},
		setStorageSnapshot: () => {},
		setHostEnabled: () => {},
		setHasVisibleUi: () => {},
		setDiagnosticCount: () => {},
		reloadHost: () => {},
		onFloorMutated: () => {},
	});

function CoreStorySandboxContextProvider({
	storyId,
	isPlayRoute = true,
	children,
}: {
	readonly storyId: string | null;
	readonly isPlayRoute?: boolean;
	readonly children: ReactNode;
}) {
	const toast = useToast();
	const splitWide = useSplitSandboxViewport();
	const pausedSplitRef = useRef(false);
	const prevPlayRouteRef = useRef(isPlayRoute);
	const [enabled, setHostEnabled] = useState(false);
	const [reloadTick, setReloadTick] = useState(0);
	const [openMode, setOpenMode] = useState<StorySandboxOpenMode>("closed");
	const [preferMode, setPreferMode] = useState<StorySandboxViewMode>(() =>
		resolveInitialPreferMode(storyId),
	);
	const [lastNonFullscreenMode, setLastNonFullscreenMode] = useState<
		"split" | "drawer" | "modal"
	>(() => normalizeNonFullscreenMode(resolveInitialPreferMode(storyId)));
	const [hasVisibleUi, setHasVisibleUi] = useState(false);
	const [diagnosticCount, setDiagnosticCount] = useState(0);
	const [overlays, setOverlays] = useState<readonly SandboxOverlayDescriptor[]>(
		[],
	);
	const [activeOverlayId, setActiveOverlayId] = useState<string | null>(null);
	const [scriptButtons, setScriptButtons] = useState<
		readonly SandboxScriptButton[]
	>([]);
	const [chatSlots, setChatSlots] = useState<readonly SandboxChatSlot[]>([]);
	const [floatingWidgets, setFloatingWidgets] = useState<
		readonly SandboxFloatingWidget[]
	>([]);
	const [inlineSlotElement, setInlineSlotElement] =
		useState<HTMLElement | null>(null);
	const inlineSlotNodeIdRef = useRef<string | null>(null);
	const slashExecutorRef = useRef<SandboxSlashExecutor | null>(null);
	const [storageSnapshot, setStorageSnapshot] =
		useState<SandboxStorageSnapshot | null>(null);
	const eventBus = useMemo(() => new StorySandboxEventBus(), []);
	const surfacePool = useMemo(
		() => new ThinSurfaceLruPool({ capacity: THIN_SURFACE_LIVE_LIMIT }),
		[],
	);

	const registerInlineSlotElement = useCallback(
		(nodeId: string, el: HTMLElement | null) => {
			if (el !== null) {
				inlineSlotNodeIdRef.current = nodeId;
				setInlineSlotElement(el);
			} else if (inlineSlotNodeIdRef.current === nodeId) {
				inlineSlotNodeIdRef.current = null;
				setInlineSlotElement(null);
			}
		},
		[],
	);

	const triggerScriptButton = useCallback(
		(scriptId: string, name: string) => {
			eventBus.emit("script-button:click", { scriptId, name });
		},
		[eventBus],
	);

	const registerSlashExecutor = useCallback(
		(executor: SandboxSlashExecutor | null) => {
			slashExecutorRef.current = executor;
		},
		[],
	);

	const triggerSlash = useCallback(
		async (command: string): Promise<SandboxSlashExecutionResult> => {
			if (!enabled || slashExecutorRef.current === null) {
				return {
					ok: false,
					handledBySandbox: false,
					error: "当前故事未启用或未就绪原卡沙箱",
				};
			}
			return slashExecutorRef.current(command);
		},
		[enabled],
	);

	const reloadHost = useCallback(() => {
		setReloadTick((value) => value + 1);
	}, []);

	const onFloorMutated = useCallback(() => {
		if (storyId !== null) {
			window.dispatchEvent(
				new CustomEvent("dramaticer:floors-mutated", { detail: { storyId } }),
			);
		}
	}, [storyId]);

	// 换故事或离开故事路由时彻底复位宿主面板、可见界面、报错计数与事件总线。
	useEffect(() => {
		const stored = resolveInitialPreferMode(storyId);
		setPreferMode(stored);
		setLastNonFullscreenMode(normalizeNonFullscreenMode(stored));
		setHostEnabled(false);
		setOpenMode("closed");
		setHasVisibleUi(false);
		setDiagnosticCount(0);
		setOverlays([]);
		setActiveOverlayId(null);
		setScriptButtons([]);
		setChatSlots([]);
		setFloatingWidgets([]);
		inlineSlotNodeIdRef.current = null;
		slashExecutorRef.current = null;
		setInlineSlotElement(null);
		setStorageSnapshot(null);
		pausedSplitRef.current = false;
		eventBus.clear();
		surfacePool.clear();
	}, [storyId, eventBus, surfacePool]);

	// 离开故事正文页（切去记忆/走向/设定/设置）时自动暂存并收起分屏，避免右侧固定面板遮挡子页；回到正文页时无缝恢复。
	useEffect(() => {
		const prev = prevPlayRouteRef.current;
		prevPlayRouteRef.current = isPlayRoute;
		if (prev && !isPlayRoute && openMode === "split") {
			pausedSplitRef.current = true;
			setOpenMode("closed");
		} else if (!prev && isPlayRoute && pausedSplitRef.current && enabled) {
			pausedSplitRef.current = false;
			setOpenMode(supportsSplitSandboxViewport() ? "split" : "drawer");
		}
	}, [isPlayRoute, openMode, enabled]);

	// 视口缩窄到 1080px 以下时自动把分屏平滑切为抽屉，防止正文被挤扁。
	useEffect(() => {
		if (!splitWide && openMode === "split") {
			setOpenMode("drawer");
		}
	}, [splitWide, openMode]);

	// 分屏开启时同步根属性，让故事画布无遮挡退让右侧原卡面板，关闭或卸载时立即复位。
	useEffect(() => {
		if (typeof document === "undefined") return;
		const root = document.documentElement;
		if (openMode === "split") {
			root.dataset.sandboxSplit = "1";
		} else {
			delete root.dataset.sandboxSplit;
		}
		return () => {
			delete root.dataset.sandboxSplit;
		};
	}, [openMode]);

	useEffect(() => {
		if (storyId === null) return;
		const handler = (event: Event) => {
			const custom = event as CustomEvent<{ readonly storyId?: string }>;
			if (!custom.detail?.storyId || custom.detail.storyId === storyId) {
				reloadHost();
			}
		};
		window.addEventListener("dramaticer:sandbox-refresh", handler);
		return () =>
			window.removeEventListener("dramaticer:sandbox-refresh", handler);
	}, [storyId, reloadHost]);

	// 仅在浮层模式（抽屉/弹窗/全屏）下由 Esc 关闭；分屏常驻侧栏不抢占正文区 Esc（例如停下生成或关闭菜单）。
	useEffect(() => {
		if (openMode === "closed" || openMode === "split") return;
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape" && !event.defaultPrevented) {
				event.preventDefault();
				setOpenMode("closed");
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [openMode]);

	const setViewMode = useCallback(
		(next: StorySandboxViewMode) => {
			const effective: StorySandboxViewMode =
				next === "split" && !supportsSplitSandboxViewport() ? "drawer" : next;
			setPreferMode(effective);
			if (
				effective === "split" ||
				effective === "drawer" ||
				effective === "modal"
			) {
				setLastNonFullscreenMode(effective);
			}
			writeStoredSandboxPanelMode(storyId, effective);
			setOpenMode(effective);
		},
		[storyId],
	);

	const openHost = useCallback(
		(overlayId?: string, mode?: StorySandboxViewMode) => {
			const candidate = mode ?? preferMode;
			const nextMode: StorySandboxViewMode =
				candidate === "split" && !supportsSplitSandboxViewport()
					? "drawer"
					: candidate;
			setPreferMode(nextMode);
			if (
				nextMode === "split" ||
				nextMode === "drawer" ||
				nextMode === "modal"
			) {
				setLastNonFullscreenMode(nextMode);
			}
			if (mode === undefined) {
				writeStoredSandboxPanelMode(storyId, nextMode);
			}
			setOpenMode(nextMode);
			if (overlayId !== undefined) {
				setActiveOverlayId(overlayId);
				eventBus.emit("state:changed", { activeOverlayId: overlayId });
			}
		},
		[preferMode, storyId, eventBus],
	);

	const closeHost = useCallback(() => {
		setOpenMode("closed");
	}, []);

	const focusFloatingWidget = useCallback(
		(widgetId: string) => {
			openHost(undefined, undefined);
			window.dispatchEvent(
				new CustomEvent("dramaticer:sandbox-focus-widget", {
					detail: { storyId, widgetId },
				}),
			);
		},
		[openHost, storyId],
	);

	const toggleMode = useCallback(() => {
		const sideMode: StorySandboxViewMode = supportsSplitSandboxViewport()
			? "split"
			: "drawer";
		const next: StorySandboxViewMode =
			openMode === "modal" ? sideMode : "modal";
		setViewMode(next);
	}, [openMode, setViewMode]);

	const toggleFullscreen = useCallback(() => {
		const next: StorySandboxViewMode =
			openMode === "fullscreen" ? lastNonFullscreenMode : "fullscreen";
		setViewMode(next);
	}, [openMode, lastNonFullscreenMode, setViewMode]);

	const disableSandbox = useCallback(async () => {
		if (storyId === null) return;
		try {
			await api.updateStoryPlugins(storyId, {
				switches: { "compat.st-card-sandbox": false },
			});
			setOpenMode("closed");
			setHasVisibleUi(false);
			setDiagnosticCount(0);
			setOverlays([]);
			setScriptButtons([]);
			setChatSlots([]);
			setFloatingWidgets([]);
			inlineSlotNodeIdRef.current = null;
			setInlineSlotElement(null);
			setStorageSnapshot(null);
			setHostEnabled(false);
			reloadHost();
			notifyStorySandboxRefresh(storyId);
			toast("已停用原卡前端，已保留存储记录");
		} catch (error) {
			toast(error instanceof Error ? error.message : String(error));
		}
	}, [storyId, reloadHost, toast]);

	const value = useMemo<StorySandboxHostContextValue>(
		() => ({
			storyId,
			enabled,
			openMode,
			preferMode,
			hasVisibleUi,
			diagnosticCount,
			overlays,
			activeOverlayId,
			scriptButtons,
			chatSlots,
			floatingWidgets,
			inlineSlotElement,
			storageSnapshot,
			eventBus,
			surfacePool,
			reloadTick,
			openHost,
			closeHost,
			setViewMode,
			toggleMode,
			toggleFullscreen,
			disableSandbox,
			setOverlays,
			setScriptButtons,
			setChatSlots,
			setFloatingWidgets,
			registerInlineSlotElement,
			focusFloatingWidget,
			triggerScriptButton,
			triggerSlash,
			registerSlashExecutor,
			setStorageSnapshot,
			setHostEnabled,
			setHasVisibleUi,
			setDiagnosticCount,
			reloadHost,
			onFloorMutated,
		}),
		[
			storyId,
			enabled,
			openMode,
			preferMode,
			hasVisibleUi,
			diagnosticCount,
			overlays,
			activeOverlayId,
			scriptButtons,
			chatSlots,
			floatingWidgets,
			inlineSlotElement,
			storageSnapshot,
			eventBus,
			surfacePool,
			reloadTick,
			openHost,
			closeHost,
			setViewMode,
			toggleMode,
			toggleFullscreen,
			disableSandbox,
			registerInlineSlotElement,
			focusFloatingWidget,
			triggerScriptButton,
			triggerSlash,
			registerSlashExecutor,
			reloadHost,
			onFloorMutated,
		],
	);

	return (
		<StorySandboxHostContext.Provider value={value}>
			{children}
		</StorySandboxHostContext.Provider>
	);
}

function RoutedStorySandboxContextProvider({
	storyId,
	children,
}: {
	readonly storyId: string | null;
	readonly children: ReactNode;
}) {
	const location = useLocation();
	const routeStoryId = extractActiveStoryIdFromPathname(location.pathname);
	// 仅在处于故事路由内时激活沙箱宿主；导航回书架、全局设置等页面时立刻置空卸载。
	const activeStoryId =
		routeStoryId !== null && (storyId === null || routeStoryId === storyId)
			? routeStoryId
			: null;
	const isPlayRoute = /^\/stories\/[^/]+\/play(?:\/|$)/.test(location.pathname);
	return (
		<CoreStorySandboxContextProvider
			storyId={activeStoryId}
			isPlayRoute={isPlayRoute}
		>
			{children}
		</CoreStorySandboxContextProvider>
	);
}

export function StorySandboxContextProvider({
	storyId,
	children,
}: {
	readonly storyId: string | null;
	readonly children: ReactNode;
}) {
	const inRouter = useInRouterContext();
	if (inRouter) {
		return (
			<RoutedStorySandboxContextProvider storyId={storyId}>
				{children}
			</RoutedStorySandboxContextProvider>
		);
	}
	return (
		<CoreStorySandboxContextProvider storyId={storyId}>
			{children}
		</CoreStorySandboxContextProvider>
	);
}

export function useStorySandboxHost(): StorySandboxHostContextValue {
	return useContext(StorySandboxHostContext);
}

export function notifyStorySandboxRefresh(storyId: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(
		new CustomEvent("dramaticer:sandbox-refresh", { detail: { storyId } }),
	);
}
