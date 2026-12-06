import { Suspense, lazy, useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { BackgroundNotice } from "./BackgroundNotice";
import { Dock } from "./Dock";
import { PlayComposer } from "./PlayComposer";
import { PlayFloorList } from "./PlayFloorList";
import { PlayHeader } from "./PlayHeader";
import { SessionZeroModal } from "./SessionZeroModal";
import { TLink } from "./ui";
import { usePlaySession } from "./usePlaySession";

const BranchTreeDrawer = lazy(() =>
	import("./BranchTreeDrawer").then((m) => ({ default: m.BranchTreeDrawer })),
);
const ContextFullModal = lazy(() =>
	import("./ContextFullModal").then((m) => ({ default: m.ContextFullModal })),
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
export function Play() {
	const { storyId = "" } = useParams();
	const location = useLocation();
	const navigate = useNavigate();
	const session = usePlaySession(storyId);
	const navState = location.state as {
		readonly sessionZeroPrompt?: boolean;
	} | null;
	const [szBanner, setSzBanner] = useState(
		navState?.sessionZeroPrompt === true,
	);
	const [szModalOpen, setSzModalOpen] = useState(false);
	const [desktopDockCollapsed, setDesktopDockCollapsed] =
		useState<boolean>(storedDockCollapsed);

	const toggleDesktopDock = () => {
		setDesktopDockCollapsed((prev) => {
			const next = !prev;
			try {
				localStorage.setItem(DOCK_COLLAPSED_KEY, next ? "1" : "0");
			} catch {
				// 隐私模式仅本次生效。
			}
			return next;
		});
	};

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
						onToggleStageMode={() =>
							session.setStageModeOpen((value) => !value)
						}
						onToggleDesktopDock={toggleDesktopDock}
						onSwitchBranch={session.switchBranch}
						onOpenTree={() => session.setTreeOpen(true)}
						onOpenDock={() => session.setDockOpen(true)}
						onReloadStory={session.story.reload}
					/>
					{szBanner ? (
						<aside className="sz-banner" aria-label="开局校准引导">
							<span className="muted">
								可先花 30 秒校准开局切入点与关系张力，也可直接开演。
							</span>
							<div style={{ display: "flex", gap: 6 }}>
								<button
									type="button"
									className="btn gold sm"
									onClick={() => setSzModalOpen(true)}
								>
									30 秒开局校准
								</button>
								<button
									type="button"
									className="btn ghost sm"
									onClick={() => {
										dismissSzBanner();
										void api
											.updateSessionZero(storyId, { skipped: true })
											.catch(() => {});
									}}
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
					) : null}
					{session.needsModel ? (
						<output className="setup-banner play-setup-banner">
							<span>还没有连接写作模型，先配置模型后即可开始对话与推进。</span>
							<TLink className="btn gold sm" to="/settings">
								去连接模型
							</TLink>
						</output>
					) : null}
					<PlayFloorList
						storyId={storyId}
						session={session}
						onOpenSessionZero={() => setSzModalOpen(true)}
					/>
					<PlayComposer storyId={storyId} session={session} />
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
						tree={session.tree.data}
						busy={session.busy}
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
		</section>
	);
}
