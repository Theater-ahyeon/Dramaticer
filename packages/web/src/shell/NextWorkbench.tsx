import type {
	DirectionView,
	SandboxRejectionsView,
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
import {
	NextWorkbenchDiagnosticsSlot,
	NextWorkbenchInspectorSlot,
	NextWorkbenchLedgerSlot,
	NextWorkbenchLivingWorldSlot,
	NextWorkbenchLoreTab,
	NextWorkbenchTimelineActions,
} from "./NextWorkbenchSlots";
import { NEXT_TESTIDS } from "./testids";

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
	readonly onSettingsUpdated?: (next: StorySettings) => void;
	readonly onQuickRepliesMutated?: () => void;
}

/**
 * 统一工作台（U5）：
 * - 桌面端（>=1200px）为右栏面板，移动端（<1200px）为底屉，始终为同一个组件；
 * - 5 签（GLOSSARY.md）：记忆与状态 / 导演 / 时空 / 设定与写作 / 检视器；
 * - 助手抽屉由顶栏/工作台按钮/Ctrl+Shift+A 懒加载呼出；
 * - 技术术语（Trace / Context / Token / Cache / Sandbox）仅允许出现在「检视器」签内。
 */
export const NextWorkbench = memo(function NextWorkbench({
	storyId,
	storyTitle,
	headNodeId,
	open,
	activeTab,
	isDesktop,
	isStreaming,
	settings,
	direction,
	serverVisualStageEnabled,
	onClose,
	onSelectTab,
	onSwitchHead,
	onChangeMode,
	onToggleStateLock,
	onOpenAssistant,
	onOpenDag,
	onSettingsUpdated,
	onQuickRepliesMutated,
}: NextWorkbenchProps) {
	const toast = useToast();

	const [memory, setMemory] = useState<StoryMemoryView | null>(null);
	const [tree, setTree] = useState<StoryTree | null>(null);
	const [lore, setLore] = useState<StoryLoreView | null>(null);
	const [rejections, setRejections] = useState<SandboxRejectionsView | null>(
		null,
	);
	const [loadingTab, setLoadingTab] = useState(false);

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

	if (!open) return null;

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
						<NextWorkbenchLedgerSlot
							storyId={storyId}
							memory={memory}
							isStreaming={isStreaming}
							onRefreshMemory={loadActiveTab}
							onToggleStateLock={onToggleStateLock}
						/>

						<strong>秘密（{memory?.secrets.length ?? 0}）</strong>
						{memory && memory.secrets.length > 0 ? (
							memory.secrets.slice(0, 8).map((sec) => (
								<div
									key={sec.id}
									className="next-card"
									style={{ padding: "8px 10px" }}
								>
									<div>{sec.text}</div>
									<div className="next-muted">
										知情者：{sec.knowers.join("、") || "无人"}
									</div>
								</div>
							))
						) : (
							<p className="next-muted">暂无秘密条目</p>
						)}
					</div>
				) : null}

				{activeTab === "director" ? (
					<div className="next-stack">
						<strong>剧情走向</strong>
						{direction && direction.wants.length > 0 ? (
							direction.wants.map((line) => (
								<div
									key={line.id}
									className="next-card"
									style={{ padding: "8px 10px" }}
								>
									<div>{line.text}</div>
									<div className="next-muted">
										{line.label} · {line.done ? "已达成" : "进行中"}
									</div>
								</div>
							))
						) : (
							<p className="next-muted">暂无想发生的剧情线</p>
						)}
						<strong>开放伏笔与因果线</strong>
						{direction && direction.opens.length > 0 ? (
							direction.opens.map((line) => (
								<div
									key={line.id}
									className="next-card"
									style={{ padding: "8px 10px" }}
								>
									<div>{line.text}</div>
									<div className="next-muted">{line.label}</div>
								</div>
							))
						) : (
							<p className="next-muted">暂无未收伏笔</p>
						)}

						<NextWorkbenchLivingWorldSlot
							storyId={storyId}
							settings={settings}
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
							tree.nodes.slice(-24).map((node) => (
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
						serverVisualStageEnabled={serverVisualStageEnabled}
						onChangeMode={onChangeMode}
						onSettingsUpdated={onSettingsUpdated}
						onQuickRepliesMutated={onQuickRepliesMutated}
					/>
				) : null}

				{/* U5 / U13：技术诊断术语仅在检视器内呈现 */}
				{activeTab === "inspector" ? (
					<div className="next-stack">
						<NextWorkbenchDiagnosticsSlot
							storyId={storyId}
							settings={settings}
							onSettingsUpdated={onSettingsUpdated}
						/>
						<NextWorkbenchInspectorSlot
							storyId={storyId}
							headNodeId={headNodeId}
						/>

						<strong>沙箱拒绝（Sandbox Rejections）</strong>
						{rejections && rejections.rejections.length > 0 ? (
							rejections.rejections.slice(0, 10).map((rej) => (
								<div
									key={rej.id}
									className="next-card"
									style={{ padding: "8px 10px" }}
								>
									<div>
										{rej.kind} · {rej.reason}
									</div>
									<div className="next-muted">{rej.target}</div>
								</div>
							))
						) : (
							<p className="next-muted">当前无沙箱越权或锁拦截记录</p>
						)}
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
