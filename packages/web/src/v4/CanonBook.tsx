import type {
	CanonChapterExtractionRecord,
	CanonChapterKind,
	CanonChapterRecord,
	CanonChapterView,
	CanonWorldIndex,
	StoryView,
} from "@dramaticer/protocol";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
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

export const MAX_CANON_STYLE_EXEMPLARS = 3;
export const MAX_CANON_STYLE_EXEMPLAR_CHARS = 1_200;

export interface CanonExemplarItem {
	readonly key: string;
	readonly chapterOrdinal: number;
	readonly chapterTitle: string;
	readonly paragraphIndex: number;
	readonly text: string;
}

export interface CanonAliasEntityRef {
	readonly name: string;
	readonly aliases: readonly string[];
}

export interface CanonBookSearchMatch {
	readonly chapterId: string;
	readonly chapterOrdinal: number;
	readonly chapterTitle: string;
	readonly paragraphIndex: number;
	/** 完整不截断的自然段原文。 */
	readonly paragraph: string;
	readonly citation: string;
	readonly matchedTerms: readonly string[];
	readonly matchedEntities: readonly CanonAliasEntityRef[];
}

const CANON_SEARCH_SPLIT_RE =
	/[\s,，。、；;：:!?！？"'“”‘’「」『』（）()【】[\]—\-·]+/;

function normalizeCanonTerm(value: string): string {
	return value.normalize("NFKC").trim().replace(/\s+/g, "").toLocaleLowerCase();
}

/** 根据汇编/抽取实体名册展开查询别名：命中标准名或任一别名时双向召回。 */
export function expandCanonAliasesForBook(
	query: string,
	entities: readonly CanonAliasEntityRef[],
): {
	readonly terms: readonly string[];
	readonly matchedEntities: readonly CanonAliasEntityRef[];
} {
	const trimmed = query.trim();
	const queryNorm = normalizeCanonTerm(trimmed);
	if (queryNorm.length === 0) {
		return { terms: [], matchedEntities: [] };
	}
	const rawTokens = trimmed
		.split(CANON_SEARCH_SPLIT_RE)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
	const tokens = rawTokens.length > 0 ? rawTokens : [trimmed];
	const tokenNorms = tokens
		.map((token) => normalizeCanonTerm(token))
		.filter((token) => token.length > 0);

	const terms: string[] = [];
	const seenTerms = new Set<string>();
	const addTerm = (term: string): void => {
		const clean = term.trim();
		const norm = normalizeCanonTerm(clean);
		if (norm.length === 0 || seenTerms.has(norm)) return;
		seenTerms.add(norm);
		terms.push(clean);
	};
	addTerm(trimmed);
	for (const token of tokens) addTerm(token);

	const matchedEntities: CanonAliasEntityRef[] = [];
	const seenEntities = new Set<string>();
	for (const entity of entities) {
		const nameNorm = normalizeCanonTerm(entity.name);
		if (nameNorm.length === 0 || seenEntities.has(nameNorm)) continue;
		const aliases = entity.aliases
			.map((alias) => alias.trim())
			.filter((alias) => alias.length > 0);
		const candidates = [entity.name, ...aliases];
		const hit = candidates.some((candidate) => {
			const norm = normalizeCanonTerm(candidate);
			if (norm.length === 0) return false;
			if (norm === queryNorm) return true;
			if (norm.length >= 2 && queryNorm.includes(norm)) return true;
			return tokenNorms.some(
				(token) =>
					token === norm ||
					(token.length >= 2 && norm.includes(token)) ||
					(norm.length >= 2 && token.includes(norm)),
			);
		});
		if (!hit) continue;
		seenEntities.add(nameNorm);
		matchedEntities.push({ name: entity.name, aliases });
		addTerm(entity.name);
		for (const alias of aliases) addTerm(alias);
	}
	return { terms, matchedEntities };
}

/** 在已加载的原著章节中执行别名感知整段检索，返回完整不截断自然段与章节/段落出处。 */
export function searchCanonChapterParagraphs(input: {
	readonly query: string;
	readonly chapters: readonly {
		readonly id: string;
		readonly ordinal: number;
		readonly title: string;
		readonly paragraphs: readonly string[];
	}[];
	readonly entities: readonly CanonAliasEntityRef[];
	readonly limit?: number;
}): {
	readonly matchedEntities: readonly CanonAliasEntityRef[];
	readonly hits: readonly CanonBookSearchMatch[];
} {
	const trimmed = input.query.trim();
	if (trimmed.length === 0) return { matchedEntities: [], hits: [] };
	const { terms, matchedEntities } = expandCanonAliasesForBook(
		trimmed,
		input.entities,
	);
	const termEntries = terms
		.map((term) => ({ term, norm: normalizeCanonTerm(term) }))
		.filter((entry) => entry.norm.length > 0);
	const entityTerms = matchedEntities.map((entity) => ({
		entity,
		norms: new Set(
			[entity.name, ...entity.aliases]
				.map((item) => normalizeCanonTerm(item))
				.filter((item) => item.length > 0),
		),
	}));
	const limit = input.limit ?? 30;
	const hits: CanonBookSearchMatch[] = [];
	const sortedChapters = [...input.chapters].sort(
		(left, right) => left.ordinal - right.ordinal,
	);
	for (const chapter of sortedChapters) {
		for (let idx = 0; idx < chapter.paragraphs.length; idx += 1) {
			const paragraph = chapter.paragraphs[idx];
			if (paragraph === undefined || paragraph.trim().length === 0) continue;
			const paraNorm = normalizeCanonTerm(paragraph);
			const matchedTerms: string[] = [];
			const hitNorms = new Set<string>();
			for (const entry of termEntries) {
				if (!paraNorm.includes(entry.norm)) continue;
				if (!hitNorms.has(entry.norm)) {
					hitNorms.add(entry.norm);
					matchedTerms.push(entry.term);
				}
			}
			if (matchedTerms.length === 0) continue;
			const hitEntities = entityTerms
				.filter((item) => [...hitNorms].some((norm) => item.norms.has(norm)))
				.map((item) => item.entity);
			const paragraphIndex = idx + 1;
			hits.push({
				chapterId: chapter.id,
				chapterOrdinal: chapter.ordinal,
				chapterTitle: chapter.title,
				paragraphIndex,
				paragraph,
				citation: `第 ${chapter.ordinal} 章《${chapter.title}》第 ${paragraphIndex} 段`,
				matchedTerms,
				matchedEntities: hitEntities,
			});
			if (hits.length >= limit) {
				return { matchedEntities, hits };
			}
		}
	}
	return { matchedEntities, hits };
}

/** 从指定章节挑选 1–3 段代表性自然段（优先长度适中、自动去重）。 */
export function pickRepresentativeCanonParagraphs(
	chapter: {
		readonly ordinal: number;
		readonly title: string;
		readonly paragraphs: readonly string[];
	},
	maxCount = MAX_CANON_STYLE_EXEMPLARS,
): readonly CanonExemplarItem[] {
	const indexed = chapter.paragraphs
		.map((raw, idx) => ({
			paragraphIndex: idx + 1,
			text: raw.trim().slice(0, MAX_CANON_STYLE_EXEMPLAR_CHARS),
		}))
		.filter((item) => item.text.length > 0);
	const ideal = indexed.filter(
		(item) => item.text.length >= 60 && item.text.length <= 600,
	);
	const pool = ideal.length > 0 ? ideal : indexed;
	const picked: CanonExemplarItem[] = [];
	const seenText = new Set<string>();
	for (const item of pool) {
		if (seenText.has(item.text)) continue;
		seenText.add(item.text);
		picked.push({
			key: `${chapter.ordinal}:${item.paragraphIndex}`,
			chapterOrdinal: chapter.ordinal,
			chapterTitle: chapter.title,
			paragraphIndex: item.paragraphIndex,
			text: item.text,
		});
		if (picked.length >= maxCount) break;
	}
	return picked;
}

/** 合并并去重文风示范列表（最多保留 3 段，自动裁剪超长段落）。 */
export function mergeStyleExemplars(
	existing: readonly string[],
	incoming: readonly string[],
	maxCount = MAX_CANON_STYLE_EXEMPLARS,
): {
	readonly next: readonly string[];
	readonly addedCount: number;
	readonly duplicateCount: number;
	readonly trimmedCount: number;
} {
	const existingClean: string[] = [];
	const seen = new Set<string>();
	for (const raw of existing) {
		const clean = raw.trim().slice(0, MAX_CANON_STYLE_EXEMPLAR_CHARS);
		if (clean.length === 0 || seen.has(clean)) continue;
		seen.add(clean);
		existingClean.push(clean);
	}
	const newUnique: string[] = [];
	let duplicateCount = 0;
	for (const raw of incoming) {
		const clean = raw.trim().slice(0, MAX_CANON_STYLE_EXEMPLAR_CHARS);
		if (clean.length === 0) continue;
		if (seen.has(clean)) {
			duplicateCount += 1;
			continue;
		}
		seen.add(clean);
		newUnique.push(clean);
	}
	const combined = [...existingClean, ...newUnique];
	const trimmedCount = Math.max(0, combined.length - maxCount);
	const next = trimmedCount > 0 ? combined.slice(-maxCount) : combined;
	return {
		next,
		addedCount: newUnique.length,
		duplicateCount,
		trimmedCount,
	};
}

function canonExemplarDraftStorageKey(bookId: string): string {
	return `dramaticer.canonExemplars:${bookId}`;
}

function loadCanonExemplarDraft(bookId: string): readonly CanonExemplarItem[] {
	if (typeof localStorage === "undefined" || bookId.trim() === "") return [];
	try {
		const raw = localStorage.getItem(canonExemplarDraftStorageKey(bookId));
		if (raw === null) return [];
		const parsed = JSON.parse(raw) as unknown;
		if (!Array.isArray(parsed)) return [];
		return parsed
			.filter(
				(item): item is CanonExemplarItem =>
					typeof item === "object" &&
					item !== null &&
					typeof (item as Record<string, unknown>).key === "string" &&
					typeof (item as Record<string, unknown>).chapterOrdinal ===
						"number" &&
					typeof (item as Record<string, unknown>).chapterTitle === "string" &&
					typeof (item as Record<string, unknown>).paragraphIndex ===
						"number" &&
					typeof (item as Record<string, unknown>).text === "string",
			)
			.slice(0, MAX_CANON_STYLE_EXEMPLARS);
	} catch {
		return [];
	}
}

function saveCanonExemplarDraft(
	bookId: string,
	items: readonly CanonExemplarItem[],
): void {
	if (typeof localStorage === "undefined" || bookId.trim() === "") return;
	try {
		if (items.length === 0) {
			localStorage.removeItem(canonExemplarDraftStorageKey(bookId));
		} else {
			localStorage.setItem(
				canonExemplarDraftStorageKey(bookId),
				JSON.stringify(items.slice(0, MAX_CANON_STYLE_EXEMPLARS)),
			);
		}
	} catch {
		// 隐私模式下忽略本地草稿持久化
	}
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
	const stories = useLoad<readonly StoryView[]>(
		() => api.listStories({ archived: "active" }).catch(() => []),
		[bookId],
	);
	const [targetStoryId, setTargetStoryId] = useState("");
	const [pickedExemplars, setPickedExemplars] = useState<
		readonly CanonExemplarItem[]
	>(() => loadCanonExemplarDraft(bookId));
	const [writingExemplars, setWritingExemplars] = useState(false);
	const [lastWriteUndo, setLastWriteUndo] = useState<{
		readonly storyId: string;
		readonly storyTitle: string;
		readonly previousExemplars: readonly string[];
	} | null>(null);
	const [proseQuery, setProseQuery] = useState("");
	const [searchScope, setSearchScope] = useState<"chapter" | "book">("chapter");
	const [bookSearchLoading, setBookSearchLoading] = useState(false);
	const [cachedChapters, setCachedChapters] = useState<
		Readonly<Record<string, CanonChapterRecord>>
	>({});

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

	// 换书时恢复对应原著的文风示范摘录草稿，清空上本书的全书检索缓存与撤回快照。
	useEffect(() => {
		setPickedExemplars(loadCanonExemplarDraft(bookId));
		setLastWriteUndo(null);
		setProseQuery("");
		setSearchScope("chapter");
		setCachedChapters({});
	}, [bookId]);

	useEffect(() => {
		saveCanonExemplarDraft(bookId, pickedExemplars);
	}, [bookId, pickedExemplars]);

	useEffect(() => {
		const list = stories.data ?? [];
		if (list.length === 0) return;
		if (
			targetStoryId !== "" &&
			list.some((item) => item.id === targetStoryId)
		) {
			return;
		}
		setTargetStoryId(list[0]?.id ?? "");
	}, [stories.data, targetStoryId]);

	useEffect(() => {
		const loaded = chapter.data;
		if (loaded === null) return;
		setCachedChapters((prev) =>
			prev[loaded.id] === loaded ? prev : { ...prev, [loaded.id]: loaded },
		);
	}, [chapter.data]);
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

	const toggleExemplarParagraph = (item: CanonExemplarItem) => {
		const normalizedText = item.text
			.trim()
			.slice(0, MAX_CANON_STYLE_EXEMPLAR_CHARS);
		if (normalizedText.length === 0) return;
		const exists = pickedExemplars.some(
			(existing) =>
				existing.key === item.key || existing.text === normalizedText,
		);
		if (exists) {
			setPickedExemplars((prev) =>
				prev.filter(
					(existing) =>
						existing.key !== item.key && existing.text !== normalizedText,
				),
			);
			return;
		}
		if (pickedExemplars.length >= MAX_CANON_STYLE_EXEMPLARS) {
			toast(
				`最多同时挑选 ${MAX_CANON_STYLE_EXEMPLARS} 段文风示范，请先移除已有片段`,
			);
			return;
		}
		setPickedExemplars((prev) => [...prev, { ...item, text: normalizedText }]);
	};

	const autoPickExemplars = () => {
		const activeChapter = chapter.data;
		if (activeChapter === null || activeChapter.paragraphs.length === 0) {
			toast("请先打开包含正文段落的章节");
			return;
		}
		const remaining = MAX_CANON_STYLE_EXEMPLARS - pickedExemplars.length;
		const candidates = pickRepresentativeCanonParagraphs(
			activeChapter,
			MAX_CANON_STYLE_EXEMPLARS,
		);
		if (candidates.length === 0) {
			toast("当前章节没有可摘录的正文段落");
			return;
		}
		if (remaining <= 0) {
			setPickedExemplars(candidates);
			toast(
				`已从第 ${activeChapter.ordinal} 章重新挑选 ${candidates.length} 段代表文段`,
			);
			return;
		}
		const existingText = new Set(pickedExemplars.map((item) => item.text));
		const additions = candidates
			.filter((item) => !existingText.has(item.text))
			.slice(0, remaining);
		if (additions.length === 0) {
			toast("本章节代表文段已在摘录列表中（已去重）");
			return;
		}
		setPickedExemplars((prev) => [...prev, ...additions]);
		toast(
			`已从第 ${activeChapter.ordinal} 章自动挑选 ${additions.length} 段代表文段`,
		);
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

	const applyExemplarsToStory = async () => {
		if (pickedExemplars.length === 0 || targetStoryId === "") return;
		const storyTitle =
			(stories.data ?? []).find((item) => item.id === targetStoryId)?.title ??
			"目标故事";
		setWritingExemplars(true);
		try {
			const current = await api.getSessionZero(targetStoryId);
			const merged = mergeStyleExemplars(
				current.exemplars,
				pickedExemplars.map((item) => item.text),
			);
			if (merged.addedCount === 0) {
				toast(`所选文段已存在于「${storyTitle}」的文风示范中（已自动去重）`);
				return;
			}
			await api.updateWritingExemplars(targetStoryId, merged.next);
			const undoSnapshot = {
				storyId: targetStoryId,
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

	const copyPickedExemplars = async () => {
		if (pickedExemplars.length === 0) return;
		const text = pickedExemplars.map((item) => item.text).join("\n\n");
		try {
			await navigator.clipboard.writeText(text);
			toast(`已复制 ${pickedExemplars.length} 段文风示范到剪贴板`);
		} catch {
			toast("浏览器不允许自动复制，请手动复制上方摘录内容");
		}
	};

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
				: chapter.data === null
					? []
					: [chapter.data];
		return searchCanonChapterParagraphs({
			query: trimmed,
			chapters: targetChapters,
			entities: aliasEntities,
			limit: 40,
		});
	}, [proseQuery, searchScope, cachedChapters, chapter.data, aliasEntities]);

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
						<>
							<ol
								style={{
									margin: 0,
									padding: 0,
									listStyle: "none",
									display: "grid",
									gap: 6,
								}}
							>
								{pickedExemplars.map((item) => (
									<li
										key={item.key}
										style={{
											display: "flex",
											alignItems: "flex-start",
											justifyContent: "space-between",
											gap: 8,
											padding: "6px 8px",
											border: "1px solid var(--line)",
											borderRadius: "var(--r-sm)",
											background: "var(--raise)",
										}}
									>
										<div style={{ minWidth: 0, flex: 1 }}>
											<span className="label">
												第 {item.chapterOrdinal} 章《{item.chapterTitle}》第{" "}
												{item.paragraphIndex} 段
											</span>
											<p style={{ margin: "2px 0 0" }}>{item.text}</p>
										</div>
										<button
											type="button"
											className="btn ghost sm"
											aria-label={`移除第 ${item.chapterOrdinal} 章第 ${item.paragraphIndex} 段文风示范`}
											disabled={writingExemplars}
											onClick={() =>
												setPickedExemplars((prev) =>
													prev.filter((existing) => existing.key !== item.key),
												)
											}
										>
											移除
										</button>
									</li>
								))}
							</ol>
							<div
								style={{
									display: "flex",
									flexWrap: "wrap",
									alignItems: "center",
									gap: 8,
								}}
							>
								{(stories.data ?? []).length > 0 ? (
									<>
										<select
											className="v4in"
											aria-label="写入目标故事"
											value={targetStoryId}
											disabled={writingExemplars}
											onChange={(event) => setTargetStoryId(event.target.value)}
										>
											{(stories.data ?? []).map((item) => (
												<option key={item.id} value={item.id}>
													{item.title}
												</option>
											))}
										</select>
										<button
											type="button"
											className="btn gold sm"
											disabled={writingExemplars || targetStoryId === ""}
											onClick={() => void applyExemplarsToStory()}
										>
											{writingExemplars ? "写入中…" : "写入故事文风示范"}
										</button>
									</>
								) : (
									<span className="muted">
										暂无可用故事，可先复制示范文本或前往书架创建故事。
									</span>
								)}
								<button
									type="button"
									className="btn sm"
									disabled={writingExemplars}
									onClick={() => void copyPickedExemplars()}
								>
									复制到剪贴板
								</button>
							</div>
						</>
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
														命中 {proseSearchResult.hits.length}{" "}
														段（完整自然段）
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
														{searchScope === "chapter"
															? "，可尝试点击「全书检索」。"
															: "。"}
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
																	existing.key === itemKey ||
																	existing.text === clipped,
															);
															return (
																<li
																	key={`${hit.chapterId}-${hit.paragraphIndex}`}
																>
																	<span className="num">
																		{hit.paragraphIndex}
																	</span>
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
																			<span className="label">
																				{hit.citation}
																			</span>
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
																							jumpToChapterOrdinal(
																								hit.chapterOrdinal,
																							)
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
																						toggleExemplarParagraph({
																							key: itemKey,
																							chapterOrdinal:
																								hit.chapterOrdinal,
																							chapterTitle: hit.chapterTitle,
																							paragraphIndex:
																								hit.paragraphIndex,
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
												{chapter.data.paragraphs.map((paragraph, index) => {
													const paragraphIndex = index + 1;
													const itemKey = `${selected.ordinal}:${paragraphIndex}`;
													const clipped = paragraph
														.trim()
														.slice(0, MAX_CANON_STYLE_EXEMPLAR_CHARS);
													const isPicked = pickedExemplars.some(
														(existing) =>
															existing.key === itemKey ||
															existing.text === clipped,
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
																<p style={{ flex: 1, minWidth: 0 }}>
																	{paragraph}
																</p>
																<button
																	type="button"
																	className="chip"
																	style={{ flexShrink: 0 }}
																	aria-pressed={isPicked}
																	aria-label={`摘录第 ${selected.ordinal} 章第 ${paragraphIndex} 段为文风示范`}
																	onClick={() =>
																		toggleExemplarParagraph({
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
