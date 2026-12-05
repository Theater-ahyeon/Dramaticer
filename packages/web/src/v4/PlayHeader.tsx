import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import type { BranchOption } from "./branch-tree";
import { useShellActions } from "./shell-actions";
import {
	exportStoryBookFile,
	exportStoryChatFile,
	exportStoryPackFile,
} from "./story-export";
import { Cover, TLink, errorText, useToast } from "./ui";

export function PlayHeader({
	storyId,
	title,
	branches,
	headNodeId,
	treeNodeCount,
	floorCount,
	busy,
	dockOpen,
	recap,
	visualStageEnabled = false,
	stageModeOpen = false,
	onToggleStageMode,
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
	readonly recap: string | null | undefined;
	readonly visualStageEnabled?: boolean;
	readonly stageModeOpen?: boolean;
	readonly onToggleStageMode?: () => void;
	readonly onSwitchBranch: (leafId: string) => Promise<void>;
	readonly onOpenTree: () => void;
	readonly onOpenDock: () => void;
	readonly onReloadStory: () => void;
}) {
	const navigate = useNavigate();
	const toast = useToast();
	const shell = useShellActions();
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
			if (event.key === "Escape") setHeadMenu(false);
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

	const runExport = async (kind: "book" | "chat" | "pack") => {
		setHeadMenu(false);
		try {
			if (kind === "book") await exportStoryBookFile(storyId);
			else if (kind === "chat") await exportStoryChatFile(storyId);
			else await exportStoryPackFile(storyId, title);
			toast(
				kind === "book"
					? "已导出正文"
					: kind === "chat"
						? "已导出聊天记录"
						: "已导出开放故事包",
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

	return (
		<>
			<div className="sheet-head">
				<div className="ttl">
					<Cover storyId={storyId} title={title} />
					<h1>{title}</h1>
				</div>
				<div className="sheet-tools">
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
					{treeNodeCount > 0 ? (
						<button
							type="button"
							className="btn ghost sm"
							aria-label="打开分支树"
							onClick={onOpenTree}
						>
							分支树{branches.length > 1 ? ` · ${branches.length}` : ""}
						</button>
					) : null}
					<span className="label">第 {floorCount} 楼</span>
					<div className="headmenu">
						<button
							type="button"
							className="btn ghost sm"
							aria-label="故事菜单"
							aria-haspopup="menu"
							aria-expanded={headMenu}
							onClick={() => setHeadMenu((value) => !value)}
						>
							⋯
						</button>
						{headMenu ? (
							<div className="pushmenu" role="menu" aria-label="故事菜单">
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
								<button
									type="button"
									role="menuitem"
									onClick={() => {
										setHeadMenu(false);
										shell.openAssistant();
									}}
								>
									助手
								</button>
								<button
									type="button"
									role="menuitem"
									onClick={() => {
										setHeadMenu(false);
										shell.openInspector();
									}}
								>
									检视器
								</button>
								{confirmRemove ? (
									<button
										type="button"
										role="menuitem"
										className="danger"
										onClick={() => {
											setHeadMenu(false);
											void removeStory();
										}}
									>
										确认移出书架
									</button>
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
					{sandboxHost.enabled ? (
						sandboxHost.overlays.length > 0 ? (
							sandboxHost.overlays.map((overlay) => (
								<button
									key={overlay.id}
									type="button"
									className="btn ghost sm"
									aria-label={overlay.label}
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
								className="btn ghost sm"
								onClick={() => sandboxHost.openHost()}
							>
								原卡面板
							</button>
						)
					) : null}
					{visualStageEnabled && onToggleStageMode !== undefined ? (
						<button
							type="button"
							className="btn ghost sm"
							aria-pressed={stageModeOpen}
							onClick={onToggleStageMode}
						>
							舞台模式
						</button>
					) : null}
					<button
						type="button"
						className="btn sm dockbtn"
						aria-expanded={dockOpen}
						aria-controls="dock"
						onClick={onOpenDock}
					>
						舞台 · 导演 · 记忆 · 上下文
					</button>
				</div>
			</div>
			{renaming ? (
				<form
					className="rename-bar"
					onSubmit={(event) => {
						event.preventDefault();
						void saveRename();
					}}
				>
					<input
						className="v4in"
						aria-label="故事新标题"
						value={renameDraft}
						onChange={(event) => setRenameDraft(event.target.value)}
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
