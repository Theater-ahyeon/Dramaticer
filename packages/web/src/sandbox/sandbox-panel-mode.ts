import { useEffect, useState } from "react";
import { reportRuntimeDiagnostic } from "../lib/runtime-diagnostics";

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
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "sandbox.panel-mode.read",
			fallback: "使用默认抽屉视图",
			error,
		});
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
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "sandbox.panel-mode.write",
			fallback: "仅保留当前会话的面板模式",
			error,
		});
	}
}

export function hasStoredSandboxPanelMode(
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
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "sandbox.panel-mode.has",
			fallback: "视为未保存面板模式",
			error,
		});
		return false;
	}
}

export function resolveInitialPreferMode(
	storyId: string | null,
): StorySandboxViewMode {
	if (hasStoredSandboxPanelMode(storyId)) {
		return readStoredSandboxPanelMode(storyId);
	}
	return supportsSplitSandboxViewport() ? "split" : "drawer";
}

export function normalizeNonFullscreenMode(
	mode: StorySandboxViewMode,
): "split" | "drawer" | "modal" {
	if (mode === "modal") return "modal";
	if (mode === "split") return "split";
	return supportsSplitSandboxViewport() ? "split" : "drawer";
}
