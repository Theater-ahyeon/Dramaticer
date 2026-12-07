import type {
	GlobalSearchHitView,
	GlobalSearchResponse,
	StorySourceKind,
	StoryView,
} from "@dramaticer/protocol";
import {
	type DragEvent,
	type ReactNode,
	Suspense,
	lazy,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api, isAbortError } from "../api";
import {
	resolveGlobalSearchHitPath,
	splitSearchHighlight,
} from "../api/search";
import { LibraryManageDialog } from "./LibraryManageDialog";
import type { NewStoryMode } from "./NewStoryDialog";
import {
	BATCH_IMPORT_ACCEPT,
	type BatchImportProgress,
	type ShelfSort,
	type ShelfSourceFilter,
	type ShelfViewMode,
	collectShelfTags,
	detectBatchFileKind,
	filterAndSortShelfStories,
	runSerialBatchImport,
	shouldShowHeroBanner,
} from "./library-batch-import";
import { exportStoryPackFile } from "./story-export";
import {
	Cover,
	Num,
	TLink,
	errorText,
	isImeComposing,
	useLoad,
	useToast,
} from "./ui";

const NewStoryDialog = lazy(() =>
	import("./NewStoryDialog").then((m) => ({ default: m.NewStoryDialog })),
);

const LEGACY_PINNED_STORIES_KEY = "dramaticer.pinnedStories";
const SHELF_SORT_KEY = "dramaticer.shelfSort";
const SHELF_VIEW_KEY = "dramaticer.shelfView";

const SOURCE_OPTIONS: readonly {
	readonly value: ShelfSourceFilter;
	readonly label: string;
}[] = [
	{ value: "all", label: "全部" },
	{ value: "card", label: "角色卡" },
	{ value: "canon", label: "原著" },
	{ value: "worldsmith", label: "创世" },
	{ value: "blank", label: "空白" },
];

const SOURCE_LABELS: Readonly<Record<StorySourceKind, string>> = {
	card: "角色卡",
	canon: "原著",
	worldsmith: "创世",
	blank: "空白",
};

function loadLegacyPinnedStories(): string[] {
	try {
		const raw = localStorage.getItem(LEGACY_PINNED_STORIES_KEY);
		if (!raw) return [];
		const list = JSON.parse(raw);
		return Array.isArray(list)
			? list.filter((item): item is string => typeof item === "string")
			: [];
	} catch {
		return [];
	}
}

function clearLegacyPinnedStories(): void {
	try {
		localStorage.removeItem(LEGACY_PINNED_STORIES_KEY);
	} catch {
		// 隐私模式静默忽略。
	}
}

function loadShelfSort(): ShelfSort {
	try {
		const raw = localStorage.getItem(SHELF_SORT_KEY);
		return raw === "floors" || raw === "title" || raw === "created"
			? raw
			: "recent";
	} catch {
		return "recent";
	}
}

function loadShelfView(): ShelfViewMode {
	try {
		return localStorage.getItem(SHELF_VIEW_KEY) === "list" ? "list" : "grid";
	} catch {
		return "grid";
	}
}

function ago(iso: string | null | undefined): string {
	if (iso === null || iso === undefined) return "还没开始";
	const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
	if (days <= 0) return "今天";
	return `${days} 天前`;
}

function renderLibraryHighlight(text: string, query: string): ReactNode {
	const parts = splitSearchHighlight(text, query);
	return parts.map(([segment, matched], idx) =>
		matched ? (
			<mark
				key={`${idx}-${segment}`}
				style={{
					background: "var(--cinnabar-wash)",
					color: "var(--cinnabar-ink)",
					borderRadius: 3,
					padding: "0 2px",
				}}
			>
				{segment}
			</mark>
		) : (
			<span key={`${idx}-${segment}`}>{segment}</span>
		),
	);
}

interface StoryMetaOverride {
	readonly title?: string;
	readonly pinned?: boolean;
	readonly tags?: readonly string[];
}

/** 书架：首屏由单次聚合接口稳态渲染，支持来源/标签筛选、紧凑列表、批量管理与多卡串行拖入。 */
export function Library() {
	const stories = useLoad(() => api.listStories(), []);
	const channels = useLoad(() => api.getChannels(), []);
	const navigate = useNavigate();
	const toast = useToast();
	const needsModel =
		channels.data !== null && channels.data.roles.writer === null;
	const [searchParams, setSearchParams] = useSearchParams();
	const [createMode, setCreateMode] = useState<NewStoryMode | null>(null);
	const [initialCanonBookId, setInitialCanonBookId] = useState<string | null>(
		null,
	);
	const [initialWorldStoryId, setInitialWorldStoryId] = useState<string | null>(
		null,
	);
	const [droppedFile, setDroppedFile] = useState<File | null>(null);

	useEffect(() => {
		const requested = searchParams.get("new");
		if (requested !== "canon") return;
		const requestedBookId = searchParams.get("bookId");
		setInitialCanonBookId(
			requestedBookId !== null && requestedBookId.trim().length > 0
				? requestedBookId.trim()
				: null,
		);
		setDroppedFile(null);
		setCreateMode("canon");
		const next = new URLSearchParams(searchParams);
		next.delete("new");
		next.delete("bookId");
		setSearchParams(next, { replace: true });
	}, [searchParams, setSearchParams]);

	const [shelfDragging, setShelfDragging] = useState(false);
	const dragDepthRef = useRef(0);
	const batchInputRef = useRef<HTMLInputElement>(null);
	const migratedLegacyPinsRef = useRef(false);

	const [sortBy, setSortBy] = useState<ShelfSort>(() => loadShelfSort());
	const [viewMode, setViewMode] = useState<ShelfViewMode>(() =>
		loadShelfView(),
	);
	const [sourceFilter, setSourceFilter] = useState<ShelfSourceFilter>("all");
	const [selectedTag, setSelectedTag] = useState<string | null>(null);
	const [searchQuery, setSearchQuery] = useState("");
	const [overrides, setOverrides] = useState<
		Readonly<Record<string, StoryMetaOverride>>
	>({});
	const [batchMode, setBatchMode] = useState(false);
	const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [confirmBatchArchive, setConfirmBatchArchive] = useState(false);
	const [batchArchiving, setBatchArchiving] = useState(false);
	const [batchImport, setBatchImport] = useState<BatchImportProgress | null>(
		null,
	);
	const [manageTarget, setManageTarget] = useState<{
		readonly story: StoryView;
		readonly focus: "rename" | "tags";
	} | null>(null);
	const [openCardMenuId, setOpenCardMenuId] = useState<string | null>(null);
	const [exportingId, setExportingId] = useState<string | null>(null);
	const [globalSearchResult, setGlobalSearchResult] =
		useState<GlobalSearchResponse | null>(null);
	const [globalSearchLoading, setGlobalSearchLoading] = useState(false);
	const [globalSearchIdx, setGlobalSearchIdx] = useState(0);

	const [showArchived, setShowArchived] = useState(false);
	const [archivedStories, setArchivedStories] = useState<
		readonly StoryView[] | null
	>(null);
	const [archivedLoading, setArchivedLoading] = useState(false);
	const [archivedError, setArchivedError] = useState<string | null>(null);
	const [restoringId, setRestoringId] = useState<string | null>(null);
	const [archivingId, setArchivingId] = useState<string | null>(null);
	const [creatingDemo, setCreatingDemo] = useState(false);

	const startDemoStory = async () => {
		if (creatingDemo) return;
		setCreatingDemo(true);
		try {
			const { story } = await api.createDemoStory();
			toast(`已创建示例故事《${story.title}》`);
			navigate(`/stories/${encodeURIComponent(story.id)}/play`);
		} catch (value: unknown) {
			toast(errorText(value));
		} finally {
			setCreatingDemo(false);
		}
	};

	// 一次性无缝迁移用户旧版 localStorage 置顶记录到服务端 story_kv，不丢失已有置顶。
	useEffect(() => {
		if (stories.data === null || migratedLegacyPinsRef.current) return;
		migratedLegacyPinsRef.current = true;
		const legacyIds = loadLegacyPinnedStories();
		if (legacyIds.length === 0) return;
		const byId = new Map(stories.data.map((s) => [s.id, s] as const));
		const toMigrate = legacyIds.filter((id) => {
			const story = byId.get(id);
			return story !== undefined && story.pinned !== true;
		});
		if (toMigrate.length === 0) {
			clearLegacyPinnedStories();
			return;
		}
		setOverrides((prev) => {
			const next = { ...prev };
			for (const id of toMigrate) {
				next[id] = { ...next[id], pinned: true };
			}
			return next;
		});
		void Promise.allSettled(
			toMigrate.map((id) => api.updateStoryMeta(id, { pinned: true })),
		).then((results) => {
			if (results.every((item) => item.status === "fulfilled")) {
				clearLegacyPinnedStories();
			}
		});
	}, [stories.data]);

	// 刷新列表后清除已同步的乐观覆盖。
	useEffect(() => {
		if (stories.data !== null) setOverrides({});
	}, [stories.data]);

	// 卡片「⋯」操作菜单：点击外部或按 Esc 自动收起。
	useEffect(() => {
		if (openCardMenuId === null) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as HTMLElement | null;
			if (target?.closest(".flr-more-wrap") === null) {
				setOpenCardMenuId(null);
			}
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (isImeComposing(event)) return;
			if (event.key === "Escape") {
				event.preventDefault();
				setOpenCardMenuId(null);
			}
		};
		window.addEventListener("pointerdown", onPointerDown);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("pointerdown", onPointerDown);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [openCardMenuId]);

	// 书架搜索框接入 200ms 防抖跨故事全文检索（故事正文 / 记忆百科 / 世界设定）。
	useEffect(() => {
		const trimmed = searchQuery.trim();
		if (trimmed.length === 0) {
			setGlobalSearchResult(null);
			setGlobalSearchLoading(false);
			setGlobalSearchIdx(0);
			return;
		}
		setGlobalSearchLoading(true);
		const controller = new AbortController();
		const timer = window.setTimeout(() => {
			api
				.globalSearch(trimmed, { limit: 30, signal: controller.signal })
				.then((result) => {
					if (controller.signal.aborted) return;
					setGlobalSearchResult(result);
					setGlobalSearchLoading(false);
					setGlobalSearchIdx(0);
				})
				.catch((error: unknown) => {
					if (controller.signal.aborted || isAbortError(error)) return;
					setGlobalSearchResult(null);
					setGlobalSearchLoading(false);
				});
		}, 200);
		return () => {
			window.clearTimeout(timer);
			controller.abort();
		};
	}, [searchQuery]);

	const globalSearchFlatHits = useMemo<readonly GlobalSearchHitView[]>(() => {
		if (globalSearchResult === null) return [];
		return globalSearchResult.groups.flatMap((group) => group.hits);
	}, [globalSearchResult]);

	const openCloneWorldDialog = (story: StoryView) => {
		setOpenCardMenuId(null);
		setDroppedFile(null);
		setInitialCanonBookId(null);
		setInitialWorldStoryId(story.id);
		setCreateMode("world");
	};

	const mergedStories = useMemo(() => {
		if (stories.data === null) return [];
		return stories.data.map((story): StoryView => {
			const patch = overrides[story.id];
			if (patch === undefined) return story;
			return {
				...story,
				...(patch.title === undefined ? {} : { title: patch.title }),
				...(patch.pinned === undefined ? {} : { pinned: patch.pinned }),
				...(patch.tags === undefined ? {} : { tags: patch.tags }),
			};
		});
	}, [stories.data, overrides]);

	const allTags = useMemo(
		() => collectShelfTags(mergedStories),
		[mergedStories],
	);

	const sourceCounts = useMemo(() => {
		const counts: Record<ShelfSourceFilter, number> = {
			all: mergedStories.length,
			card: 0,
			canon: 0,
			worldsmith: 0,
			blank: 0,
		};
		for (const story of mergedStories) {
			const kind = story.sourceKind ?? "blank";
			counts[kind] += 1;
		}
		return counts;
	}, [mergedStories]);

	const togglePin = async (story: StoryView) => {
		const nextPinned = story.pinned !== true;
		setOverrides((prev) => ({
			...prev,
			[story.id]: { ...prev[story.id], pinned: nextPinned },
		}));
		try {
			await api.updateStoryMeta(story.id, { pinned: nextPinned });
			toast(
				nextPinned
					? `已置顶《${story.title}》`
					: `已取消置顶《${story.title}》`,
			);
		} catch (value: unknown) {
			setOverrides((prev) => ({
				...prev,
				[story.id]: { ...prev[story.id], pinned: !nextPinned },
			}));
			toast(errorText(value));
		}
	};

	const changeSort = (next: ShelfSort) => {
		setSortBy(next);
		try {
			localStorage.setItem(SHELF_SORT_KEY, next);
		} catch {
			// 隐私模式静默忽略。
		}
	};

	const changeViewMode = (next: ShelfViewMode) => {
		setViewMode(next);
		try {
			localStorage.setItem(SHELF_VIEW_KEY, next);
		} catch {
			// 隐私模式静默忽略。
		}
	};

	const startBatchImport = async (files: readonly File[]) => {
		if (files.length === 0 || batchImport?.running === true) return;
		const finalState = await runSerialBatchImport(files, (progress) => {
			setBatchImport(progress);
		});
		if (finalState.succeeded > 0) {
			stories.reload();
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
			const kind = detectBatchFileKind(file);
			if (kind === null) {
				toast(
					"暂不支持此文件格式；请拖入角色卡 (.png/.json/.charx)、聊天记录 (.jsonl) 或故事包 (.dramaticer.zip)",
				);
				return;
			}
			setDroppedFile(file);
			setCreateMode(kind);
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
			await Promise.all([stories.reload(), loadArchived()]);
		} catch (value: unknown) {
			toast(errorText(value));
		} finally {
			setRestoringId(null);
		}
	};

	const archiveStory = async (story: StoryView) => {
		setArchivingId(story.id);
		try {
			await api.deleteStory(story.id);
			toast(`已将《${story.title}》移出书架`, {
				label: "撤销",
				onClick: () => {
					void api.restoreStory(story.id).then(() => {
						stories.reload();
						toast(`已将《${story.title}》恢复到书架`);
					});
				},
			});
			if (showArchived) {
				await Promise.all([stories.reload(), loadArchived()]);
			} else {
				await stories.reload();
			}
		} catch (value: unknown) {
			toast(errorText(value));
		} finally {
			setArchivingId(null);
		}
	};

	const exportPack = async (story: StoryView) => {
		setExportingId(story.id);
		try {
			await exportStoryPackFile(story.id, story.title);
			toast(`已导出《${story.title}》故事包`);
		} catch (value: unknown) {
			toast(errorText(value));
		} finally {
			setExportingId(null);
		}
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
		stories.reload();
		if (showArchived) await loadArchived();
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
								stories.reload();
								if (showArchived) void loadArchived();
								toast(`已将 ${restored} 个故事恢复到书架`);
							});
						},
					}
				: undefined,
		);
	};

	if (stories.error !== null) {
		const authLikely = /未登录|登录|401|未授权/.test(stories.error);
		return (
			<section data-view="library">
				<div className="v4err" role="alert">
					{stories.error}
				</div>
				<div className="welcome-actions">
					<button
						type="button"
						className="btn"
						onClick={() => stories.reload()}
					>
						重试
					</button>
					{authLikely ? (
						<Link className="btn gold" to="/login">
							前往登录
						</Link>
					) : (
						<Link className="btn ghost" to="/login">
							登录
						</Link>
					)}
				</div>
			</section>
		);
	}
	if (stories.data === null) {
		return <p className="v4empty">正在读取书架…</p>;
	}

	const sorted = filterAndSortShelfStories(mergedStories, {
		query: searchQuery,
		sourceFilter,
		selectedTag,
		sortBy,
	});
	const showHero = shouldShowHeroBanner({
		query: searchQuery,
		sourceFilter,
		selectedTag,
		sortBy,
		viewMode,
		batchMode,
	});
	const latest = showHero ? sorted[0] : undefined;
	const shelfItems = showHero ? sorted.slice(1) : sorted;
	const link = (story: StoryView) =>
		`/stories/${encodeURIComponent(story.id)}/play`;

	return (
		<section
			data-view="library"
			data-dragging={shelfDragging ? "true" : undefined}
			onDragEnter={onShelfDragEnter}
			onDragOver={onShelfDragOver}
			onDragLeave={onShelfDragLeave}
			onDrop={onShelfDrop}
		>
			{shelfDragging ? (
				<div className="lib-drop-overlay" aria-hidden="true">
					<div className="lib-drop-card">
						<strong>松开导入到书架</strong>
						<span>
							支持单张或批量拖入角色卡 (.png / .json / .charx)、聊天记录
							(.jsonl) 与故事包 (.dramaticer.zip)
						</span>
					</div>
				</div>
			) : null}

			<input
				ref={batchInputRef}
				type="file"
				accept={BATCH_IMPORT_ACCEPT}
				multiple
				hidden
				aria-label="批量导入文件"
				onChange={(event) => {
					const picked = [...(event.target.files ?? [])];
					event.target.value = "";
					if (picked.length > 0) void startBatchImport(picked);
				}}
			/>

			<div className="lib-bar">
				{mergedStories.length > 0 ? (
					<div className="lib-search">
						<input
							type="search"
							className="v4in"
							aria-label="搜索故事与跨故事内容"
							placeholder="搜索故事、正文或设定…"
							value={searchQuery}
							onChange={(event) => setSearchQuery(event.target.value)}
							onKeyDown={(event) => {
								if (isImeComposing(event)) return;
								if (event.key === "Escape" && searchQuery !== "") {
									event.preventDefault();
									setSearchQuery("");
									return;
								}
								if (globalSearchFlatHits.length === 0) return;
								if (event.key === "ArrowDown") {
									event.preventDefault();
									setGlobalSearchIdx((prev) =>
										Math.min(prev + 1, globalSearchFlatHits.length - 1),
									);
								} else if (event.key === "ArrowUp") {
									event.preventDefault();
									setGlobalSearchIdx((prev) => Math.max(prev - 1, 0));
								} else if (event.key === "Enter") {
									const hit = globalSearchFlatHits[globalSearchIdx];
									if (hit !== undefined) {
										event.preventDefault();
										navigate(resolveGlobalSearchHitPath(hit));
									}
								}
							}}
						/>
						{searchQuery !== "" ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => setSearchQuery("")}
							>
								清除
							</button>
						) : null}
						{mergedStories.length > 1 ? (
							<select
								className="v4in lib-sort"
								aria-label="书架排序方式"
								value={sortBy}
								onChange={(event) =>
									changeSort(event.target.value as ShelfSort)
								}
							>
								<option value="recent">最近游玩</option>
								<option value="created">创建时间</option>
								<option value="title">按标题</option>
								<option value="floors">楼层最多</option>
							</select>
						) : null}
					</div>
				) : (
					<div className="lib-title">
						<h1>书架</h1>
					</div>
				)}
				<div className="lib-actions">
					{mergedStories.length > 0 ? (
						<fieldset className="lib-view-seg" aria-label="视图切换">
							<button
								type="button"
								className="btn ghost sm"
								aria-pressed={viewMode === "grid"}
								onClick={() => changeViewMode("grid")}
							>
								书脊视图
							</button>
							<button
								type="button"
								className="btn ghost sm"
								aria-pressed={viewMode === "list"}
								onClick={() => changeViewMode("list")}
							>
								紧凑列表
							</button>
						</fieldset>
					) : null}
					{mergedStories.length > 0 ? (
						<button
							type="button"
							className="btn ghost sm"
							aria-pressed={batchMode}
							onClick={() => {
								setBatchMode((prev) => !prev);
								setSelectedIds(new Set());
								setConfirmBatchArchive(false);
							}}
						>
							{batchMode ? "退出管理" : "批量管理"}
						</button>
					) : null}
					{mergedStories.length > 0 ? (
						<button
							type="button"
							className="btn ghost sm"
							data-testid="try-demo-story-action"
							disabled={creatingDemo}
							onClick={() => void startDemoStory()}
						>
							{creatingDemo ? "准备示例中…" : "体验示例故事"}
						</button>
					) : null}
					<button
						type="button"
						className="btn ghost sm"
						disabled={batchImport?.running === true}
						onClick={() => batchInputRef.current?.click()}
					>
						批量导入
					</button>
					<button
						type="button"
						className="btn ghost sm"
						aria-expanded={showArchived}
						onClick={() => void toggleArchived()}
					>
						{showArchived ? "收起已移出书架" : "已移出书架"}
					</button>
					<button
						type="button"
						className="btn gold"
						onClick={() => {
							setDroppedFile(null);
							setCreateMode("card");
						}}
					>
						＋ 新建故事
					</button>
				</div>
			</div>

			{mergedStories.length > 0 ? (
				<div className="lib-filters" aria-label="筛选条">
					<fieldset className="lib-chip-row" aria-label="按来源筛选">
						{SOURCE_OPTIONS.map((opt) => (
							<button
								key={opt.value}
								type="button"
								className="lib-chip"
								aria-pressed={sourceFilter === opt.value}
								onClick={() => setSourceFilter(opt.value)}
							>
								{opt.label}
								<span className="lib-chip-n">{sourceCounts[opt.value]}</span>
							</button>
						))}
					</fieldset>
					{allTags.length > 0 ? (
						<fieldset className="lib-chip-row" aria-label="按标签筛选">
							<button
								type="button"
								className="lib-chip"
								aria-pressed={selectedTag === null}
								onClick={() => setSelectedTag(null)}
							>
								全部标签
							</button>
							{allTags.map((item) => (
								<button
									key={item.tag}
									type="button"
									className="lib-chip"
									aria-pressed={
										selectedTag?.toLowerCase() === item.tag.toLowerCase()
									}
									onClick={() =>
										setSelectedTag((prev) =>
											prev?.toLowerCase() === item.tag.toLowerCase()
												? null
												: item.tag,
										)
									}
								>
									#{item.tag}
									<span className="lib-chip-n">{item.count}</span>
								</button>
							))}
						</fieldset>
					) : null}
				</div>
			) : null}

			{batchMode ? (
				<section className="lib-batch-bar" aria-label="批量管理栏">
					<span>
						已选 <b>{selectedIds.size}</b> / {sorted.length} 项
					</span>
					<div className="lib-batch-ops">
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => {
								setConfirmBatchArchive(false);
								setSelectedIds(new Set(sorted.map((s) => s.id)));
							}}
						>
							全选当前
						</button>
						<button
							type="button"
							className="btn ghost sm"
							disabled={selectedIds.size === 0}
							onClick={() => {
								setConfirmBatchArchive(false);
								setSelectedIds(new Set());
							}}
						>
							取消全选
						</button>
						{confirmBatchArchive && selectedIds.size > 0 ? (
							<>
								<span className="muted">
									确认移出这 {selectedIds.size} 个故事？
								</span>
								<button
									type="button"
									className="btn gold sm"
									disabled={batchArchiving}
									onClick={() => void archiveSelected()}
								>
									{batchArchiving ? "移出中…" : "确认移出"}
								</button>
								<button
									type="button"
									className="btn ghost sm"
									disabled={batchArchiving}
									onClick={() => setConfirmBatchArchive(false)}
								>
									取消
								</button>
							</>
						) : (
							<button
								type="button"
								className="btn sm"
								disabled={selectedIds.size === 0 || batchArchiving}
								onClick={() => setConfirmBatchArchive(true)}
							>
								{batchArchiving ? "移出中…" : "批量移出书架"}
							</button>
						)}
					</div>
				</section>
			) : null}

			{searchQuery.trim().length > 0 &&
			(globalSearchLoading ||
				(globalSearchResult !== null && globalSearchResult.total > 0)) ? (
				<section
					className="archived-shelf"
					aria-label="跨故事全文检索结果"
					aria-live="polite"
				>
					<div className="archived-head">
						<h2>跨故事全文检索</h2>
						<span className="muted">
							{globalSearchLoading
								? "正在检索正文、记忆百科与世界设定…"
								: `共找到 ${globalSearchResult?.total ?? 0} 条命中（方向键选择，回车直跳）`}
						</span>
					</div>
					{globalSearchResult !== null && globalSearchResult.groups.length > 0
						? (() => {
								let flatIdx = 0;
								return globalSearchResult.groups.map((group) => (
									<div key={group.key} style={{ display: "grid", gap: 6 }}>
										<div
											style={{
												display: "flex",
												alignItems: "center",
												justifyContent: "space-between",
												fontSize: "var(--t-xs)",
												color: "var(--muted)",
												fontWeight: 600,
											}}
										>
											<span>{group.label}</span>
											<span>{group.hits.length} 条</span>
										</div>
										<ul className="archived-list">
											{group.hits.map((hit) => {
												const itemIndex = flatIdx;
												flatIdx += 1;
												const active = itemIndex === globalSearchIdx;
												return (
													<li key={hit.id}>
														<TLink
															className="archived-item"
															to={resolveGlobalSearchHitPath(hit)}
															aria-selected={active}
															style={{
																textDecoration: "none",
																color: "inherit",
																...(active
																	? {
																			background: "var(--cinnabar-wash)",
																			borderColor: "var(--cinnabar)",
																		}
																	: {}),
															}}
															onMouseEnter={() => setGlobalSearchIdx(itemIndex)}
														>
															<div
																className="archived-meta"
																style={{
																	flex: 1,
																	minWidth: 0,
																	display: "grid",
																	gap: 4,
																}}
															>
																<div
																	style={{
																		display: "flex",
																		alignItems: "center",
																		gap: 6,
																		flexWrap: "wrap",
																	}}
																>
																	<span className="lib-badge">
																		{hit.storyTitle}
																	</span>
																	{hit.floorNo !== null ? (
																		<span className="pill">
																			第 {hit.floorNo} 楼
																		</span>
																	) : null}
																	<strong>
																		{renderLibraryHighlight(
																			hit.title,
																			globalSearchResult.query,
																		)}
																	</strong>
																</div>
																{hit.snippet.length > 0 ? (
																	<span className="muted">
																		{renderLibraryHighlight(
																			hit.snippet,
																			globalSearchResult.query,
																		)}
																	</span>
																) : null}
															</div>
															<span className="muted">前往 →</span>
														</TLink>
													</li>
												);
											})}
										</ul>
									</div>
								));
							})()
						: null}
				</section>
			) : null}

			{batchImport !== null ? (
				<section
					className="lib-import-queue"
					aria-label="批量导入进度"
					aria-live="polite"
				>
					<div className="lib-import-head">
						<strong>
							{batchImport.running
								? `正在导入 (${batchImport.completed}/${batchImport.total})：${batchImport.currentFileName ?? ""}`
								: `批量导入完成：成功 ${batchImport.succeeded}，失败 ${batchImport.failed}`}
						</strong>
						{!batchImport.running ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => setBatchImport(null)}
							>
								关闭
							</button>
						) : null}
					</div>
					<ul className="lib-import-list">
						{batchImport.items.map((item, idx) => (
							<li key={`${item.fileName}-${idx}`} data-status={item.status}>
								<span className="lib-import-name">{item.fileName}</span>
								<span className="lib-import-state">
									{item.status === "pending" ? (
										"排队中"
									) : item.status === "importing" ? (
										"导入中…"
									) : item.status === "done" && item.storyId !== undefined ? (
										<TLink
											to={`/stories/${encodeURIComponent(item.storyId)}/play`}
										>
											✓ {item.storyTitle ?? "已入库"}
										</TLink>
									) : (
										`✕ ${item.error ?? "导入失败"}`
									)}
								</span>
							</li>
						))}
					</ul>
				</section>
			) : null}

			{createMode !== null ? (
				<Suspense fallback={null}>
					<NewStoryDialog
						initialMode={createMode}
						initialFile={droppedFile}
						initialCanonBookId={initialCanonBookId}
						initialWorldStoryId={initialWorldStoryId}
						onClose={() => {
							setCreateMode(null);
							setDroppedFile(null);
							setInitialCanonBookId(null);
							setInitialWorldStoryId(null);
						}}
					/>
				</Suspense>
			) : null}

			{manageTarget !== null ? (
				<LibraryManageDialog
					story={manageTarget.story}
					initialFocus={manageTarget.focus}
					onClose={() => setManageTarget(null)}
					onSaved={(patch) => {
						const id = manageTarget.story.id;
						setOverrides((prev) => ({
							...prev,
							[id]: { ...prev[id], title: patch.title, tags: patch.tags },
						}));
						toast("已保存故事信息");
					}}
				/>
			) : null}

			{showArchived ? (
				<section className="archived-shelf" aria-label="已移出书架">
					<div className="archived-head">
						<h2>已移出书架</h2>
						<span className="muted">
							移出的故事保留全部楼层与状态，随时可恢复。
						</span>
					</div>
					{archivedError !== null ? (
						<div className="v4err" role="alert">
							<span>{archivedError}</span>
							<button
								type="button"
								className="btn ghost sm"
								style={{ marginInlineStart: 8 }}
								onClick={() => void loadArchived()}
							>
								重试
							</button>
						</div>
					) : archivedLoading && archivedStories === null ? (
						<p className="muted">正在读取…</p>
					) : archivedStories === null || archivedStories.length === 0 ? (
						<p className="muted">没有移出书架的故事。</p>
					) : (
						<ul className="archived-list">
							{archivedStories.map((story) => (
								<li className="archived-item" key={story.id}>
									<div className="archived-meta">
										<strong>{story.title}</strong>
										<span className="muted">
											移出于{" "}
											{story.archivedAt
												? story.archivedAt.slice(0, 10)
												: ago(story.createdAt)}
										</span>
									</div>
									<button
										type="button"
										className="btn sm gold"
										disabled={restoringId === story.id}
										onClick={() => void restoreStory(story)}
									>
										{restoringId === story.id ? "恢复中…" : "恢复到书架"}
									</button>
								</li>
							))}
						</ul>
					)}
				</section>
			) : null}

			{needsModel ? (
				<output className="setup-banner">
					<span>还没有连接模型，连接后才能开始写。</span>
					<TLink className="btn gold sm" to="/settings">
						连接模型
					</TLink>
				</output>
			) : null}

			{mergedStories.length === 0 ? (
				<section className="welcome-card" aria-label="快速开始">
					<span className="label">欢迎来到 DRAMATICER</span>
					<h1>把故事当作有结构的世界来运行</h1>
					<p className="muted">
						不想先配置模型或找角色卡？点下方按钮可即刻试玩内置 6
						楼舞台短剧，也可连接 AI 模型导入角色卡开启新故事。
					</p>
					<div
						className="welcome-actions"
						style={{ marginBottom: "14px", alignItems: "center" }}
					>
						<button
							type="button"
							className="btn gold"
							data-testid="try-demo-story-primary"
							disabled={creatingDemo}
							onClick={() => void startDemoStory()}
						>
							{creatingDemo ? "正在准备示例故事…" : "体验示例故事"}
						</button>
						<span className="muted" style={{ fontSize: "12px" }}>
							开箱体验记忆图谱、状态锁、版本对比与舞台面板
						</span>
					</div>
					<ol className="welcome-steps">
						<li className={needsModel ? "step-todo" : "step-done"}>
							<div>
								<strong>
									{needsModel ? "① 连接 AI 模型" : "✓ 已连接 AI 模型"}
								</strong>
								<span>
									{needsModel
										? "支持 DeepSeek、OpenRouter、硅基流动、Gemini、Claude 与本地 Ollama"
										: "模型渠道已就绪，随时可以开写"}
								</span>
							</div>
							<TLink
								className={needsModel ? "btn gold sm" : "btn sm"}
								to="/settings"
							>
								{needsModel ? "前往配置" : "管理模型"}
							</TLink>
						</li>
						<li className="step-todo">
							<div>
								<strong>② 开启你的第一个故事</strong>
								<span>
									可直接导入酒馆 PNG / JSON / .charx
									角色卡与聊天记录，也可空白开局或用创世工坊共创世界
								</span>
							</div>
							<div className="welcome-actions">
								<button
									type="button"
									className="btn gold sm"
									onClick={() => setCreateMode("card")}
								>
									导入角色卡
								</button>
								<button
									type="button"
									className="btn sm"
									onClick={() => setCreateMode("blank")}
								>
									空白开局
								</button>
								<TLink className="btn ghost sm" to="/worldsmith">
									创世工坊
								</TLink>
							</div>
						</li>
					</ol>
				</section>
			) : null}

			{mergedStories.length > 0 &&
			sorted.length === 0 &&
			!globalSearchLoading &&
			(globalSearchResult?.total ?? 0) === 0 ? (
				<p className="v4empty">
					没有找到符合条件的故事。
					{sourceFilter !== "all" ||
					selectedTag !== null ||
					searchQuery !== "" ? (
						<>
							{" "}
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => {
									setSearchQuery("");
									setSourceFilter("all");
									setSelectedTag(null);
								}}
							>
								重置筛选
							</button>
						</>
					) : null}
				</p>
			) : null}

			{latest === undefined ? null : (
				<div className="hero">
					<TLink
						className="hero-cover"
						to={link(latest)}
						aria-label={`打开${latest.title}`}
						tabIndex={-1}
					>
						<Cover storyId={latest.id} title={latest.title} />
					</TLink>
					<div className="hero-body">
						<div className="hero-meta-row">
							<span className="label">
								继续上次 · 第 {latest.chapter ?? 1} 章
							</span>
							<div className="stats">
								<span>
									<b>
										<Num value={latest.floors ?? 0} />
									</b>
									楼
								</span>
								<span>
									<b>
										<Num value={latest.lines ?? 0} />
									</b>
									剧情线
								</span>
								{(latest.openPromises ?? 0) > 0 ? (
									<span>
										<b>
											<Num value={latest.openPromises ?? 0} />
										</b>
										未收的线
									</span>
								) : null}
								<span>
									<b className="stat-text">
										{ago(latest.updatedAt ?? latest.createdAt)}
									</b>
								</span>
							</div>
						</div>
						<h1 title={latest.title}>{latest.title}</h1>
						<p className="recap">
							{(latest.recap ?? "") === "" ? "暂无内容" : latest.recap}
						</p>
					</div>
					<div className="hero-cta">
						<TLink className="btn gold" to={link(latest)}>
							继续 ▸
						</TLink>
						<button
							type="button"
							className="btn ghost sm"
							aria-pressed={latest.pinned === true}
							aria-label={
								latest.pinned === true
									? `取消置顶：${latest.title}`
									: `置顶故事：${latest.title}`
							}
							onClick={() => void togglePin(latest)}
						>
							{latest.pinned === true ? "★ 已置顶" : "☆ 置顶"}
						</button>
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => openCloneWorldDialog(latest)}
						>
							同世界开新局
						</button>
						<button
							type="button"
							className="btn ghost sm"
							onClick={() =>
								setManageTarget({ story: latest, focus: "rename" })
							}
						>
							重命名
						</button>
						<button
							type="button"
							className="btn ghost sm"
							disabled={exportingId === latest.id}
							onClick={() => void exportPack(latest)}
						>
							{exportingId === latest.id ? "导出中…" : "导出故事包"}
						</button>
						<button
							type="button"
							className="btn ghost sm"
							aria-label={`移出书架：${latest.title}`}
							title="移出书架（保留全部楼层，可随时恢复）"
							disabled={archivingId === latest.id}
							onClick={() => void archiveStory(latest)}
						>
							移出
						</button>
					</div>
				</div>
			)}

			{viewMode === "list" ? (
				<ul className="shelf-list" aria-label="故事列表">
					{shelfItems.map((story) => {
						const isPinned = story.pinned === true;
						const isSelected = selectedIds.has(story.id);
						const sourceKind = story.sourceKind ?? "blank";
						return (
							<li
								key={story.id}
								className={`shelf-row${isPinned ? " is-pinned" : ""}${isSelected ? " is-selected" : ""}`}
								style={
									openCardMenuId === story.id
										? { position: "relative", zIndex: 25 }
										: undefined
								}
							>
								{batchMode ? (
									<input
										type="checkbox"
										aria-label={`选择故事：${story.title}`}
										checked={isSelected}
										onChange={() => toggleSelect(story.id)}
									/>
								) : null}
								<TLink
									className="shelf-row-cover"
									to={link(story)}
									tabIndex={-1}
								>
									<Cover storyId={story.id} title={story.title} />
								</TLink>
								<div className="shelf-row-main">
									<TLink className="shelf-row-title" to={link(story)}>
										{isPinned ? (
											<span className="book-pin-mark" aria-hidden="true">
												★{" "}
											</span>
										) : null}
										{story.title}
									</TLink>
									<div className="shelf-row-sub">
										<span className="label">
											第 {story.chapter ?? 1} 章 · {story.floors ?? 0} 楼 ·{" "}
											{ago(story.updatedAt ?? story.createdAt)}
										</span>
										<span className="lib-badge">
											{SOURCE_LABELS[sourceKind]}
										</span>
										{story.hasCardFrontend ? (
											<span className="lib-badge">含前端</span>
										) : null}
										{story.forkedFromTitle ? (
											<span className="lib-badge">
												分支自 {story.forkedFromTitle}
											</span>
										) : null}
										{(story.tags ?? []).slice(0, 4).map((tag) => (
											<button
												key={tag}
												type="button"
												className="lib-tag-pill"
												onClick={() => setSelectedTag(tag)}
											>
												#{tag}
											</button>
										))}
									</div>
								</div>
								{!batchMode ? (
									<div className="shelf-row-ops">
										<TLink className="btn gold sm" to={link(story)}>
											继续
										</TLink>
										<button
											type="button"
											className="btn ghost sm"
											aria-pressed={isPinned}
											aria-label={
												isPinned
													? `取消置顶：${story.title}`
													: `置顶故事：${story.title}`
											}
											onClick={() => void togglePin(story)}
										>
											{isPinned ? "★" : "☆"}
										</button>
										<span className="flr-more-wrap">
											<button
												type="button"
												className="btn ghost sm"
												aria-label={`更多操作：${story.title}`}
												aria-haspopup="menu"
												aria-expanded={openCardMenuId === story.id}
												onClick={(event) => {
													event.stopPropagation();
													setOpenCardMenuId((prev) =>
														prev === story.id ? null : story.id,
													);
												}}
											>
												⋯
											</button>
											{openCardMenuId === story.id ? (
												<div
													className="flr-more-menu"
													role="menu"
													aria-label={`更多操作：${story.title}`}
												>
													<button
														type="button"
														role="menuitem"
														onClick={() => {
															setOpenCardMenuId(null);
															setManageTarget({ story, focus: "rename" });
														}}
													>
														重命名
													</button>
													<button
														type="button"
														role="menuitem"
														onClick={() => {
															setOpenCardMenuId(null);
															setManageTarget({ story, focus: "tags" });
														}}
													>
														管理标签
													</button>
													<button
														type="button"
														role="menuitem"
														onClick={() => openCloneWorldDialog(story)}
													>
														同世界开新局
													</button>
													<button
														type="button"
														role="menuitem"
														disabled={exportingId === story.id}
														onClick={() => {
															setOpenCardMenuId(null);
															void exportPack(story);
														}}
													>
														{exportingId === story.id
															? "导出中…"
															: "导出故事包"}
													</button>
													<button
														type="button"
														role="menuitem"
														disabled={archivingId === story.id}
														onClick={() => {
															setOpenCardMenuId(null);
															void archiveStory(story);
														}}
													>
														移出书架
													</button>
												</div>
											) : null}
										</span>
									</div>
								) : null}
							</li>
						);
					})}
				</ul>
			) : (
				<div className="shelf">
					{shelfItems.map((story, index) => {
						const isPinned = story.pinned === true;
						const isSelected = selectedIds.has(story.id);
						const sourceKind = story.sourceKind ?? "blank";
						const menuOpen = openCardMenuId === story.id;
						return (
							<div
								className={`book-wrap${isPinned ? " is-pinned" : ""}${isSelected ? " is-selected" : ""}`}
								key={story.id}
								style={
									{
										"--n": Math.min(index, 10),
										...(menuOpen ? { zIndex: 25 } : {}),
									} as React.CSSProperties
								}
							>
								{batchMode ? (
									<button
										type="button"
										className="book book-select-card"
										aria-pressed={isSelected}
										onClick={() => toggleSelect(story.id)}
									>
										<Cover storyId={story.id} title={story.title} />
										<div className="book-meta">
											<h2>
												<span className="book-select-mark" aria-hidden="true">
													{isSelected ? "☑ " : "☐ "}
												</span>
												{story.title}
											</h2>
											<span className="label">
												第 {story.chapter ?? 1} 章 · {story.floors ?? 0} 楼 ·{" "}
												{ago(story.updatedAt ?? story.createdAt)}
											</span>
										</div>
									</button>
								) : (
									<>
										<TLink className="book" to={link(story)}>
											<Cover storyId={story.id} title={story.title} />
											<div className="book-meta">
												<h2>
													{isPinned ? (
														<span className="book-pin-mark" aria-hidden="true">
															★{" "}
														</span>
													) : null}
													{story.title}
												</h2>
												<span className="label">
													第 {story.chapter ?? 1} 章 · {story.floors ?? 0} 楼 ·{" "}
													{ago(story.updatedAt ?? story.createdAt)}
												</span>
												<div className="book-badges">
													<span className="lib-badge">
														{SOURCE_LABELS[sourceKind]}
													</span>
													{story.hasCardFrontend ? (
														<span className="lib-badge">含前端</span>
													) : null}
													{story.forkedFromTitle ? (
														<span className="lib-badge">
															分支自 {story.forkedFromTitle}
														</span>
													) : null}
												</div>
												{(story.tags ?? []).length > 0 ? (
													<div className="book-tags">
														{(story.tags ?? []).slice(0, 3).map((tag) => (
															<span key={tag} className="lib-tag-pill">
																#{tag}
															</span>
														))}
													</div>
												) : null}
												{story.recap ? <p>{story.recap}</p> : null}
											</div>
										</TLink>
										<div
											className="book-hover-ops"
											style={menuOpen ? { opacity: 1, zIndex: 25 } : undefined}
										>
											<button
												type="button"
												className="btn ghost sm book-pin-btn"
												aria-pressed={isPinned}
												aria-label={
													isPinned
														? `取消置顶：${story.title}`
														: `置顶故事：${story.title}`
												}
												title={isPinned ? "取消置顶" : "置顶到书架前排"}
												onClick={() => void togglePin(story)}
											>
												{isPinned ? "★" : "☆"}
											</button>
											<span className="flr-more-wrap">
												<button
													type="button"
													className="btn ghost sm book-archive-btn"
													aria-label={`更多操作：${story.title}`}
													title="更多操作"
													aria-haspopup="menu"
													aria-expanded={menuOpen}
													onClick={(event) => {
														event.stopPropagation();
														setOpenCardMenuId((prev) =>
															prev === story.id ? null : story.id,
														);
													}}
												>
													⋯
												</button>
												{menuOpen ? (
													<div
														className="flr-more-menu"
														role="menu"
														aria-label={`更多操作：${story.title}`}
													>
														<button
															type="button"
															role="menuitem"
															onClick={() => {
																setOpenCardMenuId(null);
																setManageTarget({ story, focus: "rename" });
															}}
														>
															重命名
														</button>
														<button
															type="button"
															role="menuitem"
															onClick={() => {
																setOpenCardMenuId(null);
																setManageTarget({ story, focus: "tags" });
															}}
														>
															管理标签
														</button>
														<button
															type="button"
															role="menuitem"
															onClick={() => openCloneWorldDialog(story)}
														>
															同世界开新局
														</button>
														<button
															type="button"
															role="menuitem"
															disabled={exportingId === story.id}
															onClick={() => {
																setOpenCardMenuId(null);
																void exportPack(story);
															}}
														>
															{exportingId === story.id
																? "导出中…"
																: "导出故事包"}
														</button>
														<button
															type="button"
															role="menuitem"
															disabled={archivingId === story.id}
															onClick={() => {
																setOpenCardMenuId(null);
																void archiveStory(story);
															}}
														>
															移出书架
														</button>
													</div>
												) : null}
											</span>
										</div>
									</>
								)}
							</div>
						);
					})}
					{!batchMode ? (
						<NewStoryCard onOpen={() => setCreateMode("card")} />
					) : null}
				</div>
			)}
		</section>
	);
}

function NewStoryCard({ onOpen }: { readonly onOpen: () => void }) {
	return (
		<button type="button" className="book add" onClick={onOpen}>
			<span className="plus" aria-hidden="true">
				＋
			</span>
			<h2>新建故事</h2>
			<p>
				导入角色卡
				<br />
				或空白开局
			</p>
		</button>
	);
}
