import type {
	ForkStoryResponse,
	StoryCheckpointView,
} from "@dramaticer/protocol";
import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { BackgroundNotice } from "./BackgroundNotice";
import { Dock } from "./Dock";
import { PlayComposer } from "./PlayComposer";
import { PlayFloorList } from "./PlayFloorList";
import { PlayHeader } from "./PlayHeader";
import type { PlaySearchMode } from "./PlaySearchBar";
import { usePaletteCommands } from "./Shell";
import { TLink, errorText, useToast } from "./ui";
import { useFloorTts } from "./useFloorTts";
import { usePlaySession } from "./usePlaySession";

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
const StageModeView = lazy(() =>
	import("./StageModeView").then((m) => ({ default: m.StageModeView })),
);

const DOCK_COLLAPSED_KEY = "dramaticer.dockCollapsed";

function storedDockCollapsed(): boolean {
	try {
		return localStorage.getItem(DOCK_COLLAPSED_KEY) === "1";
	} catch {
		return false;
	}
}

/** 故事页：全高极简阅读画布、顶部吸顶工具栏、底置复合输入台，右侧贴边停靠栏可一键收起进入纯阅读。 */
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
	const [checkpoints, setCheckpoints] = useState<
		Readonly<Record<string, StoryCheckpointView>>
	>({});
	const [checkpointsError, setCheckpointsError] = useState<string | null>(null);
	const [checkpointsTick, setCheckpointsTick] = useState(0);
	const navState = location.state as {
		readonly sessionZeroPrompt?: boolean;
	} | null;
	const [szBanner, setSzBanner] = useState(
		navState?.sessionZeroPrompt === true,
	);
	const [szModalOpen, setSzModalOpen] = useState(false);
	const [desktopDockCollapsed, setDesktopDockCollapsed] =
		useState<boolean>(storedDockCollapsed);
	const [searchOpen, setSearchOpen] = useState(false);
	const [searchMode, setSearchMode] = useState<PlaySearchMode>("search");
	const [readPrefsOpen, setReadPrefsOpen] = useState(false);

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

	const toggleDesktopDock = useCallback(() => {
		setDesktopDockCollapsed((prev) => {
			const next = !prev;
			try {
				localStorage.setItem(DOCK_COLLAPSED_KEY, next ? "1" : "0");
			} catch {
				// 隐私模式仅本次生效。
			}
			return next;
		});
	}, []);

	// 换故事时关闭检索栏与排版浮层，并读取命名存档点。
	// biome-ignore lint/correctness/useExhaustiveDependencies: checkpointsTick 用于失败后手动触发重新读取
	useEffect(() => {
		setSearchOpen(false);
		setReadPrefsOpen(false);
		setCheckpoints({});
		setCheckpointsError(null);
		if (!storyId) return;
		let active = true;
		void api
			.getStoryCheckpoints(storyId)
			.then((res) => {
				if (active) setCheckpoints(res.checkpoints);
			})
			.catch(() => {
				if (active) {
					setCheckpointsError("存档点读取失败，分支树里的存档点可能不全。");
				}
			});
		return () => {
			active = false;
		};
	}, [storyId, checkpointsTick]);

	const handleUpsertCheckpoint = useCallback(
		async (nodeId: string, label: string): Promise<boolean> => {
			try {
				const res = await api.upsertStoryCheckpoint(storyId, { nodeId, label });
				setCheckpoints(res.checkpoints);
				toast(`已保存存档点「${res.checkpoint.label}」`);
				return true;
			} catch (error) {
				toast(errorText(error));
				return false;
			}
		},
		[storyId, toast],
	);

	const handleDeleteCheckpoint = useCallback(
		async (nodeId: string): Promise<boolean> => {
			try {
				const res = await api.deleteStoryCheckpoint(storyId, nodeId);
				setCheckpoints(res.checkpoints);
				toast("已删除存档点");
				return true;
			} catch (error) {
				toast(errorText(error));
				return false;
			}
		},
		[storyId, toast],
	);

	const handleOpenStory = useCallback(
		(nextStoryId: string) => {
			void navigate(`/stories/${encodeURIComponent(nextStoryId)}/play`);
		},
		[navigate],
	);

	const handleForkStory = useCallback(
		async (
			nodeId: string,
			title?: string,
		): Promise<ForkStoryResponse | null> => {
			const res = await api.forkStoryAtNode(
				storyId,
				nodeId,
				title && title.trim().length > 0 ? { title: title.trim() } : {},
			);
			toast(`已分叉为新故事「${res.story.title}」`, {
				label: "打开新故事",
				onClick: () => handleOpenStory(res.story.id),
			});
			return res;
		},
		[storyId, toast, handleOpenStory],
	);

	// 故事页快捷键：Ctrl/Cmd+Shift+F 打开楼层搜索；Alt+B 切换沉浸纯阅读。
	useEffect(() => {
		if (!active) return;
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (
				(event.ctrlKey || event.metaKey) &&
				event.shiftKey &&
				event.key.toLowerCase() === "f"
			) {
				event.preventDefault();
				toggleSearchPanel();
				return;
			}
			if (
				event.altKey &&
				!event.ctrlKey &&
				!event.metaKey &&
				event.key.toLowerCase() === "b"
			) {
				event.preventDefault();
				toggleDesktopDock();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [active, toggleSearchPanel, toggleDesktopDock]);

	usePaletteCommands(
		useCallback(
			() =>
				active
					? [
							{
								label: "搜索本故事楼层 / 跳楼",
								run: () => openSearchPanel("search"),
							},
							{
								label:
									session.bookmarks.length > 0
										? `查看故事书签（${session.bookmarks.length}）`
										: "查看故事书签",
								run: () => openSearchPanel("bookmarks"),
							},
							{
								label: "查看章节与场次目录",
								run: () => openSearchPanel("toc"),
							},
							{
								label: "阅读排版设置（字号 / 行距 / 栏宽 / 字体）",
								run: () => setReadPrefsOpen((v) => !v),
							},
							{
								label: desktopDockCollapsed
									? "展开右侧停靠栏"
									: "切换沉浸纯阅读",
								run: toggleDesktopDock,
							},
						]
					: [],
			[
				active,
				openSearchPanel,
				session.bookmarks.length,
				desktopDockCollapsed,
				toggleDesktopDock,
			],
		),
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
			void navigate(".", { replace: true, state: null });
		}
	};

	const skipSessionZero = () => {
		dismissSzBanner();
		void api.updateSessionZero(storyId, { skipped: true }).catch(() => {});
	};

	// 空白故事首屏由中央欢迎卡片承载唯一校准与模型配置入口，避免同屏出现两套重复横幅。
	const isEmptyStoryWelcome =
		session.nodes.length === 0 &&
		session.path.data !== null &&
		session.streaming === null;

	useEffect(() => {
		const nextState = location.state as {
			readonly sessionZeroPrompt?: boolean;
		} | null;
		setSzBanner(nextState?.sessionZeroPrompt === true);
		setSzModalOpen(false);
	}, [location.state]);

	if (session.path.error !== null) {
		return (
			<div
				className="v4err"
				style={{
					display: "flex",
					alignItems: "center",
					gap: 10,
					flexWrap: "wrap",
				}}
			>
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
			<div className={desktopDockCollapsed ? "play dock-collapsed" : "play"}>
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
						floorCount={session.nodes.length}
						busy={session.busy}
						dockOpen={session.dockOpen}
						desktopDockCollapsed={desktopDockCollapsed}
						writerModelLabel={writerModelLabel}
						mode={session.mode}
						recap={session.dock.data?.recap}
						visualStageEnabled={session.visualStageEnabled}
						stageModeOpen={session.stageModeOpen}
						searchOpen={searchOpen}
						bookmarkCount={session.bookmarks.length}
						readPrefsOpen={readPrefsOpen}
						onToggleStageMode={() =>
							session.setStageModeOpen((value) => !value)
						}
						onToggleDesktopDock={toggleDesktopDock}
						onToggleSearch={toggleSearchPanel}
						onOpenBookmarks={() => openSearchPanel("bookmarks")}
						onToggleReadPrefs={() => {
							setSearchOpen(false);
							setReadPrefsOpen((value) => !value);
						}}
						onCloseReadPrefs={() => setReadPrefsOpen(false)}
						onSwitchBranch={session.switchBranch}
						onOpenTree={() => session.setTreeOpen(true)}
						onOpenDock={() => session.setDockOpen(true)}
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
								onJumpNode={session.jumpToNode}
								onJumpFloorNo={session.jumpToFloorNo}
								onUpdateBookmarkNote={session.updateFloorBookmarkNote}
								onRemoveBookmark={session.removeFloorBookmark}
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
					{checkpointsError !== null ? (
						<output className="setup-banner play-setup-banner" role="alert">
							<span>{checkpointsError}</span>
							<button
								type="button"
								className="btn gold sm"
								onClick={() => setCheckpointsTick((tick) => tick + 1)}
							>
								重试
							</button>
						</output>
					) : null}
					{session.needsModel && !isEmptyStoryWelcome ? (
						<output className="setup-banner play-setup-banner">
							<span>还没有连接写作模型，先配置模型后即可开始对话与推进。</span>
							<TLink className="btn gold sm" to="/settings">
								前往配置模型
							</TLink>
						</output>
					) : null}
					<PlayFloorList
						storyId={storyId}
						session={session}
						floorTts={floorTts}
						onOpenSessionZero={() => setSzModalOpen(true)}
						onSkipSessionZero={skipSessionZero}
						showSessionZeroSkip={szBanner}
						onOpenBookmarks={() => openSearchPanel("bookmarks")}
						checkpoints={checkpoints}
						onUpsertCheckpoint={handleUpsertCheckpoint}
						onDeleteCheckpoint={handleDeleteCheckpoint}
						onForkStory={handleForkStory}
						onOpenStory={handleOpenStory}
					/>
					<PlayComposer
						storyId={storyId}
						session={session}
						ttsStore={floorTts}
						onOpenSearch={openSearchPanel}
						onOpenReadPrefs={() => setReadPrefsOpen(true)}
						onToggleZen={toggleDesktopDock}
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
				>
					<button
						type="button"
						className="dockclose"
						aria-label="收起停靠栏"
						onClick={() => session.setDockOpen(false)}
					>
						收起 ×
					</button>
					<Dock
						storyId={storyId}
						tab={session.dockTab}
						onTab={session.setDockTab}
						tick={session.dockTick}
						externalDock={session.dock.data}
						visible={!desktopDockCollapsed || session.dockOpen}
						onChanged={session.refresh}
						onOpenContextFull={session.openContextFull}
						backgroundHealth={session.backgroundHealth}
						channels={session.channels}
						replayBusy={session.replayBusy}
						fallbackStartNodeId={session.lastId ?? session.nodes[0]?.id ?? null}
						onJumpToNode={session.jumpToNode}
						onReplay={session.replayBackground}
						onSwitchBranch={session.switchBranch}
					/>
				</div>
			</div>
			{session.treeOpen ? (
				<Suspense fallback={null}>
					<BranchTreeDrawer
						open={session.treeOpen}
						storyId={storyId}
						storyTitle={session.title}
						tree={session.tree.data}
						busy={session.busy}
						checkpoints={checkpoints}
						onUpsertCheckpoint={handleUpsertCheckpoint}
						onDeleteCheckpoint={handleDeleteCheckpoint}
						onForkStory={handleForkStory}
						onOpenStory={handleOpenStory}
						onClose={() => session.setTreeOpen(false)}
						onSelectNode={session.switchBranch}
					/>
				</Suspense>
			) : null}
			{session.contextNodeId !== null ? (
				<Suspense fallback={null}>
					<ContextFullModal
						open
						storyId={storyId}
						nodeId={session.contextNodeId}
						onClose={() => session.setContextNodeId(null)}
						onReinjectChanged={session.refresh}
					/>
				</Suspense>
			) : null}
			{szModalOpen ? (
				<Suspense fallback={null}>
					<SessionZeroModal
						key={storyId}
						storyId={storyId}
						open={szModalOpen}
						onClose={() => setSzModalOpen(false)}
						onSaved={() => {
							dismissSzBanner();
							session.refresh();
						}}
						onSkipped={() => {
							dismissSzBanner();
						}}
					/>
				</Suspense>
			) : null}
		</section>
	);
}
