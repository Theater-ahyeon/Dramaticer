import type {
	BackgroundHealthView,
	StoryFloorsView,
	StoryPath,
	StoryTree,
} from "@dramaticer/protocol";
import { Suspense, lazy, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import { getBackgroundAttentionState } from "./DockHealthBar";
import { ShortcutsModal, isShortcutInputTarget } from "./ShortcutsModal";
import {
	type ActiveStoryPersonaInfo,
	TurnConfigPopover,
	resolveActiveStoryPersona,
} from "./TurnConfigPopover";
import type { BranchOption } from "./branch-tree";
import { useOverlayEscape } from "./overlay-stack";
import { buildWriterRoleUpdate } from "./play-header-model";
import type { Mode } from "./play-session-types";
import { useShellActions } from "./shell-actions";
import { Cover, TLink, errorText, isImeComposing, useToast } from "./ui";

const ReadingPrefsPopover = lazy(() =>
	import("./ReadingPrefsPopover").then((m) => ({
		default: m.ReadingPrefsPopover,
	})),
);
const StoryStatsDialog = lazy(() =>
	import("./StoryStatsDialog").then((m) => ({
		default: m.StoryStatsDialog,
	})),
);
const StoryExportModal = lazy(() =>
	import("./StoryExportModal").then((m) => ({
		default: m.StoryExportModal,
	})),
);

export {
	buildWriterRoleUpdate,
	resolveActiveStoryPersona,
	type ActiveStoryPersonaInfo,
};

const MODE_LABELS: Readonly<Record<string, string>> = {
	fast: "快速",
	plan: "规划",
	deep: "深度",
};

/** 计算当前故事主线真实楼层深度，避免分页窗口（默认 60 条）导致长故事误显示为 60 楼。 */
export function resolveStoryFloorCount(input: {
	readonly path: StoryPath | null;
	readonly nodes: readonly StoryPath["nodes"][number][];
	readonly metaById: ReadonlyMap<string, StoryFloorsView["floors"][number]>;
	readonly lastAssistant?: StoryPath["nodes"][number];
	readonly tree: StoryTree | null;
	readonly headNodeId?: string | null;
	readonly storyFloors?: number;
}): number {
	const {
		path,
		nodes,
		metaById,
		lastAssistant,
		tree,
		headNodeId,
		storyFloors,
	} = input;

	let treeDepth: number | null = null;
	if (tree !== null) {
		const targetHead = headNodeId ?? tree.headNodeId;
		if (targetHead === null) {
			treeDepth = 0;
		} else {
			const byId = new Map(tree.nodes.map((node) => [node.id, node] as const));
			const seen = new Set<string>();
			let count = 0;
			let cursor = byId.get(targetHead);
			while (cursor !== undefined && !seen.has(cursor.id)) {
				seen.add(cursor.id);
				count += 1;
				cursor =
					cursor.parentId === null ? undefined : byId.get(cursor.parentId);
			}
			if (count > 0) treeDepth = count;
		}
	}

	const tailNode = nodes.at(-1);
	const tailMetaNo =
		tailNode === undefined ? undefined : metaById.get(tailNode.id)?.no;
	const lastAssistantNo =
		lastAssistant === undefined
			? undefined
			: metaById.get(lastAssistant.id)?.no;
	const pathEndNo =
		path?.startFloorNo !== undefined && nodes.length > 0
			? path.startFloorNo + nodes.length - 1
			: undefined;

	if (path?.hasMoreAfter === true) {
		return (
			treeDepth ??
			storyFloors ??
			pathEndNo ??
			tailMetaNo ??
			lastAssistantNo ??
			nodes.length
		);
	}

	const derivedTailNo =
		tailMetaNo ??
		pathEndNo ??
		(lastAssistantNo !== undefined
			? lastAssistantNo + (tailNode?.role === "user" ? 1 : 0)
			: undefined);

	return derivedTailNo ?? treeDepth ?? storyFloors ?? nodes.length;
}

/** 从 PlaySession 直接派生当前故事主线真实楼层深度。 */
export function resolveSessionFloorCount(session: {
	readonly path: { readonly data: StoryPath | null };
	readonly nodes: readonly StoryPath["nodes"][number][];
	readonly metaById: ReadonlyMap<string, StoryFloorsView["floors"][number]>;
	readonly lastAssistant?: StoryPath["nodes"][number];
	readonly tree: { readonly data: StoryTree | null };
	readonly headNodeId: string | null;
	readonly story: { readonly data: { readonly floors?: number } | null };
}): number {
	return resolveStoryFloorCount({
		path: session.path.data,
		nodes: session.nodes,
		metaById: session.metaById,
		lastAssistant: session.lastAssistant,
		tree: session.tree.data,
		headNodeId: session.headNodeId,
		storyFloors: session.story.data?.floors,
	});
}

export function PlayHeader({
	storyId,
	title,
	branches,
	headNodeId,
	floorCount,
	totalDepth,
	active = true,
	busy,
	dockOpen,
	desktopDockCollapsed = false,
	writerModelLabel,
	mode = "fast",
	planModeEnabled = false,
	recap,
	visualStageEnabled = false,
	stageModeOpen = false,
	bookmarkCount = 0,
	readPrefsOpen = false,
	backgroundHealth,
	onChangeMode,
	onToggleStageMode,
	onToggleDesktopDock,
	onToggleSearch,
	onOpenBookmarks,
	onToggleReadPrefs,
	onCloseReadPrefs,
	onSwitchBranch,
	onOpenTree,
	onOpenDock,
	onReloadStory,
}: {
	readonly storyId: string;
	readonly title: string;
	readonly branches: readonly BranchOption[];
	readonly headNodeId: string | null | undefined;
	readonly treeNodeCount: number;
	readonly floorCount: number;
	readonly totalDepth?: number;
	readonly active?: boolean;
	readonly busy: boolean;
	readonly dockOpen: boolean;
	readonly desktopDockCollapsed?: boolean;
	readonly writerModelLabel?: string | null;
	readonly mode?: Mode;
	readonly planModeEnabled?: boolean;
	readonly recap: string | null | undefined;
	readonly visualStageEnabled?: boolean;
	readonly stageModeOpen?: boolean;
	readonly searchOpen?: boolean;
	readonly bookmarkCount?: number;
	readonly readPrefsOpen?: boolean;
	readonly backgroundHealth?: BackgroundHealthView | null;
	readonly onChangeMode?: (next: Mode) => void;
	readonly onToggleStageMode?: () => void;
	readonly onToggleDesktopDock?: () => void;
	readonly onToggleSearch?: () => void;
	readonly onOpenBookmarks?: () => void;
	readonly onToggleReadPrefs?: () => void;
	readonly onCloseReadPrefs?: () => void;
	readonly onSwitchBranch: (leafId: string) => Promise<void>;
	readonly onOpenTree: () => void;
	readonly onOpenDock: () => void;
	readonly onReloadStory: () => void;
}) {
	const navigate = useNavigate();
	const toast = useToast();
	const sandboxHost = useStorySandboxHost();
	const shellActions = useShellActions();
	const [headMenu, setHeadMenu] = useState(false);
	const [turnConfigOpen, setTurnConfigOpen] = useState(false);
	const [localModelLabel, setLocalModelLabel] = useState<string | null>(null);
	const [renaming, setRenaming] = useState(false);
	const [renameDraft, setRenameDraft] = useState("");
	const [renameBusy, setRenameBusy] = useState(false);
	const [confirmRemove, setConfirmRemove] = useState(false);
	const [zenMode, setZenMode] = useState(false);
	const [statsOpen, setStatsOpen] = useState(false);
	const [exportOpen, setExportOpen] = useState(false);
	const [shortcutsOpen, setShortcutsOpen] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时清零局部菜单与沉浸态
	useEffect(() => {
		setHeadMenu(false);
		setTurnConfigOpen(false);
		setLocalModelLabel(null);
		setRenaming(false);
		setConfirmRemove(false);
		setZenMode(false);
		setStatsOpen(false);
		setExportOpen(false);
		setShortcutsOpen(false);
	}, [storyId]);

	// 离开游玩页保活视图时收起下拉浮层，避免隐藏状态下残留弹层监听。
	useEffect(() => {
		if (!active) {
			setHeadMenu(false);
			setTurnConfigOpen(false);
		}
	}, [active]);

	// 响应输入台 /zen 等事件切换真正的全屏沉浸阅读（data-zen="1"），与「收起右栏」彻底分离。
	useEffect(() => {
		if (!active) return;
		const onToggleZenEvent = () => setZenMode((value) => !value);
		window.addEventListener("dramaticer:toggle-zen", onToggleZenEvent);
		return () =>
			window.removeEventListener("dramaticer:toggle-zen", onToggleZenEvent);
	}, [active]);

	// 沉浸阅读仅作用于当前游玩页会话，离开页面或退出时自动还原，不持久化以免误锁界面。
	useEffect(() => {
		if (typeof document === "undefined") return;
		const root = document.documentElement;
		if (active && zenMode) root.setAttribute("data-zen", "1");
		else root.removeAttribute("data-zen");
		return () => {
			root.removeAttribute("data-zen");
		};
	}, [active, zenMode]);

	// 统一注册到全局 Escape 弹栈：菜单为 popover，沉浸阅读为 mode。
	useOverlayEscape(
		"play-head-menu",
		active && headMenu,
		() => setHeadMenu(false),
		"popover",
	);
	useOverlayEscape(
		"play-zen-mode",
		active && zenMode && !shortcutsOpen && !statsOpen && !exportOpen,
		() => setZenMode(false),
		"mode",
	);

	// 游玩页全局 ? 键唤起快捷键速查（捕获阶段拦截避免与外壳重复弹窗；输入焦点内不误触）。
	useEffect(() => {
		if (!active) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				event.defaultPrevented ||
				isImeComposing(event) ||
				event.ctrlKey ||
				event.metaKey ||
				event.altKey ||
				event.key !== "?"
			) {
				return;
			}
			if (
				isShortcutInputTarget(event.target) ||
				isShortcutInputTarget(
					typeof document !== "undefined" ? document.activeElement : null,
				)
			) {
				return;
			}
			event.preventDefault();
			setHeadMenu(false);
			setTurnConfigOpen(false);
			setStatsOpen(false);
			setExportOpen(false);
			setShortcutsOpen((value) => !value);
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [active]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 父级刷新后同步最新正文模型展示
	useEffect(() => {
		setLocalModelLabel(null);
	}, [writerModelLabel]);

	useEffect(() => {
		if (!headMenu) setConfirmRemove(false);
	}, [headMenu]);

	useEffect(() => {
		if (!active || !headMenu) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as HTMLElement | null;
			if (target !== null && target.closest(".headmenu") === null) {
				setHeadMenu(false);
			}
		};
		window.addEventListener("pointerdown", onPointerDown);
		return () => window.removeEventListener("pointerdown", onPointerDown);
	}, [active, headMenu]);

	const saveRename = async () => {
		const next = renameDraft.trim();
		if (next === "") {
			toast("标题不能为空");
			return;
		}
		setRenameBusy(true);
		try {
			await api.updateStory(storyId, { title: next });
			setRenaming(false);
			onReloadStory();
			toast("已重命名");
		} catch (error) {
			toast(errorText(error));
		} finally {
			setRenameBusy(false);
		}
	};

	const removeStory = async () => {
		try {
			await api.deleteStory(storyId);
			try {
				localStorage.removeItem("dramaticer.lastStory");
			} catch {
				// 隐私模式忽略。
			}
			toast("已移出书架");
			navigate("/");
		} catch (error) {
			toast(errorText(error));
		}
	};

	const displayFloorCount = totalDepth ?? floorCount;
	const modeLabel = MODE_LABELS[mode] ?? mode;
	const activeModelLabel = localModelLabel ?? writerModelLabel;
	const selectedBranch = branches.find((branch) => branch.id === headNodeId);
	const storyBase = `/stories/${encodeURIComponent(storyId)}`;

	const bgAttention = getBackgroundAttentionState(backgroundHealth);

	return (
		<>
			<header className="sheet-head">
				<div className="ttl">
					<TLink
						to="/"
						className="btn ghost sm head-back-btn"
						data-testid="head-back-shelf"
						aria-label="返回书架"
						title="返回书架"
					>
						<svg
							viewBox="0 0 24 24"
							width="16"
							height="16"
							fill="none"
							stroke="currentColor"
							strokeWidth="2"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<path d="m15 18-6-6 6-6" />
						</svg>
						<span className="head-back-label">书架</span>
					</TLink>
					<Cover storyId={storyId} title={title} />
					<h1 title={title}>{title}</h1>
					<button
						type="button"
						className="head-title-trigger"
						data-testid="head-title-trigger"
						aria-label={`${title} · 第 ${displayFloorCount} 楼（点击快速搜楼/跳楼）`}
						onClick={() => {
							if (onToggleSearch !== undefined) onToggleSearch();
							else onOpenTree();
						}}
					>
						<span className="head-title-floor" aria-hidden="true">
							第 {displayFloorCount} 楼 ▾
						</span>
					</button>
					<span className="head-status-wrap">
						<button
							type="button"
							className="head-status-pill head-model-trigger"
							data-testid="turn-config-trigger"
							aria-haspopup="dialog"
							aria-expanded={turnConfigOpen}
							title="切换正文模型、写法或主角人设"
							onClick={() => {
								setHeadMenu(false);
								onCloseReadPrefs?.();
								setTurnConfigOpen((value) => !value);
							}}
						>
							<span className="head-status-model">
								{activeModelLabel || "未连模型"}
							</span>
							<span aria-hidden="true">·</span>
							<span>{modeLabel}</span>
							<span aria-hidden="true">▾</span>
						</button>
						<TurnConfigPopover
							open={active && turnConfigOpen}
							storyId={storyId}
							mode={mode}
							planModeEnabled={planModeEnabled}
							busy={busy}
							onClose={() => setTurnConfigOpen(false)}
							onChangeMode={onChangeMode}
							onModelSwitched={(label) => setLocalModelLabel(label)}
							onReloadStory={onReloadStory}
						/>
					</span>
					{branches.length > 1 ? (
						<select
							className="branchsel"
							aria-label="分支"
							value={selectedBranch?.id ?? ""}
							onChange={(event) => void onSwitchBranch(event.target.value)}
							disabled={busy}
						>
							{selectedBranch === undefined ? (
								<option value="">当前位置（中途）</option>
							) : null}
							{branches.map((branch) => (
								<option key={branch.id} value={branch.id}>
									{branch.label}
								</option>
							))}
						</select>
					) : null}
				</div>
				<div className="sheet-tools">
					{sandboxHost.enabled &&
					(sandboxHost.overlays.length > 0 ||
						sandboxHost.hasVisibleUi ||
						sandboxHost.diagnosticCount > 0 ||
						sandboxHost.openMode !== "closed") ? (
						sandboxHost.overlays.length > 0 ? (
							sandboxHost.overlays.map((overlay) => (
								<button
									key={overlay.id}
									type="button"
									className="btn ghost sm head-compact-hide"
									aria-label={overlay.label}
									title={overlay.label}
									onClick={() => sandboxHost.openHost(overlay.id)}
								>
									{overlay.icon ? `${overlay.icon} ` : ""}
									{overlay.label}
									{overlay.badge !== undefined ? ` (${overlay.badge})` : ""}
								</button>
							))
						) : (
							<button
								type="button"
								className="btn ghost sm head-compact-hide head-sandbox-btn"
								aria-pressed={sandboxHost.openMode !== "closed"}
								title={
									sandboxHost.openMode !== "closed"
										? "收起原卡界面"
										: sandboxHost.hasVisibleUi
											? "分屏打开角色卡主界面"
											: "打开角色卡自定义面板"
								}
								onClick={() => {
									if (sandboxHost.openMode !== "closed") {
										sandboxHost.closeHost();
									} else {
										sandboxHost.openHost();
									}
								}}
							>
								{sandboxHost.hasVisibleUi ? (
									<span className="sandbox-live-dot" aria-hidden="true" />
								) : null}
								{sandboxHost.hasVisibleUi ? "原卡界面" : "原卡面板"}
							</button>
						)
					) : null}
					{visualStageEnabled && onToggleStageMode !== undefined ? (
						<button
							type="button"
							className="btn ghost sm head-compact-hide head-stage-btn"
							aria-pressed={stageModeOpen}
							title="切换视觉舞台模式"
							onClick={onToggleStageMode}
						>
							舞台模式
						</button>
					) : null}
					{bgAttention !== null ? (
						<button
							type="button"
							className="btn ghost sm"
							data-testid="header-bg-dot"
							aria-label={bgAttention.label}
							title={`${bgAttention.label}（点击展开恢复与维护）`}
							onClick={() => {
								if (desktopDockCollapsed && onToggleDesktopDock) {
									onToggleDesktopDock();
								} else {
									onOpenDock();
								}
							}}
						>
							<span
								className={`health-dot is-${bgAttention.light}`}
								aria-hidden="true"
							/>
						</button>
					) : null}
					{onToggleDesktopDock !== undefined ? (
						<button
							type="button"
							className="btn ghost sm head-dock-toggle"
							aria-label={desktopDockCollapsed ? "展开右栏" : "收起右栏"}
							aria-pressed={!desktopDockCollapsed}
							title={
								desktopDockCollapsed ? "展开右栏（Alt+B）" : "收起右栏（Alt+B）"
							}
							onClick={onToggleDesktopDock}
						>
							{desktopDockCollapsed ? "展开右栏" : "收起右栏"}
						</button>
					) : null}
					<button
						type="button"
						className="btn sm dockbtn"
						aria-expanded={dockOpen}
						aria-controls="dock"
						title="打开停靠栏"
						onClick={onOpenDock}
					>
						边栏
					</button>
					<div className="headmenu">
						<button
							type="button"
							className="btn ghost sm headmenu-trigger"
							aria-label="故事菜单"
							title="更多故事操作"
							aria-haspopup="menu"
							aria-expanded={headMenu}
							onClick={() => {
								setTurnConfigOpen(false);
								onCloseReadPrefs?.();
								setHeadMenu((value) => !value);
							}}
						>
							⋯
						</button>
						{readPrefsOpen ? (
							<Suspense fallback={null}>
								<ReadingPrefsPopover
									open={readPrefsOpen}
									onClose={onCloseReadPrefs ?? (() => {})}
								/>
							</Suspense>
						) : null}
						{headMenu ? (
							<div className="pushmenu" role="menu" aria-label="故事菜单">
								<div
									className="headmenu-quick-links"
									aria-label="故事工作台直达"
								>
									<TLink
										role="menuitem"
										to={`${storyBase}/memory`}
										onClick={() => setHeadMenu(false)}
									>
										记忆
									</TLink>
									<TLink
										role="menuitem"
										to={`${storyBase}/direction`}
										onClick={() => setHeadMenu(false)}
									>
										走向
									</TLink>
									<TLink
										role="menuitem"
										to={`${storyBase}/lore`}
										onClick={() => setHeadMenu(false)}
									>
										设定
									</TLink>
									<button
										type="button"
										role="menuitem"
										onClick={() => {
											setHeadMenu(false);
											shellActions.openAssistant();
										}}
									>
										助手
									</button>
								</div>
								<button
									type="button"
									role="menuitem"
									className="headmenu-only-md"
									onClick={() => {
										setHeadMenu(false);
										setTurnConfigOpen(true);
									}}
								>
									写法 · 模型 · 人设（{modeLabel}）
								</button>
								{sandboxHost.enabled ? (
									sandboxHost.overlays.length > 0 ? (
										sandboxHost.overlays.map((overlay) => (
											<button
												key={`menu-${overlay.id}`}
												type="button"
												role="menuitem"
												className="headmenu-only-sm"
												onClick={() => {
													setHeadMenu(false);
													sandboxHost.openHost(overlay.id);
												}}
											>
												{overlay.icon ? `${overlay.icon} ` : ""}
												{overlay.label}
											</button>
										))
									) : sandboxHost.hasVisibleUi ||
										sandboxHost.diagnosticCount > 0 ||
										sandboxHost.openMode !== "closed" ? (
										<button
											type="button"
											role="menuitem"
											className="headmenu-only-sm"
											onClick={() => {
												setHeadMenu(false);
												sandboxHost.openHost();
											}}
										>
											{sandboxHost.hasVisibleUi ? "原卡界面" : "原卡面板"}
										</button>
									) : null
								) : null}
								{visualStageEnabled && onToggleStageMode !== undefined ? (
									<button
										type="button"
										role="menuitem"
										className="headmenu-only-sm"
										aria-pressed={stageModeOpen}
										onClick={() => {
											setHeadMenu(false);
											onToggleStageMode();
										}}
									>
										{stageModeOpen ? "退出舞台模式" : "舞台模式"}
									</button>
								) : null}
								{onToggleSearch !== undefined ? (
									<button
										type="button"
										role="menuitem"
										onClick={() => {
											setHeadMenu(false);
											onToggleSearch();
										}}
									>
										搜楼 / 跳楼
									</button>
								) : null}
								{onOpenBookmarks !== undefined ? (
									<button
										type="button"
										role="menuitem"
										onClick={() => {
											setHeadMenu(false);
											onOpenBookmarks();
										}}
									>
										故事书签{bookmarkCount > 0 ? `（${bookmarkCount}）` : ""}
									</button>
								) : null}
								{onToggleReadPrefs !== undefined ? (
									<button
										type="button"
										role="menuitem"
										onClick={() => {
											setHeadMenu(false);
											onToggleReadPrefs();
										}}
									>
										阅读排版
									</button>
								) : null}
								<button
									type="button"
									role="menuitem"
									aria-label="打开分支树"
									onClick={() => {
										setHeadMenu(false);
										onOpenTree();
									}}
								>
									分支树{branches.length > 1 ? ` · ${branches.length}` : ""}
								</button>
								<button
									type="button"
									role="menuitem"
									data-testid="play-menu-zen"
									onClick={() => {
										setHeadMenu(false);
										setZenMode((value) => !value);
									}}
								>
									{zenMode ? "退出沉浸阅读" : "沉浸阅读"}
								</button>
								<TLink
									role="menuitem"
									to={`${storyBase}/prefs`}
									onClick={() => setHeadMenu(false)}
								>
									本故事设置
								</TLink>
								<button
									type="button"
									role="menuitem"
									data-testid="play-menu-export"
									onClick={() => {
										setHeadMenu(false);
										setExportOpen(true);
									}}
								>
									导出故事…
								</button>
								<details
									className="headmenu-more"
									data-testid="play-menu-more-details"
								>
									<summary>更多工具与管理</summary>
									<div className="headmenu-more-list">
										<button
											type="button"
											role="menuitem"
											data-testid="play-menu-stats"
											onClick={() => {
												setHeadMenu(false);
												setStatsOpen(true);
											}}
										>
											故事统计
										</button>
										<button
											type="button"
											role="menuitem"
											onClick={() => {
												setHeadMenu(false);
												setRenameDraft(title);
												setRenaming(true);
											}}
										>
											重命名
										</button>
										<button
											type="button"
											role="menuitem"
											data-testid="play-menu-explain-floor"
											onClick={() => {
												setHeadMenu(false);
												window.dispatchEvent(
													new CustomEvent("dramaticer:explain-floor"),
												);
											}}
										>
											解释这一楼
										</button>
										<button
											type="button"
											role="menuitem"
											data-testid="play-menu-shortcuts"
											onClick={() => {
												setHeadMenu(false);
												setShortcutsOpen(true);
											}}
										>
											快捷键速查
										</button>
										{confirmRemove ? (
											<div
												className="headmenu-confirm"
												aria-label="确认移出书架"
											>
												<button
													type="button"
													role="menuitem"
													onClick={() => setConfirmRemove(false)}
												>
													取消
												</button>
												<button
													type="button"
													role="menuitem"
													className="danger"
													onClick={() => {
														setHeadMenu(false);
														void removeStory();
													}}
												>
													确认移出
												</button>
											</div>
										) : (
											<button
												type="button"
												role="menuitem"
												className="danger"
												onClick={() => setConfirmRemove(true)}
											>
												移出书架
											</button>
										)}
									</div>
								</details>
							</div>
						) : null}
					</div>
				</div>
			</header>
			{zenMode ? (
				<button
					type="button"
					className="btn ghost sm zen-exit-btn"
					data-testid="zen-exit-btn"
					aria-label="退出沉浸阅读"
					title="退出沉浸阅读（Esc）"
					onClick={() => setZenMode(false)}
				>
					退出沉浸
				</button>
			) : null}
			{renaming ? (
				<form
					className="rename-bar"
					onSubmit={(event) => {
						event.preventDefault();
						void saveRename();
					}}
				>
					<input
						// biome-ignore lint/a11y/noAutofocus: 展开重命名栏即聚焦输入框
						autoFocus
						className="v4in"
						aria-label="故事新标题"
						value={renameDraft}
						onChange={(event) => setRenameDraft(event.target.value)}
						onKeyDown={(event) => {
							if (isImeComposing(event)) return;
							if (event.key === "Escape") {
								event.preventDefault();
								event.stopPropagation();
								setRenaming(false);
							}
						}}
						disabled={renameBusy}
					/>
					<button
						type="submit"
						className="btn gold sm"
						disabled={renameBusy || renameDraft.trim() === ""}
					>
						{renameBusy ? "保存中…" : "保存"}
					</button>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => setRenaming(false)}
						disabled={renameBusy}
					>
						取消
					</button>
				</form>
			) : null}
			{recap ? (
				<details className="recapbox">
					<summary>上回说到</summary>
					<p>{recap}</p>
				</details>
			) : null}
			<ShortcutsModal
				open={active && shortcutsOpen}
				onClose={() => setShortcutsOpen(false)}
			/>
			{active && statsOpen ? (
				<Suspense fallback={null}>
					<StoryStatsDialog
						open
						storyId={storyId}
						storyTitle={title}
						fallbackFloorCount={displayFloorCount}
						fallbackBranchCount={branches.length}
						onClose={() => setStatsOpen(false)}
					/>
				</Suspense>
			) : null}
			{active && exportOpen ? (
				<Suspense fallback={null}>
					<StoryExportModal
						open
						storyId={storyId}
						title={title}
						onClose={() => setExportOpen(false)}
					/>
				</Suspense>
			) : null}
		</>
	);
}
