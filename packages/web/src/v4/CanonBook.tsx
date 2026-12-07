import type {
	CanonChapterExtractionRecord,
	CanonChapterKind,
	CanonChapterRecord,
	CanonChapterView,
	CanonWorldIndex,
} from "@dramaticer/protocol";
import { Fragment, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import {
	CanonCompilationSection,
	CanonEntityPages,
	CanonTimeline,
	ChapterResults,
} from "./CanonCompilationView";
import {
	BOOK_STATUS_LABELS,
	CHAPTER_KIND_LABELS,
	formatChars,
} from "./canon-labels";
import { downloadTextFile, sanitizeExportFileStem } from "./story-export";
import { TLink, formatTokens, useAct, useLoad, useToast } from "./ui";

const KIND_OPTIONS = Object.entries(CHAPTER_KIND_LABELS) as [
	CanonChapterKind,
	string,
][];

const CHAPTER_STATUS_LABELS: Readonly<
	Record<CanonChapterExtractionRecord["status"], string>
> = {
	pending: "待抽取",
	running: "抽取中",
	done: "已完成",
	failed: "失败",
};

const EXTRACTION_STATUS_LABELS: Readonly<Record<string, string>> = {
	idle: "未开始",
	running: "抽取中",
	paused: "已暂停",
	done: "已完成",
	failed: "有失败章",
};

function formatCost(value: number): string {
	return `¥${value.toFixed(4)}`;
}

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
	const [chapterStatusFilter, setChapterStatusFilter] = useState<
		"all" | "failed" | "pending"
	>("all");
	const [includeText, setIncludeText] = useState(false);
	const compiled = useLoad(
		() => api.getCanonCompiled(bookId, Math.max(1, previewChapter)),
		[bookId, previewChapter],
	);
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [pendingChapterId, setPendingChapterId] = useState<string | null>(null);
	const [confirmDeleteBook, setConfirmDeleteBook] = useState(false);
	const [confirmFullRerun, setConfirmFullRerun] = useState(false);
	const [titleDraft, setTitleDraft] = useState("");
	const [kind, setKind] = useState<CanonChapterKind>("chapter");
	const [splitAt, setSplitAt] = useState(1);
	const [pane, setPane] = useState<"text" | "results">("text");
	const [busy, setBusy] = useState(false);
	const [stepOpenOverride, setStepOpenOverride] = useState<
		Partial<Record<1 | 2 | 3, boolean>>
	>({});
	const [mobileTocOpen, setMobileTocOpen] = useState(false);
	const chapterListRef = useRef<HTMLElement | null>(null);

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

	// biome-ignore lint/correctness/useExhaustiveDependencies: 换一章时重新填表单
	useEffect(() => {
		if (selected === null) return;
		setTitleDraft(selected.title);
		setKind(selected.kind);
		setSplitAt(1);
		setPane("text");
		setPendingChapterId(null);
		setConfirmFullRerun(false);
	}, [selected?.id, selected?.title, selected?.kind]);

	const extractionStatus = extractionState?.status ?? "idle";
	useEffect(() => {
		if (extractionStatus !== "running") {
			if (extractionStatus === "done" || extractionStatus === "failed") {
				detail.reload();
			}
			return;
		}
		const timer = setInterval(() => extraction.reload(), 1_200);
		return () => clearInterval(timer);
	}, [extractionStatus, extraction.reload, detail.reload]);

	useEffect(() => {
		if (compilationStatus !== "running") {
			if (compilationStatus === "done" || compilationStatus === "failed") {
				detail.reload();
			}
			return;
		}
		const timer = setInterval(() => compiled.reload(), 1_200);
		return () => clearInterval(timer);
	}, [compilationStatus, compiled.reload, detail.reload]);

	const isChapterDirty =
		selected !== null &&
		(titleDraft !== selected.title || kind !== selected.kind);
	const selectChapter = (nextId: string) => {
		if (nextId === selectedId) return;
		if (isChapterDirty) {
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

	const save = (switchAfterId?: string) => {
		if (selected === null) return;
		const title = titleDraft.trim();
		if (title.length === 0) {
			toast("标题不能为空");
			return;
		}
		void run(async () => {
			await api.updateCanonChapter(bookId, selected.id, { title, kind });
			detail.reload();
			chapter.reload();
			if (switchAfterId !== undefined) {
				setPendingChapterId(null);
				setSelectedId(switchAfterId);
			}
		}, "已保存");
	};

	const mergeNext = () => {
		if (selected === null) return;
		void run(async () => {
			await api.mergeCanonChapter(bookId, selected.id);
			detail.reload();
			chapter.reload();
			extraction.reload();
		}, "已与下一章合并");
	};

	const split = () => {
		if (selected === null) return;
		const count = chapter.data?.paragraphs.length ?? 0;
		if (!Number.isInteger(splitAt) || splitAt < 1 || splitAt >= count) {
			toast(`拆分位置必须在 1 到 ${Math.max(count - 1, 0)} 之间`);
			return;
		}
		void run(async () => {
			await api.splitCanonChapter(bookId, selected.id, splitAt);
			detail.reload();
			chapter.reload();
			extraction.reload();
		}, "已拆分");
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

	const executeRerunSelected = (mode: "full" | "resume") => {
		if (selected === null) return;
		setConfirmFullRerun(false);
		void run(
			async () => {
				await api.reextractCanonChapter(bookId, selected.id, { mode });
				extraction.reload();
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
								? `${extractionState.doneChapters}/${extractionState.totalChapters}`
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
				<section className="page canon-extract" aria-label="抽取预估与进度">
					{book.hasText ? (
						<div className="canon-extract-stats">
							<dl>
								<div>
									<dt>章数</dt>
									<dd className="num">{estimateView?.chapterCount ?? "—"}</dd>
								</div>
								<div>
									<dt>字数</dt>
									<dd className="num">
										{estimateView === null
											? "—"
											: formatChars(estimateView.charCount)}
									</dd>
								</div>
								<div>
									<dt>块数</dt>
									<dd className="num">{estimateView?.chunkCount ?? "—"}</dd>
								</div>
								<div>
									<dt>预计输入</dt>
									<dd className="num">
										{formatTokens(estimateView?.inputTokens ?? null)}
									</dd>
								</div>
								<div>
									<dt>预计输出</dt>
									<dd className="num">
										{formatTokens(estimateView?.outputTokens ?? null)}
									</dd>
								</div>
								<div>
									<dt>预计费用</dt>
									<dd className="num">
										{estimateView === null
											? "—"
											: formatCost(estimateView.estimatedCost)}
									</dd>
								</div>
							</dl>
							{estimateView === null ? null : (
								<p className="muted">{estimateView.note}</p>
							)}
						</div>
					) : (
						<p className="muted">这本原著包不含原文。</p>
					)}
					<div className="canon-extract-controls">
						<div className="canon-extract-state">
							<span
								className="canon-status"
								data-status={extractionStatus}
								aria-live="polite"
							>
								{EXTRACTION_STATUS_LABELS[extractionStatus] ?? extractionStatus}
							</span>
							{extractionState === null ? null : (
								<span className="num">
									{extractionState.doneChapters}/{extractionState.totalChapters}{" "}
									章
									{extractionState.failedChapters === 0
										? ""
										: ` · 失败 ${extractionState.failedChapters} 章`}
								</span>
							)}
							{extractionState === null ? null : (
								<span className="label">
									模型字量 {formatTokens(extractionState.llmTokens)} ·{" "}
									{extractionState.llmCalls} 次调用
								</span>
							)}
						</div>
						{book.hasText ? (
							<div className="canon-extract-buttons">
								<button
									type="button"
									className="btn gold sm"
									disabled={busy || !canStart}
									onClick={start}
								>
									{extractionStatus === "idle"
										? "开始抽取"
										: extractionStatus === "done"
											? "已完成"
											: "继续抽取"}
								</button>
								<button
									type="button"
									className="btn sm"
									disabled={busy || extractionStatus !== "running"}
									onClick={pause}
								>
									暂停
								</button>
								{failedChapters.length > 0 &&
								extractionStatus !== "running" &&
								compilationStatus !== "running" ? (
									<button
										type="button"
										className="btn sm"
										disabled={busy}
										onClick={rerunAllFailed}
									>
										重跑全部失败章（{failedChapters.length}）
									</button>
								) : null}
							</div>
						) : null}
					</div>
					{extractionState?.lastError === null ||
					extractionState?.lastError === undefined ? null : (
						<div className="v4err">{extractionState.lastError}</div>
					)}
				</section>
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
					<aside
						ref={chapterListRef}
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
									onChange={(event) => setChapterQuery(event.target.value)}
								/>
								<div
									style={{
										display: "flex",
										flexWrap: "wrap",
										alignItems: "center",
										gap: 6,
									}}
								>
									{failedChapters.length > 0 ? (
										<>
											<button
												type="button"
												className="chip"
												aria-pressed={chapterStatusFilter === "all"}
												onClick={() => setChapterStatusFilter("all")}
											>
												全部 ({chapters.length})
											</button>
											<button
												type="button"
												className="chip"
												aria-pressed={chapterStatusFilter === "failed"}
												onClick={() => setChapterStatusFilter("failed")}
											>
												失败 ({failedChapters.length})
											</button>
										</>
									) : null}
									{selectedId !== null ? (
										<button
											type="button"
											className="btn ghost sm"
											onClick={scrollToSelectedChapter}
										>
											跳到当前
										</button>
									) : null}
								</div>
							</div>
						) : null}
						{(() => {
							const needle = chapterQuery.trim().toLowerCase();
							const filteredChapters = chapters.filter((item) => {
								const progress = progressByChapter.get(item.id) ?? null;
								if (
									chapterStatusFilter === "failed" &&
									progress?.status !== "failed"
								) {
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
							if (filteredChapters.length === 0) {
								return (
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
												setChapterQuery("");
												setChapterStatusFilter("all");
											}}
										>
											清空筛选
										</button>
									</div>
								);
							}
							return filteredChapters.map((item, index, list) => {
								const progress = progressByChapter.get(item.id) ?? null;
								return (
									<Fragment key={item.id}>
										{showVolume(list, index) ? (
											<div className="canon-vol">{item.volumeTitle}</div>
										) : null}
										<button
											type="button"
											className={
												item.id === selectedId ? "canon-ch on" : "canon-ch"
											}
											aria-current={item.id === selectedId ? "true" : undefined}
											onClick={() => selectChapter(item.id)}
										>
											<span className="num">{item.ordinal}</span>
											<span className="canon-chtitle">{item.title}</span>
											<span className="canon-chmeta">
												<span className="label">
													{CHAPTER_KIND_LABELS[item.kind]} ·{" "}
													{item.paragraphCount} 段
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
							});
						})()}
					</aside>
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
												onClick={() => {
													const next = pendingChapterId;
													setPendingChapterId(null);
													setSelectedId(next);
												}}
											>
												放弃修改
											</button>
											<button
												type="button"
												className="btn ghost sm"
												onClick={() => setPendingChapterId(null)}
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
												!book.hasText ||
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
											max={Math.max(
												(chapter.data?.paragraphs.length ?? 1) - 1,
												1,
											)}
											value={splitAt}
											onChange={(event) =>
												setSplitAt(Number(event.target.value))
											}
											disabled={
												!book.hasText ||
												extractionStatus === "running" ||
												compilationStatus === "running" ||
												(chapter.data?.paragraphs.length ?? 0) < 2
											}
										/>
										段后拆分
									</label>
									<button
										type="button"
										className="btn sm"
										disabled={
											busy ||
											!book.hasText ||
											extractionStatus === "running" ||
											compilationStatus === "running" ||
											(chapter.data?.paragraphs.length ?? 0) < 2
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
											!book.hasText ||
											extractionStatus === "running" ||
											compilationStatus === "running" ||
											selected.ordinal === book.chapterCount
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
								<div
									className="canon-tabs"
									role="tablist"
									aria-label="章节内容"
								>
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
										className={
											pane === "results" ? "canon-tab on" : "canon-tab"
										}
										onClick={() => setPane("results")}
									>
										抽取结果
									</button>
								</div>
								{chapter.error !== null ? (
									<div style={{ display: "grid", gap: 8 }}>
										<div className="v4err" role="alert">
											{chapter.error}
										</div>
										<div>
											<button
												type="button"
												className="btn ghost sm"
												onClick={chapter.reload}
											>
												重试
											</button>
										</div>
									</div>
								) : chapter.data === null ? (
									<p className="v4empty">正在读取这一章…</p>
								) : pane === "text" ? (
									<ol className="canon-paras">
										{chapter.data.paragraphs.map((paragraph, index) => (
											<li key={`${index}-${paragraph.slice(0, 8)}`}>
												<span className="num">{index + 1}</span>
												<p>{paragraph}</p>
											</li>
										))}
									</ol>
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
				</div>
			)}
		</section>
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
