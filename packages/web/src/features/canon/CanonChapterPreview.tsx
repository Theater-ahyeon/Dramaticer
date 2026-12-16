import type {
	CanonBookDetailView,
	CanonBookView,
	CanonChapterKind,
	CanonChapterRecord,
	CanonChapterView,
	CanonCompiledView,
} from "@dramaticer/protocol";
import { useEffect, useMemo, useState } from "react";
import { ApiError, api } from "../../api";
import { NEXT_TESTIDS } from "../../lib/testids";
import { useToast } from "../../lib/toast";
import {
	buildChapterCutInOpeningText,
	saveLocalCanonCursor,
} from "./canon-cursor-state";

export interface CanonChapterPreviewProps {
	readonly book: CanonBookView;
	readonly chapter: CanonChapterView;
	readonly chapterDetail: CanonChapterRecord | null;
	readonly loadingDetail: boolean;
	readonly totalChapters: number;
	readonly compiled: CanonCompiledView | null;
	readonly onError: (err: unknown) => void;
	readonly onOpenStory: (storyId: string) => void;
	readonly onChapterUpdated: (chapter: CanonChapterRecord) => void;
	readonly onBookDetail: (
		detail: CanonBookDetailView,
		chapterId: string,
	) => void;
}

interface ChapterInUseNotice {
	readonly message: string;
	readonly chapterTitle: string;
	readonly storyIds: readonly string[];
}

function chapterInUseNotice(error: unknown): ChapterInUseNotice | null {
	if (!(error instanceof ApiError) || error.status !== 409) return null;
	if (error.body.code !== "canon_chapter_in_use") return null;
	return {
		message: error.body.message,
		chapterTitle: error.body.chapterTitle ?? "",
		storyIds: error.body.storyIds ?? [],
	};
}

const CHAPTER_KIND_OPTIONS: readonly {
	readonly value: CanonChapterKind;
	readonly label: string;
}[] = [
	{ value: "chapter", label: "章节" },
	{ value: "prologue", label: "序章" },
	{ value: "epilogue", label: "尾声" },
	{ value: "extra", label: "番外" },
];

export function CanonChapterPreview({
	book,
	chapter,
	chapterDetail,
	loadingDetail,
	totalChapters,
	compiled,
	onError,
	onOpenStory,
	onChapterUpdated,
	onBookDetail,
}: CanonChapterPreviewProps) {
	const toast = useToast();
	const [paraStart, setParaStart] = useState(1);
	const [paraEnd, setParaEnd] = useState(5);
	const [storyTitle, setStoryTitle] = useState("");
	const [identityKind, setIdentityKind] = useState<"custom" | "canon">(
		"custom",
	);
	const [playerName, setPlayerName] = useState("旅人");
	const [starting, setStarting] = useState(false);
	const [titleDraft, setTitleDraft] = useState(chapter.title);
	const [kindDraft, setKindDraft] = useState<CanonChapterKind>(chapter.kind);
	const [chapterBusy, setChapterBusy] = useState(false);
	const [splitIndex, setSplitIndex] = useState(1);
	const [inUseNotice, setInUseNotice] = useState<ChapterInUseNotice | null>(
		null,
	);

	useEffect(() => {
		setTitleDraft(chapter.title);
		setKindDraft(chapter.kind);
	}, [chapter.title, chapter.kind]);

	const maxPara = Math.max(
		1,
		chapterDetail?.paragraphs.length ?? chapter.paragraphCount,
	);

	useEffect(() => {
		setSplitIndex((prev) =>
			Math.min(Math.max(1, prev), Math.max(1, maxPara - 1)),
		);
	}, [maxPara]);
	const safeStart = Math.min(Math.max(1, paraStart), maxPara);
	const safeEnd = Math.min(Math.max(safeStart, paraEnd), maxPara);

	const previewParagraphs = useMemo(() => {
		if (!chapterDetail) return [];
		return chapterDetail.paragraphs.slice(safeStart - 1, safeEnd);
	}, [chapterDetail, safeStart, safeEnd]);

	const handleStartFromChapter = async () => {
		if (starting) return;
		setStarting(true);
		onError(null);
		try {
			const title = storyTitle.trim() || `${book.title} · ${chapter.title}`;
			const cleanPlayer = playerName.trim() || "旅人";
			const isCompiled = compiled?.compilation.status === "done";
			const matchingEvent = isCompiled
				? (compiled.events.find(
						(ev) => !ev.isInterlude && ev.chapterOrdinal === chapter.ordinal,
					) ??
					compiled.events.find(
						(ev) => !ev.isInterlude && ev.chapterOrdinal >= chapter.ordinal,
					) ??
					compiled.events.find((ev) => !ev.isInterlude))
				: undefined;

			if (isCompiled && matchingEvent) {
				const started = await api.startCanonStory({
					title,
					bookId: book.id,
					startEventId: matchingEvent.id,
					identityKind,
					playerName: cleanPlayer,
				});
				toast(`已从《${book.title}》第 ${chapter.ordinal} 章开局`);
				onOpenStory(started.story.id);
				return;
			}

			const detail =
				chapterDetail ?? (await api.getCanonChapter(book.id, chapter.id));
			const openingText = buildChapterCutInOpeningText({
				book,
				chapter: detail,
				paragraphStart: safeStart,
				paragraphEnd: safeEnd,
				playerName: cleanPlayer,
			});
			const story = await api.createStory({ title, openingText });
			saveLocalCanonCursor(story.id, {
				storyId: story.id,
				bookId: book.id,
				bookTitle: book.title,
				chapterId: detail.id,
				chapterOrdinal: detail.ordinal,
				chapterTitle: detail.title,
				totalChapters,
				startChapterOrdinal: detail.ordinal,
				paragraphStart: safeStart,
				paragraphEnd: safeEnd,
				totalParagraphs: detail.paragraphs.length,
				allowFullBookSpoilers: false,
				manualJumpCount: 0,
			});
			toast(`已从《${book.title}》第 ${detail.ordinal} 章切入创建故事`);
			onOpenStory(story.id);
		} catch (err) {
			onError(err);
		} finally {
			setStarting(false);
		}
	};

	const handleSaveChapter = async () => {
		if (chapterBusy) return;
		const title = titleDraft.trim();
		if (title.length === 0) {
			onError(new Error("章节标题不能为空"));
			return;
		}
		setChapterBusy(true);
		onError(null);
		setInUseNotice(null);
		try {
			const updated = await api.updateCanonChapter(book.id, chapter.id, {
				title,
				kind: kindDraft,
			});
			onChapterUpdated(updated);
			toast("已保存章节标题与类型");
		} catch (err) {
			const notice = chapterInUseNotice(err);
			if (notice !== null) {
				setInUseNotice(notice);
			} else {
				onError(err);
			}
		} finally {
			setChapterBusy(false);
		}
	};

	const handleChapterMutationError = (err: unknown): void => {
		const notice = chapterInUseNotice(err);
		if (notice !== null) {
			setInUseNotice(notice);
		} else {
			onError(err);
		}
	};

	const handleMergeNext = async () => {
		if (chapterBusy || chapter.ordinal >= totalChapters) return;
		setChapterBusy(true);
		onError(null);
		setInUseNotice(null);
		try {
			const detail = await api.mergeCanonChapter(book.id, chapter.id);
			onBookDetail(detail, chapter.id);
			toast(`已合并下一章，现共 ${detail.chapters.length} 章`);
		} catch (err) {
			handleChapterMutationError(err);
		} finally {
			setChapterBusy(false);
		}
	};

	const handleSplitChapter = async () => {
		if (chapterBusy || maxPara < 2) return;
		if (
			!Number.isInteger(splitIndex) ||
			splitIndex < 1 ||
			splitIndex >= maxPara
		) {
			onError(
				new Error(`拆分位置必须是 1 到 ${Math.max(1, maxPara - 1)} 之间的整数`),
			);
			return;
		}
		setChapterBusy(true);
		onError(null);
		setInUseNotice(null);
		try {
			const detail = await api.splitCanonChapter(
				book.id,
				chapter.id,
				splitIndex,
			);
			onBookDetail(detail, chapter.id);
			toast(`已在第 ${splitIndex} 段后拆分章节`);
		} catch (err) {
			handleChapterMutationError(err);
		} finally {
			setChapterBusy(false);
		}
	};

	return (
		<div className="next-stack" data-testid={NEXT_TESTIDS.canonChapterPreview}>
			<div className="next-stack" style={{ gap: "8px" }}>
				<div className="next-row" style={{ flexWrap: "wrap" }}>
					<input
						type="text"
						className="next-input"
						style={{ flex: "1 1 180px" }}
						aria-label="章节标题"
						value={titleDraft}
						data-testid={NEXT_TESTIDS.canonChapterTitleInput}
						onChange={(e) => setTitleDraft(e.target.value)}
					/>
					<select
						aria-label="章节类型"
						className="next-select"
						style={{ width: "auto" }}
						value={kindDraft}
						data-testid={NEXT_TESTIDS.canonChapterKindSelect}
						onChange={(e) => setKindDraft(e.target.value as CanonChapterKind)}
					>
						{CHAPTER_KIND_OPTIONS.map((option) => (
							<option key={option.value} value={option.value}>
								{option.label}
							</option>
						))}
					</select>
					<button
						type="button"
						className="next-btn"
						disabled={chapterBusy || titleDraft.trim().length === 0}
						data-testid={NEXT_TESTIDS.canonChapterSaveBtn}
						onClick={() => void handleSaveChapter()}
					>
						保存章节信息
					</button>
				</div>
				<div className="next-stack" style={{ gap: "6px" }}>
					<div className="next-row" style={{ flexWrap: "wrap" }}>
						<button
							type="button"
							className="next-btn"
							disabled={chapterBusy || chapter.ordinal >= totalChapters}
							data-testid={NEXT_TESTIDS.canonChapterMergeBtn}
							onClick={() => void handleMergeNext()}
						>
							合并到下一章
						</button>
						<span className="next-muted">
							合并会删除下一章并把它的内容并入当前章，且不可撤销。
						</span>
					</div>
					<div className="next-row" style={{ flexWrap: "wrap" }}>
						<label className="next-row">
							<span className="next-muted">拆分位置（第几段之后）</span>
							<input
								type="number"
								min={1}
								max={Math.max(1, maxPara - 1)}
								className="next-input"
								style={{ width: "80px" }}
								value={splitIndex}
								data-testid={NEXT_TESTIDS.canonChapterSplitIndexInput}
								onChange={(e) =>
									setSplitIndex(
										Math.min(
											Math.max(1, maxPara - 1),
											Math.max(
												1,
												Number.parseInt(e.target.value || "1", 10) || 1,
											),
										),
									)
								}
							/>
						</label>
						<button
							type="button"
							className="next-btn"
							disabled={chapterBusy || maxPara < 2}
							data-testid={NEXT_TESTIDS.canonChapterSplitBtn}
							onClick={() => void handleSplitChapter()}
						>
							按此段拆分
						</button>
						<span className="next-muted">
							拆分会生成「（续）」章，且不可撤销。
						</span>
					</div>
				</div>
				{inUseNotice !== null ? (
					<div
						className="error-notice"
						role="alert"
						data-testid={NEXT_TESTIDS.canonChapterInUseAlert}
					>
						<div>{inUseNotice.message}</div>
						<div>章节：{inUseNotice.chapterTitle}</div>
						<div>关联故事：{inUseNotice.storyIds.join("、")}</div>
					</div>
				) : null}
			</div>
			<div className="next-row">
				<label className="next-row">
					<span className="next-muted">起始段落</span>
					<input
						type="number"
						min={1}
						max={maxPara}
						className="next-input"
						style={{ width: "80px" }}
						value={safeStart}
						data-testid={NEXT_TESTIDS.canonParaStartInput}
						onChange={(e) => {
							const v = Math.max(
								1,
								Number.parseInt(e.target.value || "1", 10) || 1,
							);
							setParaStart(v);
							if (paraEnd < v) setParaEnd(v);
						}}
					/>
				</label>
				<label className="next-row">
					<span className="next-muted">结束段落</span>
					<input
						type="number"
						min={safeStart}
						max={maxPara}
						className="next-input"
						style={{ width: "80px" }}
						value={safeEnd}
						data-testid={NEXT_TESTIDS.canonParaEndInput}
						onChange={(e) =>
							setParaEnd(
								Math.max(
									safeStart,
									Number.parseInt(e.target.value || "1", 10) || safeStart,
								),
							)
						}
					/>
				</label>
			</div>

			<div className="canon-preview-box">
				{loadingDetail ? (
					<span className="next-muted">正在加载章节原文…</span>
				) : previewParagraphs.length === 0 ? (
					<span className="next-muted">本章节暂无原文段落</span>
				) : (
					previewParagraphs.map((para, idx) => (
						<p
							key={`${chapter.id}-${safeStart + idx}`}
							className="canon-preview-para"
						>
							{para}
						</p>
					))
				)}
			</div>

			<div className="next-row">
				<input
					type="text"
					className="next-input"
					style={{ flex: "1 1 180px" }}
					placeholder={`故事书名（默认：${book.title} · ${chapter.title}）`}
					value={storyTitle}
					data-testid={NEXT_TESTIDS.canonStartTitleInput}
					onChange={(e) => setStoryTitle(e.target.value)}
				/>
				<select
					aria-label="扮演身份"
					className="next-select"
					style={{ width: "auto" }}
					value={identityKind}
					data-testid={NEXT_TESTIDS.canonStartIdentitySelect}
					onChange={(e) =>
						setIdentityKind(e.target.value as "custom" | "canon")
					}
				>
					<option value="custom">自创人物</option>
					<option value="canon">原著人物</option>
				</select>
				<input
					type="text"
					className="next-input"
					style={{ width: "120px" }}
					placeholder="角色名"
					value={playerName}
					data-testid={NEXT_TESTIDS.canonStartPlayerInput}
					onChange={(e) => setPlayerName(e.target.value)}
				/>
				<button
					type="button"
					className="next-btn next-btn-primary"
					disabled={starting}
					data-testid={NEXT_TESTIDS.canonStartFromChapterBtn}
					onClick={() => void handleStartFromChapter()}
				>
					{starting ? "正在切入…" : "从此处切入开始故事"}
				</button>
			</div>
		</div>
	);
}
