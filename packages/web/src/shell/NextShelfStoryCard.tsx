import type { StoryMetaView, StoryView } from "@dramaticer/protocol";
import {
	type FormEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import { api } from "../api";
import { useOverlay } from "../lib/overlay-stack";
import {
	exportStoryBookFile,
	exportStoryCardFile,
	exportStoryChatFile,
	exportStoryEpubFile,
	exportStoryMdZipFile,
	exportStoryPackFile,
	exportStoryTxtFile,
	exportStoryWikiZipFile,
} from "../lib/story-export";
import { useToast } from "../lib/toast";
import { ActionDisclosure } from "./ActionDisclosure";
import { NEXT_TESTIDS } from "./testids";

type ShelfExportKind =
	| "png"
	| "charx"
	| "zip"
	| "book"
	| "chat"
	| "txt"
	| "wiki-zip"
	| "epub"
	| "md-zip";

interface ShelfExportItem {
	readonly kind: ShelfExportKind;
	readonly label: string;
	readonly testId: string;
}

/** v4 导出弹窗的三组九项，标签沿用原文。 */
const EXPORT_GROUPS: readonly {
	readonly title: string;
	readonly items: readonly ShelfExportItem[];
}[] = [
	{
		title: "阅读与电子书",
		items: [
			{
				kind: "book",
				label: "Markdown 正文",
				testId: NEXT_TESTIDS.shelfStoryExportBookPrefix,
			},
			{
				kind: "txt",
				label: "纯文本",
				testId: NEXT_TESTIDS.shelfStoryExportTxtPrefix,
			},
			{
				kind: "wiki-zip",
				label: "Obsidian 百科",
				testId: NEXT_TESTIDS.shelfStoryExportWikiZipPrefix,
			},
			{
				kind: "epub",
				label: "电子书",
				testId: NEXT_TESTIDS.shelfStoryExportEpubPrefix,
			},
			{
				kind: "md-zip",
				label: "图文归档",
				testId: NEXT_TESTIDS.shelfStoryExportMdZipPrefix,
			},
		],
	},
	{
		title: "存档与迁移",
		items: [
			{
				kind: "zip",
				label: "Dramaticer 故事包",
				testId: NEXT_TESTIDS.shelfStoryExportZipPrefix,
			},
			{
				kind: "chat",
				label: "聊天记录",
				testId: NEXT_TESTIDS.shelfStoryExportChatPrefix,
			},
		],
	},
	{
		title: "角色卡导出",
		items: [
			{
				kind: "png",
				label: "角色卡图",
				testId: NEXT_TESTIDS.shelfStoryExportPngPrefix,
			},
			{
				kind: "charx",
				label: "角色卡包",
				testId: NEXT_TESTIDS.shelfStoryExportCharxPrefix,
			},
		],
	},
];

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
	const mounted = useRef(false);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);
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
			const previous = {
				storyId: story.id,
				pinned: Boolean(story.pinned),
				tags: story.tags ?? [],
			};
			onMetaUpdated(story.id, { ...previous, pinned: nextPinned });
			try {
				const meta = await api.updateStoryMeta(story.id, {
					pinned: nextPinned,
				});
				if (!mounted.current) return;
				onMetaUpdated(story.id, meta);
			} catch (error) {
				if (!mounted.current) return;
				onMetaUpdated(story.id, previous);
				throw error;
			}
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

	const handleExport = (kind: ShelfExportKind) => {
		setExportMenuOpen(false);
		void runAction(async () => {
			if (kind === "zip") {
				await exportStoryPackFile(story.id, story.title);
				toast(`已导出故事包「${story.title}.dramaticer.zip」`);
			} else if (kind === "book") {
				await exportStoryBookFile(story.id);
				toast(`已导出 Markdown 正文「${story.title}.md」`);
			} else if (kind === "chat") {
				await exportStoryChatFile(story.id);
				toast(`已导出聊天记录「${story.title}.jsonl」`);
			} else if (kind === "txt") {
				await exportStoryTxtFile(story.id, { fallbackTitle: story.title });
				toast(`已导出纯文本「${story.title}.txt」`);
			} else if (kind === "wiki-zip") {
				await exportStoryWikiZipFile(story.id, { fallbackTitle: story.title });
				toast(`已导出 Obsidian 百科「${story.title}」`);
			} else if (kind === "epub") {
				await exportStoryEpubFile(story.id, { fallbackTitle: story.title });
				toast(`已导出电子书「${story.title}.epub」`);
			} else if (kind === "md-zip") {
				await exportStoryMdZipFile(story.id, { fallbackTitle: story.title });
				toast(`已导出图文归档「${story.title}」`);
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
							{isArchived ? (
								<strong className="next-story-card-title">{story.title}</strong>
							) : (
								<button
									type="button"
									className="next-story-card-title"
									onClick={() => onOpen(story.id)}
								>
									{story.title}
								</button>
							)}
							<div className="next-row" style={{ gap: "4px" }}>
								{story.pinned ? (
									<span className="next-badge next-badge-accent">置顶</span>
								) : null}
								{isArchived ? <span className="next-badge">已归档</span> : null}
							</div>
						</div>
					)}

					<div className="next-muted">
						{story.floors ?? 0} 楼
						{story.lines ? ` · ${story.lines} 条剧情线` : null}
						{story.openPromises ? ` · ${story.openPromises} 未收的线` : null}
					</div>

					{story.recap ? (
						<p className="next-muted" style={{ margin: 0 }}>
							{story.recap.slice(0, 88)}
						</p>
					) : null}
				</div>
			</div>

			<div className="next-row next-story-actions">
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
									{EXPORT_GROUPS.map((group) => (
										<div key={group.title} className="next-export-group">
											<span className="next-muted">{group.title}</span>
											{group.items.map((item) => (
												<button
													key={item.kind}
													type="button"
													role="menuitem"
													className="next-btn next-btn-ghost"
													data-testid={`${item.testId}${story.id}`}
													onClick={() => void handleExport(item.kind)}
												>
													{item.label}
												</button>
											))}
										</div>
									))}
								</div>
							) : null}
						</div>
						<ActionDisclosure label="管理">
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
								className="next-btn next-btn-ghost"
								disabled={busy}
								data-testid={`${NEXT_TESTIDS.shelfStoryArchiveBtnPrefix}${story.id}`}
								onClick={() => void handleArchive()}
							>
								归档
							</button>
						</ActionDisclosure>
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
