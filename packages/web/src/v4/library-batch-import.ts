import type {
	CreateStoryFromCardRequest,
	ImportChatRequest,
	ImportChatResult,
	ImportStoryPackResult,
	ImportStoryResult,
	StorySourceKind,
	StoryView,
} from "@dramaticer/protocol";
import { api } from "../api";
import { readCardFile } from "./card-file";
import { errorText } from "./ui";

export type ShelfSort = "recent" | "created" | "title" | "floors";
export type ShelfViewMode = "grid" | "list";
export type ShelfSourceFilter = "all" | StorySourceKind;

export const BATCH_IMPORT_ACCEPT =
	".png,.json,.charx,.zip,.jsonl,image/png,application/json,application/zip";

export type BatchImportFileKind = "card" | "pack" | "chat";

export function detectBatchFileKind(file: File): BatchImportFileKind | null {
	const low = file.name.toLowerCase();
	if (low.endsWith(".zip")) return "pack";
	if (low.endsWith(".jsonl")) return "chat";
	if (low.endsWith(".png") || low.endsWith(".json") || low.endsWith(".charx")) {
		return "card";
	}
	return null;
}

export type UniversalDropKind = BatchImportFileKind | "canon";

/** 万能文件拖入识别：在批量导入基础上额外识别 .txt / .md / .epub 原著文本。 */
export function detectUniversalDropKind(file: File): UniversalDropKind | null {
	const batch = detectBatchFileKind(file);
	if (batch !== null) return batch;
	const low = file.name.toLowerCase();
	if (low.endsWith(".txt") || low.endsWith(".md") || low.endsWith(".epub")) {
		return "canon";
	}
	return null;
}

export interface BatchImportItemResult {
	readonly fileName: string;
	readonly status: "pending" | "importing" | "done" | "error";
	readonly storyId?: string;
	readonly storyTitle?: string;
	readonly error?: string;
}

export interface BatchImportProgress {
	readonly running: boolean;
	readonly total: number;
	readonly completed: number;
	readonly succeeded: number;
	readonly failed: number;
	readonly currentFileName: string | null;
	readonly items: readonly BatchImportItemResult[];
}

export interface BatchImportClient {
	createStoryFromCard(
		request: CreateStoryFromCardRequest,
	): Promise<ImportStoryResult>;
	importStoryPack(
		bytes: Uint8Array,
		title?: string,
	): Promise<ImportStoryPackResult>;
	importChat(request: ImportChatRequest): Promise<ImportChatResult>;
}

/**
 * 串行队列逐张入库（避开 SQLite 写锁竞争）：支持 `.png`/`.json`/`.charx`/`.dramaticer.zip`/`.jsonl`，
 * 单张失败不中断整批，完整汇报进度与成功/失败清单。
 */
export async function runSerialBatchImport(
	files: readonly File[],
	onProgress: (progress: BatchImportProgress) => void,
	client: BatchImportClient = api,
): Promise<BatchImportProgress> {
	const items: BatchImportItemResult[] = files.map((file) => ({
		fileName: file.name,
		status: "pending",
	}));
	let completed = 0;
	let succeeded = 0;
	let failed = 0;

	const emit = (
		running: boolean,
		currentFileName: string | null,
	): BatchImportProgress => {
		const snapshot: BatchImportProgress = {
			running,
			total: files.length,
			completed,
			succeeded,
			failed,
			currentFileName,
			items: [...items],
		};
		onProgress(snapshot);
		return snapshot;
	};

	emit(true, files[0]?.name ?? null);

	for (let index = 0; index < files.length; index += 1) {
		const file = files[index];
		if (file === undefined) continue;
		items[index] = { fileName: file.name, status: "importing" };
		emit(true, file.name);
		const kind = detectBatchFileKind(file);
		if (kind === null) {
			items[index] = {
				fileName: file.name,
				status: "error",
				error:
					"不支持的文件格式（仅支持 .png / .json / .charx / .zip / .jsonl）",
			};
			completed += 1;
			failed += 1;
			emit(true, file.name);
			continue;
		}
		try {
			if (kind === "card") {
				const parsed = await readCardFile(file);
				const result = await client.createStoryFromCard({ card: parsed });
				items[index] = {
					fileName: file.name,
					status: "done",
					storyId: result.story.id,
					storyTitle: result.story.title,
				};
			} else if (kind === "pack") {
				const bytes = new Uint8Array(await file.arrayBuffer());
				const result = await client.importStoryPack(bytes);
				items[index] = {
					fileName: file.name,
					status: "done",
					storyId: result.story.id,
					storyTitle: result.story.title,
				};
			} else {
				const content = await file.text();
				const result = await client.importChat({ content });
				items[index] = {
					fileName: file.name,
					status: "done",
					storyId: result.story.id,
					storyTitle: result.story.title,
				};
			}
			succeeded += 1;
		} catch (value: unknown) {
			items[index] = {
				fileName: file.name,
				status: "error",
				error: errorText(value),
			};
			failed += 1;
		}
		completed += 1;
		emit(true, file.name);
	}

	return emit(false, null);
}

/** 汇总书架所有故事的唯一标签（按出现次数降序，同次按中文序）。 */
export function collectShelfTags(
	stories: readonly StoryView[],
): readonly { readonly tag: string; readonly count: number }[] {
	const counts = new Map<string, { tag: string; count: number }>();
	for (const story of stories) {
		for (const raw of story.tags ?? []) {
			const tag = raw.trim();
			if (tag.length === 0) continue;
			const key = tag.toLowerCase();
			const existing = counts.get(key);
			if (existing === undefined) {
				counts.set(key, { tag, count: 1 });
			} else {
				existing.count += 1;
			}
		}
	}
	return [...counts.values()].sort(
		(a, b) => b.count - a.count || a.tag.localeCompare(b.tag, "zh-CN"),
	);
}

/** 书架筛选与排序纯函数：置顶优先，支持来源、标签、标题/标签搜索与四种排序。 */
export function filterAndSortShelfStories(
	stories: readonly StoryView[],
	options: {
		readonly query: string;
		readonly sourceFilter: ShelfSourceFilter;
		readonly selectedTag: string | null;
		readonly sortBy: ShelfSort;
	},
): StoryView[] {
	const trimmedQuery = options.query.trim().toLowerCase();
	const selectedTagLow = options.selectedTag?.toLowerCase() ?? null;
	const filtered = stories.filter((story) => {
		if (
			options.sourceFilter !== "all" &&
			(story.sourceKind ?? "blank") !== options.sourceFilter
		) {
			return false;
		}
		if (selectedTagLow !== null) {
			const tags = story.tags ?? [];
			if (!tags.some((t) => t.toLowerCase() === selectedTagLow)) {
				return false;
			}
		}
		if (trimmedQuery !== "") {
			const titleMatch = story.title.toLowerCase().includes(trimmedQuery);
			const tagMatch = (story.tags ?? []).some((t) =>
				t.toLowerCase().includes(trimmedQuery),
			);
			if (!titleMatch && !tagMatch) return false;
		}
		return true;
	});

	return filtered.sort((left, right) => {
		const leftPinned = left.pinned === true ? 1 : 0;
		const rightPinned = right.pinned === true ? 1 : 0;
		if (leftPinned !== rightPinned) return rightPinned - leftPinned;
		if (options.sortBy === "floors") {
			const fa = left.floors ?? 0;
			const fb = right.floors ?? 0;
			if (fa !== fb) return fb - fa;
		}
		if (options.sortBy === "title") {
			return left.title.localeCompare(right.title, "zh-CN");
		}
		if (options.sortBy === "created") {
			return left.createdAt < right.createdAt
				? 1
				: left.createdAt > right.createdAt
					? -1
					: 0;
		}
		const a = left.updatedAt ?? left.createdAt;
		const b = right.updatedAt ?? right.createdAt;
		return a < b ? 1 : a > b ? -1 : 0;
	});
}

export function shouldShowHeroBanner(options: {
	readonly query: string;
	readonly sourceFilter: ShelfSourceFilter;
	readonly selectedTag: string | null;
	readonly sortBy: ShelfSort;
	readonly viewMode: ShelfViewMode;
	readonly batchMode: boolean;
}): boolean {
	return (
		options.query.trim() === "" &&
		options.sourceFilter === "all" &&
		options.selectedTag === null &&
		options.sortBy === "recent" &&
		options.viewMode === "grid" &&
		!options.batchMode
	);
}
