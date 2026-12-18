import type {
	DirectionEditRequest,
	DirectionView,
	SandboxRejectionView,
	SandboxRejectionsView,
	StoryCompatDiagnosticView,
	StoryLoreView,
	StoryMemoryView,
	StorySettings,
	StoryTree,
	WritingMode,
} from "@dramaticer/protocol";
import { memo, useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useOverlay } from "../lib/overlay-stack";
import type { WorkbenchTab } from "../lib/shell-store";
import { useToast } from "../lib/toast";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import { NextEpistemicMatrix } from "./NextEpistemicMatrix";
import { NextLedgerPanel } from "./NextLedgerPanel";
import { NextWorkbenchSceneControl } from "./NextWorkbenchSceneControl";
import {
	NextWorkbenchDiagnosticsSlot,
	NextWorkbenchInspectorSlot,
	NextWorkbenchLivingWorldSlot,
	NextWorkbenchLoreTab,
	NextWorkbenchTimelineActions,
} from "./NextWorkbenchSlots";
import { NEXT_TESTIDS } from "./testids";

function groupRejections(records: readonly SandboxRejectionView[]) {
	const groups = new Map<
		string,
		{ record: SandboxRejectionView; count: number }
	>();
	for (const record of records) {
		const { kind, renderer, nodeId, reason, target } = record;
		const key = JSON.stringify([kind, renderer, nodeId, reason, target]);
		const group = groups.get(key);
		if (group) group.count += 1;
		else groups.set(key, { record, count: 1 });
	}
	return Array.from(groups.values());
}

export const WORKBENCH_TABS: readonly {
	readonly id: WorkbenchTab;
	readonly label: string;
}[] = [
	{ id: "memory", label: "记忆与状态" },
	{ id: "director", label: "导演" },
	{ id: "timeline", label: "时空" },
	{ id: "lore", label: "设定与写作" },
	{ id: "inspector", label: "检视器" },
];

export interface NextWorkbenchProps {
	readonly storyId: string;
	readonly storyTitle?: string;
	readonly headNodeId: string | null;
	readonly open: boolean;
	readonly activeTab: WorkbenchTab;
	readonly isDesktop: boolean;
	readonly isStreaming: boolean;
	readonly settings: StorySettings | null;
	readonly direction: DirectionView | null;
	readonly plugins?: readonly {
		readonly id: string;
		readonly enabled: boolean;
	}[];
	readonly serverVisualStageEnabled?: boolean;
	readonly onClose: () => void;
	readonly onSelectTab: (tab: WorkbenchTab) => void;
	readonly onSwitchHead: (nodeId: string) => void;
	readonly onChangeMode: (mode: WritingMode) => void;
	readonly onToggleStateLock: (item: {
		readonly path: readonly string[];
		readonly value: unknown;
		readonly nextLocked: boolean;
		readonly editRevision?: number;
	}) => Promise<void>;
	readonly onOpenAssistant?: () => void;
	readonly onOpenDag?: (
		nodeId?: string | null,
		mode?: "inspect" | "compare" | "replay",
	) => void;
	readonly onProfileUpdated?: (view: StoryCompatDiagnosticView) => void;
	readonly onSettingsUpdated?: (next: StorySettings) => void;
	readonly onQuickRepliesMutated?: () => void;
}

/**
 * 统一工作台（U5 + Stage 2 去截断与全可编辑升级）：
 * - 桌面端（>=1200px）为右栏面板，移动端（<1200px）为底屉，始终为同一个组件；
 * - 5 签（GLOSSARY.md）：记忆与状态 / 导演 / 时空 / 设定与写作 / 检视器；
 * - 记忆签接入二维台账矩阵与秘密知情边界矩阵，导演/设定签全量展示并支持直连后端写接口；
 * - 技术术语（Trace / Context / Token / Cache / Sandbox）仅允许出现在「检视器」签内。
 */
export const NextWorkbench = memo(function NextWorkbench({
	storyId,
	storyTitle,
	headNodeId,
	open,
	activeTab,
	isDesktop: desktopViewport,
	isStreaming,
	settings,
	direction,
	plugins,
	serverVisualStageEnabled,
	onClose,
	onSelectTab,
	onSwitchHead,
	onChangeMode,
	onToggleStateLock,
	onOpenAssistant,
	onOpenDag,
	onSettingsUpdated,
	onProfileUpdated,
	onQuickRepliesMutated,
}: NextWorkbenchProps) {
	// 原卡占据右侧时，工作台沿用抽屉，避免把左侧正文挤成第三栏。
	const isDesktop =
		useStorySandboxHost().openMode !== "split" && desktopViewport;
	const toast = useToast();

	const [memory, setMemory] = useState<StoryMemoryView | null>(null);
	const [directionState, setDirectionState] = useState<DirectionView | null>(
		direction,
	);
	const [wantDraft, setWantDraft] = useState("");
	const [directorBusy, setDirectorBusy] = useState(false);
	const [tree, setTree] = useState<StoryTree | null>(null);
	const [lore, setLore] = useState<StoryLoreView | null>(null);
	const [rejections, setRejections] = useState<SandboxRejectionsView | null>(
		null,
	);
	const [loadingTab, setLoadingTab] = useState(false);

	useEffect(() => {
		setDirectionState(direction);
	}, [direction]);

	// 移动端底屉登记到 OverlayStack，Esc 优先关闭顶层抽屉。
	useOverlay({
		id: "next-workbench-drawer",
		open: open && !isDesktop,
		onClose,
		kind: "drawer",
	});

	const loadActiveTab = useCallback(async () => {
		if (!open || !storyId) return;
		setLoadingTab(true);
		try {
			if (activeTab === "memory") {
				const mem = await api.getStoryMemory(storyId);
				setMemory(mem);
			} else if (activeTab === "timeline") {
				// 仅在打开「时空」签时懒加载分支树，避免 Play 首屏与单轮期间产生 /tree 请求。
				const t = await api.getTreeLazy(storyId);
				setTree(t);
			} else if (activeTab === "lore") {
				const l = await api.getLore(storyId);
				setLore(l);
			} else if (activeTab === "inspector") {
				const rej = await api.getSandboxRejections(storyId);
				setRejections(rej);
			}
		} catch (err) {
			toast(err instanceof Error ? err.message : "加载工作台数据失败");
		} finally {
			setLoadingTab(false);
		}
	}, [open, storyId, activeTab, toast]);

	useEffect(() => {
		void loadActiveTab();
	}, [loadActiveTab]);

	const handleJumpToFloor = useCallback(
		(nodeId: string, floorNo: number) => {
			if (typeof document !== "undefined") {
				const target = document.querySelector(
					`[data-testid="${NEXT_TESTIDS.floorItemPrefix}${nodeId}"]`,
				);
				if (target && typeof target.scrollIntoView === "function") {
					target.scrollIntoView({ behavior: "smooth", block: "center" });
					toast(`已定位至第 ${floorNo} 楼`);
					return;
				}
			}
			onSwitchHead(nodeId);
			toast(`已切换至出处第 ${floorNo} 楼`);
		},
		[onSwitchHead, toast],
	);

	const runDirectionEdit = useCallback(
		async (req: DirectionEditRequest, successMsg: string) => {
			if (!storyId || directorBusy) return;
			setDirectorBusy(true);
			try {
				const res = await api.editDirection(storyId, req);
				setDirectionState(res.view);
				toast(successMsg);
			} catch (err) {
				toast(err instanceof Error ? err.message : "更新剧情走向失败");
			} finally {
				setDirectorBusy(false);
			}
		},
		[directorBusy, storyId, toast],
	);

	const handleAddWant = () => {
		const clean = wantDraft.trim();
		if (!clean) return;
		void runDirectionEdit(
			{ op: "add-want", text: clean },
			"已新增想发生的剧情线",
		).then(() => setWantDraft(""));
	};

	if (!open) return null;

	const currentDirection = directionState ?? direction;

	const content = (
		<aside
			className="next-workbench"
			data-layout={isDesktop ? "panel" : "drawer"}
			aria-label="工作台"
			data-testid={NEXT_TESTIDS.workbench}
		>
			<div className="next-workbench-head">
				<strong>工作台</strong>
				<div className="next-row">
					{onOpenAssistant !== undefined ? (
						<button
							type="button"
							className="next-btn"
							data-testid={NEXT_TESTIDS.workbenchOpenAssistantBtn}
							onClick={onOpenAssistant}
						>
							打开写作助手
						</button>
					) : null}
					<button
						type="button"
						className="next-btn next-btn-ghost"
						data-testid={NEXT_TESTIDS.workbenchCloseBtn}
						onClick={onClose}
					>
						收起
					</button>
				</div>
			</div>

			<div className="next-tabs" role="tablist" aria-label="工作台标签">
				{WORKBENCH_TABS.map((tab) => (
					<button
						key={tab.id}
						type="button"
						role="tab"
						className="next-tab"
						aria-selected={activeTab === tab.id}
						data-testid={`${NEXT_TESTIDS.workbenchTabPrefix}${tab.id}`}
						onClick={() => onSelectTab(tab.id)}
					>
						{tab.label}
					</button>
				))}
			</div>

			<div
				className="next-workbench-body"
				role="tabpanel"
				data-testid={`${NEXT_TESTIDS.workbenchPanelPrefix}${activeTab}`}
			>
				{loadingTab ? <p className="next-muted">加载中…</p> : null}

				{activeTab === "memory" ? (
					<div className="next-stack">
						<div data-testid={NEXT_TESTIDS.workbenchLedgerSlot}>
							<NextLedgerPanel
								key={storyId}
								storyId={storyId}
								memory={memory}
								isStreaming={isStreaming}
								onRefreshMemory={loadActiveTab}
								onJumpToFloor={handleJumpToFloor}
								onToggleStateLock={onToggleStateLock}
							/>
						</div>

						<NextEpistemicMatrix
							storyId={storyId}
							memory={memory}
							onRefreshMemory={loadActiveTab}
							onJumpToFloor={handleJumpToFloor}
						/>
					</div>
				) : null}

				{activeTab === "director" ? (
					<div className="next-stack">
						<strong>剧情走向（{currentDirection?.wants.length ?? 0}）</strong>
						<div className="next-row">
							<input
								type="text"
								className="next-input"
								style={{ flex: 1 }}
								aria-label="新增想发生的剧情线"
								placeholder="写下想发生的剧情线…"
								disabled={directorBusy}
								value={wantDraft}
								data-testid={NEXT_TESTIDS.wbDirectorAddWantInput}
								onChange={(e) => setWantDraft(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter") handleAddWant();
								}}
							/>
							<button
								type="button"
								className="next-btn next-btn-primary"
								disabled={directorBusy || !wantDraft.trim()}
								data-testid={NEXT_TESTIDS.wbDirectorAddWantBtn}
								onClick={handleAddWant}
							>
								新增
							</button>
						</div>
						{currentDirection && currentDirection.wants.length > 0 ? (
							currentDirection.wants.map((line) => (
								<div
									key={line.id}
									className="next-card next-row"
									style={{
										padding: "8px 10px",
										justifyContent: "space-between",
										gap: "8px",
									}}
								>
									<div style={{ minWidth: 0, flex: 1 }}>
										<div>{line.text}</div>
										<div className="next-muted">
											{line.label} · {line.done ? "已达成" : "进行中"}
											{line.locked ? " · 已锁定" : ""}
										</div>
									</div>
									<div
										className="next-row"
										style={{ flexShrink: 0, gap: "4px" }}
									>
										<button
											type="button"
											className={
												line.locked ? "next-btn next-btn-primary" : "next-btn"
											}
											disabled={directorBusy}
											data-testid={`${NEXT_TESTIDS.wbDirectorLockWantPrefix}${line.id}`}
											onClick={() =>
												void runDirectionEdit(
													{
														op: "lock-want",
														id: line.id,
														locked: !line.locked,
													},
													line.locked ? "已解除剧情线锁定" : "已锁定该剧情线",
												)
											}
										>
											{line.locked ? "解锁" : "锁定"}
										</button>
										<button
											type="button"
											className="next-btn next-btn-ghost"
											disabled={directorBusy}
											data-testid={`${NEXT_TESTIDS.wbDirectorDeleteWantPrefix}${line.id}`}
											onClick={() =>
												void runDirectionEdit(
													{ op: "delete-want", id: line.id },
													"已移除该剧情线",
												)
											}
										>
											移除
										</button>
									</div>
								</div>
							))
						) : (
							<p className="next-muted">暂无想发生的剧情线</p>
						)}

						<strong>
							开放伏笔与因果线（{currentDirection?.opens.length ?? 0}）
						</strong>
						{currentDirection && currentDirection.opens.length > 0 ? (
							currentDirection.opens.map((line) => (
								<div
									key={line.id}
									className="next-card next-row"
									style={{
										padding: "8px 10px",
										justifyContent: "space-between",
										gap: "8px",
									}}
								>
									<div style={{ minWidth: 0, flex: 1 }}>
										<div>{line.text}</div>
										<div className="next-muted">{line.label}</div>
									</div>
									<button
										type="button"
										className="next-btn"
										disabled={directorBusy}
										data-testid={`${NEXT_TESTIDS.wbDirectorCloseOpenPrefix}${line.id}`}
										onClick={() =>
											void runDirectionEdit(
												{ op: "close-open", id: line.id },
												"已收束该伏笔",
											)
										}
									>
										收束
									</button>
								</div>
							))
						) : (
							<p className="next-muted">暂无未收伏笔</p>
						)}

						<NextWorkbenchSceneControl headNodeId={headNodeId} />

						<NextWorkbenchLivingWorldSlot
							storyId={storyId}
							settings={settings}
							plugins={plugins}
						/>
					</div>
				) : null}

				{activeTab === "timeline" ? (
					<div className="next-stack">
						<strong>时空分支（{tree?.nodes.length ?? 0} 楼）</strong>
						<NextWorkbenchTimelineActions
							headNodeId={headNodeId}
							nodeCount={tree?.nodes.length ?? 0}
							onOpenDag={onOpenDag}
						/>
						{tree && tree.nodes.length > 0 ? (
							tree.nodes.map((node) => (
								<button
									key={node.id}
									type="button"
									className="next-push-item"
									onClick={() => onSwitchHead(node.id)}
								>
									<span className="next-badge">
										{node.id === headNodeId
											? "当前"
											: node.role === "user"
												? "你"
												: "叙事"}
									</span>
									<span>{node.preview.slice(0, 48)}</span>
								</button>
							))
						) : (
							<p className="next-muted">尚未产生楼层分支</p>
						)}
					</div>
				) : null}

				{activeTab === "lore" ? (
					<NextWorkbenchLoreTab
						storyId={storyId}
						storyTitle={storyTitle}
						settings={settings}
						lore={lore}
						plugins={plugins}
						serverVisualStageEnabled={serverVisualStageEnabled}
						onChangeMode={onChangeMode}
						onSettingsUpdated={onSettingsUpdated}
						onQuickRepliesMutated={onQuickRepliesMutated}
						onRefreshLore={loadActiveTab}
					/>
				) : null}

				{/* U5 / U13：技术诊断术语仅在检视器内呈现 */}
				{activeTab === "inspector" ? (
					<div className="next-stack">
						<NextWorkbenchDiagnosticsSlot
							storyId={storyId}
							onProfileUpdated={onProfileUpdated}
							settings={settings}
							onSettingsUpdated={onSettingsUpdated}
						/>
						<NextWorkbenchInspectorSlot
							storyId={storyId}
							headNodeId={headNodeId}
							onRerolled={onSwitchHead}
						/>

						<section
							className="next-stack next-sandbox-rejections"
							aria-label="沙箱拒绝"
							data-testid={NEXT_TESTIDS.wbSandboxRejections}
						>
							<strong>
								沙箱拒绝（Sandbox Rejections ·{" "}
								{rejections?.rejections.length ?? 0}）
							</strong>
							{rejections && rejections.rejections.length > 0 ? (
								groupRejections(rejections.rejections).map(
									({ record: rej, count }) => (
										<div key={rej.id}>
											<div>
												{rej.kind} · {rej.reason}
												{count > 1 ? ` · ${count} 次` : null}
											</div>
											<div className="next-muted">{rej.target}</div>
										</div>
									),
								)
							) : (
								<p className="next-muted">当前无沙箱越权或锁拦截记录</p>
							)}
						</section>
					</div>
				) : null}
			</div>
		</aside>
	);

	if (isDesktop) return content;

	return (
		<div
			className="next-workbench-backdrop"
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
			onKeyDown={(event) => {
				if (event.key === "Escape") onClose();
			}}
		>
			{content}
		</div>
	);
});
