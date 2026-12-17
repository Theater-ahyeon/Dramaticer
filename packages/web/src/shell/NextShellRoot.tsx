import type { ChannelsView } from "@dramaticer/protocol";
import {
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	Link,
	Navigate,
	Route,
	Routes,
	useLocation,
	useNavigate,
} from "react-router-dom";
import { api } from "../api";
import { useModalFocusTrap } from "../lib/modal-focus-trap";
import {
	ON_DEMAND_MODULES,
	isServerBackedOnDemandModule,
	saveOnDemandModuleSwitch,
} from "../lib/on-demand-modules";
import { OverlayStackProvider } from "../lib/overlay-stack";
import { type ShortcutScope, dispatchShortcut } from "../lib/shortcuts";
import { ToastProvider, useToast } from "../lib/toast";
import { NextCommandPalette } from "./NextCommandPalette";
import {
	type AndroidShareImportResult,
	useAndroidShareBridge,
} from "./android-bridge";
import {
	isOnboardingNeeded,
	readOnboardingDismissed,
	setOnboardingDismissed,
} from "./channels-helpers";
import {
	isDesktopSafeMode,
	stripSafeModeQuery,
	useDesktopFileDropBridge,
} from "./desktop-bridge";
import { NextShellProvider, useNextShell } from "./next-context";
import "./shell.css";
import { NEXT_TESTIDS } from "./testids";
import {
	WORKBENCH_TAB_ROUTES,
	useStoryWorkbenchNavigation,
} from "./workbench-navigation";

const LazyOnboardingWizard = lazy(() =>
	import("./NextOnboardingWizard").then((m) => ({
		default: m.NextOnboardingWizard,
	})),
);

const NextShelfView = lazy(() =>
	import("./NextShelfView").then((m) => ({ default: m.NextShelfView })),
);
const NextPlayView = lazy(() =>
	import("./NextPlayView").then((m) => ({ default: m.NextPlayView })),
);
const NextSettingsView = lazy(() =>
	import("./NextSettingsView").then((m) => ({ default: m.NextSettingsView })),
);
const NextStoryPrefsView = lazy(() =>
	import("./NextStoryPrefsView").then((m) => ({
		default: m.NextStoryPrefsView,
	})),
);
const NextWorldsmithView = lazy(() =>
	import("./NextWorldsmithView").then((m) => ({
		default: m.NextWorldsmithView,
	})),
);
const NextLoginView = lazy(() =>
	import("./NextLoginView").then((m) => ({ default: m.NextLoginView })),
);
const AssetsStudioPage = lazy(() =>
	import("../features/studios/AssetsStudioPage").then((m) => ({
		default: m.AssetsStudioPage,
	})),
);

function NextShellFrame({ active = true }: { readonly active?: boolean }) {
	const location = useLocation();
	const navigate = useNavigate();
	const toast = useToast();
	const {
		shellStore,
		activeStoryId,
		setActiveStoryId,
		isMobile,
		zenMode,
		setPaletteOpen,
		updateAppearance,
		playActionsRef,
	} = useNextShell();
	const { openTab: openWorkbenchTab } = useStoryWorkbenchNavigation();
	const [channels, setChannels] = useState<ChannelsView | null>(null);
	const [wizardDismissed, setWizardDismissed] = useState(
		readOnboardingDismissed,
	);
	const [safeBannerDismissed, setSafeBannerDismissed] = useState(false);
	const channelsFetchInFlightRef = useRef(false);
	const safeModeActive =
		isDesktopSafeMode(location.search) && !safeBannerDismissed;

	useModalFocusTrap();

	const handleSharedImport = useCallback(
		(result: AndroidShareImportResult) => {
			toast(result.message);
			if (result.storyId) {
				setActiveStoryId(result.storyId);
				navigate(`/stories/${encodeURIComponent(result.storyId)}/play`);
			} else {
				navigate("/");
			}
		},
		[navigate, setActiveStoryId, toast],
	);

	useAndroidShareBridge(active, handleSharedImport);
	useDesktopFileDropBridge(active, handleSharedImport);

	const handleResetSafeDefaults = useCallback(async () => {
		try {
			const serverSwitches: Record<string, boolean> = {};
			for (const mod of ON_DEMAND_MODULES) {
				if (isServerBackedOnDemandModule(mod.id)) {
					serverSwitches[mod.id] = false;
				}
			}
			if (Object.keys(serverSwitches).length > 0) {
				await api.updateGlobalPlugins({ switches: serverSwitches });
				if (activeStoryId) {
					await api.updateStoryPlugins(activeStoryId, {
						switches: serverSwitches,
					});
				}
			}
			for (const mod of ON_DEMAND_MODULES) {
				if (!isServerBackedOnDemandModule(mod.id)) {
					saveOnDemandModuleSwitch(mod.id, false);
				}
			}
			updateAppearance({ customCss: "" });
			toast("已重置扩展开关并清除自定义样式");
		} catch (err) {
			toast(err instanceof Error ? err.message : "重置安全配置失败");
		}
	}, [activeStoryId, toast, updateAppearance]);

	const handleExitSafeMode = useCallback(() => {
		setSafeBannerDismissed(true);
		navigate(stripSafeModeQuery(location.pathname, location.search), {
			replace: true,
		});
	}, [location.pathname, location.search, navigate]);

	const pathname = location.pathname;
	const isOnboardingRoute =
		pathname === "/" || pathname.startsWith("/stories/");

	useEffect(() => {
		if (!active || !isOnboardingRoute || channelsFetchInFlightRef.current) {
			return;
		}
		if (channels !== null && !isOnboardingNeeded(channels)) return;
		channelsFetchInFlightRef.current = true;
		let cancelled = false;
		api
			.getChannels()
			.then((view) => {
				if (!cancelled) setChannels(view);
			})
			.catch(() => {
				// 离线或未配置服务桩时不阻断书架与 0-LLM 示例。
			})
			.finally(() => {
				channelsFetchInFlightRef.current = false;
			});
		return () => {
			cancelled = true;
		};
	}, [active, isOnboardingRoute, channels]);

	const wizardOpen =
		active &&
		isOnboardingRoute &&
		!wizardDismissed &&
		isOnboardingNeeded(channels);

	const handleDismissWizard = useCallback(() => {
		setOnboardingDismissed(true);
		setWizardDismissed(true);
	}, []);

	const handleCompleteWizard = useCallback((updated: ChannelsView) => {
		setChannels(updated);
		setOnboardingDismissed(false);
		setWizardDismissed(false);
	}, []);

	const handleWizardPlayDemo = useCallback(async () => {
		try {
			const res = await api.createDemoStory();
			setActiveStoryId(res.story.id);
			toast(`已就绪示例故事「${res.story.title}」（0-LLM 本地生成）`);
			navigate(`/stories/${encodeURIComponent(res.story.id)}/play`);
		} catch (err) {
			toast(err instanceof Error ? err.message : "创建示例故事失败");
		}
	}, [navigate, setActiveStoryId, toast]);

	useEffect(() => {
		shellStore.setRoute(location.pathname);
	}, [location.pathname, shellStore]);

	// D16 全局唯一快捷键注册表调度（G7 要求按 active 守卫全局 addEventListener）。
	useEffect(() => {
		if (!active || typeof window === "undefined") return;
		const onKeyDown = (event: KeyboardEvent) => {
			const scopes = new Set<ShortcutScope>();
			if (playActionsRef.current.isPushDirectionsVisible?.()) {
				scopes.add("push-directions-visible");
			}
			dispatchShortcut(
				event,
				{
					"palette.open": () => setPaletteOpen(true),
					"workbench.tab.1": () => openWorkbenchTab("memory"),
					"workbench.tab.2": () => openWorkbenchTab("director"),
					"workbench.tab.3": () => openWorkbenchTab("timeline"),
					"workbench.tab.4": () => openWorkbenchTab("lore"),
					"workbench.inspector": () => openWorkbenchTab("inspector"),
					"story.undo": () => playActionsRef.current.undo?.(),
					"floor.edit.inline": () =>
						playActionsRef.current.editFocusedInline?.(),
					"floor.swipe.prev": () => playActionsRef.current.swipeFocused?.(-1),
					"floor.swipe.next": () => playActionsRef.current.swipeFocused?.(1),
					"scene.prev": () => playActionsRef.current.jumpScene?.(-1),
					"scene.next": () => playActionsRef.current.jumpScene?.(1),
					"direction.fill.1": () => playActionsRef.current.fillDirection?.(0),
					"direction.fill.2": () => playActionsRef.current.fillDirection?.(1),
					"direction.fill.3": () => playActionsRef.current.fillDirection?.(2),
				},
				{ isMobile, activeScopes: scopes },
			);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [active, isMobile, openWorkbenchTab, playActionsRef, setPaletteOpen]);

	const isLogin = pathname === "/login";
	const isShelf = pathname === "/" || pathname.startsWith("/canon");
	const isStory = pathname.startsWith("/stories/");
	const isAssets = pathname.startsWith("/assets");
	const isSettings = pathname.startsWith("/settings");

	const storyHref = activeStoryId
		? `/stories/${encodeURIComponent(activeStoryId)}/play`
		: "/";

	return (
		<OverlayStackProvider
			active={active}
			onStopGeneration={() =>
				playActionsRef.current.stopGeneration?.() ?? false
			}
		>
			<div
				className="next-shell"
				data-zen={zenMode || isLogin ? "1" : undefined}
				data-testid={NEXT_TESTIDS.shellRoot}
			>
				{/* U1 3+1 一级导航：书架 / 故事 / 资产库 / 设置（登录页隐藏主导航） */}
				{isLogin ? null : (
					<nav
						className="next-nav"
						aria-label="主导航"
						data-testid={NEXT_TESTIDS.navBar}
					>
						<div className="next-nav-brand">
							<NavGlyph name="story" />
							<span>Dramaticer</span>
						</div>
						<Link
							to="/"
							className="next-nav-item"
							aria-current={isShelf ? "page" : undefined}
							data-testid={NEXT_TESTIDS.navShelf}
						>
							<NavGlyph name="shelf" />
							<span>书架</span>
						</Link>
						<Link
							to={storyHref}
							className="next-nav-item"
							aria-current={isStory ? "page" : undefined}
							data-testid={NEXT_TESTIDS.navStory}
						>
							<NavGlyph name="story" />
							<span>故事</span>
						</Link>
						<Link
							to="/assets"
							className="next-nav-item"
							aria-current={isAssets ? "page" : undefined}
							data-testid={NEXT_TESTIDS.navAssets}
						>
							<NavGlyph name="assets" />
							<span>资产库</span>
						</Link>
						<Link
							to="/settings"
							className="next-nav-item"
							aria-current={isSettings ? "page" : undefined}
							data-testid={NEXT_TESTIDS.navSettings}
						>
							<NavGlyph name="settings" />
							<span>设置</span>
						</Link>
						<div className="next-nav-footer">
							<button
								type="button"
								className="next-btn next-btn-ghost"
								data-testid={NEXT_TESTIDS.paletteTrigger}
								onClick={() => setPaletteOpen(true)}
							>
								命令 Ctrl+K
							</button>
						</div>
					</nav>
				)}

				<div className="next-main">
					{safeModeActive ? (
						<div
							role="alert"
							className="next-health-alert next-safe-banner"
							data-testid={NEXT_TESTIDS.safeModeBanner}
						>
							<span>
								已进入崩溃安全模式：已暂停自定义样式与扩展自动注入，可在此恢复默认设置。
							</span>
							<div className="next-row">
								<button
									type="button"
									className="next-btn"
									data-testid={NEXT_TESTIDS.safeModeResetPluginsBtn}
									onClick={() => void handleResetSafeDefaults()}
								>
									恢复默认扩展与样式
								</button>
								<button
									type="button"
									className="next-btn next-btn-primary"
									data-testid={NEXT_TESTIDS.safeModeExitBtn}
									onClick={handleExitSafeMode}
								>
									退出安全模式
								</button>
							</div>
						</div>
					) : null}
					<Suspense fallback={<p className="next-page next-muted">加载中…</p>}>
						<Routes>
							<Route path="/login" element={<NextLoginView />} />
							<Route path="/" element={<NextShelfView />} />
							<Route path="/canon" element={<NextShelfView />} />
							<Route path="/assets" element={<AssetsStudioPage />} />
							<Route path="/assets/:tab" element={<AssetsStudioPage />} />
							<Route path="/settings" element={<NextSettingsView />} />
							<Route path="/worldsmith" element={<NextWorldsmithView />} />
							<Route
								path="/worldsmith/:sessionId"
								element={<NextWorldsmithView />}
							/>
							<Route
								path="/stories/:storyId/prefs"
								element={<NextStoryPrefsView />}
							/>
							<Route
								path="/stories/:storyId/play"
								element={<NextPlayView active={active} />}
							/>
							{WORKBENCH_TAB_ROUTES.map((route) => (
								<Route
									key={route.tab}
									path={`/stories/:storyId/${route.segment}`}
									element={
										<NextPlayView
											active={active}
											initialWorkbenchTab={route.tab}
										/>
									}
								/>
							))}
							<Route
								path="/stories/:storyId/*"
								element={<NextPlayView active={active} />}
							/>
							<Route
								path="/stories/:storyId"
								element={<Navigate to="play" replace />}
							/>
							<Route
								path="*"
								element={
									<main className="next-page">
										<h1>页面不存在</h1>
										<button
											type="button"
											className="next-btn"
											onClick={() => navigate("/")}
										>
											回到书架
										</button>
									</main>
								}
							/>
						</Routes>
					</Suspense>
				</div>

				<NextCommandPalette />
				{wizardOpen ? (
					<Suspense fallback={null}>
						<LazyOnboardingWizard
							open={wizardOpen}
							active={active}
							channels={channels}
							onClose={handleDismissWizard}
							onComplete={handleCompleteWizard}
							onPlayDemo={() => void handleWizardPlayDemo()}
						/>
					</Suspense>
				) : null}
			</div>
		</OverlayStackProvider>
	);
}

export function NextShellRoot() {
	const location = useLocation();
	const active = location.pathname !== "/login";
	return (
		<ToastProvider>
			<NextShellProvider active={active} search={location.search}>
				<NextShellFrame active={active} />
			</NextShellProvider>
		</ToastProvider>
	);
}

const NAV_PATHS = {
	shelf: "M4 4v16M9 4v16M14 5l6 14",
	story: "M12 6C9 4 6 4 2 4v15c4 0 7 0 10 2 3-2 6-2 10-2V4c-4 0-7 0-10 2v15",
	assets: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
	settings:
		"M3 7h3m4 0h11M3 17h11m4 0h3M6 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0m8 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0",
};
function NavGlyph({ name }: { readonly name: keyof typeof NAV_PATHS }) {
	return (
		<svg
			aria-hidden="true"
			width="20"
			height="20"
			viewBox="0 0 24 24"
			stroke="currentColor"
			strokeWidth="1.65"
			fill="none"
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d={NAV_PATHS[name]} />
		</svg>
	);
}
