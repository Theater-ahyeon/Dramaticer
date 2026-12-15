import type { StoryMetaView, StoryView } from "@dramaticer/protocol";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useOverlay } from "../lib/overlay-stack";
import {
	exportStoryBookFile,
	exportStoryCardFile,
	exportStoryChatFile,
	exportStoryPackFile,
} from "../lib/story-export";
import { useToast } from "../lib/toast";
import { NEXT_TESTIDS } from "./testids";

export interface NextShelfStoryCardProps {
	readonly story: StoryView;
	readonly isArchived: boolean;
	readonly active?: boolean;
	readonly onOpen: (storyId: string) => void;
	readonly onRenamed: (story: StoryView) => void;
	readonly onMetaUpdated: (storyId: string, meta: StoryMetaView) => void;
	readonly onArchived: (storyId: string) => void;
	readonly onRestored: (story: StoryView) => void;
	readonly onPurged?: (storyId: string) => void;
	readonly onError: (error: unknown) => void;
}

export function NextShelfStoryCard({
	story,
	isArchived,
	active = true,
	onOpen,
	onRenamed,
	onMetaUpdated,
	onArchived,
	onRestored,
	onPurged,
	onError,
}: NextShelfStoryCardProps) {
	const toast = useToast();
	const [coverFailed, setCoverFailed] = useState(false);
	const [editing, setEditing] = useState(false);
	const [titleDraft, setTitleDraft] = useState(story.title);
	const [busy, setBusy] = useState(false);
	const [exportMenuOpen, setExportMenuOpen] = useState(false);
	const [confirmPurgeOpen, setConfirmPurgeOpen] = useState(false);

	const closePurgeModal = useCallback(() => {
		if (!busy) setConfirmPurgeOpen(false);
	}, [busy]);

	useOverlay({
		id: `next-shelf-purge-${story.id}`,
		open: active && confirmPurgeOpen,
		onClose: closePurgeModal,
		kind: "modal",
		dismissOnEsc: !busy,
	});

	useEffect(() => {
		if (!editing) {
			setTitleDraft(story.title);
		}
	}, [editing, story.title]);

	const runAction = async (task: () => Promise<void>) => {
		if (busy) return;
		setBusy(true);
		try {
			await task();
		} catch (err) {
			onError(err);
		} finally {
			setBusy(false);
		}
	};

	const handleRename = async (event: FormEvent) => {
		event.preventDefault();
		const nextTitle = titleDraft.trim();
		if (!nextTitle || busy) return;
		if (nextTitle === story.title) {
			setEditing(false);
			return;
		}
		await runAction(async () => {
			const updated = await api.updateStory(story.id, { title: nextTitle });
			onRenamed({ ...story, ...updated });
			setEditing(false);
			toast(`已重命名为「${updated.title}」`);
		});
	};

	const handleTogglePin = () =>
		void runAction(async () => {
			const nextPinned = !story.pinned;
			const meta = await api.updateStoryMeta(story.id, { pinned: nextPinned });
			onMetaUpdated(story.id, meta);
			toast(
				nextPinned
					? `已置顶「${story.title}」`
					: `已取消置顶「${story.title}」`,
			);
		});

	const handleArchive = () =>
		void runAction(async () => {
			await api.deleteStory(story.id);
			onArchived(story.id);
			toast(`已归档「${story.title}」`);
		});

	const handleRestore = () =>
		void runAction(async () => {
			const restored = await api.restoreStory(story.id);
			onRestored(restored);
			toast(`已恢复「${restored.title}」`);
		});

	const handlePurgeConfirm = () =>
		void runAction(async () => {
			await api.deleteStoryPermanently(story.id);
			setConfirmPurgeOpen(false);
			(onPurged ?? onArchived)(story.id);
			toast(`已彻底删除「${story.title}」`);
		});

	const handleExport = (kind: "png" | "charx" | "zip" | "book" | "chat") => {
		setExportMenuOpen(false);
		void runAction(async () => {
			if (kind === "zip") {
				await exportStoryPackFile(story.id, story.title);
				toast(`已导出故事包「${story.title}.dramaticer.zip」`);
			} else if (kind === "book") {
				await exportStoryBookFile(story.id);
				toast(`已导出成书「${story.title}.md」`);
			} else if (kind === "chat") {
				await exportStoryChatFile(story.id);
				toast(`已导出正文「${story.title}.jsonl」`);
			} else {
				await exportStoryCardFile(story.id, kind, {
					fallbackTitle: story.title,
				});
				toast(`已导出角色卡「${story.title}.${kind}」`);
			}
		});
	};

	const fallbackGlyph = story.title.trim().slice(0, 1) || "墨";

	return (
		<article
			className="next-story-card"
			data-testid={`${NEXT_TESTIDS.shelfStoryCardPrefix}${story.id}`}
		>
			<div className="next-story-card-main">
				{coverFailed ? (
					<div
						className="next-story-cover-fallback"
						aria-hidden="true"
						data-testid={`${NEXT_TESTIDS.shelfStoryCoverPrefix}${story.id}`}
					>
						{fallbackGlyph}
					</div>
				) : (
					<img
						src={api.storyCoverUrl(story.id)}
						alt={`${story.title}封面`}
						width={72}
						height={108}
						loading="lazy"
						className="next-story-cover"
						data-testid={`${NEXT_TESTIDS.shelfStoryCoverPrefix}${story.id}`}
						onError={() => setCoverFailed(true)}
					/>
				)}

				<div className="next-story-card-info">
					{editing ? (
						<form
							onSubmit={(event) => void handleRename(event)}
							className="next-stack"
						>
							<input
								type="text"
								className="next-input"
								aria-label="故事书名"
								value={titleDraft}
								disabled={busy}
								data-testid={`${NEXT_TESTIDS.shelfStoryRenameInputPrefix}${story.id}`}
								onChange={(event) => setTitleDraft(event.target.value)}
							/>
							<div className="next-row">
								<button
									type="submit"
									className="next-btn next-btn-primary"
									disabled={busy || !titleDraft.trim()}
									data-testid={`${NEXT_TESTIDS.shelfStoryRenameSavePrefix}${story.id}`}
								>
									保存
								</button>
								<button
									type="button"
									className="next-btn next-btn-ghost"
									disabled={busy}
									onClick={() => {
										setTitleDraft(story.title);
										setEditing(false);
									}}
								>
									取消
								</button>
							</div>
						</form>
					) : (
						<div
							className="next-row"
							style={{
								justifyContent: "space-between",
								alignItems: "flex-start",
							}}
						>
							<strong className="next-story-card-title">{story.title}</strong>
							<div className="next-row" style={{ gap: "4px" }}>
								{story.pinned ? (
									<span className="next-badge next-badge-accent">置顶</span>
								) : null}
								{isArchived ? <span className="next-badge">已归档</span> : null}
							</div>
						</div>
					)}

					<div className="next-muted">
						{story.floors ?? 0} 楼 · {story.lines ?? 0} 条剧情线 ·{" "}
						{story.openPromises ?? 0} 未收的线
					</div>

					{story.recap ? (
						<p className="next-muted" style={{ margin: 0 }}>
							{story.recap.slice(0, 88)}
						</p>
					) : null}
				</div>
			</div>

			<div className="next-row" style={{ marginTop: "auto" }}>
				{isArchived ? (
					<>
						<button
							type="button"
							className="next-btn next-btn-primary"
							disabled={busy}
							data-testid={`${NEXT_TESTIDS.shelfStoryRestoreBtnPrefix}${story.id}`}
							onClick={() => void handleRestore()}
						>
							恢复
						</button>
						<button
							type="button"
							className="next-btn next-btn-ghost"
							disabled={busy}
							style={{ color: "var(--bad)" }}
							data-testid={`${NEXT_TESTIDS.shelfStoryPurgeBtnPrefix}${story.id}`}
							onClick={() => setConfirmPurgeOpen(true)}
						>
							彻底删除
						</button>
					</>
				) : (
					<>
						<button
							type="button"
							className="next-btn next-btn-primary"
							disabled={busy}
							data-testid={`${NEXT_TESTIDS.shelfStoryOpenPrefix}${story.id}`}
							onClick={() => onOpen(story.id)}
						>
							继续
						</button>
						<button
							type="button"
							className="next-btn"
							disabled={busy}
							data-testid={`${NEXT_TESTIDS.shelfStoryRenameBtnPrefix}${story.id}`}
							onClick={() => setEditing(true)}
						>
							重命名
						</button>
						<button
							type="button"
							className="next-btn"
							disabled={busy}
							data-testid={`${NEXT_TESTIDS.shelfStoryPinBtnPrefix}${story.id}`}
							onClick={() => void handleTogglePin()}
						>
							{story.pinned ? "取消置顶" : "置顶"}
						</button>
						<div className="next-export-wrap">
							<button
								type="button"
								className="next-btn"
								disabled={busy}
								aria-expanded={exportMenuOpen}
								data-testid={`${NEXT_TESTIDS.shelfStoryExportBtnPrefix}${story.id}`}
								onClick={() => setExportMenuOpen((open) => !open)}
							>
								导出 ▾
							</button>
							{exportMenuOpen ? (
								<div
									role="menu"
									className="next-export-menu"
									data-testid={`${NEXT_TESTIDS.shelfStoryExportMenuPrefix}${story.id}`}
								>
									<button
										type="button"
										role="menuitem"
										className="next-btn next-btn-ghost"
										data-testid={`${NEXT_TESTIDS.shelfStoryExportPngPrefix}${story.id}`}
										onClick={() => void handleExport("png")}
									>
										导出 .png
									</button>
									<button
										type="button"
										role="menuitem"
										className="next-btn next-btn-ghost"
										data-testid={`${NEXT_TESTIDS.shelfStoryExportCharxPrefix}${story.id}`}
										onClick={() => void handleExport("charx")}
									>
										导出 .charx
									</button>
									<button
										type="button"
										role="menuitem"
										className="next-btn next-btn-ghost"
										data-testid={`${NEXT_TESTIDS.shelfStoryExportZipPrefix}${story.id}`}
										onClick={() => void handleExport("zip")}
									>
										导出 .dramaticer.zip
									</button>
									<button
										type="button"
										role="menuitem"
										className="next-btn next-btn-ghost"
										data-testid={`${NEXT_TESTIDS.shelfStoryExportBookPrefix}${story.id}`}
										onClick={() => void handleExport("book")}
									>
										导出成书
									</button>
									<button
										type="button"
										role="menuitem"
										className="next-btn next-btn-ghost"
										data-testid={`${NEXT_TESTIDS.shelfStoryExportChatPrefix}${story.id}`}
										onClick={() => void handleExport("chat")}
									>
										导出正文
									</button>
								</div>
							) : null}
						</div>
						<button
							type="button"
							className="next-btn next-btn-ghost"
							disabled={busy}
							data-testid={`${NEXT_TESTIDS.shelfStoryArchiveBtnPrefix}${story.id}`}
							onClick={() => void handleArchive()}
						>
							归档
						</button>
					</>
				)}
			</div>
			{confirmPurgeOpen ? (
				<div
					className="next-modal-backdrop"
					data-overlay-open="1"
					onClick={(event) => {
						if (event.target === event.currentTarget) closePurgeModal();
					}}
					onKeyDown={(event) => {
						if (event.key === "Escape") closePurgeModal();
					}}
				>
					<dialog
						open
						aria-modal="true"
						className="next-modal next-stack"
						aria-label="彻底删除故事"
						data-testid={NEXT_TESTIDS.shelfPurgeModal}
						style={{ maxWidth: 420 }}
					>
						<div
							className="next-row"
							style={{ justifyContent: "space-between" }}
						>
							<h3 style={{ margin: 0 }}>彻底删除故事</h3>
							<button
								type="button"
								className="next-btn next-btn-ghost"
								aria-label="关闭"
								disabled={busy}
								onClick={closePurgeModal}
							>
								关闭
							</button>
						</div>
						<p className="next-muted" style={{ margin: 0 }}>
							确定要物理清除「{story.title}
							」吗？此操作将永久删除全部楼层原文、记忆、台账与本地插图，且不可撤销。
						</p>
						<div className="next-row" style={{ justifyContent: "flex-end" }}>
							<button
								type="button"
								className="next-btn"
								disabled={busy}
								data-testid={NEXT_TESTIDS.shelfPurgeCancelBtn}
								onClick={() => setConfirmPurgeOpen(false)}
							>
								取消
							</button>
							<button
								type="button"
								className="next-btn next-btn-primary"
								disabled={busy}
								style={{
									background: "var(--bad)",
									borderColor: "var(--bad)",
									color: "var(--on-cinnabar)",
								}}
								data-testid={NEXT_TESTIDS.shelfPurgeConfirmBtn}
								onClick={() => void handlePurgeConfirm()}
							>
								{busy ? "删除中…" : "确认彻底删除"}
							</button>
						</div>
					</dialog>
				</div>
			) : null}
		</article>
	);
}
