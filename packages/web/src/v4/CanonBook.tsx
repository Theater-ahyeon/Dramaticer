import type { CanonChapterRecord, CanonWorldIndex } from "@dramaticer/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { CanonChapterEditor } from "./CanonChapterEditor";
import { useCanonProseSearch } from "./CanonChapterProsePane";
import {
	CanonChapterSidebar,
	type CanonChapterStatusFilter,
} from "./CanonChapterSidebar";
import {
	CanonCompilationSection,
	CanonEntityPages,
	CanonTimeline,
} from "./CanonCompilationView";
import { CanonExemplarDraftBody } from "./CanonExemplarDraftBody";
import { CanonExtractSection } from "./CanonExtractSection";
import {
	CHAPTER_STATUS_LABELS,
	type CanonAliasEntityRef,
	type CanonExemplarItem,
	EXTRACTION_STATUS_LABELS,
	MAX_CANON_STYLE_EXEMPLARS,
	autoPickCanonExemplars,
	loadCanonExemplarDraft,
	mergeStyleExemplars,
	saveCanonExemplarDraft,
	toggleCanonExemplarItem,
} from "./canon-book-search";
import { BOOK_STATUS_LABELS, formatChars } from "./canon-labels";
import { downloadTextFile, sanitizeExportFileStem } from "./story-export";
import { TLink, useAct, useLoad, useToast } from "./ui";
import { useServerEvents } from "./useServerEvents";
import "./panels.css";

export {
	type CanonAliasEntityRef,
	type CanonBookSearchMatch,
	type CanonExemplarItem,
	MAX_CANON_STYLE_EXEMPLARS,
	MAX_CANON_STYLE_EXEMPLAR_CHARS,
	expandCanonAliasesForBook,
	mergeStyleExemplars,
	pickRepresentativeCanonParagraphs,
	searchCanonChapterParagraphs,
} from "./canon-book-search";

/** 原著分章预览、预估与后台抽取：计时、暂停、续跑与单章重跑都在这一页。 */
export function CanonBook() {
	const { bookId = "" } = useParams();
	const navigate = useNavigate();
	const toast = useToast();
	const act = useAct();
	const detail = useLoad(() => api.getCanonBook(bookId), [bookId]);
	const estimate = useLoad(() => api.getCanonEstimate(bookId), [bookId]);
	const extraction = useLoad(() => api.getCanonExtraction(bookId), [bookId]);
	const [view, setView] = useState<"chapters" | "entities" | "timeline">(
		"chapters",
	);
	const [previewChapter, setPreviewChapter] = useState(1);
	const [chapterQuery, setChapterQuery] = useState("");
	const [chapterStatusFilter, setChapterStatusFilter] =
		useState<CanonChapterStatusFilter>("all");
	const [includeText, setIncludeText] = useState(false);
	const compiled = useLoad(
		() => api.getCanonCompiled(bookId, Math.max(1, previewChapter)),
		[bookId, previewChapter],
	);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [pendingChapterId, setPendingChapterId] = useState<string | null>(null);
	const [confirmDeleteBook, setConfirmDeleteBook] = useState(false);
	const [busy, setBusy] = useState(false);
	const [stepOpenOverride, setStepOpenOverride] = useState<
		Partial<Record<1 | 2 | 3, boolean>>
	>({});
	const [mobileTocOpen, setMobileTocOpen] = useState(false);
	const chapterListRef = useRef<HTMLElement | null>(null);
	const chapterDirtyRef = useRef(false);
	const [pickedExemplars, setPickedExemplars] = useState<
		readonly CanonExemplarItem[]
	>(() => loadCanonExemplarDraft(bookId));
	const [writingExemplars, setWritingExemplars] = useState(false);
	const [lastWriteUndo, setLastWriteUndo] = useState<{
		readonly storyId: string;
		readonly storyTitle: string;
		readonly previousExemplars: readonly string[];
	} | null>(null);

	const chapters = detail.data?.chapters ?? [];
	const selected =
		chapters.find((chapter) => chapter.id === selectedId) ?? null;
	const chapter = useLoad<CanonChapterRecord | null>(
		() =>
			selectedId === null
				? Promise.resolve(null)
				: api.getCanonChapter(bookId, selectedId),
		[bookId, selectedId],
	);

	useEffect(() => {
		if (!mobileTocOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				setMobileTocOpen(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [mobileTocOpen]);

	// 换书时恢复对应原著的文风示范摘录草稿，清空撤回快照。
	useEffect(() => {
		setPickedExemplars(loadCanonExemplarDraft(bookId));
		setLastWriteUndo(null);
	}, [bookId]);

	useEffect(() => {
		saveCanonExemplarDraft(bookId, pickedExemplars);
	}, [bookId, pickedExemplars]);

	const progressByChapter = new Map(
		(extraction.data?.chapters ?? []).map((item) => [
			item.chapter.id,
			item.extraction,
		]),
	);
	const selectedProgress =
		selected === null ? null : (progressByChapter.get(selected.id) ?? null);
	const extractionState = extraction.data?.extraction ?? null;
	const compilation = compiled.data?.compilation ?? null;
	const compilationStatus = compilation?.status ?? "idle";

	useEffect(() => {
		if (detail.data === null) return;
		if (
			selectedId !== null &&
			detail.data.chapters.some((item) => item.id === selectedId)
		) {
			return;
		}
		setSelectedId(detail.data.chapters[0]?.id ?? null);
	}, [detail.data, selectedId]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 换一章时清理待切换提示
	useEffect(() => {
		setPendingChapterId(null);
	}, [selected?.id]);

	const extractionStatus = extractionState?.status ?? "idle";
	const sseActive = useServerEvents(
		null,
		(event) => {
			if (event.kind === "canon.updated" || event.kind === "jobs.updated") {
				if (extractionStatus === "running") extraction.reload();
				if (compilationStatus === "running") compiled.reload();
			}
		},
		extractionStatus === "running" || compilationStatus === "running",
	);

	useEffect(() => {
		if (extractionStatus !== "running") {
			if (extractionStatus === "done" || extractionStatus === "failed") {
				detail.reload();
			}
			return;
		}
		const intervalMs = sseActive ? 5_000 : 1_500;
		const timer = setInterval(() => extraction.reload(), intervalMs);
		return () => clearInterval(timer);
	}, [extractionStatus, sseActive, extraction.reload, detail.reload]);

	useEffect(() => {
		if (compilationStatus !== "running") {
			if (compilationStatus === "done" || compilationStatus === "failed") {
				detail.reload();
			}
			return;
		}
		const intervalMs = sseActive ? 5_000 : 1_500;
		const timer = setInterval(() => compiled.reload(), intervalMs);
		return () => clearInterval(timer);
	}, [compilationStatus, sseActive, compiled.reload, detail.reload]);

	const selectChapter = (nextId: string) => {
		if (nextId === selectedId) return;
		if (chapterDirtyRef.current) {
			setPendingChapterId(nextId);
			return;
		}
		setPendingChapterId(null);
		setSelectedId(nextId);
		setMobileTocOpen(false);
	};

	const scrollToSelectedChapter = () => {
		chapterListRef.current
			?.querySelector<HTMLElement>('[aria-current="true"]')
			?.scrollIntoView({ behavior: "smooth", block: "center" });
	};

	const jumpToChapterOrdinal = (ordinal: number) => {
		const target = chapters.find((ch) => ch.ordinal === ordinal);
		if (target === undefined) return;
		setView("chapters");
		setChapterQuery("");
		setChapterStatusFilter("all");
		selectChapter(target.id);
		requestAnimationFrame(() => scrollToSelectedChapter());
	};

	const run = async (work: () => Promise<unknown>, done: string) => {
		setBusy(true);
		try {
			await act(work, done);
		} finally {
			setBusy(false);
		}
	};

	const removeConfirmed = () => {
		setConfirmDeleteBook(false);
		void run(async () => {
			await api.deleteCanonBook(bookId);
			navigate("/canon");
		}, "已删除");
	};

	const start = () => {
		void run(async () => {
			await api.startCanonExtraction(bookId);
			extraction.reload();
			detail.reload();
		}, "已开始抽取");
	};

	const pause = () => {
		void run(async () => {
			await api.pauseCanonExtraction(bookId);
			extraction.reload();
		}, "已暂停");
	};

	const failedChapters = chapters.filter(
		(item) => progressByChapter.get(item.id)?.status === "failed",
	);

	const rerunAllFailed = () => {
		if (failedChapters.length === 0) return;
		const targets = [...failedChapters];
		void run(async () => {
			let okCount = 0;
			let failCount = 0;
			for (const item of targets) {
				try {
					await api.reextractCanonChapter(bookId, item.id, { mode: "resume" });
					okCount += 1;
				} catch {
					failCount += 1;
				}
			}
			extraction.reload();
			detail.reload();
			if (failCount > 0) {
				toast(`已重跑 ${okCount} 章，仍有 ${failCount} 章失败`);
			}
		}, `已重跑 ${targets.length} 个失败章`);
	};

	const compile = () => {
		void run(async () => {
			await api.compileCanonBook(bookId);
			compiled.reload();
		}, "已开始全书汇编");
	};

	const exportPackage = () => {
		void run(async () => {
			const payload = await api.exportCanonPackage(bookId, includeText);
			const stem = sanitizeExportFileStem(
				detail.data?.book.title ?? "原著",
				"原著",
			);
			downloadTextFile(
				`${stem}.canon.json`,
				JSON.stringify(payload, null, 2),
				"application/json;charset=utf-8",
			);
		}, "已导出原著包");
	};

	const aliasEntities = useMemo<readonly CanonAliasEntityRef[]>(() => {
		const compiledList = compiled.data?.entities ?? [];
		if (compiledList.length > 0) {
			return compiledList.map((item) => ({
				name: item.name,
				aliases: item.aliases,
			}));
		}
		return (extraction.data?.entities ?? []).map((item) => ({
			name: item.name,
			aliases: item.aliases,
		}));
	}, [compiled.data?.entities, extraction.data?.entities]);

	const proseSearch = useCanonProseSearch({
		bookId,
		chapters,
		currentChapter: chapter.data,
		aliasEntities,
		toast,
	});

	const toggleExemplarParagraph = (item: CanonExemplarItem) => {
		const result = toggleCanonExemplarItem(pickedExemplars, item);
		if (result.notice !== undefined) {
			toast(result.notice);
			return;
		}
		setPickedExemplars(result.next);
	};

	const autoPickExemplars = () => {
		const result = autoPickCanonExemplars(pickedExemplars, chapter.data);
		if (result.next !== pickedExemplars) {
			setPickedExemplars(result.next);
		}
		toast(result.notice);
	};

	const undoLastExemplarWrite = async (snapshot?: {
		readonly storyId: string;
		readonly storyTitle: string;
		readonly previousExemplars: readonly string[];
	}) => {
		const target = snapshot ?? lastWriteUndo;
		if (target === null) return;
		setWritingExemplars(true);
		try {
			await api.updateWritingExemplars(
				target.storyId,
				target.previousExemplars,
			);
			setLastWriteUndo(null);
			toast(`已撤回对「${target.storyTitle}」的文风示范写入`);
		} catch (error) {
			toast(error instanceof Error ? error.message : String(error));
		} finally {
			setWritingExemplars(false);
		}
	};

	const applyExemplarsToStory = async (storyId: string, storyTitle: string) => {
		if (pickedExemplars.length === 0 || storyId === "") return;
		setWritingExemplars(true);
		try {
			const current = await api.getSessionZero(storyId);
			const merged = mergeStyleExemplars(
				current.exemplars,
				pickedExemplars.map((item) => item.text),
			);
			if (merged.addedCount === 0) {
				toast(`所选文段已存在于「${storyTitle}」的文风示范中（已自动去重）`);
				return;
			}
			await api.updateWritingExemplars(storyId, merged.next);
			const undoSnapshot = {
				storyId,
				storyTitle,
				previousExemplars: current.exemplars,
			};
			setLastWriteUndo(undoSnapshot);
			const extraParts: string[] = [];
			if (merged.duplicateCount > 0) {
				extraParts.push(`跳过 ${merged.duplicateCount} 段重复`);
			}
			if (merged.trimmedCount > 0) {
				extraParts.push(`仅保留最新 ${MAX_CANON_STYLE_EXEMPLARS} 段`);
			}
			const suffix =
				extraParts.length > 0 ? `（${extraParts.join("，")}）` : "";
			toast(
				`已写入 ${merged.addedCount} 段文风示范到「${storyTitle}」${suffix}`,
				{
					label: "撤回",
					onClick: () => {
						void undoLastExemplarWrite(undoSnapshot);
					},
				},
			);
		} catch (error) {
			toast(error instanceof Error ? error.message : String(error));
		} finally {
			setWritingExemplars(false);
		}
	};

	if (detail.error !== null) {
		return (
			<section data-view="canonbook">
				<div className="vh">
					<h1>原著</h1>
					<TLink className="btn sm" to="/canon">
						全部原著
					</TLink>
				</div>
				<div className="v4err" role="alert">
					{detail.error}
				</div>
				<div style={{ marginTop: 10 }}>
					<button
						type="button"
						className="btn ghost sm"
						onClick={detail.reload}
					>
						重试
					</button>
				</div>
			</section>
		);
	}
	if (detail.data === null) {
		return <p className="v4empty">正在读取原著…</p>;
	}

	const book = detail.data.book;
	const estimateView = estimate.data;
	const canStart =
		book.hasText &&
		(extractionStatus === "idle" ||
			extractionStatus === "paused" ||
			extractionStatus === "failed");
	const compiledEntities = compiled.data?.entities ?? [];
	const compiledEvents = compiled.data?.events ?? [];
	const startingPages = compiled.data?.pages ?? [];
	const worldIndex: CanonWorldIndex | null = compiled.data?.worldIndex ?? null;
	const mainEvents = compiledEvents.filter((event) => !event.isInterlude);
	const chapterEvents = (extraction.data?.events ?? []).filter(
		(event) => event.chapterId === selected?.id,
	);
	const chapterVoices = (extraction.data?.voices ?? []).filter(
		(voice) => voice.chapterId === selected?.id,
	);
	const chapterFacts = (extraction.data?.facts ?? []).filter(
		(fact) => fact.chapterId === selected?.id,
	);
	const step1Done =
		!book.hasText ||
		extractionStatus !== "idle" ||
		compilationStatus === "done";
	const step2Done =
		extractionStatus === "done" ||
		(!book.hasText && compilationStatus === "done");
	const step3Done = compilationStatus === "done";
	const step1Open = stepOpenOverride[1] ?? false;
	const step2Open =
		stepOpenOverride[2] ??
		(!step2Done ||
			failedChapters.length > 0 ||
			extractionState?.lastError != null);
	const step3Open =
		stepOpenOverride[3] ??
		(step2Done ||
			compilationStatus === "running" ||
			compilationStatus === "failed");
	const toggleStep = (stepNo: 1 | 2 | 3, currentOpen: boolean) => {
		setStepOpenOverride((prev) => ({ ...prev, [stepNo]: !currentOpen }));
	};

	return (
		<section data-view="canonbook">
			<div className="vh">
				<div>
					<span className="label">
						{BOOK_STATUS_LABELS[book.status]} · {book.encoding} ·{" "}
						{formatChars(book.charCount)} · {book.chapterCount} 章
					</span>
					<h1>{book.title}</h1>
					{book.filename === null ? null : (
						<p className="canon-file">{book.filename}</p>
					)}
				</div>
				<div className="vh-tools">
					{compilationStatus === "done" ? (
						<TLink
							className="btn gold sm"
							to={`/?new=canon&bookId=${encodeURIComponent(book.id)}`}
						>
							去书架以此开局
						</TLink>
					) : null}
					<TLink className="btn sm" to="/canon">
						全部原著
					</TLink>
					{confirmDeleteBook ? (
						<>
							<button
								type="button"
								className="btn sm danger-text"
								disabled={busy}
								onClick={removeConfirmed}
							>
								确认删除
							</button>
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy}
								onClick={() => setConfirmDeleteBook(false)}
							>
								取消
							</button>
						</>
					) : (
						<button
							type="button"
							className="btn sm"
							disabled={busy}
							title="原文与分章都会删除，无法恢复"
							onClick={() => setConfirmDeleteBook(true)}
						>
							删除原著
						</button>
					)}
				</div>
			</div>
			<ol className="canon-stepper" aria-label="原著处理步骤">
				<li className="canon-step" data-state={step1Done ? "done" : "active"}>
					<button
						type="button"
						className="canon-step-btn"
						aria-expanded={step1Open}
						onClick={() => toggleStep(1, step1Open)}
					>
						<span className="canon-step-no" aria-hidden="true">
							{step1Done ? "✓" : "1"}
						</span>
						<span>校对分章</span>
						<small className="muted num">{book.chapterCount} 章</small>
					</button>
				</li>
				<li
					className="canon-step"
					data-state={step2Done ? "done" : step1Done ? "active" : "pending"}
				>
					<button
						type="button"
						className="canon-step-btn"
						aria-expanded={step2Open}
						onClick={() => toggleStep(2, step2Open)}
					>
						<span className="canon-step-no" aria-hidden="true">
							{step2Done ? "✓" : "2"}
						</span>
						<span>抽取</span>
						<small className="muted">
							{extractionState !== null
								? step2Done
									? extractionState.totalChapters > 0
										? `已完成 · ${extractionState.doneChapters}/${extractionState.totalChapters} 章`
										: "已完成"
									: `${extractionState.doneChapters}/${extractionState.totalChapters}`
								: (EXTRACTION_STATUS_LABELS[extractionStatus] ??
									extractionStatus)}
						</small>
					</button>
				</li>
				<li
					className="canon-step"
					data-state={step3Done ? "done" : step2Done ? "active" : "pending"}
				>
					<button
						type="button"
						className="canon-step-btn"
						aria-expanded={step3Open}
						onClick={() => toggleStep(3, step3Open)}
					>
						<span className="canon-step-no" aria-hidden="true">
							{step3Done ? "✓" : "3"}
						</span>
						<span>汇编开局</span>
						<small className="muted">
							{step3Done
								? `${compiledEntities.length} 实体`
								: compilationStatus === "running"
									? "汇编中"
									: step2Done
										? "待汇编"
										: "等待抽取"}
						</small>
					</button>
				</li>
			</ol>
			{step1Open ? (
				<section className="page canon-step-note" aria-label="校对分章说明">
					<p className="muted" style={{ margin: 0 }}>
						在下方「分章」页核对章节标题、类型与拆合位置，确认无误后进入第 2
						步抽取。
					</p>
					{view !== "chapters" ? (
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => setView("chapters")}
						>
							切到分章校对
						</button>
					) : null}
				</section>
			) : null}
			{step2Open ? (
				<CanonExtractSection
					hasText={book.hasText}
					estimateView={estimateView}
					extractionState={extractionState}
					extractionStatus={extractionStatus}
					compilationStatus={compilationStatus}
					failedChaptersCount={failedChapters.length}
					canStart={canStart}
					busy={busy}
					onStart={start}
					onPause={pause}
					onRerunAllFailed={rerunAllFailed}
				/>
			) : null}
			{step3Open ? (
				<CanonCompilationSection
					hasText={book.hasText}
					extractionStatus={extractionStatus}
					compilation={compilation}
					compilationStatus={compilationStatus}
					compiledEntitiesCount={compiledEntities.length}
					mainEventsCount={mainEvents.length}
					busy={busy}
					includeText={includeText}
					onIncludeTextChange={setIncludeText}
					onCompile={compile}
					onExportPackage={exportPackage}
				/>
			) : null}
			<div className="canon-tabs" role="tablist" aria-label="原著视图">
				<button
					type="button"
					role="tab"
					aria-selected={view === "chapters"}
					className={view === "chapters" ? "canon-tab on" : "canon-tab"}
					onClick={() => setView("chapters")}
				>
					分章
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={view === "entities"}
					className={view === "entities" ? "canon-tab on" : "canon-tab"}
					onClick={() => setView("entities")}
				>
					人物与世界索引
				</button>
				<button
					type="button"
					role="tab"
					aria-selected={view === "timeline"}
					className={view === "timeline" ? "canon-tab on" : "canon-tab"}
					onClick={() => setView("timeline")}
				>
					时间线
				</button>
			</div>
			{book.hasText && view === "chapters" ? (
				<section
					className="page"
					aria-label="摘录为文风示范"
					data-testid="canon-style-exemplars"
					style={{ display: "grid", gap: 8, marginBottom: 12 }}
				>
					<div
						style={{
							display: "flex",
							flexWrap: "wrap",
							alignItems: "center",
							justifyContent: "space-between",
							gap: 8,
						}}
					>
						<div
							style={{
								display: "flex",
								flexWrap: "wrap",
								alignItems: "center",
								gap: 8,
							}}
						>
							<strong>摘录为文风示范</strong>
							<span className="pill mute num">
								已选 {pickedExemplars.length} / {MAX_CANON_STYLE_EXEMPLARS} 段
							</span>
							{pickedExemplars.length === 0 ? (
								<span className="muted">
									在下方原文中挑选 1–3 段代表性段落，一键写入故事写作设定。
								</span>
							) : null}
						</div>
						<div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
							<button
								type="button"
								className="btn sm"
								disabled={busy || writingExemplars || chapter.data === null}
								onClick={autoPickExemplars}
							>
								自动挑选代表文段
							</button>
							{lastWriteUndo !== null ? (
								<button
									type="button"
									className="btn ghost sm"
									disabled={writingExemplars}
									onClick={() => void undoLastExemplarWrite()}
								>
									撤回上次写入
								</button>
							) : null}
							{pickedExemplars.length > 0 ? (
								<button
									type="button"
									className="btn ghost sm"
									disabled={writingExemplars}
									onClick={() => setPickedExemplars([])}
								>
									清空
								</button>
							) : null}
						</div>
					</div>
					{pickedExemplars.length > 0 ? (
						<CanonExemplarDraftBody
							bookId={bookId}
							pickedExemplars={pickedExemplars}
							writingExemplars={writingExemplars}
							onRemoveExemplar={(key) =>
								setPickedExemplars((prev) =>
									prev.filter((existing) => existing.key !== key),
								)
							}
							onApplyToStory={(storyId, storyTitle) =>
								void applyExemplarsToStory(storyId, storyTitle)
							}
							toast={toast}
						/>
					) : null}
				</section>
			) : null}
			{view === "entities" ? (
				<CanonEntityPages
					entities={compiledEntities}
					pages={startingPages}
					worldIndex={worldIndex}
					chapterCount={book.chapterCount}
					previewChapter={previewChapter}
					onPreviewChapter={setPreviewChapter}
					compiled={compilationStatus === "done"}
				/>
			) : view === "timeline" ? (
				<CanonTimeline
					events={compiledEvents}
					compiled={compilationStatus === "done"}
					onJumpToChapter={jumpToChapterOrdinal}
				/>
			) : (
				<div className="canon-grid">
					{chapters.length > 0 ? (
						<div className="canon-mobile-bar" data-testid="canon-mobile-toc">
							<select
								className="v4in canon-mobile-select"
								aria-label="切换当前章节"
								value={selectedId ?? ""}
								onChange={(event) => {
									if (event.target.value !== "") {
										selectChapter(event.target.value);
									}
								}}
							>
								{chapters.map((item) => {
									const progress = progressByChapter.get(item.id) ?? null;
									const statusLabel =
										progress === null
											? "未抽取"
											: CHAPTER_STATUS_LABELS[progress.status];
									return (
										<option key={item.id} value={item.id}>
											{item.ordinal}. {item.title}（{statusLabel}）
										</option>
									);
								})}
							</select>
							<button
								type="button"
								className="btn sm"
								aria-expanded={mobileTocOpen}
								onClick={() => setMobileTocOpen((value) => !value)}
							>
								{mobileTocOpen ? "收起目录" : "目录筛选"}
							</button>
						</div>
					) : null}
					<CanonChapterSidebar
						listRef={chapterListRef}
						chapters={chapters}
						selectedId={selectedId}
						mobileTocOpen={mobileTocOpen}
						progressByChapter={progressByChapter}
						failedChaptersCount={failedChapters.length}
						chapterQuery={chapterQuery}
						chapterStatusFilter={chapterStatusFilter}
						onChapterQueryChange={setChapterQuery}
						onChapterStatusFilterChange={setChapterStatusFilter}
						onSelectChapter={selectChapter}
						onScrollToSelected={scrollToSelectedChapter}
					/>
					<CanonChapterEditor
						bookId={bookId}
						bookHasText={book.hasText}
						bookChapterCount={book.chapterCount}
						selected={selected}
						chapterData={chapter.data}
						chapterError={chapter.error}
						onReloadChapter={chapter.reload}
						selectedProgress={selectedProgress}
						extractionStatus={extractionStatus}
						compilationStatus={compilationStatus}
						busy={busy}
						pendingChapterId={pendingChapterId}
						dirtyRef={chapterDirtyRef}
						runAction={run}
						toast={toast}
						onAfterSave={(switchAfterId) => {
							detail.reload();
							chapter.reload();
							if (switchAfterId !== undefined) {
								setPendingChapterId(null);
								setSelectedId(switchAfterId);
							}
						}}
						onDiscardPendingSwitch={() => {
							if (pendingChapterId === null) return;
							const next = pendingChapterId;
							setPendingChapterId(null);
							setSelectedId(next);
						}}
						onCancelPendingSwitch={() => setPendingChapterId(null)}
						onChaptersRestructured={() => {
							detail.reload();
							chapter.reload();
							extraction.reload();
						}}
						onChapterReextracted={() => {
							extraction.reload();
						}}
						proseSearch={proseSearch}
						pickedExemplars={pickedExemplars}
						onToggleExemplar={toggleExemplarParagraph}
						onJumpToChapterOrdinal={jumpToChapterOrdinal}
						chapterEvents={chapterEvents}
						chapterVoices={chapterVoices}
						chapterFacts={chapterFacts}
					/>
				</div>
			)}
		</section>
	);
}
