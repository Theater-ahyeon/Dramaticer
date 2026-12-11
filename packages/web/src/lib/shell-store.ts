/**
 * 外壳级全局状态存储（D4 + D1 + R2）：
 * - 管理当前路由、工作台（桌面右栏 / 手机底屉）开合与当前签；
 * - 统一识别 `?ui=next` 绞杀式切壳参数；
 * - 管理移动端软键盘 `kbd-open` 标志（R2：`visualViewport` 只切换 class，不做几何裁切）。
 */

export type UiShellMode = "v4" | "next";

export type WorkbenchTab =
	| "memory"
	| "director"
	| "timeline"
	| "settings"
	| "inspector"
	| "assistant";

export interface ShellSnapshot {
	readonly activeRoute: string;
	readonly workbenchOpen: boolean;
	readonly workbenchTab: WorkbenchTab;
	readonly uiMode: UiShellMode;
	readonly kbdOpen: boolean;
}

export interface ShellStoreOptions {
	readonly initialRoute?: string;
	readonly initialWorkbenchOpen?: boolean;
	readonly initialWorkbenchTab?: WorkbenchTab;
	readonly initialSearch?: string;
	readonly initialUiMode?: UiShellMode;
}

export interface ShellStore {
	getSnapshot(): ShellSnapshot;
	subscribe(listener: () => void): () => void;
	setRoute(route: string): void;
	setWorkbenchOpen(open: boolean): void;
	toggleWorkbench(): void;
	setWorkbenchTab(tab: WorkbenchTab, openDrawer?: boolean): void;
	setUiMode(mode: UiShellMode): void;
	syncUiModeFromSearch(search: string): UiShellMode;
	setKbdOpen(open: boolean): void;
	reset(): void;
}

export const KBD_OPEN_CLASS = "kbd-open";
export const KBD_SHRINK_THRESHOLD_PX = 120;

/** 从 URL query 检测目标 UI 壳层；默认在 Wave 1 保持 v4，显式传 `?ui=next` 进入新壳。 */
export function detectUiShellMode(search?: string): UiShellMode {
	const raw =
		search ?? (typeof window !== "undefined" ? window.location.search : "");
	if (!raw) return "v4";
	const params = new URLSearchParams(raw.startsWith("?") ? raw : `?${raw}`);
	return params.get("ui") === "next" ? "next" : "v4";
}

export function syncKbdOpenClass(
	open: boolean,
	root: Pick<HTMLElement, "classList"> | null = typeof document !== "undefined"
		? document.documentElement
		: null,
): void {
	if (root === null) return;
	if (open) root.classList.add(KBD_OPEN_CLASS);
	else root.classList.remove(KBD_OPEN_CLASS);
}

export function createShellStore(options: ShellStoreOptions = {}): ShellStore {
	const initial: ShellSnapshot = Object.freeze({
		activeRoute: options.initialRoute ?? "/",
		workbenchOpen: options.initialWorkbenchOpen ?? false,
		workbenchTab: options.initialWorkbenchTab ?? "memory",
		uiMode:
			options.initialUiMode ??
			detectUiShellMode(options.initialSearch ?? undefined),
		kbdOpen: false,
	});

	let snapshot: ShellSnapshot = initial;
	const listeners = new Set<() => void>();

	const commit = (patch: Partial<ShellSnapshot>): void => {
		const next: ShellSnapshot = { ...snapshot, ...patch };
		if (
			next.activeRoute === snapshot.activeRoute &&
			next.workbenchOpen === snapshot.workbenchOpen &&
			next.workbenchTab === snapshot.workbenchTab &&
			next.uiMode === snapshot.uiMode &&
			next.kbdOpen === snapshot.kbdOpen
		) {
			return;
		}
		snapshot = next;
		for (const listener of listeners) listener();
	};

	return {
		getSnapshot(): ShellSnapshot {
			return snapshot;
		},

		subscribe(listener: () => void): () => void {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},

		setRoute(route: string): void {
			commit({ activeRoute: route });
		},

		setWorkbenchOpen(open: boolean): void {
			commit({ workbenchOpen: open });
		},

		toggleWorkbench(): void {
			commit({ workbenchOpen: !snapshot.workbenchOpen });
		},

		setWorkbenchTab(tab: WorkbenchTab, openDrawer = true): void {
			commit({
				workbenchTab: tab,
				workbenchOpen: openDrawer ? true : snapshot.workbenchOpen,
			});
		},

		setUiMode(mode: UiShellMode): void {
			commit({ uiMode: mode });
		},

		syncUiModeFromSearch(search: string): UiShellMode {
			const mode = detectUiShellMode(search);
			commit({ uiMode: mode });
			return mode;
		},

		setKbdOpen(open: boolean): void {
			commit({ kbdOpen: open });
			syncKbdOpenClass(open);
		},

		reset(): void {
			snapshot = initial;
			syncKbdOpenClass(false);
			for (const listener of listeners) listener();
		},
	};
}

/** 绑定 `visualViewport` 高度变化以切换 `kbd-open` 状态（R2：不操作几何裁切）。 */
export function attachVisualViewportKbdObserver(
	store: Pick<ShellStore, "setKbdOpen">,
	options?: {
		readonly viewport?: Pick<
			VisualViewport,
			"height" | "addEventListener" | "removeEventListener"
		> | null;
		readonly getWindowHeight?: () => number;
		readonly thresholdPx?: number;
	},
): () => void {
	const viewport =
		options?.viewport === undefined
			? typeof window !== "undefined"
				? window.visualViewport
				: null
			: options.viewport;
	if (viewport === null) return () => {};
	const threshold = options?.thresholdPx ?? KBD_SHRINK_THRESHOLD_PX;
	const getWindowHeight =
		options?.getWindowHeight ??
		(() => (typeof window !== "undefined" ? window.innerHeight : 0));

	const sync = (): void => {
		const fullHeight = getWindowHeight();
		const open = fullHeight > 0 && fullHeight - viewport.height >= threshold;
		store.setKbdOpen(open);
	};
	sync();
	viewport.addEventListener("resize", sync);
	return () => {
		viewport.removeEventListener("resize", sync);
		store.setKbdOpen(false);
	};
}
