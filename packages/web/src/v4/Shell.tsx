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
import type {
	AssistantSummary,
	PendingAssistantPrompt,
} from "../assistant/AssistantDrawer";
import { StorySandboxContextProvider } from "../sandbox/story-sandbox-context";
import { CommandPalette } from "./CommandPalette";
import { ShellNav } from "./ShellNav";
import { OverlayStackProvider, useOverlayEscape } from "./overlay-stack";
import { type ShellActions, ShellActionsContext } from "./shell-actions";
import { useShellAssistantSync } from "./shell-assistant-sync";
import {
	forgetStory,
	lastStory,
	nextDisplayTheme,
	rememberStory,
	saveRailCollapsed,
	storedRailCollapsed,
	toShellNavTheme,
} from "./shell-storage";
import {
	type DisplayTheme,
	onDisplayThemeChange,
	routeCommitted,
	setDisplayTheme,
	storedDisplayTheme,
} from "./stage";
import { ToastProvider, isImeComposing, onStoryMutated } from "./ui";
import { ModalTrapSlot, useModalFocusTrap } from "./useModalFocusTrap";
import { useTabListKeyboard } from "./useTabListKeyboard";
import "./v4.css";

export {
	type PaletteCommand,
	shouldShowPaletteHitTitle,
	usePaletteCommands,
} from "./CommandPalette";

const Play = lazy(async () => {
	await Promise.all([import("./panels.css"), import("./panels-secondary.css")]);
	const m = await import("./Play");
	return { default: m.Play };
});
const AssistantDrawer = lazy(async () => {
	await Promise.all([import("./panels.css"), import("./panels-secondary.css")]);
	const m = await import("../assistant/AssistantDrawer");
	return { default: m.AssistantDrawer };
});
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

export { nextDisplayTheme, rememberStory } from "./shell-storage";

/** 新界面的外壳：桌面在左侧、手机在底部的印章式导航，加命令面板。 */
export function Shell() {
	return (
		<ToastProvider>
			<OverlayStackProvider>
				<ShellInner />
			</OverlayStackProvider>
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
	const [displayTheme, setDisplayThemeState] =
		useState<DisplayTheme>(storedDisplayTheme);
	const [assistantOpen, setAssistantOpen] = useState(false);
	const [inspectorOpen, setInspectorOpen] = useState(false);
	const [inspectorFocus, setInspectorFocus] = useState<"context" | null>(null);
	const [pendingAssistantPrompt, setPendingAssistantPrompt] =
		useState<PendingAssistantPrompt | null>(null);
	const promptSeqRef = useRef(0);
	const [shortcutsOpen, setShortcutsOpen] = useState(false);
	const [toolsOpen, setToolsOpen] = useState(false);
	const [offline, setOffline] = useState<boolean>(
		() => typeof navigator !== "undefined" && navigator.onLine === false,
	);
	const [playSandboxHostReady, setPlaySandboxHostReady] = useState(false);
	const isPlayRoute =
		activeStoryId !== null &&
		/^\/stories\/[^/]+\/play$/.test(location.pathname);
	const [assistantSummary, handleDrawerSummary] = useShellAssistantSync(
		activeStoryId,
		isPlayRoute,
		assistantOpen,
	);

	const openAssistant = useCallback(() => {
		setInspectorOpen(false);
		setToolsOpen(false);
		window.dispatchEvent(new Event("dramaticer:close-mobile-dock"));
		window.dispatchEvent(new Event("dramaticer:sidestage-exclusive"));
		setAssistantOpen(true);
	}, []);
	const openInspectorFocused = useCallback((focus: "context" | null) => {
		setAssistantOpen(false);
		setToolsOpen(false);
		window.dispatchEvent(new Event("dramaticer:close-mobile-dock"));
		window.dispatchEvent(new Event("dramaticer:sidestage-exclusive"));
		setInspectorFocus(focus);
		setInspectorOpen(true);
	}, []);
	const openInspector = useCallback(
		() => openInspectorFocused(null),
		[openInspectorFocused],
	);
	const explainFloor = useCallback(
		() => openInspectorFocused("context"),
		[openInspectorFocused],
	);
	const runAssistantPrompt = useCallback(
		(prompt: string) => {
			openAssistant();
			setPendingAssistantPrompt({ seq: ++promptSeqRef.current, text: prompt });
		},
		[openAssistant],
	);
	const consumeAssistantPrompt = useCallback((seq: number) => {
		setPendingAssistantPrompt((cur) => (cur?.seq === seq ? null : cur));
	}, []);
	const closeAssistant = useCallback(() => setAssistantOpen(false), []);
	const closeInspector = useCallback(() => {
		setInspectorOpen(false);
		setInspectorFocus(null);
	}, []);
	const closePalette = useCallback(() => setPalette(false), []);
	const closeTools = useCallback(() => setToolsOpen(false), []);
	const openShortcuts = useCallback(() => setShortcutsOpen(true), []);

	useOverlayEscape("shell-palette", palette, closePalette, "modal");
	useOverlayEscape("shell-tools", toolsOpen, closeTools, "popover");
	useOverlayEscape("shell-inspector", inspectorOpen, closeInspector, "drawer");
	useOverlayEscape("shell-assistant", assistantOpen, closeAssistant, "drawer");
	const actions = useMemo<ShellActions>(
		() => ({ openAssistant, openInspector, openShortcuts }),
		[openAssistant, openInspector, openShortcuts],
	);

	// 换故事或离开故事页时，抽屉、检视器与快捷键弹窗同步收起。
	// biome-ignore lint/correctness/useExhaustiveDependencies: 只在故事变化时执行
	useEffect(() => {
		setAssistantOpen(false);
		setInspectorOpen(false);
		setInspectorFocus(null);
		setPendingAssistantPrompt(null);
		setShortcutsOpen(false);
		setPlaySandboxHostReady(false);
	}, [activeStoryId]);

	// 路由变化时自动收起工具菜单，非书架路由按需预加载次级面板样式。
	useEffect(() => {
		setToolsOpen(false);
		if (location.pathname !== "/") {
			void Promise.all([
				import("./panels.css"),
				import("./panels-secondary.css"),
			]);
		}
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

	useEffect(() => onDisplayThemeChange(setDisplayThemeState), []);

	useEffect(() => {
		const onOnline = () => setOffline(false);
		const onOffline = () => setOffline(true);
		window.addEventListener("online", onOnline);
		window.addEventListener("offline", onOffline);
		window.addEventListener("dramaticer:explain-floor", explainFloor);
		return () => {
			window.removeEventListener("online", onOnline);
			window.removeEventListener("offline", onOffline);
			window.removeEventListener("dramaticer:explain-floor", explainFloor);
		};
	}, [explainFloor]);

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
			if (!isPlayRoute) loadTitle();
			const onStoryLoaded = (event: Event) => {
				const detail = (
					event as CustomEvent<{
						storyId?: string;
						title?: string;
						sandboxEnabled?: boolean;
					}>
				).detail;
				if (!active || detail?.storyId !== sid) return;
				if (typeof detail.title === "string") setStoryTitle(detail.title);
				if (detail.sandboxEnabled) setPlaySandboxHostReady(true);
			};
			const onSandboxRefresh = (event: Event) => {
				const detail = (event as CustomEvent<{ storyId?: string }>).detail;
				if (active && detail?.storyId === sid) setPlaySandboxHostReady(true);
			};
			window.addEventListener("dramaticer:story-loaded", onStoryLoaded);
			window.addEventListener("dramaticer:sandbox-refresh", onSandboxRefresh);
			const off = onStoryMutated(sid, loadTitle);
			return () => {
				active = false;
				window.removeEventListener("dramaticer:story-loaded", onStoryLoaded);
				window.removeEventListener(
					"dramaticer:sandbox-refresh",
					onSandboxRefresh,
				);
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
	}, [params.storyId, isPlayRoute]);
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
		const value = nextDisplayTheme(displayTheme);
		setDisplayThemeState(value);
		setDisplayTheme(value);
	};

	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			const mod = event.ctrlKey || event.metaKey;
			// 助手 Ctrl/Cmd+Shift+A，检视器 Ctrl/Cmd+.；都是开合切换。
			if (mod && event.shiftKey && event.key.toLowerCase() === "a") {
				if (activeStoryId === null) return;
				event.preventDefault();
				setInspectorOpen(false);
				setToolsOpen(false);
				setPalette(false);
				setAssistantOpen((v) => !v);
				return;
			}
			if (mod && event.key === ".") {
				event.preventDefault();
				setAssistantOpen(false);
				setToolsOpen(false);
				setPalette(false);
				setInspectorOpen((v) => !v);
				return;
			}
			if (mod && event.key === "/") {
				event.preventDefault();
				setToolsOpen(false);
				setPalette(false);
				setShortcutsOpen((v) => !v);
				return;
			}
			if (
				!mod &&
				!event.altKey &&
				event.key === "?" &&
				!isImeComposing(event)
			) {
				const active = document.activeElement;
				const inInput =
					active instanceof HTMLElement &&
					/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
				if (
					!inInput &&
					!(active instanceof HTMLElement && active.isContentEditable)
				) {
					event.preventDefault();
					setToolsOpen(false);
					setPalette(false);
					setShortcutsOpen((v) => !v);
					return;
				}
			}
			if (mod && event.key.toLowerCase() === "k") {
				event.preventDefault();
				setToolsOpen(false);
				setPalette((v) => !v);
				return;
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [activeStoryId]);

	return (
		<StorySandboxContextProvider storyId={activeStoryId}>
			<ShellActionsContext.Provider value={actions}>
				<div
					className={railCollapsed ? "app rail-collapsed" : "app"}
					data-in-story={inStory ? "true" : "false"}
					data-story-stage={isPlayRoute ? "true" : undefined}
				>
					<ShellNav
						railCollapsed={railCollapsed}
						onToggleRailCollapsed={toggleRailCollapsed}
						inStory={inStory}
						activeStoryId={activeStoryId}
						base={base}
						storyTitle={storyTitle}
						current={current}
						theme={toShellNavTheme(displayTheme)}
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
						<ModalTrapSlot active={assistantOpen}>
							<AssistantDrawer
								key={activeStoryId}
								storyId={activeStoryId}
								open={assistantOpen}
								onClose={closeAssistant}
								onSummaryChange={handleDrawerSummary}
								pendingPrompt={pendingAssistantPrompt}
								onPendingPromptConsumed={consumeAssistantPrompt}
							/>
						</ModalTrapSlot>
					</Suspense>
				)}
				{activeStoryId === null ||
				(isPlayRoute && !playSandboxHostReady) ? null : (
					<Suspense fallback={null}>
						<StorySandboxHost key={activeStoryId} storyId={activeStoryId} />
					</Suspense>
				)}
				{activeStoryId !== null &&
				!assistantOpen &&
				(assistantSummary.running ||
					assistantSummary.failed ||
					assistantSummary.pendingActions > 0) ? (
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
						<ModalTrapSlot>
							<Inspector
								key={location.pathname}
								storyId={params.storyId ?? null}
								focusSection={inspectorFocus}
								onClose={closeInspector}
							/>
						</ModalTrapSlot>
					</Suspense>
				) : null}
				{shortcutsOpen ? (
					<Suspense fallback={null}>
						<ModalTrapSlot>
							<ShortcutsModal
								open={shortcutsOpen}
								onClose={() => setShortcutsOpen(false)}
							/>
						</ModalTrapSlot>
					</Suspense>
				) : null}
				{palette ? (
					<ModalTrapSlot>
						<CommandPalette
							activeStoryId={activeStoryId}
							storyId={storyId}
							base={base}
							onClose={closePalette}
							onOpenAssistant={openAssistant}
							onRunAssistantPrompt={runAssistantPrompt}
							onOpenInspector={openInspector}
							onExplainFloor={explainFloor}
							onOpenShortcuts={openShortcuts}
						/>
					</ModalTrapSlot>
				) : null}
			</ShellActionsContext.Provider>
		</StorySandboxContextProvider>
	);
}
