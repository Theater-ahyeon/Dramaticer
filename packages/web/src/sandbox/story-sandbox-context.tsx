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
import { api } from "../api";
import { useToast } from "../v4/ui";
import { StorySandboxEventBus } from "./story-event-bus";

export type StorySandboxOpenMode = "closed" | "drawer" | "modal";

export interface StorySandboxHostContextValue {
	readonly storyId: string | null;
	readonly enabled: boolean;
	readonly openMode: StorySandboxOpenMode;
	readonly preferMode: "drawer" | "modal";
	readonly overlays: readonly SandboxOverlayDescriptor[];
	readonly activeOverlayId: string | null;
	readonly eventBus: StorySandboxEventBus;
	readonly reloadTick: number;
	readonly openHost: (overlayId?: string, mode?: "drawer" | "modal") => void;
	readonly closeHost: () => void;
	readonly toggleMode: () => void;
	readonly disableSandbox: () => Promise<void>;
	readonly setOverlays: (overlays: readonly SandboxOverlayDescriptor[]) => void;
	readonly setHostEnabled: (enabled: boolean) => void;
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
		overlays: [],
		activeOverlayId: null,
		eventBus: DEFAULT_BUS,
		reloadTick: 0,
		openHost: () => {},
		closeHost: () => {},
		toggleMode: () => {},
		disableSandbox: async () => {},
		setOverlays: () => {},
		setHostEnabled: () => {},
		reloadHost: () => {},
		onFloorMutated: () => {},
	});

export function StorySandboxContextProvider({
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
	const [preferMode, setPreferMode] = useState<"drawer" | "modal">("drawer");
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

	// 换故事时复位宿主抽屉与按钮状态。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时清零宿主面板状态
	useEffect(() => {
		setHostEnabled(false);
		setOpenMode("closed");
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

	const openHost = useCallback(
		(overlayId?: string, mode?: "drawer" | "modal") => {
			const nextMode = mode ?? preferMode;
			setPreferMode(nextMode);
			setOpenMode(nextMode);
			if (overlayId !== undefined) {
				setActiveOverlayId(overlayId);
				eventBus.emit("state:changed", { activeOverlayId: overlayId });
			}
		},
		[preferMode, eventBus],
	);

	const closeHost = useCallback(() => {
		setOpenMode("closed");
	}, []);

	const toggleMode = useCallback(() => {
		const next = preferMode === "drawer" ? "modal" : "drawer";
		setPreferMode(next);
		setOpenMode(next);
	}, [preferMode]);

	const disableSandbox = useCallback(async () => {
		if (storyId === null) return;
		try {
			await api.updateStoryPlugins(storyId, {
				switches: { "compat.st-card-sandbox": false },
			});
			setOpenMode("closed");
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
			overlays,
			activeOverlayId,
			eventBus,
			reloadTick,
			openHost,
			closeHost,
			toggleMode,
			disableSandbox,
			setOverlays,
			setHostEnabled,
			reloadHost,
			onFloorMutated,
		}),
		[
			storyId,
			enabled,
			openMode,
			preferMode,
			overlays,
			activeOverlayId,
			eventBus,
			reloadTick,
			openHost,
			closeHost,
			toggleMode,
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

export function useStorySandboxHost(): StorySandboxHostContextValue {
	return useContext(StorySandboxHostContext);
}

export function notifyStorySandboxRefresh(storyId: string): void {
	if (typeof window === "undefined") return;
	window.dispatchEvent(
		new CustomEvent("dramaticer:sandbox-refresh", { detail: { storyId } }),
	);
}
