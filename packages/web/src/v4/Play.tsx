import type { ForkStoryResponse } from "@dramaticer/protocol";
import {
	type CSSProperties,
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useState,
} from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { CardBootLauncher } from "../sandbox/StorySandboxChrome";
import { BackgroundNotice } from "./BackgroundNotice";
import { PlayNeedsModelNotice } from "./DemoTourBanner";
import { Dock } from "./Dock";
import { PlayComposer } from "./PlayComposer";
import { PlayFloorList } from "./PlayFloorList";
import { PlayHeader, resolveSessionFloorCount } from "./PlayHeader";
import type { PlaySearchMode } from "./PlaySearchBar";
import { onAutoHideHeaderChange, storedAutoHideHeader } from "./reading-style";
import { TLink, useToast } from "./ui";
import { useFloorTts } from "./useFloorTts";
import { ModalTrapSlot } from "./useModalFocusTrap";
import { usePlayMarkersAndDock } from "./usePlayMarkersAndDock";
import { usePlaySession } from "./usePlaySession";
import "./panels.css";

const BranchTreeDrawer = lazy(() =>
	import("./BranchTreeDrawer").then((m) => ({ default: m.BranchTreeDrawer })),
);
const ContextFullModal = lazy(() =>
	import("./ContextFullModal").then((m) => ({ default: m.ContextFullModal })),
);
const PlaySearchBar = lazy(() =>
	import("./PlaySearchBar").then((m) => ({ default: m.PlaySearchBar })),
);
const SessionZeroModal = lazy(() =>
	import("./SessionZeroModal").then((m) => ({ default: m.SessionZeroModal })),
);
const QuickConnectModelModal = lazy(() =>
	import("./QuickConnectModelModal").then((m) => ({
		default: m.QuickConnectModelModal,
	})),
);
const StageModeView = lazy(() =>
	import("./StageModeView").then((m) => ({ default: m.StageModeView })),
);

/** 故事页：全高极简阅读画布、顶部吸顶工具栏、底置复合输入台，右侧唯一 SideStage 停靠栏支持收起右栏与一键全屏展开。 */
export function Play({ active = true }: { readonly active?: boolean } = {}) {
	const { storyId = "" } = useParams();
	const location = useLocation();
	const navigate = useNavigate();
	const toast = useToast();
	const session = usePlaySession(storyId, { active });
	const floorTts = useFloorTts({
		storyId,
		ttsActive: session.ttsActive,
		ttsSettings: session.ttsSettings,
		nodes: session.nodes,
		parsed: session.parsed,
		metaById: session.metaById,
		onError: toast,
	});
	const navState = location.state as {
		readonly sessionZeroPrompt?: boolean;
	} | null;
	const [szBanner, setSzBanner] = useState(
		navState?.sessionZeroPrompt === true,
	);
	const [szModalOpen, setSzModalOpen] = useState(false);
	const [searchOpen, setSearchOpen] = useState(false);
	const [searchMode, setSearchMode] = useState<PlaySearchMode>("search");
	const [readPrefsOpen, setReadPrefsOpen] = useState(false);
	const [autoHideHeader, setAutoHideHeader] =
		useState<boolean>(storedAutoHideHeader);
	const [headHidden, setHeadHidden] = useState(false);

	useEffect(() => onAutoHideHeaderChange(setAutoHideHeader), []);

	// 滚读时自动隐去顶栏，向上轻滚或回到顶部立刻唤回（悬停/键盘聚焦时 CSS 保持可见）。
	useEffect(() => {
		if (!active || !autoHideHeader || searchOpen || readPrefsOpen) {
			setHeadHidden(false);
			return;
		}
		const scroller = session.sheetRef.current;
		if (scroller === null) return;
		let lastTop = scroller.scrollTop;
		const onScroll = () => {
			const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
			const top = Math.max(0, Math.min(scroller.scrollTop, maxTop));
			const delta = top - lastTop;
			if (Math.abs(delta) < 10) return;
			if (top <= 40 || delta < -10) {
				setHeadHidden(false);
			} else if (delta > 12 && top > 80) {
				setHeadHidden(true);
			}
			lastTop = top;
		};
		scroller.addEventListener("scroll", onScroll, { passive: true });
		return () => scroller.removeEventListener("scroll", onScroll);
	}, [active, autoHideHeader, searchOpen, readPrefsOpen, session.sheetRef]);
	const closeTree = useCallback(
		() => session.setTreeOpen(false),
		[session.setTreeOpen],
	);
	const closeMobileDock = useCallback(
		() => session.setDockOpen(false),
		[session.setDockOpen],
	);
	const openSearchPanel = useCallback((mode: PlaySearchMode) => {
		setReadPrefsOpen(false);
		setSearchMode(mode);
		setSearchOpen(true);
	}, []);
	const toggleSearchPanel = useCallback(() => {
		setReadPrefsOpen(false);
		setSearchOpen((prev) => {
			if (!prev) setSearchMode("search");
			return !prev;
		});
	}, []);
	const toggleReadPrefs = useCallback(() => {
		setSearchOpen(false);
		setReadPrefsOpen((v) => !v);
	}, []);
	const toggleZenMode = useCallback(
		() => window.dispatchEvent(new Event("dramaticer:toggle-zen")),
		[],
	);
	const md = usePlayMarkersAndDock({
		storyId,
		active,
		nodes: session.nodes,
		metaById: session.metaById,
		bookmarks: session.bookmarks,
		removeFloorBookmark: session.removeFloorBookmark,
		onCloseTree: closeTree,
		onCloseMobileDock: closeMobileDock,
		onOpenSearchPanel: openSearchPanel,
		onToggleSearchPanel: toggleSearchPanel,
		onToggleReadPrefs: toggleReadPrefs,
		onToggleZen: toggleZenMode,
		toast,
	});

	useEffect(() => {
		if (!active) {
			setSearchOpen(false);
			setReadPrefsOpen(false);
		}
	}, [active]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 换故事时关闭检索栏与排版浮层
	useEffect(() => {
		setSearchOpen(false);
		setReadPrefsOpen(false);
	}, [storyId]);

	const handleOpenStory = useCallback(
		(id: string) => void navigate(`/stories/${encodeURIComponent(id)}/play`),
		[navigate],
	);
	const handleForkStory = useCallback(
		async (
			nodeId: string,
			title?: string,
		): Promise<ForkStoryResponse | null> => {
			const trimmed = title?.trim() ?? "";
			const res = await api.forkStoryAtNode(
				storyId,
				nodeId,
				trimmed.length > 0 ? { title: trimmed } : {},
			);
			toast(`已分叉为新故事「${res.story.title}」`, {
				label: "打开新故事",
				onClick: () => handleOpenStory(res.story.id),
			});
			return res;
		},
		[storyId, toast, handleOpenStory],
	);
	const writerAlias = session.channels?.roles.writer ?? null;
	const writerModelLabel =
		writerAlias === null
			? null
			: (session.channels?.models.find((m) => m.alias === writerAlias)?.id ??
				writerAlias);

	const dismissSzBanner = () => {
		setSzBanner(false);
		if (navState?.sessionZeroPrompt === true) {
			void navigate(`/stories/${encodeURIComponent(storyId)}/play`, {
				replace: true,
				state: null,
			});
		}
	};

	const skipSessionZero = () => {
		dismissSzBanner();
		void api.updateSessionZero(storyId, { skipped: true }).catch(() => {});
	};
	const toggleStageMode = () => session.setStageModeOpen((v) => !v);

	const totalDepth = resolveSessionFloorCount(session);

	// 空白故事首屏与重前端原卡默认收起空白右栏，释放完整宽屏阅读/交互舞台；玩家点击「展开右栏」后立即记住偏好。
	const isEmptyStoryWelcome =
		session.nodes.length === 0 &&
		session.path.data !== null &&
		session.streaming === null;
	const hasCardFrontend = session.sandbox.data?.hasCardFrontend === true;
	const effectiveDesktopCollapsed = md.dockPrefExplicit
		? md.desktopDockCollapsed || isEmptyStoryWelcome
		: md.desktopDockCollapsed || isEmptyStoryWelcome || hasCardFrontend;

	useEffect(() => {
		setSzBanner(navState?.sessionZeroPrompt === true);
		setSzModalOpen(false);
	}, [navState]);

	if (session.path.error !== null) {
		return (
			<div className="v4err bounds-err-row">
				<span>{session.path.error}</span>
				<button type="button" className="btn sm" onClick={session.refresh}>
					重试
				</button>
				<TLink className="btn ghost sm" to="/">
					回到书架
				</TLink>
			</div>
		);
	}

	return (
		<section data-view="play">
			<BackgroundNotice
				storyId={storyId}
				tick={session.dockTick}
				health={session.backgroundHealth}
				onJumpToNode={session.jumpToNode}
			/>
			<div
				className={[
					"play",
					effectiveDesktopCollapsed ? "dock-collapsed" : "",
					md.dockExpanded ? "dock-expanded" : "",
					headHidden ? "head-hidden" : "",
				]
					.filter(Boolean)
					.join(" ")}
				style={{ "--dock-w": `${md.dockWidth}px` } as CSSProperties}
			>
				<div
					className={session.notesOn ? "sheet" : "sheet nonotes"}
					id="sheet"
					ref={session.sheetRef}
				>
					<PlayHeader
						storyId={storyId}
						title={session.title}
						branches={session.branches}
						headNodeId={session.tree.data?.headNodeId}
						treeNodeCount={session.tree.data?.nodes.length ?? 0}
						floorCount={totalDepth}
						active={active}
						busy={session.busy}
						dockOpen={session.dockOpen}
						desktopDockCollapsed={effectiveDesktopCollapsed}
						writerModelLabel={writerModelLabel}
						mode={session.mode}
						planModeEnabled={session.planModeEnabled}
						onChangeMode={(next) => void session.changeMode(next)}
						recap={session.dock.data?.recap}
						visualStageEnabled={session.visualStageEnabled}
						stageModeOpen={session.stageModeOpen}
						searchOpen={searchOpen}
						bookmarkCount={md.markers.length}
						readPrefsOpen={readPrefsOpen}
						backgroundHealth={session.backgroundHealth}
						onToggleStageMode={toggleStageMode}
						onToggleDesktopDock={() =>
							md.toggleDesktopDock(effectiveDesktopCollapsed)
						}
						onToggleSearch={toggleSearchPanel}
						onOpenBookmarks={() => openSearchPanel("bookmarks")}
						onToggleReadPrefs={toggleReadPrefs}
						onCloseReadPrefs={() => setReadPrefsOpen(false)}
						onSwitchBranch={session.switchBranch}
						onOpenTree={() => {
							md.setDockExpanded(false);
							session.setDockOpen(false);
							session.setTreeOpen(true);
						}}
						onOpenDock={() => {
							session.setTreeOpen(false);
							session.setDockOpen(true);
						}}
						onReloadStory={session.story.reload}
					/>
					{searchOpen ? (
						<Suspense fallback={null}>
							<PlaySearchBar
								open={searchOpen}
								mode={searchMode}
								onModeChange={setSearchMode}
								onClose={() => setSearchOpen(false)}
								storyId={storyId}
								timelineTick={session.dockTick}
								nodes={session.nodes}
								metaById={session.metaById}
								hasMore={session.path.data?.hasMore === true}
								onLoadOlder={session.loadOlder}
								bookmarks={session.bookmarks}
								checkpoints={md.checkpoints}
								onJumpNode={session.jumpToNode}
								onJumpFloorNo={session.jumpToFloorNo}
								onUpdateBookmarkNote={session.updateFloorBookmarkNote}
								onRemoveBookmark={session.removeFloorBookmark}
								onUpsertCheckpoint={md.handleUpsertCheckpoint}
								onDeleteCheckpoint={md.handleDeleteCheckpoint}
							/>
						</Suspense>
					) : null}
					{szBanner && !isEmptyStoryWelcome ? (
						<aside className="sz-banner" aria-label="开局设定引导">
							<span className="muted">
								开局前可先设定切入点与关系张力，也可直接开始。
							</span>
							<div style={{ display: "flex", gap: 6 }}>
								<button
									type="button"
									className="btn gold sm"
									onClick={() => setSzModalOpen(true)}
								>
									开局设定
								</button>
								<button
									type="button"
									className="btn ghost sm"
									onClick={skipSessionZero}
								>
									跳过
								</button>
							</div>
						</aside>
					) : null}
					{session.compatNotice !== null ? (
						<aside
							className="sz-banner"
							aria-label="兼容扩展提示"
							data-testid="compat-turn-banner"
						>
							<span className="muted">{session.compatNotice.summary}</span>
							<div style={{ display: "flex", gap: 6 }}>
								<button
									type="button"
									className="btn ghost sm"
									onClick={() =>
										session.openContextFull(session.compatNotice?.nodeId ?? "")
									}
								>
									查看组装详情
								</button>
								<button
									type="button"
									className="btn ghost sm"
									onClick={session.dismissCompatNotice}
								>
									忽略
								</button>
							</div>
						</aside>
					) : null}
					{session.stageModeOpen ? (
						<div className="stage-sticky-host">
							<Suspense fallback={null}>
								<StageModeView
									storyId={storyId}
									dockTick={session.dockTick}
									hasWorkflows={
										(session.imageWorkflows.data?.workflows.length ?? 0) > 0
									}
									onClose={() => session.setStageModeOpen(false)}
								/>
							</Suspense>
						</div>
					) : null}
					{session.channelsError !== null ? (
						<output className="setup-banner play-setup-banner" role="alert">
							<span>模型渠道读取失败，暂时无法确认是否已配置写作模型。</span>
							<button
								type="button"
								className="btn gold sm"
								onClick={() => void session.reloadChannels()}
							>
								重试
							</button>
						</output>
					) : null}
					{md.checkpointsError !== null ? (
						<output className="setup-banner play-setup-banner" role="alert">
							<span>{md.checkpointsError}</span>
							<button
								type="button"
								className="btn gold sm"
								onClick={md.retryCheckpoints}
							>
								重试
							</button>
						</output>
					) : null}
					{session.needsModel && !isEmptyStoryWelcome ? (
						<PlayNeedsModelNotice
							storyId={storyId}
							story={session.story.data}
							onOpenTree={() => session.setTreeOpen(true)}
							onJumpFloor6={() => session.jumpToFloorNo(6)}
							onQuickConnectModel={() => md.setConnectModelOpen(true)}
						/>
					) : null}
					<PlayFloorList
						storyId={storyId}
						session={session}
						active={active}
						floorTts={floorTts}
						onOpenSessionZero={() => setSzModalOpen(true)}
						onSkipSessionZero={skipSessionZero}
						showSessionZeroSkip={szBanner}
						onOpenBookmarks={() => openSearchPanel("bookmarks")}
						onQuickConnectModel={() => md.setConnectModelOpen(true)}
						checkpoints={md.checkpoints}
						onUpsertCheckpoint={md.handleUpsertCheckpoint}
						onDeleteCheckpoint={md.handleDeleteCheckpoint}
						onForkStory={handleForkStory}
						onOpenStory={handleOpenStory}
					/>
					<PlayComposer
						storyId={storyId}
						session={session}
						active={active}
						ttsStore={floorTts}
						onOpenSearch={openSearchPanel}
						onOpenReadPrefs={() => setReadPrefsOpen(true)}
						onToggleZen={toggleZenMode}
						onQuickConnectModel={() => md.setConnectModelOpen(true)}
					/>
					<CardBootLauncher
						storyId={storyId}
						active={active}
						firstFloorRaw={session.nodes[0]?.raw ?? ""}
						totalFloors={session.nodes.length}
						hasFirstFloorFrame={
							session.nodes[0] !== undefined &&
							session.rendered.has(session.nodes[0].id)
						}
					/>
				</div>
				{session.dockOpen ? (
					// biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在窗口上处理
					<div
						className="dockscrim"
						aria-hidden="true"
						onClick={() => session.setDockOpen(false)}
					/>
				) : null}
				<div
					ref={session.dockRef}
					className={session.dockOpen ? "dockwrap open" : "dockwrap"}
					data-sheet-tall={md.mobileSheetTall ? "true" : undefined}
				>
					<div
						className="dock-resizer"
						aria-hidden="true"
						onPointerDown={md.startDockResize}
					/>
					<div className="dockclose">
						<button
							type="button"
							className="btn ghost sm"
							aria-pressed={md.mobileSheetTall}
							onClick={() => md.setMobileSheetTall((v) => !v)}
						>
							{md.mobileSheetTall ? "半屏" : "全屏"}
						</button>
						<button
							type="button"
							className="btn ghost sm"
							aria-label="收起停靠栏"
							onClick={() => session.setDockOpen(false)}
						>
							收起 ×
						</button>
					</div>
					<Dock
						storyId={storyId}
						tab={session.dockTab}
						onTab={session.setDockTab}
						tick={session.dockTick}
						externalDock={session.dock.data}
						visible={!effectiveDesktopCollapsed || session.dockOpen}
						expanded={md.dockExpanded}
						onToggleExpanded={() => md.setDockExpanded((v) => !v)}
						onChanged={session.refresh}
						onOpenContextFull={session.openContextFull}
						onOpenSessionZero={() => setSzModalOpen(true)}
						onOpenFullTree={() => {
							md.setDockExpanded(false);
							session.setDockOpen(false);
							session.setTreeOpen(true);
						}}
						backgroundHealth={session.backgroundHealth}
						channels={session.channels}
						branches={session.branches}
						headNodeId={session.tree.data?.headNodeId ?? session.headNodeId}
						markers={md.markers}
						checkpoints={md.checkpoints}
						busy={session.busy}
						replayBusy={session.replayBusy}
						fallbackStartNodeId={session.lastId ?? session.nodes[0]?.id ?? null}
						onJumpToNode={session.jumpToNode}
						onReplay={session.replayBackground}
						onSwitchBranch={session.switchBranch}
						onUpsertCheckpoint={md.handleUpsertCheckpoint}
						onDeleteCheckpoint={md.handleDeleteCheckpoint}
						onRemoveBookmark={session.removeFloorBookmark}
					/>
				</div>
			</div>
			{active && session.treeOpen ? (
				<Suspense fallback={null}>
					<BranchTreeDrawer
						open={session.treeOpen}
						storyId={storyId}
						storyTitle={session.title}
						tree={session.tree.data}
						busy={session.busy}
						checkpoints={md.checkpoints}
						onUpsertCheckpoint={md.handleUpsertCheckpoint}
						onDeleteCheckpoint={md.handleDeleteCheckpoint}
						onForkStory={handleForkStory}
						onOpenStory={handleOpenStory}
						onClose={() => session.setTreeOpen(false)}
						onSelectNode={session.switchBranch}
					/>
				</Suspense>
			) : null}
			{active && session.contextNodeId !== null ? (
				<Suspense fallback={null}>
					<ModalTrapSlot>
						<ContextFullModal
							open
							storyId={storyId}
							nodeId={session.contextNodeId}
							onClose={() => session.setContextNodeId(null)}
							onReinjectChanged={session.refresh}
						/>
					</ModalTrapSlot>
				</Suspense>
			) : null}
			{active && szModalOpen ? (
				<Suspense fallback={null}>
					<ModalTrapSlot>
						<SessionZeroModal
							key={storyId}
							storyId={storyId}
							open={szModalOpen}
							onClose={() => setSzModalOpen(false)}
							onSaved={() => {
								dismissSzBanner();
								session.refresh();
							}}
							onSkipped={dismissSzBanner}
						/>
					</ModalTrapSlot>
				</Suspense>
			) : null}
			{active && md.connectModelOpen ? (
				<Suspense fallback={null}>
					<QuickConnectModelModal
						open
						storyId={storyId}
						initialChannels={session.channels}
						onClose={() => md.setConnectModelOpen(false)}
						onConnected={() => void session.reloadChannels()}
					/>
				</Suspense>
			) : null}
		</section>
	);
}
