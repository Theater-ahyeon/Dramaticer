import type {
	CanonBookView,
	CanonChapterRecord,
	CanonChapterView,
	CanonCompiledView,
} from "@dramaticer/protocol";
import { useMemo, useState } from "react";
import { api } from "../../api";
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
}

export function CanonChapterPreview({
	book,
	chapter,
	chapterDetail,
	loadingDetail,
	totalChapters,
	compiled,
	onError,
	onOpenStory,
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

	const maxPara = Math.max(
		1,
		chapterDetail?.paragraphs.length ?? chapter.paragraphCount,
	);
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

	return (
		<div className="next-stack" data-testid={NEXT_TESTIDS.canonChapterPreview}>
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
