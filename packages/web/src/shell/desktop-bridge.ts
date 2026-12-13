import { useEffect, useRef } from "react";
import { useToast } from "../lib/toast";
import {
	type AndroidShareImportResult,
	processAndroidSharedImport,
} from "./android-bridge";

export interface DesktopDropPayload {
	readonly name?: string;
	readonly mime?: string;
	readonly base64?: string;
}

declare global {
	interface Window {
		__DRAMATICER_DESKTOP_PENDING_DROPS__?: DesktopDropPayload[];
	}
}

export function isDesktopSafeMode(
	search: string = typeof window !== "undefined" ? window.location.search : "",
): boolean {
	if (!search) return false;
	const params = new URLSearchParams(
		search.startsWith("?") ? search : `?${search}`,
	);
	return params.get("safe_mode") === "1";
}

export function stripSafeModeQuery(pathname: string, search: string): string {
	const params = new URLSearchParams(
		search.startsWith("?") ? search : `?${search}`,
	);
	params.delete("safe_mode");
	params.delete("safe_css");
	const rest = params.toString();
	return rest ? `${pathname}?${rest}` : pathname;
}

export async function processDesktopDroppedFile(
	payload: DesktopDropPayload,
): Promise<AndroidShareImportResult | null> {
	return processAndroidSharedImport(JSON.stringify(payload));
}

export function useDesktopFileDropBridge(
	active: boolean,
	onImported?: (result: AndroidShareImportResult) => void,
): void {
	const toast = useToast();
	const callbackRef = useRef(onImported);
	const toastRef = useRef(toast);
	const busyRef = useRef(false);
	callbackRef.current = onImported;
	toastRef.current = toast;

	// G7：全局 window.addEventListener 严格受 active 守卫。
	useEffect(() => {
		if (!active || typeof window === "undefined") return;
		let cancelled = false;

		const handlePayload = async (payload: DesktopDropPayload) => {
			if (busyRef.current) return;
			busyRef.current = true;
			try {
				const result = await processDesktopDroppedFile(payload);
				if (!cancelled && result) {
					callbackRef.current?.(result);
				}
			} catch (err) {
				if (!cancelled) {
					toastRef.current(
						err instanceof Error ? err.message : "桌面拖拽导入失败",
					);
				}
			} finally {
				busyRef.current = false;
			}
		};

		const drainPending = async () => {
			const queue = window.__DRAMATICER_DESKTOP_PENDING_DROPS__;
			if (!Array.isArray(queue) || queue.length === 0) return;
			const next = queue.shift();
			if (next) await handlePayload(next);
		};

		const onDesktopDrop = (event: Event) => {
			const detail = (event as CustomEvent<DesktopDropPayload>).detail;
			if (!detail) return;
			const queue = window.__DRAMATICER_DESKTOP_PENDING_DROPS__;
			if (Array.isArray(queue)) {
				const idx = queue.indexOf(detail);
				if (idx >= 0) queue.splice(idx, 1);
			}
			void handlePayload(detail);
		};

		window.addEventListener("dramaticer:desktop-file-drop", onDesktopDrop);
		void drainPending();
		return () => {
			cancelled = true;
			window.removeEventListener("dramaticer:desktop-file-drop", onDesktopDrop);
		};
	}, [active]);
}
