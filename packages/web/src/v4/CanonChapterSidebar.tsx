import type {
	CanonChapterExtractionRecord,
	CanonChapterView,
} from "@dramaticer/protocol";
import { Fragment, type RefObject } from "react";
import { CHAPTER_STATUS_LABELS } from "./canon-book-search";
import { CHAPTER_KIND_LABELS } from "./canon-labels";

export type CanonChapterStatusFilter = "all" | "failed" | "pending";

export interface CanonChapterSidebarProps {
	readonly listRef: RefObject<HTMLElement | null>;
	readonly chapters: readonly CanonChapterView[];
	readonly selectedId: string | null;
	readonly mobileTocOpen: boolean;
	readonly progressByChapter: ReadonlyMap<
		string,
		CanonChapterExtractionRecord | null
	>;
	readonly failedChaptersCount: number;
	readonly chapterQuery: string;
	readonly chapterStatusFilter: CanonChapterStatusFilter;
	readonly onChapterQueryChange: (value: string) => void;
	readonly onChapterStatusFilterChange: (
		value: CanonChapterStatusFilter,
	) => void;
	readonly onSelectChapter: (chapterId: string) => void;
	readonly onScrollToSelected: () => void;
}

/** 原著章节目录侧栏：支持关键词/失败态筛选、卷名分组与快速定位。 */
export function CanonChapterSidebar({
	listRef,
	chapters,
	selectedId,
	mobileTocOpen,
	progressByChapter,
	failedChaptersCount,
	chapterQuery,
	chapterStatusFilter,
	onChapterQueryChange,
	onChapterStatusFilterChange,
	onSelectChapter,
	onScrollToSelected,
}: CanonChapterSidebarProps) {
	const needle = chapterQuery.trim().toLowerCase();
	const filteredChapters = chapters.filter((item) => {
		const progress = progressByChapter.get(item.id) ?? null;
		if (chapterStatusFilter === "failed" && progress?.status !== "failed") {
			return false;
		}
		if (
			chapterStatusFilter === "pending" &&
			progress !== null &&
			progress.status !== "pending"
		) {
			return false;
		}
		if (needle.length === 0) return true;
		return (
			item.title.toLowerCase().includes(needle) ||
			String(item.ordinal).includes(needle) ||
			(item.volumeTitle?.toLowerCase().includes(needle) ?? false)
		);
	});

	return (
		<aside
			ref={listRef}
			className="page canon-chapters"
			data-mobile-open={mobileTocOpen ? "true" : undefined}
			aria-label="章节目录"
		>
			{chapters.length > 4 ? (
				<div
					style={{
						display: "grid",
						gap: 6,
						marginBottom: 8,
					}}
				>
					<input
						className="v4in"
						type="search"
						aria-label="筛选章节"
						placeholder="搜索章节标题、卷名或序号…"
						value={chapterQuery}
						onChange={(event) => onChapterQueryChange(event.target.value)}
					/>
					<div
						style={{
							display: "flex",
							flexWrap: "wrap",
							alignItems: "center",
							gap: 6,
						}}
					>
						{failedChaptersCount > 0 ? (
							<>
								<button
									type="button"
									className="chip"
									aria-pressed={chapterStatusFilter === "all"}
									onClick={() => onChapterStatusFilterChange("all")}
								>
									全部 ({chapters.length})
								</button>
								<button
									type="button"
									className="chip"
									aria-pressed={chapterStatusFilter === "failed"}
									onClick={() => onChapterStatusFilterChange("failed")}
								>
									失败 ({failedChaptersCount})
								</button>
							</>
						) : null}
						{selectedId !== null ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={onScrollToSelected}
							>
								跳到当前
							</button>
						) : null}
					</div>
				</div>
			) : null}
			{filteredChapters.length === 0 ? (
				<div
					className="muted"
					style={{
						padding: "10px 4px",
						display: "flex",
						alignItems: "center",
						justifyContent: "space-between",
						gap: 8,
					}}
				>
					<span>没有匹配的章节。</span>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => {
							onChapterQueryChange("");
							onChapterStatusFilterChange("all");
						}}
					>
						清空筛选
					</button>
				</div>
			) : (
				filteredChapters.map((item, index, list) => {
					const progress = progressByChapter.get(item.id) ?? null;
					return (
						<Fragment key={item.id}>
							{showVolume(list, index) ? (
								<div className="canon-vol">{item.volumeTitle}</div>
							) : null}
							<button
								type="button"
								className={item.id === selectedId ? "canon-ch on" : "canon-ch"}
								aria-current={item.id === selectedId ? "true" : undefined}
								onClick={() => onSelectChapter(item.id)}
							>
								<span className="num">{item.ordinal}</span>
								<span className="canon-chtitle">{item.title}</span>
								<span className="canon-chmeta">
									<span className="label">
										{CHAPTER_KIND_LABELS[item.kind]} · {item.paragraphCount} 段
									</span>
									<span
										className="canon-status"
										data-status={progress?.status ?? "none"}
									>
										{progress === null
											? "未抽取"
											: CHAPTER_STATUS_LABELS[progress.status]}
									</span>
								</span>
							</button>
						</Fragment>
					);
				})
			)}
		</aside>
	);
}

function showVolume(
	chapters: readonly CanonChapterView[],
	index: number,
): boolean {
	const chapter = chapters[index];
	if (chapter === undefined || chapter.volumeTitle === null) return false;
	return chapters[index - 1]?.volumeTitle !== chapter.volumeTitle;
}
