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
import { useToast } from "../v4/ui";
import { StorySandboxEventBus } from "./story-event-bus";
import type {
	SandboxScriptButton,
	SandboxStorageSnapshot,
} from "./story-sandbox-sync";

export type StorySandboxViewMode = "split" | "drawer" | "modal" | "fullscreen";

export type StorySandboxOpenMode = "closed" | StorySandboxViewMode;

const PANEL_MODE_STORAGE_PREFIX = "dramaticer.sandboxPanelMode.";
const SPLIT_VIEWPORT_MIN_WIDTH = 1080;

export function supportsSplitSandboxViewport(): boolean {
	return (
		typeof window !== "undefined" &&
		window.innerWidth >= SPLIT_VIEWPORT_MIN_WIDTH
	);
}

/** 响应式监听窗口是否满足分屏宽度，避免拖拽缩放时按钮文案与模式失步。 */
export function useSplitSandboxViewport(): boolean {
	const [wide, setWide] = useState(supportsSplitSandboxViewport);
	useEffect(() => {
		if (
			typeof window === "undefined" ||
			typeof window.matchMedia !== "function"
		) {
			return;
		}
		const mq = window.matchMedia(`(min-width: ${SPLIT_VIEWPORT_MIN_WIDTH}px)`);
		const sync = () => setWide(mq.matches);
		sync();
		mq.addEventListener("change", sync);
		return () => mq.removeEventListener("change", sync);
	}, []);
	return wide;
}

/** 从路由路径解析当前所在故事 id；离开故事页时返回 null，避免沙箱宿主残留到其它页面。 */
export function extractActiveStoryIdFromPathname(
	pathname: string,
): string | null {
	const match = /^\/stories\/([^/]+)(?:\/|$)/.exec(pathname);
	if (match?.[1] === undefined) return null;
	try {
		return decodeURIComponent(match[1]);
	} catch {
		return match[1];
	}
}

export function readStoredSandboxPanelMode(
	storyId: string | null,
	storage?: Pick<Storage, "getItem"> | null,
): StorySandboxViewMode {
	if (storyId === null || storyId.length === 0) return "drawer";
	try {
		const target =
			storage ??
			(typeof localStorage !== "undefined" ? localStorage : undefined);
		const raw = target?.getItem(`${PANEL_MODE_STORAGE_PREFIX}${storyId}`);
		if (
			raw === "split" ||
			raw === "drawer" ||
			raw === "modal" ||
			raw === "fullscreen"
		) {
			return raw;
		}
	} catch {
		// 隐私模式或存储不可用时回退默认抽屉视图
	}
	return "drawer";
}

export function writeStoredSandboxPanelMode(
	storyId: string | null,
	mode: StorySandboxViewMode,
	storage?: Pick<Storage, "setItem"> | null,
): void {
	if (storyId === null || storyId.length === 0) return;
	try {
		const target =
			storage ??
			(typeof localStorage !== "undefined" ? localStorage : undefined);
		target?.setItem(`${PANEL_MODE_STORAGE_PREFIX}${storyId}`, mode);
	} catch {
		// 忽略存储写入受限
	}
}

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
	readonly storageSnapshot: SandboxStorageSnapshot | null;
	readonly eventBus: StorySandboxEventBus;
	readonly reloadTick: number;
	readonly openHost: (overlayId?: string, mode?: StorySandboxViewMode) => void;
	readonly closeHost: () => void;
	readonly setViewMode: (mode: StorySandboxViewMode) => void;
	readonly toggleMode: () => void;
	readonly toggleFullscreen: () => void;
	readonly disableSandbox: () => Promise<void>;
	readonly setOverlays: (overlays: readonly SandboxOverlayDescriptor[]) => void;
	readonly setScriptButtons: (buttons: readonly SandboxScriptButton[]) => void;
	readonly triggerScriptButton: (scriptId: string, name: string) => void;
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
		storageSnapshot: null,
		eventBus: DEFAULT_BUS,
		reloadTick: 0,
		openHost: () => {},
		closeHost: () => {},
		setViewMode: () => {},
		toggleMode: () => {},
		toggleFullscreen: () => {},
		disableSandbox: async () => {},
		setOverlays: () => {},
		setScriptButtons: () => {},
		triggerScriptButton: () => {},
		setStorageSnapshot: () => {},
		setHostEnabled: () => {},
		setHasVisibleUi: () => {},
		setDiagnosticCount: () => {},
		reloadHost: () => {},
		onFloorMutated: () => {},
	});

function hasStoredSandboxPanelMode(
	storyId: string | null,
	storage?: Pick<Storage, "getItem"> | null,
): boolean {
	if (storyId === null || storyId.length === 0) return false;
	try {
		const target =
			storage ??
			(typeof localStorage !== "undefined" ? localStorage : undefined);
		const raw = target?.getItem(`${PANEL_MODE_STORAGE_PREFIX}${storyId}`);
		return (
			raw === "split" ||
			raw === "drawer" ||
			raw === "modal" ||
			raw === "fullscreen"
		);
	} catch {
		return false;
	}
}

function resolveInitialPreferMode(
	storyId: string | null,
): StorySandboxViewMode {
	if (hasStoredSandboxPanelMode(storyId)) {
		return readStoredSandboxPanelMode(storyId);
	}
	return supportsSplitSandboxViewport() ? "split" : "drawer";
}

function normalizeNonFullscreenMode(
	mode: StorySandboxViewMode,
): "split" | "drawer" | "modal" {
	if (mode === "modal") return "modal";
	if (mode === "split") return "split";
	return supportsSplitSandboxViewport() ? "split" : "drawer";
}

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
	const [storageSnapshot, setStorageSnapshot] =
		useState<SandboxStorageSnapshot | null>(null);
	const eventBus = useMemo(() => new StorySandboxEventBus(), []);

	const triggerScriptButton = useCallback(
		(scriptId: string, name: string) => {
			eventBus.emit("script-button:click", { scriptId, name });
		},
		[eventBus],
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
		setStorageSnapshot(null);
		pausedSplitRef.current = false;
		eventBus.clear();
	}, [storyId, eventBus]);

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
			storageSnapshot,
			eventBus,
			reloadTick,
			openHost,
			closeHost,
			setViewMode,
			toggleMode,
			toggleFullscreen,
			disableSandbox,
			setOverlays,
			setScriptButtons,
			triggerScriptButton,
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
			storageSnapshot,
			eventBus,
			reloadTick,
			openHost,
			closeHost,
			setViewMode,
			toggleMode,
			toggleFullscreen,
			disableSandbox,
			triggerScriptButton,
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
