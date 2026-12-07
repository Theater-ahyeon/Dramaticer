import type {
	CanonChapterExtractionRecord,
	CanonChapterKind,
	CanonChapterRecord,
	CanonChapterView,
	CanonEventRecord,
	CanonFactRecord,
	CanonVoiceRecord,
} from "@dramaticer/protocol";
import { type MutableRefObject, useEffect, useState } from "react";
import { api } from "../api";
import {
	CanonChapterProsePane,
	type CanonProseSearchState,
} from "./CanonChapterProsePane";
import { ChapterResults } from "./CanonCompilationView";
import type { CanonExemplarItem } from "./canon-book-search";
import { CHAPTER_KIND_LABELS } from "./canon-labels";

const KIND_OPTIONS = Object.entries(CHAPTER_KIND_LABELS) as [
	CanonChapterKind,
	string,
][];

export interface CanonChapterEditorProps {
	readonly bookId: string;
	readonly bookHasText: boolean;
	readonly bookChapterCount: number;
	readonly selected: CanonChapterView | null;
	readonly chapterData: CanonChapterRecord | null;
	readonly chapterError: string | null;
	readonly onReloadChapter: () => void;
	readonly selectedProgress: CanonChapterExtractionRecord | null;
	readonly extractionStatus: string;
	readonly compilationStatus: string;
	readonly busy: boolean;
	readonly pendingChapterId: string | null;
	readonly dirtyRef: MutableRefObject<boolean>;
	readonly runAction: (
		work: () => Promise<unknown>,
		done: string,
	) => Promise<void>;
	readonly toast: (message: string) => void;
	readonly onAfterSave: (switchAfterId?: string) => void;
	readonly onDiscardPendingSwitch: () => void;
	readonly onCancelPendingSwitch: () => void;
	readonly onChaptersRestructured: () => void;
	readonly onChapterReextracted: () => void;
	readonly proseSearch: CanonProseSearchState;
	readonly pickedExemplars: readonly CanonExemplarItem[];
	readonly onToggleExemplar: (item: CanonExemplarItem) => void;
	readonly onJumpToChapterOrdinal: (ordinal: number) => void;
	readonly chapterEvents: readonly CanonEventRecord[];
	readonly chapterVoices: readonly CanonVoiceRecord[];
	readonly chapterFacts: readonly CanonFactRecord[];
}

/** 原著章节工作区：标题/类型校对、拆合章、单章重跑，以及原文/抽取结果切换。 */
export function CanonChapterEditor({
	bookId,
	bookHasText,
	bookChapterCount,
	selected,
	chapterData,
	chapterError,
	onReloadChapter,
	selectedProgress,
	extractionStatus,
	compilationStatus,
	busy,
	pendingChapterId,
	dirtyRef,
	runAction,
	toast,
	onAfterSave,
	onDiscardPendingSwitch,
	onCancelPendingSwitch,
	onChaptersRestructured,
	onChapterReextracted,
	proseSearch,
	pickedExemplars,
	onToggleExemplar,
	onJumpToChapterOrdinal,
	chapterEvents,
	chapterVoices,
	chapterFacts,
}: CanonChapterEditorProps) {
	const [titleDraft, setTitleDraft] = useState("");
	const [kind, setKind] = useState<CanonChapterKind>("chapter");
	const [splitAt, setSplitAt] = useState(1);
	const [pane, setPane] = useState<"text" | "results">("text");
	const [confirmFullRerun, setConfirmFullRerun] = useState(false);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 换一章时重新填表单
	useEffect(() => {
		if (selected === null) return;
		setTitleDraft(selected.title);
		setKind(selected.kind);
		setSplitAt(1);
		setPane("text");
		setConfirmFullRerun(false);
	}, [selected?.id, selected?.title, selected?.kind]);

	dirtyRef.current =
		selected !== null &&
		(titleDraft !== selected.title || kind !== selected.kind);

	const save = (switchAfterId?: string) => {
		if (selected === null) return;
		const title = titleDraft.trim();
		if (title.length === 0) {
			toast("标题不能为空");
			return;
		}
		void runAction(async () => {
			await api.updateCanonChapter(bookId, selected.id, { title, kind });
			onAfterSave(switchAfterId);
		}, "已保存");
	};

	const mergeNext = () => {
		if (selected === null) return;
		void runAction(async () => {
			await api.mergeCanonChapter(bookId, selected.id);
			onChaptersRestructured();
		}, "已与下一章合并");
	};

	const split = () => {
		if (selected === null) return;
		const count = chapterData?.paragraphs.length ?? 0;
		if (!Number.isInteger(splitAt) || splitAt < 1 || splitAt >= count) {
			toast(`拆分位置必须在 1 到 ${Math.max(count - 1, 0)} 之间`);
			return;
		}
		void runAction(async () => {
			await api.splitCanonChapter(bookId, selected.id, splitAt);
			onChaptersRestructured();
		}, "已拆分");
	};

	const executeRerunSelected = (mode: "full" | "resume") => {
		if (selected === null) return;
		setConfirmFullRerun(false);
		void runAction(
			async () => {
				await api.reextractCanonChapter(bookId, selected.id, { mode });
				onChapterReextracted();
				setPane("results");
			},
			mode === "full" ? "已清除旧结果，整章重抽" : "已重跑这一章",
		);
	};

	const rerunSelected = () => {
		if (selected === null) return;
		const mode = selectedProgress?.status === "done" ? "full" : "resume";
		if (mode === "full") {
			setConfirmFullRerun(true);
			return;
		}
		executeRerunSelected("resume");
	};

	return (
		<div className="page canon-chapter">
			{selected === null ? (
				<p className="v4empty">这本书还没有章节。</p>
			) : (
				<>
					{pendingChapterId !== null ? (
						<div
							className="v4err"
							role="alert"
							style={{
								display: "flex",
								flexWrap: "wrap",
								alignItems: "center",
								justifyContent: "space-between",
								gap: 8,
								marginBottom: 10,
							}}
						>
							<span>当前章节的标题或类型尚未保存，是否切换？</span>
							<div style={{ display: "inline-flex", gap: 6 }}>
								<button
									type="button"
									className="btn gold sm"
									disabled={busy}
									onClick={() => save(pendingChapterId)}
								>
									保存并切换
								</button>
								<button
									type="button"
									className="btn sm"
									disabled={busy}
									onClick={onDiscardPendingSwitch}
								>
									放弃修改
								</button>
								<button
									type="button"
									className="btn ghost sm"
									onClick={onCancelPendingSwitch}
								>
									取消
								</button>
							</div>
						</div>
					) : null}
					<div className="canon-editrow">
						<input
							type="text"
							aria-label="章节标题"
							value={titleDraft}
							onChange={(event) => setTitleDraft(event.target.value)}
						/>
						<select
							aria-label="章节类型"
							value={kind}
							onChange={(event) =>
								setKind(event.target.value as CanonChapterKind)
							}
						>
							{KIND_OPTIONS.map(([value, label]) => (
								<option key={value} value={value}>
									{label}
								</option>
							))}
						</select>
						<button
							type="button"
							className="btn gold sm"
							disabled={busy}
							onClick={() => save()}
						>
							保存
						</button>
						{confirmFullRerun ? (
							<>
								<button
									type="button"
									className="btn gold sm"
									disabled={busy}
									onClick={() => executeRerunSelected("full")}
								>
									确认整章重跑
								</button>
								<button
									type="button"
									className="btn ghost sm"
									disabled={busy}
									onClick={() => setConfirmFullRerun(false)}
								>
									取消
								</button>
							</>
						) : (
							<button
								type="button"
								className="btn sm"
								disabled={
									busy ||
									!bookHasText ||
									extractionStatus === "running" ||
									compilationStatus === "running"
								}
								onClick={rerunSelected}
							>
								{selectedProgress?.status === "done"
									? "整章重跑"
									: "重跑这一章"}
							</button>
						)}
					</div>
					<div className="canon-editrow">
						<label className="canon-splitlabel">
							在第
							<input
								type="number"
								aria-label="拆分位置"
								min={1}
								max={Math.max((chapterData?.paragraphs.length ?? 1) - 1, 1)}
								value={splitAt}
								onChange={(event) => setSplitAt(Number(event.target.value))}
								disabled={
									!bookHasText ||
									extractionStatus === "running" ||
									compilationStatus === "running" ||
									(chapterData?.paragraphs.length ?? 0) < 2
								}
							/>
							段后拆分
						</label>
						<button
							type="button"
							className="btn sm"
							disabled={
								busy ||
								!bookHasText ||
								extractionStatus === "running" ||
								compilationStatus === "running" ||
								(chapterData?.paragraphs.length ?? 0) < 2
							}
							onClick={split}
						>
							拆分
						</button>
						<button
							type="button"
							className="btn sm"
							disabled={
								busy ||
								!bookHasText ||
								extractionStatus === "running" ||
								compilationStatus === "running" ||
								selected.ordinal === bookChapterCount
							}
							onClick={mergeNext}
						>
							与下一章合并
						</button>
					</div>
					{selectedProgress?.lastError === null ||
					selectedProgress?.lastError === undefined ? null : (
						<div className="v4err">{selectedProgress.lastError}</div>
					)}
					<div className="canon-tabs" role="tablist" aria-label="章节内容">
						<button
							type="button"
							role="tab"
							aria-selected={pane === "text"}
							className={pane === "text" ? "canon-tab on" : "canon-tab"}
							onClick={() => setPane("text")}
						>
							原文段落
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={pane === "results"}
							className={pane === "results" ? "canon-tab on" : "canon-tab"}
							onClick={() => setPane("results")}
						>
							抽取结果
						</button>
					</div>
					{chapterError !== null ? (
						<div style={{ display: "grid", gap: 8 }}>
							<div className="v4err" role="alert">
								{chapterError}
							</div>
							<div>
								<button
									type="button"
									className="btn ghost sm"
									onClick={onReloadChapter}
								>
									重试
								</button>
							</div>
						</div>
					) : chapterData === null ? (
						<p className="v4empty">正在读取这一章…</p>
					) : pane === "text" ? (
						<CanonChapterProsePane
							selected={selected}
							chapterData={chapterData}
							proseSearch={proseSearch}
							pickedExemplars={pickedExemplars}
							onToggleExemplar={onToggleExemplar}
							onJumpToChapterOrdinal={onJumpToChapterOrdinal}
						/>
					) : (
						<ChapterResults
							events={chapterEvents}
							voices={chapterVoices}
							facts={chapterFacts}
						/>
					)}
				</>
			)}
		</div>
	);
}
