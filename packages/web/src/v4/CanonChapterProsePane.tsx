import type {
	CanonChapterRecord,
	CanonChapterView,
} from "@dramaticer/protocol";
import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import {
	type CanonAliasEntityRef,
	type CanonExemplarItem,
	MAX_CANON_STYLE_EXEMPLAR_CHARS,
	searchCanonChapterParagraphs,
} from "./canon-book-search";

export interface CanonProseSearchState {
	readonly proseQuery: string;
	readonly setProseQuery: (value: string) => void;
	readonly searchScope: "chapter" | "book";
	readonly setSearchScope: (scope: "chapter" | "book") => void;
	readonly bookSearchLoading: boolean;
	readonly loadAllChaptersForSearch: () => Promise<void>;
	readonly proseSearchResult: ReturnType<
		typeof searchCanonChapterParagraphs
	> | null;
}

/** 管理原著原文检索状态（本章/全书懒加载缓存与别名感知检索）。 */
export function useCanonProseSearch(input: {
	readonly bookId: string;
	readonly chapters: readonly CanonChapterView[];
	readonly currentChapter: CanonChapterRecord | null;
	readonly aliasEntities: readonly CanonAliasEntityRef[];
	readonly toast: (message: string) => void;
}): CanonProseSearchState {
	const { bookId, chapters, currentChapter, aliasEntities, toast } = input;
	const [proseQuery, setProseQuery] = useState("");
	const [searchScope, setSearchScope] = useState<"chapter" | "book">("chapter");
	const [bookSearchLoading, setBookSearchLoading] = useState(false);
	const [cachedChapters, setCachedChapters] = useState<
		Readonly<Record<string, CanonChapterRecord>>
	>({});

	// biome-ignore lint/correctness/useExhaustiveDependencies: 换书时清空检索词与全书章节缓存
	useEffect(() => {
		setProseQuery("");
		setSearchScope("chapter");
		setCachedChapters({});
	}, [bookId]);

	useEffect(() => {
		if (currentChapter === null) return;
		setCachedChapters((prev) =>
			prev[currentChapter.id] === currentChapter
				? prev
				: { ...prev, [currentChapter.id]: currentChapter },
		);
	}, [currentChapter]);

	const loadAllChaptersForSearch = async () => {
		setSearchScope("book");
		const missing = chapters.filter(
			(item) => cachedChapters[item.id] === undefined,
		);
		if (missing.length === 0) return;
		setBookSearchLoading(true);
		try {
			const loadedEntries: Record<string, CanonChapterRecord> = {};
			for (const item of missing) {
				const record = await api.getCanonChapter(bookId, item.id);
				loadedEntries[record.id] = record;
			}
			setCachedChapters((prev) => ({ ...prev, ...loadedEntries }));
		} catch (error) {
			toast(error instanceof Error ? error.message : String(error));
		} finally {
			setBookSearchLoading(false);
		}
	};

	const proseSearchResult = useMemo(() => {
		const trimmed = proseQuery.trim();
		if (trimmed.length === 0) return null;
		const targetChapters =
			searchScope === "book"
				? Object.values(cachedChapters)
				: currentChapter === null
					? []
					: [currentChapter];
		return searchCanonChapterParagraphs({
			query: trimmed,
			chapters: targetChapters,
			entities: aliasEntities,
			limit: 40,
		});
	}, [proseQuery, searchScope, cachedChapters, currentChapter, aliasEntities]);

	return {
		proseQuery,
		setProseQuery,
		searchScope,
		setSearchScope,
		bookSearchLoading,
		loadAllChaptersForSearch,
		proseSearchResult,
	};
}

export interface CanonChapterProsePaneProps {
	readonly selected: CanonChapterView;
	readonly chapterData: CanonChapterRecord;
	readonly proseSearch: CanonProseSearchState;
	readonly pickedExemplars: readonly CanonExemplarItem[];
	readonly onToggleExemplar: (item: CanonExemplarItem) => void;
	readonly onJumpToChapterOrdinal: (ordinal: number) => void;
}

/** 原著章节原文阅读与别名感知全文检索面板（支持整段摘录为文风示范）。 */
export function CanonChapterProsePane({
	selected,
	chapterData,
	proseSearch,
	pickedExemplars,
	onToggleExemplar,
	onJumpToChapterOrdinal,
}: CanonChapterProsePaneProps) {
	const {
		proseQuery,
		setProseQuery,
		searchScope,
		setSearchScope,
		bookSearchLoading,
		loadAllChaptersForSearch,
		proseSearchResult,
	} = proseSearch;

	return (
		<>
			<div
				style={{
					display: "flex",
					flexWrap: "wrap",
					alignItems: "center",
					gap: 6,
					marginTop: 10,
				}}
			>
				<input
					type="search"
					className="v4in"
					style={{ flex: "1 1 200px" }}
					aria-label="检索原著原文段落"
					placeholder="搜索原文关键词或人物/地点别名（返回完整自然段）…"
					value={proseQuery}
					onChange={(event) => setProseQuery(event.target.value)}
				/>
				<button
					type="button"
					className="chip"
					aria-pressed={searchScope === "chapter"}
					onClick={() => setSearchScope("chapter")}
				>
					本章
				</button>
				<button
					type="button"
					className="chip"
					aria-pressed={searchScope === "book"}
					disabled={bookSearchLoading}
					onClick={() => void loadAllChaptersForSearch()}
				>
					{bookSearchLoading ? "加载全书中…" : "全书检索"}
				</button>
				{proseQuery.trim().length > 0 ? (
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => setProseQuery("")}
					>
						清空
					</button>
				) : null}
			</div>
			{proseSearchResult !== null ? (
				<div
					data-testid="canon-prose-search-results"
					style={{ display: "grid", gap: 8, marginTop: 10 }}
				>
					<div
						style={{
							display: "flex",
							flexWrap: "wrap",
							alignItems: "center",
							gap: 8,
						}}
					>
						<span className="muted">
							命中 {proseSearchResult.hits.length} 段（完整自然段）
						</span>
						{proseSearchResult.matchedEntities.length > 0 ? (
							<span className="label">
								已关联别名：
								{proseSearchResult.matchedEntities
									.map((entity) =>
										entity.aliases.length > 0
											? `${entity.name}（${entity.aliases.join("、")}）`
											: entity.name,
									)
									.join("；")}
							</span>
						) : null}
					</div>
					{proseSearchResult.hits.length === 0 ? (
						<p className="muted">
							没有找到匹配的原文段落
							{searchScope === "chapter" ? "，可尝试点击「全书检索」。" : "。"}
						</p>
					) : (
						<ol className="canon-paras">
							{proseSearchResult.hits.map((hit) => {
								const itemKey = `${hit.chapterOrdinal}:${hit.paragraphIndex}`;
								const clipped = hit.paragraph
									.trim()
									.slice(0, MAX_CANON_STYLE_EXEMPLAR_CHARS);
								const isPicked = pickedExemplars.some(
									(existing) =>
										existing.key === itemKey || existing.text === clipped,
								);
								return (
									<li key={`${hit.chapterId}-${hit.paragraphIndex}`}>
										<span className="num">{hit.paragraphIndex}</span>
										<div style={{ display: "grid", gap: 4 }}>
											<div
												style={{
													display: "flex",
													flexWrap: "wrap",
													alignItems: "center",
													justifyContent: "space-between",
													gap: 6,
												}}
											>
												<span className="label">{hit.citation}</span>
												<div
													style={{
														display: "inline-flex",
														gap: 6,
													}}
												>
													{hit.chapterId !== selected.id ? (
														<button
															type="button"
															className="btn ghost sm"
															onClick={() =>
																onJumpToChapterOrdinal(hit.chapterOrdinal)
															}
														>
															跳转该章
														</button>
													) : null}
													<button
														type="button"
														className="chip"
														aria-pressed={isPicked}
														aria-label={`摘录${hit.citation}为文风示范`}
														onClick={() =>
															onToggleExemplar({
																key: itemKey,
																chapterOrdinal: hit.chapterOrdinal,
																chapterTitle: hit.chapterTitle,
																paragraphIndex: hit.paragraphIndex,
																text: hit.paragraph,
															})
														}
													>
														{isPicked ? "已摘录" : "摘录示范"}
													</button>
												</div>
											</div>
											<p>{hit.paragraph}</p>
										</div>
									</li>
								);
							})}
						</ol>
					)}
				</div>
			) : (
				<ol className="canon-paras">
					{chapterData.paragraphs.map((paragraph, index) => {
						const paragraphIndex = index + 1;
						const itemKey = `${selected.ordinal}:${paragraphIndex}`;
						const clipped = paragraph
							.trim()
							.slice(0, MAX_CANON_STYLE_EXEMPLAR_CHARS);
						const isPicked = pickedExemplars.some(
							(existing) =>
								existing.key === itemKey || existing.text === clipped,
						);
						return (
							<li key={`${index}-${paragraph.slice(0, 8)}`}>
								<span className="num">{paragraphIndex}</span>
								<div
									style={{
										display: "flex",
										alignItems: "flex-start",
										justifyContent: "space-between",
										gap: 8,
									}}
								>
									<p style={{ flex: 1, minWidth: 0 }}>{paragraph}</p>
									<button
										type="button"
										className="chip"
										style={{ flexShrink: 0 }}
										aria-pressed={isPicked}
										aria-label={`摘录第 ${selected.ordinal} 章第 ${paragraphIndex} 段为文风示范`}
										onClick={() =>
											onToggleExemplar({
												key: itemKey,
												chapterOrdinal: selected.ordinal,
												chapterTitle: selected.title,
												paragraphIndex,
												text: paragraph,
											})
										}
									>
										{isPicked ? "已摘录" : "摘录示范"}
									</button>
								</div>
							</li>
						);
					})}
				</ol>
			)}
		</>
	);
}
