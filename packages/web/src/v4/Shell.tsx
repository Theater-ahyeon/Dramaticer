import {
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	Outlet,
	useLocation,
	useNavigationType,
	useParams,
} from "react-router-dom";
import { api } from "../api";
import type { AssistantSummary } from "../assistant/AssistantDrawer";
import { StorySandboxContextProvider } from "../sandbox/story-sandbox-context";
import { CommandPalette } from "./CommandPalette";
import { ShellNav } from "./ShellNav";
import { type ShellActions, ShellActionsContext } from "./shell-actions";
import {
	type Theme,
	nextTheme,
	onThemeChange,
	routeCommitted,
	setTheme,
	storedTheme,
} from "./stage";
import { ToastProvider, isImeComposing, onStoryMutated } from "./ui";
import { useModalFocusTrap } from "./useModalFocusTrap";
import { useTabListKeyboard } from "./useTabListKeyboard";
import "./v4.css";

export {
	type PaletteCommand,
	shouldShowPaletteHitTitle,
	usePaletteCommands,
} from "./CommandPalette";

const Play = lazy(() => import("./Play").then((m) => ({ default: m.Play })));
const AssistantDrawer = lazy(() =>
	import("../assistant/AssistantDrawer").then((m) => ({
		default: m.AssistantDrawer,
	})),
);
const Inspector = lazy(() =>
	import("./Inspector").then((m) => ({ default: m.Inspector })),
);
const StorySandboxHost = lazy(() =>
	import("../sandbox/StorySandboxHost").then((m) => ({
		default: m.StorySandboxHost,
	})),
);
const ShortcutsModal = lazy(() =>
	import("./ShortcutsModal").then((m) => ({ default: m.ShortcutsModal })),
);

const EMPTY_ASSISTANT_SUMMARY: AssistantSummary = {
	running: false,
	failed: false,
	pendingActions: 0,
	conversationId: null,
};

const LAST_STORY_KEY = "dramaticer.lastStory";
const RAIL_COLLAPSED_KEY = "dramaticer.railCollapsed";

function storedRailCollapsed(): boolean {
	try {
		return localStorage.getItem(RAIL_COLLAPSED_KEY) === "1";
	} catch {
		return false;
	}
}

function saveRailCollapsed(collapsed: boolean): void {
	try {
		localStorage.setItem(RAIL_COLLAPSED_KEY, collapsed ? "1" : "0");
	} catch {
		// 隐私模式下仅本次生效。
	}
}

export function rememberStory(storyId: string): void {
	try {
		localStorage.setItem(LAST_STORY_KEY, storyId);
	} catch {
		// 隐私模式下存不了也不影响使用。
	}
}

function lastStory(): string | null {
	try {
		return localStorage.getItem(LAST_STORY_KEY);
	} catch {
		return null;
	}
}

function forgetStory(): void {
	try {
		localStorage.removeItem(LAST_STORY_KEY);
	} catch {
		// 隐私模式下忽略即可。
	}
}

/** 新界面的外壳：桌面在左侧、手机在底部的印章式导航，加命令面板。 */
export function Shell() {
	return (
		<ToastProvider>
			<ShellInner />
		</ToastProvider>
	);
}

function ShellInner() {
	useModalFocusTrap();
	useTabListKeyboard();
	const params = useParams();
	const location = useLocation();
	const navigationType = useNavigationType();
	const [validatedStoryId, setValidatedStoryId] = useState<string | null>(null);
	const [storyTitle, setStoryTitle] = useState<string>("");
	const activeStoryId = params.storyId ?? null;
	const inStory = activeStoryId !== null;
	const storyId = activeStoryId ?? validatedStoryId;
	const [railCollapsed, setRailCollapsed] =
		useState<boolean>(storedRailCollapsed);
	const [palette, setPalette] = useState(false);
	const [theme, setThemeState] = useState<Theme>(storedTheme);
	const [assistantOpen, setAssistantOpen] = useState(false);
	const [inspectorOpen, setInspectorOpen] = useState(false);
	const [shortcutsOpen, setShortcutsOpen] = useState(false);
	const [toolsOpen, setToolsOpen] = useState(false);
	const [offline, setOffline] = useState<boolean>(
		() => typeof navigator !== "undefined" && navigator.onLine === false,
	);
	const [assistantSummary, setAssistantSummary] = useState<AssistantSummary>(
		EMPTY_ASSISTANT_SUMMARY,
	);

	const openAssistant = useCallback(() => {
		setInspectorOpen(false);
		setToolsOpen(false);
		window.dispatchEvent(new Event("dramaticer:close-mobile-dock"));
		setAssistantOpen(true);
	}, []);
	const openInspector = useCallback(() => {
		setAssistantOpen(false);
		setToolsOpen(false);
		window.dispatchEvent(new Event("dramaticer:close-mobile-dock"));
		setInspectorOpen(true);
	}, []);
	const closeAssistant = useCallback(() => setAssistantOpen(false), []);
	const closeInspector = useCallback(() => setInspectorOpen(false), []);
	const closePalette = useCallback(() => setPalette(false), []);
	const openShortcuts = useCallback(() => setShortcutsOpen(true), []);
	const actions = useMemo<ShellActions>(
		() => ({ openAssistant, openInspector }),
		[openAssistant, openInspector],
	);

	// 换故事或离开故事页时，抽屉、检视器与快捷键弹窗同步收起。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 只在故事变化时执行
	useEffect(() => {
		setAssistantOpen(false);
		setInspectorOpen(false);
		setShortcutsOpen(false);
		setAssistantSummary(EMPTY_ASSISTANT_SUMMARY);
	}, [activeStoryId]);

	// 路由变化时自动收起工具菜单。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 换页时收起浮层菜单
	useEffect(() => {
		setToolsOpen(false);
	}, [location.pathname]);

	// 工具菜单点击外部自动收起。
	useEffect(() => {
		if (!toolsOpen) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as HTMLElement | null;
			if (target?.closest(".toolmenu, .toolsbtn") === null) {
				setToolsOpen(false);
			}
		};
		window.addEventListener("pointerdown", onPointerDown);
		return () => window.removeEventListener("pointerdown", onPointerDown);
	}, [toolsOpen]);

	useEffect(() => onThemeChange(setThemeState), []);

	useEffect(() => {
		const onOnline = () => setOffline(false);
		const onOffline = () => setOffline(true);
		window.addEventListener("online", onOnline);
		window.addEventListener("offline", onOffline);
		return () => {
			window.removeEventListener("online", onOnline);
			window.removeEventListener("offline", onOffline);
		};
	}, []);

	useEffect(() => {
		if (params.storyId !== undefined) {
			const sid = params.storyId;
			rememberStory(sid);
			setValidatedStoryId(sid);
			let active = true;
			const loadTitle = () => {
				api
					.getStory(sid)
					.then((story) => {
						if (active) setStoryTitle(story.title);
					})
					.catch(() => {
						if (active) setStoryTitle("");
					});
			};
			loadTitle();
			const off = onStoryMutated(sid, loadTitle);
			return () => {
				active = false;
				off();
			};
		}
		setStoryTitle("");
		const cached = lastStory();
		if (cached === null) {
			setValidatedStoryId(null);
			return;
		}
		let active = true;
		api
			.getStory(cached)
			.then(() => {
				if (active) setValidatedStoryId(cached);
			})
			.catch(() => {
				forgetStory();
				if (active) setValidatedStoryId(null);
			});
		return () => {
			active = false;
		};
	}, [params.storyId]);

	const isPlayRoute =
		activeStoryId !== null &&
		/^\/stories\/[^/]+\/play$/.test(location.pathname);
	const [cachedPlayStoryId, setCachedPlayStoryId] = useState<string | null>(
		() => (isPlayRoute ? activeStoryId : null),
	);
	useEffect(() => {
		if (activeStoryId === null) {
			setCachedPlayStoryId(null);
			return;
		}
		if (isPlayRoute) {
			setCachedPlayStoryId(activeStoryId);
		} else if (
			cachedPlayStoryId !== null &&
			cachedPlayStoryId !== activeStoryId
		) {
			setCachedPlayStoryId(null);
		}
	}, [activeStoryId, isPlayRoute, cachedPlayStoryId]);

	const playScrollRef = useRef<{ storyId: string | null; y: number }>({
		storyId: null,
		y: 0,
	});
	const wasPlayRouteRef = useRef(isPlayRoute);

	// 新页面一提交就回到顶部；同故事内离开/返回游玩页时保活挂载并恢复精确滚动位置。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 只在换页时执行
	useLayoutEffect(() => {
		const leavingPlay = wasPlayRouteRef.current && !isPlayRoute;
		const returningPlay = !wasPlayRouteRef.current && isPlayRoute;
		if (leavingPlay && activeStoryId !== null) {
			playScrollRef.current = { storyId: activeStoryId, y: window.scrollY };
		}
		wasPlayRouteRef.current = isPlayRoute;
		if (
			returningPlay &&
			activeStoryId !== null &&
			playScrollRef.current.storyId === activeStoryId &&
			location.search === ""
		) {
			window.scrollTo(0, playScrollRef.current.y);
		} else if (navigationType !== "POP" && !isPlayRoute) {
			window.scrollTo(0, 0);
		}
		routeCommitted();
	}, [location.pathname]);

	const base =
		storyId === null ? null : `/stories/${encodeURIComponent(storyId)}`;
	const current =
		location.pathname === "/"
			? "library"
			: location.pathname.startsWith("/canon")
				? "canon"
				: location.pathname.startsWith("/worldsmith")
					? "worldsmith"
					: location.pathname.startsWith("/settings")
						? "settings"
						: location.pathname.split("/")[3];
	const innerKey = location.pathname.startsWith("/worldsmith")
		? "worldsmith"
		: location.pathname;

	const toggleRailCollapsed = () => {
		setRailCollapsed((prev) => {
			const next = !prev;
			saveRailCollapsed(next);
			return next;
		});
	};

	const cycleTheme = () => {
		const value = nextTheme(theme);
		setThemeState(value);
		setTheme(value);
	};

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			// 助手 Ctrl/Cmd+Shift+A，检视器 Ctrl/Cmd+.；都是开合切换。
			if (
				(event.ctrlKey || event.metaKey) &&
				event.shiftKey &&
				event.key.toLowerCase() === "a"
			) {
				if (activeStoryId === null) return;
				event.preventDefault();
				setInspectorOpen(false);
				setToolsOpen(false);
				setPalette(false);
				setAssistantOpen((value) => !value);
				return;
			}
			if ((event.ctrlKey || event.metaKey) && event.key === ".") {
				event.preventDefault();
				setAssistantOpen(false);
				setToolsOpen(false);
				setPalette(false);
				setInspectorOpen((value) => !value);
				return;
			}
			if ((event.ctrlKey || event.metaKey) && event.key === "/") {
				event.preventDefault();
				setToolsOpen(false);
				setPalette(false);
				setShortcutsOpen((value) => !value);
				return;
			}
			if (
				!event.ctrlKey &&
				!event.metaKey &&
				!event.altKey &&
				event.key === "?" &&
				!isImeComposing(event)
			) {
				const active = document.activeElement;
				const inInput =
					active instanceof HTMLElement &&
					(active.tagName === "INPUT" ||
						active.tagName === "TEXTAREA" ||
						active.tagName === "SELECT" ||
						active.isContentEditable);
				if (!inInput) {
					event.preventDefault();
					setToolsOpen(false);
					setPalette(false);
					setShortcutsOpen((value) => !value);
					return;
				}
			}
			if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
				event.preventDefault();
				setToolsOpen(false);
				setPalette((value) => !value);
				return;
			}
			if (event.key === "Escape") {
				// 分层弹栈：优先关闭最顶层弹层，避免一次 Esc 连环关闭底层抽屉。
				if (palette) {
					event.preventDefault();
					setPalette(false);
					return;
				}
				// 如果页面上还有更上层的弹窗/浮层（新建故事、上下文详情、开局校准、分支树等），交由它们先处理。
				if (
					document.querySelector(
						".scrim:not(.pal-scrim), .branch-drawer, .image-zoom, .sel-rewrite-pop",
					) !== null
				) {
					return;
				}
				if (toolsOpen) {
					event.preventDefault();
					setToolsOpen(false);
					return;
				}
				if (inspectorOpen) {
					event.preventDefault();
					setInspectorOpen(false);
					return;
				}
				if (assistantOpen) {
					event.preventDefault();
					setAssistantOpen(false);
				}
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [palette, toolsOpen, inspectorOpen, assistantOpen, activeStoryId]);

	return (
		<StorySandboxContextProvider storyId={activeStoryId}>
			<ShellActionsContext.Provider value={actions}>
				<div
					className={railCollapsed ? "app rail-collapsed" : "app"}
					data-in-story={inStory ? "true" : "false"}
				>
					<ShellNav
						railCollapsed={railCollapsed}
						onToggleRailCollapsed={toggleRailCollapsed}
						inStory={inStory}
						activeStoryId={activeStoryId}
						base={base}
						storyTitle={storyTitle}
						current={current}
						theme={theme}
						onCycleTheme={cycleTheme}
						toolsOpen={toolsOpen}
						onToggleTools={() => setToolsOpen((value) => !value)}
						onCloseTools={() => setToolsOpen(false)}
						onOpenAssistant={openAssistant}
						onOpenInspector={openInspector}
						onOpenShortcuts={openShortcuts}
						onOpenPalette={() => setPalette(true)}
					/>
					<main className="main">
						{offline ? (
							<output className="offline-banner" aria-live="polite">
								网络连接已断开，待恢复后继续
							</output>
						) : null}
						{cachedPlayStoryId !== null &&
						cachedPlayStoryId === activeStoryId ? (
							<div
								className="inner"
								hidden={!isPlayRoute}
								style={isPlayRoute ? undefined : { display: "none" }}
							>
								<Suspense
									fallback={
										<p className="v4empty route-loading" aria-busy="true">
											正在加载页面…
										</p>
									}
								>
									<Play key={cachedPlayStoryId} active={isPlayRoute} />
								</Suspense>
							</div>
						) : null}
						{isPlayRoute ? null : (
							<div className="inner" key={innerKey}>
								<Suspense
									fallback={
										<p className="v4empty route-loading" aria-busy="true">
											正在加载页面…
										</p>
									}
								>
									<Outlet />
								</Suspense>
							</div>
						)}
					</main>
				</div>
				{activeStoryId === null ? null : (
					<Suspense fallback={null}>
						<AssistantDrawer
							key={activeStoryId}
							storyId={activeStoryId}
							open={assistantOpen}
							onClose={closeAssistant}
							onSummaryChange={setAssistantSummary}
						/>
					</Suspense>
				)}
				{activeStoryId === null ? null : (
					<Suspense fallback={null}>
						<StorySandboxHost key={activeStoryId} storyId={activeStoryId} />
					</Suspense>
				)}
				{activeStoryId !== null &&
				!assistantOpen &&
				(assistantSummary.running ||
					assistantSummary.failed ||
					assistantSummary.pendingActions > 0) ? (
					// 助手有状态要报（在跑、出错、有待确认）时才浮出来；平时从导航或快捷键打开。
					<button
						type="button"
						className={
							assistantSummary.running
								? "assistant-badge running"
								: assistantSummary.failed
									? "assistant-badge failed"
									: "assistant-badge"
						}
						onClick={openAssistant}
					>
						<span>
							{assistantSummary.running
								? "助手运行中"
								: assistantSummary.failed
									? "助手失败"
									: "助手"}
						</span>
						{assistantSummary.pendingActions > 0 ? (
							<span className="assistant-badge-count">
								{assistantSummary.pendingActions}
							</span>
						) : null}
					</button>
				) : null}
				{inspectorOpen ? (
					<Suspense fallback={null}>
						<Inspector
							key={location.pathname}
							storyId={params.storyId ?? null}
							onClose={closeInspector}
						/>
					</Suspense>
				) : null}
				{shortcutsOpen ? (
					<Suspense fallback={null}>
						<ShortcutsModal
							open={shortcutsOpen}
							onClose={() => setShortcutsOpen(false)}
						/>
					</Suspense>
				) : null}
				{palette ? (
					<CommandPalette
						activeStoryId={activeStoryId}
						storyId={storyId}
						base={base}
						onClose={closePalette}
						onOpenAssistant={openAssistant}
						onOpenInspector={openInspector}
						onOpenShortcuts={openShortcuts}
					/>
				) : null}
			</ShellActionsContext.Provider>
		</StorySandboxContextProvider>
	);
}
