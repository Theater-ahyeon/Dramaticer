import type { StorySourceKind, StoryView } from "@dramaticer/protocol";
import { type Dispatch, type SetStateAction, useEffect, useState } from "react";
import { Cover, Num, TLink } from "./ui";

export const SOURCE_LABELS: Readonly<Record<StorySourceKind, string>> = {
	card: "角色卡",
	canon: "原著",
	worldsmith: "创世",
	blank: "空白",
};

export function storyAgo(iso: string | null | undefined): string {
	if (iso === null || iso === undefined) return "还没开始";
	const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
	if (days <= 0) return "今天";
	return `${days} 天前`;
}

export function storyPlayPath(story: StoryView): string {
	return `/stories/${encodeURIComponent(story.id)}/play`;
}

export interface LibraryHeroBannerProps {
	readonly story: StoryView;
	readonly exportingId: string | null;
	readonly archivingId: string | null;
	readonly onTogglePin: (story: StoryView) => void;
	readonly onCloneWorld: (story: StoryView) => void;
	readonly onRename: (story: StoryView) => void;
	readonly onExportPack: (story: StoryView) => void;
	readonly onArchive: (story: StoryView) => void;
}

/** 书架顶部「继续上次」头图卡片。 */
export function LibraryHeroBanner({
	story,
	exportingId,
	archivingId,
	onTogglePin,
	onCloneWorld,
	onRename,
	onExportPack,
	onArchive,
}: LibraryHeroBannerProps) {
	const to = storyPlayPath(story);
	const [heroMenuOpen, setHeroMenuOpen] = useState(false);

	useEffect(() => {
		if (!heroMenuOpen) return;
		const onDown = (event: PointerEvent) => {
			if (
				event.target instanceof Element &&
				event.target.closest(".hero-more-wrap") !== null
			) {
				return;
			}
			setHeroMenuOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setHeroMenuOpen(false);
		};
		window.addEventListener("pointerdown", onDown);
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("pointerdown", onDown);
			window.removeEventListener("keydown", onKey);
		};
	}, [heroMenuOpen]);
	return (
		<div className="hero">
			<TLink
				className="hero-cover"
				to={to}
				aria-label={`打开${story.title}`}
				tabIndex={-1}
			>
				<Cover storyId={story.id} title={story.title} />
			</TLink>
			<div className="hero-body">
				<div className="hero-meta-row">
					<span className="label">继续上次 · 第 {story.chapter ?? 1} 章</span>
					<div className="stats">
						<span>
							<b>
								<Num value={story.floors ?? 0} />
							</b>
							楼
						</span>
						<span>
							<b>
								<Num value={story.lines ?? 0} />
							</b>
							剧情线
						</span>
						{(story.openPromises ?? 0) > 0 ? (
							<span>
								<b>
									<Num value={story.openPromises ?? 0} />
								</b>
								未收的线
							</span>
						) : null}
						<span>
							<b className="stat-text">
								{storyAgo(story.updatedAt ?? story.createdAt)}
							</b>
						</span>
					</div>
				</div>
				<h1 title={story.title}>{story.title}</h1>
				<p className="recap">
					{(() => {
						const cleaned = (story.recap ?? "")
							.replace(/\[igs-[a-z-]+:[^\]]*\]/gi, "")
							.replace(/<IMG\b[^>]*>[\s\S]*?<\/IMG>/gi, "")
							.replace(/\s+/g, " ")
							.trim();
						return cleaned === "" ? "暂无内容" : cleaned;
					})()}
				</p>
			</div>
			<div className="hero-cta">
				<TLink className="btn gold" to={to}>
					继续 ▸
				</TLink>
				<div className="hero-more-wrap">
					<button
						type="button"
						className="btn ghost sm"
						data-testid="hero-more-btn"
						aria-label={`更多操作：${story.title}`}
						aria-expanded={heroMenuOpen}
						onClick={() => setHeroMenuOpen((v) => !v)}
					>
						⋯
					</button>
					{heroMenuOpen ? (
						<div
							className="lib-manage-menu hero-more-menu"
							aria-label="继续故事更多操作"
						>
							<button
								type="button"
								className="btn ghost sm"
								aria-pressed={story.pinned === true}
								aria-label={
									story.pinned === true
										? `取消置顶：${story.title}`
										: `置顶故事：${story.title}`
								}
								onClick={() => {
									setHeroMenuOpen(false);
									onTogglePin(story);
								}}
							>
								{story.pinned === true ? "★ 取消置顶" : "☆ 置顶到前排"}
							</button>
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => {
									setHeroMenuOpen(false);
									onCloneWorld(story);
								}}
							>
								同世界开新局
							</button>
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => {
									setHeroMenuOpen(false);
									onRename(story);
								}}
							>
								重命名
							</button>
							<button
								type="button"
								className="btn ghost sm"
								disabled={exportingId === story.id}
								onClick={() => {
									setHeroMenuOpen(false);
									onExportPack(story);
								}}
							>
								{exportingId === story.id ? "导出中…" : "导出故事包"}
							</button>
							<button
								type="button"
								className="btn ghost sm danger"
								aria-label={`移出书架：${story.title}`}
								title="移出书架（保留全部楼层，可随时恢复）"
								disabled={archivingId === story.id}
								onClick={() => {
									setHeroMenuOpen(false);
									onArchive(story);
								}}
							>
								移出书架
							</button>
						</div>
					) : null}
				</div>
			</div>
		</div>
	);
}

export interface LibraryCompactListProps {
	readonly stories: readonly StoryView[];
	readonly batchMode: boolean;
	readonly selectedIds: ReadonlySet<string>;
	readonly openCardMenuId: string | null;
	readonly exportingId: string | null;
	readonly archivingId: string | null;
	readonly onToggleSelect: (id: string) => void;
	readonly onSelectTag: (tag: string) => void;
	readonly onTogglePin: (story: StoryView) => void;
	readonly setOpenCardMenuId: Dispatch<SetStateAction<string | null>>;
	readonly onManage: (story: StoryView, focus: "rename" | "tags") => void;
	readonly onCloneWorld: (story: StoryView) => void;
	readonly onExportPack: (story: StoryView) => void;
	readonly onArchive: (story: StoryView) => void;
}

/** 书架紧凑列表视图。 */
export function LibraryCompactList({
	stories,
	batchMode,
	selectedIds,
	openCardMenuId,
	exportingId,
	archivingId,
	onToggleSelect,
	onSelectTag,
	onTogglePin,
	setOpenCardMenuId,
	onManage,
	onCloneWorld,
	onExportPack,
	onArchive,
}: LibraryCompactListProps) {
	return (
		<ul className="shelf-list" aria-label="故事列表">
			{stories.map((story) => {
				const isPinned = story.pinned === true;
				const isSelected = selectedIds.has(story.id);
				const sourceKind = story.sourceKind ?? "blank";
				const to = storyPlayPath(story);
				const [heroMenuOpen, setHeroMenuOpen] = useState(false);

				useEffect(() => {
					if (!heroMenuOpen) return;
					const onDown = (event: PointerEvent) => {
						if (
							event.target instanceof Element &&
							event.target.closest(".hero-more-wrap") !== null
						) {
							return;
						}
						setHeroMenuOpen(false);
					};
					const onKey = (event: KeyboardEvent) => {
						if (event.key === "Escape") setHeroMenuOpen(false);
					};
					window.addEventListener("pointerdown", onDown);
					window.addEventListener("keydown", onKey);
					return () => {
						window.removeEventListener("pointerdown", onDown);
						window.removeEventListener("keydown", onKey);
					};
				}, [heroMenuOpen]);
				return (
					<li
						key={story.id}
						className={`shelf-row${isPinned ? " is-pinned" : ""}${isSelected ? " is-selected" : ""}`}
						style={
							openCardMenuId === story.id
								? { position: "relative", zIndex: 25 }
								: undefined
						}
					>
						{batchMode ? (
							<input
								type="checkbox"
								aria-label={`选择故事：${story.title}`}
								checked={isSelected}
								onChange={() => onToggleSelect(story.id)}
							/>
						) : null}
						<TLink className="shelf-row-cover" to={to} tabIndex={-1}>
							<Cover storyId={story.id} title={story.title} />
						</TLink>
						<div className="shelf-row-main">
							<TLink className="shelf-row-title" to={to}>
								{isPinned ? (
									<span className="book-pin-mark" aria-hidden="true">
										★{" "}
									</span>
								) : null}
								{story.title}
							</TLink>
							<div className="shelf-row-sub">
								<span className="label">
									第 {story.chapter ?? 1} 章 · {story.floors ?? 0} 楼 ·{" "}
									{storyAgo(story.updatedAt ?? story.createdAt)}
								</span>
								<span className="lib-badge">{SOURCE_LABELS[sourceKind]}</span>
								{story.hasCardFrontend ? (
									<span className="lib-badge">含前端</span>
								) : null}
								{story.forkedFromTitle ? (
									<span className="lib-badge">
										分支自 {story.forkedFromTitle}
									</span>
								) : null}
								{(story.tags ?? []).slice(0, 4).map((tag) => (
									<button
										key={tag}
										type="button"
										className="lib-tag-pill"
										onClick={() => onSelectTag(tag)}
									>
										#{tag}
									</button>
								))}
							</div>
						</div>
						{!batchMode ? (
							<div className="shelf-row-ops">
								<TLink className="btn gold sm" to={to}>
									继续
								</TLink>
								<button
									type="button"
									className="btn ghost sm"
									aria-pressed={isPinned}
									aria-label={
										isPinned
											? `取消置顶：${story.title}`
											: `置顶故事：${story.title}`
									}
									onClick={() => onTogglePin(story)}
								>
									{isPinned ? "★" : "☆"}
								</button>
								<span className="flr-more-wrap">
									<button
										type="button"
										className="btn ghost sm"
										aria-label={`更多操作：${story.title}`}
										aria-haspopup="menu"
										aria-expanded={openCardMenuId === story.id}
										onClick={(event) => {
											event.stopPropagation();
											setOpenCardMenuId((prev) =>
												prev === story.id ? null : story.id,
											);
										}}
									>
										⋯
									</button>
									{openCardMenuId === story.id ? (
										<div
											className="flr-more-menu"
											role="menu"
											aria-label={`更多操作：${story.title}`}
										>
											<button
												type="button"
												role="menuitem"
												onClick={() => {
													setOpenCardMenuId(null);
													onManage(story, "rename");
												}}
											>
												重命名
											</button>
											<button
												type="button"
												role="menuitem"
												onClick={() => {
													setOpenCardMenuId(null);
													onManage(story, "tags");
												}}
											>
												管理标签
											</button>
											<button
												type="button"
												role="menuitem"
												onClick={() => onCloneWorld(story)}
											>
												同世界开新局
											</button>
											<button
												type="button"
												role="menuitem"
												disabled={exportingId === story.id}
												onClick={() => {
													setOpenCardMenuId(null);
													onExportPack(story);
												}}
											>
												{exportingId === story.id ? "导出中…" : "导出故事包"}
											</button>
											<button
												type="button"
												role="menuitem"
												disabled={archivingId === story.id}
												onClick={() => {
													setOpenCardMenuId(null);
													onArchive(story);
												}}
											>
												移出书架
											</button>
										</div>
									) : null}
								</span>
							</div>
						) : null}
					</li>
				);
			})}
		</ul>
	);
}

/** 书脊视图单个故事卡主体（普通链接态 / 批量多选态）。 */
export function LibraryBookCardBody({
	story,
	isPinned,
	isSelected,
	batchMode,
	onToggleSelect,
}: {
	readonly story: StoryView;
	readonly isPinned: boolean;
	readonly isSelected: boolean;
	readonly batchMode: boolean;
	readonly onToggleSelect: (id: string) => void;
}) {
	const sourceKind = story.sourceKind ?? "blank";
	if (batchMode) {
		return (
			<button
				type="button"
				className="book book-select-card"
				aria-pressed={isSelected}
				onClick={() => onToggleSelect(story.id)}
			>
				<Cover storyId={story.id} title={story.title} />
				<div className="book-meta">
					<h2>
						<span className="book-select-mark" aria-hidden="true">
							{isSelected ? "☑ " : "☐ "}
						</span>
						{story.title}
					</h2>
					<span className="label">
						第 {story.chapter ?? 1} 章 · {story.floors ?? 0} 楼 ·{" "}
						{storyAgo(story.updatedAt ?? story.createdAt)}
					</span>
				</div>
			</button>
		);
	}
	return (
		<TLink className="book" to={storyPlayPath(story)}>
			<Cover storyId={story.id} title={story.title} />
			<div className="book-meta">
				<h2>
					{isPinned ? (
						<span className="book-pin-mark" aria-hidden="true">
							★{" "}
						</span>
					) : null}
					{story.title}
				</h2>
				<span className="label">
					第 {story.chapter ?? 1} 章 · {story.floors ?? 0} 楼 ·{" "}
					{storyAgo(story.updatedAt ?? story.createdAt)}
				</span>
				<div className="book-badges">
					<span className="lib-badge">{SOURCE_LABELS[sourceKind]}</span>
					{story.hasCardFrontend ? (
						<span className="lib-badge">含前端</span>
					) : null}
					{story.forkedFromTitle ? (
						<span className="lib-badge">分支自 {story.forkedFromTitle}</span>
					) : null}
				</div>
				{(story.tags ?? []).length > 0 ? (
					<div className="book-tags">
						{(story.tags ?? []).slice(0, 3).map((tag) => (
							<span key={tag} className="lib-tag-pill">
								#{tag}
							</span>
						))}
					</div>
				) : null}
				{story.recap ? <p>{story.recap}</p> : null}
			</div>
		</TLink>
	);
}

/** 书脊视图末尾「新建故事」占位卡。 */
export function NewStoryCard({ onOpen }: { readonly onOpen: () => void }) {
	return (
		<button type="button" className="book add" onClick={onOpen}>
			<span className="plus" aria-hidden="true">
				＋
			</span>
			<h2>新建故事</h2>
			<p>
				导入角色卡
				<br />
				或空白开局
			</p>
		</button>
	);
}
