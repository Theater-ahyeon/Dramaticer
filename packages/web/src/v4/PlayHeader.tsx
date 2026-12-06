import { Suspense, lazy, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import type { BranchOption } from "./branch-tree";

const ReadingPrefsPopover = lazy(() =>
	import("./ReadingPrefsPopover").then((m) => ({
		default: m.ReadingPrefsPopover,
	})),
);
import {
	exportStoryBookFile,
	exportStoryChatFile,
	exportStoryEpubFile,
	exportStoryMdZipFile,
	exportStoryPackFile,
	exportStoryTxtFile,
} from "./story-export";
import { Cover, TLink, errorText, useToast } from "./ui";

const MODE_LABELS: Readonly<Record<string, string>> = {
	fast: "快速",
	plan: "规划",
	deep: "深度",
};

export function PlayHeader({
	storyId,
	title,
	branches,
	headNodeId,
	floorCount,
	busy,
	dockOpen,
	desktopDockCollapsed = false,
	writerModelLabel,
	mode = "fast",
	recap,
	visualStageEnabled = false,
	stageModeOpen = false,
	searchOpen = false,
	bookmarkCount = 0,
	readPrefsOpen = false,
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
	readonly busy: boolean;
	readonly dockOpen: boolean;
	readonly desktopDockCollapsed?: boolean;
	readonly writerModelLabel?: string | null;
	readonly mode?: string;
	readonly recap: string | null | undefined;
	readonly visualStageEnabled?: boolean;
	readonly stageModeOpen?: boolean;
	readonly searchOpen?: boolean;
	readonly bookmarkCount?: number;
	readonly readPrefsOpen?: boolean;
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
	const [headMenu, setHeadMenu] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [renameDraft, setRenameDraft] = useState("");
	const [renameBusy, setRenameBusy] = useState(false);
	const [confirmRemove, setConfirmRemove] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时清零局部菜单态
	useEffect(() => {
		setHeadMenu(false);
		setRenaming(false);
		setConfirmRemove(false);
	}, [storyId]);

	useEffect(() => {
		if (!headMenu) setConfirmRemove(false);
	}, [headMenu]);

	useEffect(() => {
		if (!headMenu) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				setHeadMenu(false);
			}
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as HTMLElement | null;
			if (target !== null && target.closest(".headmenu") === null) {
				setHeadMenu(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("pointerdown", onPointerDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("pointerdown", onPointerDown);
		};
	}, [headMenu]);

	const runExport = async (
		kind: "book" | "txt" | "md-zip" | "epub" | "chat" | "pack",
	) => {
		setHeadMenu(false);
		try {
			if (kind === "book") await exportStoryBookFile(storyId);
			else if (kind === "txt")
				await exportStoryTxtFile(storyId, { fallbackTitle: title });
			else if (kind === "md-zip")
				await exportStoryMdZipFile(storyId, { fallbackTitle: title });
			else if (kind === "epub")
				await exportStoryEpubFile(storyId, { fallbackTitle: title });
			else if (kind === "chat") await exportStoryChatFile(storyId);
			else await exportStoryPackFile(storyId, title);
			toast(
				kind === "book"
					? "已导出正文"
					: kind === "txt"
						? "已导出 TXT"
						: kind === "md-zip"
							? "已导出图文 ZIP"
							: kind === "epub"
								? "已导出 EPUB"
								: kind === "chat"
									? "已导出聊天记录"
									: "已导出故事包",
			);
		} catch (error) {
			toast(errorText(error));
		}
	};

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

	const modeLabel = MODE_LABELS[mode] ?? mode;

	return (
		<>
			<header className="sheet-head">
				<div className="ttl">
					<Cover storyId={storyId} title={title} />
					<h1 title={title}>{title}</h1>
					<span className="head-status-pill">
						<TLink
							to="/settings"
							className="head-status-link"
							title="当前正文模型（点击前往全局设置修改）"
						>
							{writerModelLabel || "未连模型"}
						</TLink>
						<span aria-hidden="true">·</span>
						<TLink
							to={`/stories/${encodeURIComponent(storyId)}/prefs`}
							className="head-status-link"
							title="当前写法（点击前往本故事设置）"
						>
							{modeLabel}
						</TLink>
					</span>
					{branches.length > 1 ? (
						<select
							className="branchsel"
							aria-label="分支"
							value={
								branches.find((branch) => branch.id === headNodeId)?.id ?? ""
							}
							onChange={(event) => void onSwitchBranch(event.target.value)}
							disabled={busy}
						>
							{branches.find((branch) => branch.id === headNodeId) ===
							undefined ? (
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
					<span className="label head-floor-count">第 {floorCount} 楼</span>
					{onToggleSearch !== undefined ? (
						<button
							type="button"
							className="btn ghost sm head-icon-btn"
							aria-label="查找楼层与书签"
							aria-pressed={searchOpen}
							title="查找楼层与书签（Ctrl+Shift+F）"
							onClick={onToggleSearch}
						>
							<svg
								viewBox="0 0 24 24"
								width="15"
								height="15"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.9"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<circle cx="11" cy="11" r="7" />
								<path d="m20 20-3.5-3.5" />
							</svg>
							{bookmarkCount > 0 ? (
								<span className="head-badge-dot" aria-hidden="true" />
							) : null}
						</button>
					) : null}
					{onToggleReadPrefs !== undefined ? (
						<span className="readprefs-wrap">
							<button
								type="button"
								className="btn ghost sm head-icon-btn readprefs-trigger"
								aria-label="阅读排版"
								aria-expanded={readPrefsOpen}
								title="阅读排版（字号 / 行距 / 栏宽 / 字体）"
								onClick={onToggleReadPrefs}
							>
								Aa
							</button>
							{readPrefsOpen ? (
								<Suspense fallback={null}>
									<ReadingPrefsPopover
										open={readPrefsOpen}
										onClose={onCloseReadPrefs ?? (() => {})}
									/>
								</Suspense>
							) : null}
						</span>
					) : null}
					<button
						type="button"
						className="btn ghost sm"
						aria-label="打开分支树"
						title="查看故事分支与历史版本"
						onClick={onOpenTree}
					>
						分支树{branches.length > 1 ? ` · ${branches.length}` : ""}
					</button>
					{sandboxHost.enabled ? (
						sandboxHost.overlays.length > 0 ? (
							sandboxHost.overlays.map((overlay) => (
								<button
									key={overlay.id}
									type="button"
									className="btn ghost sm"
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
								className={
									sandboxHost.hasVisibleUi ? "btn gold sm" : "btn ghost sm"
								}
								title={
									sandboxHost.hasVisibleUi
										? "打开角色卡主界面"
										: "打开角色卡自定义面板"
								}
								onClick={() => sandboxHost.openHost()}
							>
								{sandboxHost.hasVisibleUi ? "原卡界面" : "原卡面板"}
							</button>
						)
					) : null}
					{visualStageEnabled && onToggleStageMode !== undefined ? (
						<button
							type="button"
							className="btn ghost sm"
							aria-pressed={stageModeOpen}
							title="切换视觉舞台模式"
							onClick={onToggleStageMode}
						>
							舞台模式
						</button>
					) : null}
					{onToggleDesktopDock !== undefined ? (
						<button
							type="button"
							className="btn ghost sm head-dock-toggle"
							aria-label={desktopDockCollapsed ? "展开右栏" : "收起右栏"}
							aria-pressed={!desktopDockCollapsed}
							title={desktopDockCollapsed ? "展开右栏" : "沉浸纯阅读"}
							onClick={onToggleDesktopDock}
						>
							{desktopDockCollapsed ? "边栏" : "沉浸"}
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
							className="btn ghost sm"
							aria-label="故事菜单"
							title="更多故事操作"
							aria-haspopup="menu"
							aria-expanded={headMenu}
							onClick={() => setHeadMenu((value) => !value)}
						>
							⋯
						</button>
						{headMenu ? (
							<div className="pushmenu" role="menu" aria-label="故事菜单">
								{onToggleSearch !== undefined ? (
									<button
										type="button"
										role="menuitem"
										onClick={() => {
											setHeadMenu(false);
											onToggleSearch();
										}}
									>
										搜索楼层 / 跳楼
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
									onClick={() => void runExport("book")}
								>
									导出正文
								</button>
								<button
									type="button"
									role="menuitem"
									onClick={() => void runExport("txt")}
								>
									导出 TXT
								</button>
								<button
									type="button"
									role="menuitem"
									onClick={() => void runExport("md-zip")}
								>
									导出图文 ZIP
								</button>
								<button
									type="button"
									role="menuitem"
									onClick={() => void runExport("epub")}
								>
									导出 EPUB
								</button>
								<button
									type="button"
									role="menuitem"
									onClick={() => void runExport("chat")}
								>
									导出聊天记录
								</button>
								<button
									type="button"
									role="menuitem"
									onClick={() => void runExport("pack")}
								>
									导出故事包
								</button>
								<TLink
									role="menuitem"
									to={`/stories/${encodeURIComponent(storyId)}/prefs`}
								>
									本故事设置
								</TLink>
								{confirmRemove ? (
									<div className="headmenu-confirm" aria-label="确认移出书架">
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
						) : null}
					</div>
				</div>
			</header>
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
				<details className="recapbox" open>
					<summary>上回说到</summary>
					<p>{recap}</p>
				</details>
			) : null}
		</>
	);
}
