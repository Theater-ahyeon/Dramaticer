import { parseLocalizedLedgerValue } from "@dramaticer/core/ledger-labels";
import type {
	BackgroundHealthView,
	ChannelsView,
	ContextBreakdownResponse,
	JsonValue,
	ReplayMode,
	StoryCheckpointView,
	StoryDockView,
} from "@dramaticer/protocol";
import { Suspense, lazy, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import { DockHealthBar } from "./DockHealthBar";
import { SideStageBranchPanel } from "./SideStageBranchPanel";
import { SideStageWorldPanel } from "./SideStageWorldPanel";
import type { BranchOption } from "./branch-tree";
import type { NodeMarker } from "./play-bookmarks";
import { useShellActions } from "./shell-actions";
import {
	formatTokens,
	sp,
	useAct,
	useHorizontalScrollAffordance,
	useLoad,
} from "./ui";

const DirectionPanel = lazy(() =>
	import("./Direction").then((m) => ({ default: m.DirectionPanel })),
);

export type DockTab = "world" | "dir" | "branch" | "stage" | "mem" | "ctx";

export type SideStagePrimaryTab = "world" | "dir" | "branch";

/** 将历史 DockTab 值收敛到 SideStage 三大核心页签。 */
export function normalizeSideStageTab(tab: DockTab): SideStagePrimaryTab {
	if (tab === "dir") return "dir";
	if (tab === "branch") return "branch";
	return "world";
}

type ContextBreakdownItem = NonNullable<
	ContextBreakdownResponse["breakdown"]
>["categories"][number]["items"][number];

function contextHref(base: string, item: ContextBreakdownItem): string {
	const source = item.source;
	switch (source.kind) {
		case "lore":
			return `${base}/lore?entry=${encodeURIComponent(source.id)}`;
		case "wiki":
			return `${base}/memory?tab=wiki&page=${encodeURIComponent(source.id)}`;
		case "state":
			return `${base}/memory?tab=state&focus=${encodeURIComponent(source.target)}`;
		case "summary":
			return `${base}/memory?tab=line&focus=${encodeURIComponent(source.id)}`;
		case "pref":
			return `${base}/memory?tab=rule&focus=${encodeURIComponent(source.id)}`;
		case "outline":
			return `${base}/outline?focus=${encodeURIComponent(source.id)}`;
		case "floor":
		case "scene":
			return `${base}/play?node=${encodeURIComponent(source.nodeId)}`;
		case "card":
			return `${base}/prefs?tab=adv`;
		case "extension":
			if (
				source.pluginId === "native.canon" &&
				source.meta?.eventId !== undefined
			) {
				return `${base}/memory?tab=canon&event=${String(source.meta.eventId)}`;
			}
			return `${base}/${item.page}${item.tab === null ? "" : `?tab=${item.tab}`}`;
		case "codex":
			return `${base}/lore?codex=${encodeURIComponent(source.section)}&focus=${encodeURIComponent(source.id)}`;
		default:
			return `${base}/${item.page}${item.tab === null ? "" : `?tab=${item.tab}`}`;
	}
}

const CTX_COLOR: Record<string, string> = {
	pref: "--ctx-pref",
	timeline: "--ctx-timeline",
	raw: "--ctx-raw",
	state: "--ctx-state",
	record: "--ctx-record",
	wiki: "--ctx-wiki",
	lore: "--ctx-lore",
	director: "--ctx-director",
	other: "--ctx-other",
};

/** 故事页唯一右屉容器（SideStage）：世界、导演、分支三合一，互斥直达助手与原卡界面，支持一键全屏展开。 */
export function Dock({
	storyId,
	tab,
	onTab,
	tick,
	visible = true,
	expanded = false,
	onToggleExpanded,
	onChanged,
	onOpenContextFull,
	onOpenSessionZero,
	onOpenFullTree,
	backgroundHealth,
	channels: externalChannels,
	externalDock,
	branches = [],
	headNodeId = null,
	markers = [],
	checkpoints,
	busy = false,
	replayBusy = false,
	fallbackStartNodeId = null,
	onJumpToNode,
	onReplay,
	onSwitchBranch,
	onUpsertCheckpoint,
	onDeleteCheckpoint,
	onRemoveBookmark,
}: {
	readonly storyId: string;
	readonly tab: DockTab;
	readonly onTab: (tab: DockTab) => void;
	readonly tick: number;
	readonly visible?: boolean;
	readonly expanded?: boolean;
	readonly onToggleExpanded?: () => void;
	readonly onChanged: () => void;
	readonly onOpenContextFull?: (nodeId: string | null) => void;
	readonly onOpenSessionZero?: () => void;
	readonly onOpenFullTree?: () => void;
	readonly backgroundHealth?: BackgroundHealthView | null;
	readonly channels?: ChannelsView | null;
	readonly externalDock?: StoryDockView | null;
	readonly branches?: readonly BranchOption[];
	readonly headNodeId?: string | null;
	readonly markers?: readonly NodeMarker[];
	readonly checkpoints?: Readonly<Record<string, StoryCheckpointView>>;
	readonly busy?: boolean;
	readonly replayBusy?: boolean;
	readonly fallbackStartNodeId?: string | null;
	readonly onJumpToNode?: (nodeId: string) => void;
	readonly onReplay?: (mode: ReplayMode, startNodeId?: string) => void;
	readonly onSwitchBranch?: (branchHeadId: string) => void;
	readonly onUpsertCheckpoint?: (
		nodeId: string,
		label: string,
	) => Promise<boolean>;
	readonly onDeleteCheckpoint?: (nodeId: string) => Promise<boolean>;
	readonly onRemoveBookmark?: (nodeId: string) => void;
}) {
	const act = useAct();
	const shellActions = useShellActions();
	const sandboxHost = useStorySandboxHost();
	const activeTab = normalizeSideStageTab(tab);
	const tabsRef = useHorizontalScrollAffordance<HTMLDivElement>(activeTab);
	const [ctxOpen, setCtxOpen] = useState(tab === "ctx");

	useEffect(() => {
		if (tab === "ctx") setCtxOpen(true);
	}, [tab]);

	const memory = useLoad<StoryDockView | null>(
		() =>
			externalDock !== undefined
				? Promise.resolve(externalDock)
				: visible && activeTab === "world"
					? api.get<StoryDockView>(sp(storyId, "/dock"))
					: Promise.resolve(null),
		[storyId, tick, visible, activeTab, externalDock],
	);
	const context = useLoad<ContextBreakdownResponse | null>(
		() =>
			visible && activeTab === "world" && ctxOpen
				? api.get<ContextBreakdownResponse>(sp(storyId, "/context"))
				: Promise.resolve(null),
		[storyId, tick, visible, activeTab, ctxOpen],
	);
	const fetchedChannels = useLoad<ChannelsView | null>(
		() =>
			externalChannels !== undefined
				? Promise.resolve(externalChannels)
				: api.getChannels().catch(() => null),
		[storyId, externalChannels],
	);
	const channelsData =
		externalChannels !== undefined ? externalChannels : fetchedChannels.data;
	const [category, setCategory] = useState<string | null>(null);
	const writerAlias = channelsData?.roles.writer ?? null;
	const writerModel =
		writerAlias === null
			? null
			: (channelsData?.models.find((m) => m.alias === writerAlias) ?? null);
	const writerChannel =
		writerModel === null
			? null
			: (channelsData?.channels.find((c) => c.id === writerModel.channels[0]) ??
				null);

	const categories = context.data?.breakdown?.categories ?? [];
	const catTotal = categories.reduce((sum, item) => sum + item.tokens, 0);
	const breakdown = context.data?.breakdown ?? null;
	const budgetPct =
		breakdown !== null && breakdown.budgetTokens > 0
			? Math.min(
					100,
					Math.round((breakdown.totalTokens / breakdown.budgetTokens) * 100),
				)
			: null;
	useEffect(() => {
		if (categories.length === 0) return;
		if (category === null || !categories.some((item) => item.id === category)) {
			setCategory(categories[0]?.id ?? null);
		}
	}, [category, categories]);

	const base = `/stories/${encodeURIComponent(storyId)}`;
	const active =
		categories.find((item) => item.id === category) ?? categories[0] ?? null;

	const commitState = async (
		path: readonly string[],
		prevValue: JsonValue,
		nextText: string,
	) => {
		await act(
			() =>
				api.updateMemoryState(storyId, {
					path: [...path],
					value: parseLocalizedLedgerValue(
						nextText,
						path,
						prevValue,
					) as JsonValue,
				}),
			() => {
				memory.reload();
				onChanged();
			},
		);
	};

	const contextSection = (
		<details
			className="advanced"
			open={ctxOpen}
			onToggle={(ev) => setCtxOpen(ev.currentTarget.open)}
		>
			<summary className="label">
				<span>本轮上下文与模型</span>
				<span className="muted" style={{ fontSize: 12 }}>
					{writerModel ? writerModel.id : "未选模型"}
					{budgetPct === null ? "" : ` · ${budgetPct}%`}
				</span>
			</summary>
			<div style={{ paddingTop: 6 }}>
				<div className="ctxhead-acts" style={{ marginBottom: 8 }}>
					{(context.data?.droppedCount ?? 0) > 0 ? (
						<span className="pill mute">
							未带入 {context.data?.droppedCount}
						</span>
					) : null}
					{breakdown === null ? null : (
						<span className="num">
							共 {formatTokens(breakdown.totalTokens)} 字量
							{budgetPct === null ? "" : ` · 占预算 ${budgetPct}%`}
						</span>
					)}
					{onOpenContextFull === undefined ? null : (
						<button
							type="button"
							className="btn ghost sm"
							disabled={
								context.data?.nodeId === null ||
								context.data?.nodeId === undefined
							}
							onClick={() => onOpenContextFull(context.data?.nodeId ?? null)}
						>
							查看上下文全文
						</button>
					)}
				</div>
				{context.error !== null ? (
					<div className="v4err">
						<span>{context.error}</span>
						<button
							type="button"
							className="btn ghost sm"
							onClick={context.reload}
						>
							重试
						</button>
					</div>
				) : context.loading && context.data === null ? (
					<p className="muted" style={{ fontSize: 13 }}>
						正在读取上下文…
					</p>
				) : context.data !== null && context.data.breakdown === null ? (
					<p className="v4empty" style={{ padding: 0 }}>
						暂无
					</p>
				) : null}
				<div className="ctx-model-badge">
					<span className="muted">当前正文模型</span>
					<Link
						to={`/settings?returnTo=${encodeURIComponent(`${base}/play`)}`}
						className="pill"
						style={{ textDecoration: "none" }}
					>
						{writerModel
							? `${writerModel.id}${writerChannel ? ` · ${writerChannel.id}` : ""}`
							: "未设置模型"}
					</Link>
				</div>
				{categories.length === 0 ? null : (
					<>
						<div className="ctxbar">
							{categories.map((item) => {
								const pct =
									catTotal > 0 ? Math.round((item.tokens / catTotal) * 100) : 0;
								return (
									<button
										type="button"
										key={item.id}
										style={{
											flex: Math.max(item.tokens, 1),
											background: `var(${CTX_COLOR[item.id] ?? "--soft"})`,
										}}
										title={`${item.label}（${pct}%）`}
										aria-label={`${item.label} ${pct}%`}
										aria-pressed={item.id === active?.id}
										onClick={() => setCategory(item.id)}
									/>
								);
							})}
						</div>
						<div className="ctxlegend" aria-label="上下文分类图例">
							{categories.map((item) => {
								const pct =
									catTotal > 0 ? Math.round((item.tokens / catTotal) * 100) : 0;
								return (
									<button
										type="button"
										key={item.id}
										className="legenditem"
										data-active={item.id === active?.id || undefined}
										aria-pressed={item.id === active?.id}
										onClick={() => setCategory(item.id)}
									>
										<i
											style={{
												background: `var(${CTX_COLOR[item.id] ?? "--soft"})`,
											}}
										/>
										<span>{item.label}</span>
										<span className="num">
											{formatTokens(item.tokens)} · {pct}%
										</span>
									</button>
								);
							})}
						</div>
					</>
				)}
				{active === null ? null : (
					<div className="rows ctxitems">
						<div>
							<span>
								<b>{active.label}</b>
							</span>
						</div>
						{active.items.map((item, index) => (
							<div key={`${item.label}-${index}`}>
								<span>{item.label}</span>
								<span>
									<Link
										className="btn ghost sm"
										style={{ textDecoration: "none" }}
										to={contextHref(base, item)}
									>
										去修改 ›
									</Link>
								</span>
							</div>
						))}
					</div>
				)}
			</div>
		</details>
	);

	return (
		<aside className="dock" id="dock" data-sidestage="true">
			<div className="dock-bar">
				<div className="tabs dock-tabs" role="tablist" ref={tabsRef}>
					{(
						[
							["world", "世界"],
							["dir", "导演"],
							["branch", "分支"],
						] as const
					).map(([id, label]) => (
						<button
							type="button"
							role="tab"
							key={id}
							aria-selected={activeTab === id}
							onClick={() => onTab(id)}
						>
							{label}
						</button>
					))}
					<button
						type="button"
						className="dock-tab-action"
						title="打开 AI 助手（互斥切换）"
						onClick={() => {
							window.dispatchEvent(new Event("dramaticer:sidestage-exclusive"));
							shellActions.openAssistant();
						}}
					>
						助手
					</button>
					{sandboxHost.enabled ? (
						<button
							type="button"
							className="dock-tab-action"
							aria-pressed={sandboxHost.openMode !== "closed"}
							title="切换原卡交互界面"
							onClick={() => {
								if (sandboxHost.openMode !== "closed") {
									sandboxHost.closeHost();
								} else {
									window.dispatchEvent(
										new Event("dramaticer:sidestage-exclusive"),
									);
									sandboxHost.openHost();
								}
							}}
						>
							原卡
						</button>
					) : null}
				</div>
				{onToggleExpanded ? (
					<button
						type="button"
						className="btn ghost sm dock-expand-btn"
						aria-label={expanded ? "退出工作台全屏" : "全屏展开工作台"}
						aria-pressed={expanded}
						title={expanded ? "还原右屉宽度（Esc）" : "一键全屏展开"}
						onClick={onToggleExpanded}
					>
						{expanded ? "⤡" : "⤢"}
					</button>
				) : null}
			</div>
			<div className="dock-scroll">
				{activeTab === "world" ? (
					<SideStageWorldPanel
						storyId={storyId}
						tick={tick}
						visible={visible}
						memory={{
							data: externalDock !== undefined ? externalDock : memory.data,
							loading: externalDock !== undefined ? false : memory.loading,
							error: externalDock !== undefined ? null : memory.error,
							reload: memory.reload,
						}}
						contextSection={contextSection}
						onCommitState={commitState}
						onReloadMemory={memory.reload}
					/>
				) : null}
				{activeTab === "dir" ? (
					<div className="sec">
						<Suspense fallback={<p className="muted">正在读取导演面板…</p>}>
							<DirectionPanel
								storyId={storyId}
								compact
								tick={tick}
								onChanged={onChanged}
								onOpenSessionZero={onOpenSessionZero}
							/>
						</Suspense>
					</div>
				) : null}
				{activeTab === "branch" ? (
					<SideStageBranchPanel
						branches={branches}
						headNodeId={headNodeId}
						markers={markers}
						checkpoints={checkpoints}
						busy={busy}
						onSwitchBranch={onSwitchBranch}
						onJumpNode={onJumpToNode}
						onUpsertCheckpoint={onUpsertCheckpoint}
						onDeleteCheckpoint={onDeleteCheckpoint}
						onRemoveBookmark={onRemoveBookmark}
						onOpenFullTree={onOpenFullTree}
					/>
				) : null}
			</div>
			{backgroundHealth !== undefined ? (
				<div className="dock-foot">
					<DockHealthBar
						health={backgroundHealth}
						replayBusy={replayBusy}
						fallbackStartNodeId={fallbackStartNodeId}
						onJumpToNode={onJumpToNode ?? (() => {})}
						onReplay={onReplay ?? (() => {})}
						onSwitchBranch={onSwitchBranch}
					/>
				</div>
			) : null}
		</aside>
	);
}
