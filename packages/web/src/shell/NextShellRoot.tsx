import { Suspense, lazy, useEffect } from "react";
import {
	Link,
	Navigate,
	Route,
	Routes,
	useLocation,
	useNavigate,
} from "react-router-dom";
import { useModalFocusTrap } from "../lib/modal-focus-trap";
import { OverlayStackProvider } from "../lib/overlay-stack";
import { type ShortcutScope, dispatchShortcut } from "../lib/shortcuts";
import { ToastProvider } from "../lib/toast";
import { NextCommandPalette } from "./NextCommandPalette";
import { NextShellProvider, useNextShell } from "./next-context";
import "./shell.css";
import { NEXT_TESTIDS } from "./testids";

const NextShelfView = lazy(() =>
	import("./NextShelfView").then((m) => ({ default: m.NextShelfView })),
);
const NextPlayView = lazy(() =>
	import("./NextPlayView").then((m) => ({ default: m.NextPlayView })),
);
const NextSettingsView = lazy(() =>
	import("./NextSettingsView").then((m) => ({ default: m.NextSettingsView })),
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
	const {
		shellStore,
		activeStoryId,
		isMobile,
		zenMode,
		setPaletteOpen,
		playActionsRef,
	} = useNextShell();

	useModalFocusTrap();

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
					"workbench.tab.1": () => shellStore.setWorkbenchTab("memory", true),
					"workbench.tab.2": () => shellStore.setWorkbenchTab("director", true),
					"workbench.tab.3": () => shellStore.setWorkbenchTab("timeline", true),
					"workbench.tab.4": () => shellStore.setWorkbenchTab("settings", true),
					"workbench.inspector": () =>
						shellStore.setWorkbenchTab("inspector", true),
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
	}, [active, isMobile, playActionsRef, setPaletteOpen, shellStore]);

	const pathname = location.pathname;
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
						<div className="next-nav-brand">Dramaticer</div>
						<Link
							to="/"
							className="next-nav-item"
							aria-current={isShelf ? "page" : undefined}
							data-testid={NEXT_TESTIDS.navShelf}
						>
							<span>书架</span>
						</Link>
						<Link
							to={storyHref}
							className="next-nav-item"
							aria-current={isStory ? "page" : undefined}
							data-testid={NEXT_TESTIDS.navStory}
						>
							<span>故事</span>
						</Link>
						<Link
							to="/assets"
							className="next-nav-item"
							aria-current={isAssets ? "page" : undefined}
							data-testid={NEXT_TESTIDS.navAssets}
						>
							<span>资产库</span>
						</Link>
						<Link
							to="/settings"
							className="next-nav-item"
							aria-current={isSettings ? "page" : undefined}
							data-testid={NEXT_TESTIDS.navSettings}
						>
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
					<Suspense fallback={<p className="next-page next-muted">加载中…</p>}>
						<Routes>
							<Route path="/login" element={<NextLoginView />} />
							<Route path="/" element={<NextShelfView />} />
							<Route path="/canon" element={<NextShelfView />} />
							<Route path="/assets" element={<AssetsStudioPage />} />
							<Route path="/assets/:tab" element={<AssetsStudioPage />} />
							<Route path="/settings" element={<NextSettingsView />} />
							<Route
								path="/stories/:storyId/play"
								element={<NextPlayView active={active} />}
							/>
							<Route
								path="/stories/:storyId/memory"
								element={
									<NextPlayView active={active} initialWorkbenchTab="memory" />
								}
							/>
							<Route
								path="/stories/:storyId/outline"
								element={
									<NextPlayView
										active={active}
										initialWorkbenchTab="director"
									/>
								}
							/>
							<Route
								path="/stories/:storyId/lore"
								element={
									<NextPlayView
										active={active}
										initialWorkbenchTab="settings"
									/>
								}
							/>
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
