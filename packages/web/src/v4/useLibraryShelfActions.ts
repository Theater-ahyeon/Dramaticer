import type {
	GlobalSearchHitView,
	GlobalSearchResponse,
	StoryView,
} from "@dramaticer/protocol";
import {
	type Dispatch,
	type DragEvent,
	type SetStateAction,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import type { SetURLSearchParams } from "react-router-dom";
import { api, isAbortError } from "../api";
import type { NewStoryMode } from "./NewStoryDialog";
import { toBase64 } from "./card-file";
import {
	type BatchImportProgress,
	type ShelfSort,
	type ShelfSourceFilter,
	type ShelfViewMode,
	collectShelfTags,
	detectUniversalDropKind,
	runSerialBatchImport,
} from "./library-batch-import";
import { errorText, isImeComposing } from "./ui";

const SHELF_SORT_KEY = "dramaticer.shelfSort";
const SHELF_VIEW_KEY = "dramaticer.shelfView";

export interface StoryMetaOverride {
	readonly title?: string;
	readonly pinned?: boolean;
	readonly tags?: readonly string[];
}

export function loadLegacyPinnedStories(storageKey: string): string[] {
	try {
		const raw = localStorage.getItem(storageKey);
		if (!raw) return [];
		const list: unknown = JSON.parse(raw);
		return Array.isArray(list)
			? list.filter((item): item is string => typeof item === "string")
			: [];
	} catch {
		return [];
	}
}

export function clearLegacyPinnedStories(storageKey: string): void {
	try {
		localStorage.removeItem(storageKey);
	} catch {
		// 隐私模式静默忽略。
	}
}

/** 合并乐观元数据覆盖并统计来源分布与高频标签。 */
export function deriveShelfStories(
	rawStories: readonly StoryView[] | null,
	overrides: Readonly<Record<string, StoryMetaOverride>>,
): {
	readonly mergedStories: readonly StoryView[];
	readonly allTags: readonly { readonly tag: string; readonly count: number }[];
	readonly sourceCounts: Readonly<Record<ShelfSourceFilter, number>>;
} {
	const mergedStories =
		rawStories === null
			? []
			: rawStories.map((story): StoryView => {
					const patch = overrides[story.id];
					if (patch === undefined) return story;
					return {
						...story,
						...(patch.title === undefined ? {} : { title: patch.title }),
						...(patch.pinned === undefined ? {} : { pinned: patch.pinned }),
						...(patch.tags === undefined ? {} : { tags: patch.tags }),
					};
				});
	const allTags = collectShelfTags(mergedStories);
	const sourceCounts: Record<ShelfSourceFilter, number> = {
		all: mergedStories.length,
		card: 0,
		canon: 0,
		worldsmith: 0,
		blank: 0,
	};
	for (const story of mergedStories) {
		const kind = story.sourceKind ?? "blank";
		sourceCounts[kind] += 1;
	}
	return { mergedStories, allTags, sourceCounts };
}

/** 监听书架卡片「⋯」操作菜单的外部点击与 Escape 关闭。 */
export function useCardMenuDismiss(
	openCardMenuId: string | null,
	onClose: () => void,
): void {
	useEffect(() => {
		if (openCardMenuId === null) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target instanceof HTMLElement ? event.target : null;
			if (target?.closest(".flr-more-wrap") === null) {
				onClose();
			}
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (isImeComposing(event)) return;
			if (event.key === "Escape") {
				event.preventDefault();
				onClose();
			}
		};
		window.addEventListener("pointerdown", onPointerDown);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [openCardMenuId, onClose]);
}

/** 一次性无缝迁移旧版 localStorage 置顶记录到服务端 story_kv，不丢失已有置顶。 */
export function useLegacyPinMigration(input: {
	readonly stories: readonly StoryView[] | null;
	readonly storageKey: string;
	readonly updatePin: (storyId: string) => Promise<unknown>;
	readonly setOverrides: Dispatch<
		SetStateAction<Readonly<Record<string, StoryMetaOverride>>>
	>;
}): void {
	const { stories, storageKey, updatePin, setOverrides } = input;
	const migratedRef = useRef(false);
	useEffect(() => {
		if (stories === null || migratedRef.current) return;
		migratedRef.current = true;
		const legacyIds = loadLegacyPinnedStories(storageKey);
		if (legacyIds.length === 0) return;
		const byId = new Map(stories.map((s) => [s.id, s] as const));
		const toMigrate = legacyIds.filter((id) => {
			const story = byId.get(id);
			return story !== undefined && story.pinned !== true;
		});
		if (toMigrate.length === 0) {
			clearLegacyPinnedStories(storageKey);
			return;
		}
		setOverrides((prev) => {
			const next = { ...prev };
			for (const id of toMigrate) {
				next[id] = { ...next[id], pinned: true };
			}
			return next;
		});
		void Promise.allSettled(toMigrate.map((id) => updatePin(id))).then(
			(results) => {
				if (results.every((item) => item.status === "fulfilled")) {
					clearLegacyPinnedStories(storageKey);
				}
			},
		);
	}, [stories, storageKey, updatePin, setOverrides]);
}

/** 书架搜索框 200ms 防抖跨故事全文检索 Hook。 */
export function useLibraryGlobalSearch(
	searchQuery: string,
	runSearch: (
		query: string,
		options: { readonly limit: number; readonly signal: AbortSignal },
	) => Promise<GlobalSearchResponse>,
) {
	const [result, setResult] = useState<GlobalSearchResponse | null>(null);
	const [loading, setLoading] = useState(false);
	const [activeIdx, setActiveIdx] = useState(0);

	useEffect(() => {
		const trimmed = searchQuery.trim();
		if (trimmed.length === 0) {
			setResult(null);
			setLoading(false);
			setActiveIdx(0);
			return;
		}
		setLoading(true);
		const controller = new AbortController();
		const timer = window.setTimeout(() => {
			runSearch(trimmed, { limit: 30, signal: controller.signal })
				.then((res) => {
					if (controller.signal.aborted) return;
					setResult(res);
					setLoading(false);
					setActiveIdx(0);
				})
				.catch((error: unknown) => {
					if (controller.signal.aborted || isAbortError(error)) return;
					setResult(null);
					setLoading(false);
				});
		}, 200);
		return () => {
			window.clearTimeout(timer);
			controller.abort();
		};
	}, [searchQuery, runSearch]);

	const flatHits = useMemo<readonly GlobalSearchHitView[]>(() => {
		if (result === null) return [];
		return result.groups.flatMap((group) => group.hits);
	}, [result]);

	return { result, loading, activeIdx, setActiveIdx, flatHits };
}

/** 响应 URL 参数 `?new=canon&bookId=...`，打开原著开局对话框并清理地址栏参数。 */
export function useCanonNewSearchParam(
	searchParams: URLSearchParams,
	setSearchParams: SetURLSearchParams,
	onOpenCanon: (bookId: string | null) => void,
): void {
	useEffect(() => {
		const requested = searchParams.get("new");
		if (requested !== "canon") return;
		const requestedBookId = searchParams.get("bookId");
		onOpenCanon(
			requestedBookId !== null && requestedBookId.trim().length > 0
				? requestedBookId.trim()
				: null,
		);
		const next = new URLSearchParams(searchParams);
		next.delete("new");
		next.delete("bookId");
		setSearchParams(next, { replace: true });
	}, [searchParams, setSearchParams, onOpenCanon]);
}

export function loadShelfSort(): ShelfSort {
	try {
		const raw = localStorage.getItem(SHELF_SORT_KEY);
		return raw === "floors" || raw === "title" || raw === "created"
			? raw
			: "recent";
	} catch {
		return "recent";
	}
}

export function saveShelfSort(next: ShelfSort): void {
	try {
		localStorage.setItem(SHELF_SORT_KEY, next);
	} catch {
		// 隐私模式静默忽略。
	}
}

export function loadShelfView(): ShelfViewMode {
	try {
		return localStorage.getItem(SHELF_VIEW_KEY) === "list" ? "list" : "grid";
	} catch {
		return "grid";
	}
}

export function saveShelfView(next: ShelfViewMode): void {
	try {
		localStorage.setItem(SHELF_VIEW_KEY, next);
	} catch {
		// 隐私模式静默忽略。
	}
}

/** 书架批量导入、拖放接入与批量移出状态协调 Hook。 */
export function useLibraryBatchAndDrop(input: {
	readonly reloadStories: () => void;
	readonly onOpenSingleDrop: (file: File, mode: NewStoryMode) => void;
	readonly onNavigate?: (path: string) => void;
	readonly onAfterBatchArchive: () => Promise<void>;
	readonly toast: (
		message: string,
		action?: { readonly label: string; readonly onClick: () => void },
	) => void;
}) {
	const {
		reloadStories,
		onOpenSingleDrop,
		onNavigate,
		onAfterBatchArchive,
		toast,
	} = input;
	const [shelfDragging, setShelfDragging] = useState(false);
	const dragDepthRef = useRef(0);
	const batchInputRef = useRef<HTMLInputElement>(null);
	const [batchImport, setBatchImport] = useState<BatchImportProgress | null>(
		null,
	);
	const [batchMode, setBatchMode] = useState(false);
	const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [confirmBatchArchive, setConfirmBatchArchive] = useState(false);
	const [batchArchiving, setBatchArchiving] = useState(false);

	const startBatchImport = async (files: readonly File[]) => {
		if (files.length === 0 || batchImport?.running === true) return;
		const finalState = await runSerialBatchImport(files, (progress) => {
			setBatchImport(progress);
		});
		if (finalState.succeeded > 0) {
			reloadStories();
		}
		toast(
			finalState.failed === 0
				? `批量导入完成：成功 ${finalState.succeeded} 个`
				: `批量导入完成：成功 ${finalState.succeeded} 个，失败 ${finalState.failed} 个`,
		);
	};

	const handlePickedFiles = (files: readonly File[]) => {
		if (files.length === 0) return;
		if (files.length === 1) {
			const file = files[0];
			if (file === undefined) return;
			const kind = detectUniversalDropKind(file);
			if (kind === null) {
				toast(
					"暂不支持此文件格式；支持角色卡 (.png/.json/.charx)、聊天记录 (.jsonl)、故事包 (.dramaticer.zip) 与原著 (.txt/.md)",
				);
				return;
			}
			if (kind === "canon") {
				if (!file.name.toLowerCase().endsWith(".txt")) {
					toast("请前往原著书架导入该格式书籍");
					onNavigate?.("/canon");
					return;
				}
				void file
					.arrayBuffer()
					.then((buf) =>
						api.importCanonBook({
							filename: file.name,
							dataBase64: toBase64(new Uint8Array(buf)),
						}),
					)
					.then((res) => {
						toast(`已导入原著《${res.book.title}》，前往分章预览`);
						onNavigate?.(`/canon/${encodeURIComponent(res.book.id)}`);
					})
					.catch((err: unknown) => toast(errorText(err)));
				return;
			}
			onOpenSingleDrop(file, kind);
			return;
		}
		void startBatchImport(files);
	};

	const onShelfDragEnter = (event: DragEvent<HTMLElement>) => {
		if (!event.dataTransfer.types.includes("Files")) return;
		event.preventDefault();
		dragDepthRef.current += 1;
		setShelfDragging(true);
	};

	const onShelfDragOver = (event: DragEvent<HTMLElement>) => {
		if (!event.dataTransfer.types.includes("Files")) return;
		event.preventDefault();
		event.dataTransfer.dropEffect = "copy";
	};

	const onShelfDragLeave = (event: DragEvent<HTMLElement>) => {
		if (!event.dataTransfer.types.includes("Files")) return;
		event.preventDefault();
		dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
		if (dragDepthRef.current === 0) setShelfDragging(false);
	};

	const onShelfDrop = (event: DragEvent<HTMLElement>) => {
		if (!event.dataTransfer.types.includes("Files")) return;
		event.preventDefault();
		dragDepthRef.current = 0;
		setShelfDragging(false);
		handlePickedFiles([...event.dataTransfer.files]);
	};

	const toggleBatchMode = () => {
		setBatchMode((prev) => !prev);
		setSelectedIds(new Set());
		setConfirmBatchArchive(false);
	};

	const toggleSelect = (id: string) => {
		setConfirmBatchArchive(false);
		setSelectedIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	};

	const selectAll = (stories: readonly StoryView[]) => {
		setConfirmBatchArchive(false);
		setSelectedIds(new Set(stories.map((s) => s.id)));
	};

	const clearSelection = () => {
		setConfirmBatchArchive(false);
		setSelectedIds(new Set());
	};

	const archiveSelected = async () => {
		const ids = [...selectedIds];
		if (ids.length === 0 || batchArchiving) return;
		setBatchArchiving(true);
		setConfirmBatchArchive(false);
		const archivedIds: string[] = [];
		let failed = 0;
		for (const id of ids) {
			try {
				await api.deleteStory(id);
				archivedIds.push(id);
			} catch {
				failed += 1;
			}
		}
		setBatchArchiving(false);
		setSelectedIds(new Set());
		setBatchMode(false);
		reloadStories();
		await onAfterBatchArchive();
		toast(
			failed === 0
				? `已将 ${archivedIds.length} 个故事移出书架`
				: `已移出 ${archivedIds.length} 个故事，${failed} 个失败`,
			archivedIds.length > 0
				? {
						label: "撤销",
						onClick: () => {
							void Promise.allSettled(
								archivedIds.map((id) => api.restoreStory(id)),
							).then((results) => {
								const restored = results.filter(
									(item) => item.status === "fulfilled",
								).length;
								reloadStories();
								void onAfterBatchArchive();
								toast(`已将 ${restored} 个故事恢复到书架`);
							});
						},
					}
				: undefined,
		);
	};

	return {
		shelfDragging,
		batchInputRef,
		batchImport,
		setBatchImport,
		startBatchImport,
		onShelfDragEnter,
		onShelfDragOver,
		onShelfDragLeave,
		onShelfDrop,
		batchMode,
		selectedIds,
		confirmBatchArchive,
		setConfirmBatchArchive,
		batchArchiving,
		toggleBatchMode,
		toggleSelect,
		selectAll,
		clearSelection,
		archiveSelected,
	};
}

/** 已移出书架故事列表的懒加载与恢复状态。 */
export function useArchivedStoriesState(input: {
	readonly reloadStories: () => void;
	readonly toast: (message: string) => void;
}) {
	const { reloadStories, toast } = input;
	const [showArchived, setShowArchived] = useState(false);
	const [archivedStories, setArchivedStories] = useState<
		readonly StoryView[] | null
	>(null);
	const [archivedLoading, setArchivedLoading] = useState(false);
	const [archivedError, setArchivedError] = useState<string | null>(null);
	const [restoringId, setRestoringId] = useState<string | null>(null);

	const loadArchived = async () => {
		setArchivedLoading(true);
		setArchivedError(null);
		try {
			const list = await api.listStories({ archived: "archived" });
			setArchivedStories(list);
		} catch (value: unknown) {
			setArchivedError(errorText(value));
		} finally {
			setArchivedLoading(false);
		}
	};

	const toggleArchived = async () => {
		const next = !showArchived;
		setShowArchived(next);
		if (next) await loadArchived();
	};

	const restoreStory = async (story: StoryView) => {
		setRestoringId(story.id);
		try {
			await api.restoreStory(story.id);
			toast(`已将《${story.title}》恢复到书架`);
			await Promise.all([reloadStories(), loadArchived()]);
		} catch (value: unknown) {
			toast(errorText(value));
		} finally {
			setRestoringId(null);
		}
	};

	return {
		showArchived,
		archivedStories,
		archivedLoading,
		archivedError,
		restoringId,
		loadArchived,
		toggleArchived,
		restoreStory,
	};
}
