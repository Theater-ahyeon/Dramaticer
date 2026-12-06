import type { SandboxOverlayDescriptor } from "@dramaticer/protocol";
import {
	type ReactNode,
	createContext,
	useCallback,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import { useInRouterContext, useLocation } from "react-router-dom";
import { api } from "../api";
import { useToast } from "../v4/ui";
import { StorySandboxEventBus } from "./story-event-bus";

export type StorySandboxViewMode = "drawer" | "modal" | "fullscreen";

export type StorySandboxOpenMode = "closed" | StorySandboxViewMode;

const PANEL_MODE_STORAGE_PREFIX = "dramaticer.sandboxPanelMode.";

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
		if (raw === "drawer" || raw === "modal" || raw === "fullscreen") {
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
	readonly eventBus: StorySandboxEventBus;
	readonly reloadTick: number;
	readonly openHost: (overlayId?: string, mode?: StorySandboxViewMode) => void;
	readonly closeHost: () => void;
	readonly setViewMode: (mode: StorySandboxViewMode) => void;
	readonly toggleMode: () => void;
	readonly toggleFullscreen: () => void;
	readonly disableSandbox: () => Promise<void>;
	readonly setOverlays: (overlays: readonly SandboxOverlayDescriptor[]) => void;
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
		eventBus: DEFAULT_BUS,
		reloadTick: 0,
		openHost: () => {},
		closeHost: () => {},
		setViewMode: () => {},
		toggleMode: () => {},
		toggleFullscreen: () => {},
		disableSandbox: async () => {},
		setOverlays: () => {},
		setHostEnabled: () => {},
		setHasVisibleUi: () => {},
		setDiagnosticCount: () => {},
		reloadHost: () => {},
		onFloorMutated: () => {},
	});

function CoreStorySandboxContextProvider({
	storyId,
	children,
}: {
	readonly storyId: string | null;
	readonly children: ReactNode;
}) {
	const toast = useToast();
	const [enabled, setHostEnabled] = useState(false);
	const [reloadTick, setReloadTick] = useState(0);
	const [openMode, setOpenMode] = useState<StorySandboxOpenMode>("closed");
	const [preferMode, setPreferMode] = useState<StorySandboxViewMode>(() =>
		readStoredSandboxPanelMode(storyId),
	);
	const [lastNonFullscreenMode, setLastNonFullscreenMode] = useState<
		"drawer" | "modal"
	>(() => {
		const initial = readStoredSandboxPanelMode(storyId);
		return initial === "modal" ? "modal" : "drawer";
	});
	const [hasVisibleUi, setHasVisibleUi] = useState(false);
	const [diagnosticCount, setDiagnosticCount] = useState(0);
	const [overlays, setOverlays] = useState<readonly SandboxOverlayDescriptor[]>(
		[],
	);
	const [activeOverlayId, setActiveOverlayId] = useState<string | null>(null);
	const eventBus = useMemo(() => new StorySandboxEventBus(), []);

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
		const stored = readStoredSandboxPanelMode(storyId);
		setPreferMode(stored);
		setLastNonFullscreenMode(stored === "modal" ? "modal" : "drawer");
		setHostEnabled(false);
		setOpenMode("closed");
		setHasVisibleUi(false);
		setDiagnosticCount(0);
		setOverlays([]);
		setActiveOverlayId(null);
		eventBus.clear();
	}, [storyId, eventBus]);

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

	useEffect(() => {
		if (openMode === "closed") return;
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
			setPreferMode(next);
			if (next === "drawer" || next === "modal") {
				setLastNonFullscreenMode(next);
			}
			writeStoredSandboxPanelMode(storyId, next);
			setOpenMode(next);
		},
		[storyId],
	);

	const openHost = useCallback(
		(overlayId?: string, mode?: StorySandboxViewMode) => {
			const nextMode = mode ?? preferMode;
			setPreferMode(nextMode);
			if (nextMode === "drawer" || nextMode === "modal") {
				setLastNonFullscreenMode(nextMode);
			}
			writeStoredSandboxPanelMode(storyId, nextMode);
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
		const next: StorySandboxViewMode =
			preferMode === "modal" ? "drawer" : "modal";
		setViewMode(next);
	}, [preferMode, setViewMode]);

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
			eventBus,
			reloadTick,
			openHost,
			closeHost,
			setViewMode,
			toggleMode,
			toggleFullscreen,
			disableSandbox,
			setOverlays,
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
			eventBus,
			reloadTick,
			openHost,
			closeHost,
			setViewMode,
			toggleMode,
			toggleFullscreen,
			disableSandbox,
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
	return (
		<CoreStorySandboxContextProvider storyId={activeStoryId}>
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
