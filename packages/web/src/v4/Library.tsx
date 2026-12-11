import type { StoryView } from "@dramaticer/protocol";
import {
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { LibraryManageDialog } from "./LibraryManageDialog";
import {
	LibraryArchivedShelf,
	LibraryBatchImportQueue,
	LibraryEmptyFilterNotice,
	LibraryFilterBar,
	LibraryGlobalSearchGroups,
	handleLibrarySearchKeyDown,
} from "./LibraryShelfPanels";
import {
	LibraryBookCardBody,
	LibraryCompactList,
	LibraryHeroBanner,
	NewStoryCard,
} from "./LibraryStoryViews";
import type { NewStoryMode } from "./NewStoryDialog";
import {
	BATCH_IMPORT_ACCEPT,
	type ShelfSort,
	type ShelfSourceFilter,
	type ShelfViewMode,
	filterAndSortShelfStories,
	shouldShowHeroBanner,
} from "./library-batch-import";
import { exportStoryPackFile } from "./story-export";
import { TLink, errorText, useLoad, useToast } from "./ui";
import {
	type StoryMetaOverride,
	deriveShelfStories,
	loadShelfSort,
	loadShelfView,
	saveShelfSort,
	saveShelfView,
	useArchivedStoriesState,
	useCanonNewSearchParam,
	useCardMenuDismiss,
	useLegacyPinMigration,
	useLibraryBatchAndDrop,
	useLibraryGlobalSearch,
} from "./useLibraryShelfActions";

const NewStoryDialog = lazy(() =>
	import("./NewStoryDialog").then((m) => ({ default: m.NewStoryDialog })),
);
const CardLibraryModal = lazy(() =>
	import("./CardLibraryModal").then((m) => ({ default: m.CardLibraryModal })),
);

const LEGACY_PINNED_STORIES_KEY = "dramaticer.pinnedStories";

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
	const [manageMenuOpen, setManageMenuOpen] = useState(false);
	const [cardLibOpen, setCardLibOpen] = useState(false);

	useEffect(() => {
		if (!manageMenuOpen) return;
		const onDown = (event: PointerEvent) => {
			if (
				event.target instanceof Element &&
				event.target.closest(".lib-manage-wrap") !== null
			) {
				return;
			}
			setManageMenuOpen(false);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setManageMenuOpen(false);
		};
		window.addEventListener("pointerdown", onDown);
		window.addEventListener("keydown", onKey);
		return () => {
			window.removeEventListener("pointerdown", onDown);
			window.removeEventListener("keydown", onKey);
		};
	}, [manageMenuOpen]);

	const handleOpenCanonFromParam = useCallback((bookId: string | null) => {
		setInitialCanonBookId(bookId);
		setDroppedFile(null);
		setCreateMode("canon");
	}, []);
	useCanonNewSearchParam(
		searchParams,
		setSearchParams,
		handleOpenCanonFromParam,
	);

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
	const [manageTarget, setManageTarget] = useState<{
		readonly story: StoryView;
		readonly focus: "rename" | "tags";
	} | null>(null);
	const [openCardMenuId, setOpenCardMenuId] = useState<string | null>(null);
	const [exportingId, setExportingId] = useState<string | null>(null);
	const [archivingId, setArchivingId] = useState<string | null>(null);
	const [creatingDemo, setCreatingDemo] = useState(false);

	const runGlobalSearch = useCallback(
		(
			query: string,
			options: { readonly limit: number; readonly signal: AbortSignal },
		) => api.globalSearch(query, options),
		[],
	);
	const {
		result: globalSearchResult,
		loading: globalSearchLoading,
		activeIdx: globalSearchIdx,
		setActiveIdx: setGlobalSearchIdx,
		flatHits: globalSearchFlatHits,
	} = useLibraryGlobalSearch(searchQuery, runGlobalSearch);

	const archived = useArchivedStoriesState({
		reloadStories: stories.reload,
		toast,
	});

	const batch = useLibraryBatchAndDrop({
		reloadStories: stories.reload,
		onOpenSingleDrop: (file, mode) => {
			setDroppedFile(file);
			setCreateMode(mode);
		},
		onNavigate: navigate,
		onAfterBatchArchive: async () => {
			if (archived.showArchived) await archived.loadArchived();
		},
		toast,
	});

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

	const migratePin = useCallback(
		(id: string) => api.updateStoryMeta(id, { pinned: true }),
		[],
	);
	useLegacyPinMigration({
		stories: stories.data,
		storageKey: LEGACY_PINNED_STORIES_KEY,
		updatePin: migratePin,
		setOverrides,
	});

	// 刷新列表后清除已同步的乐观覆盖。
	useEffect(() => {
		if (stories.data !== null) setOverrides({});
	}, [stories.data]);

	const closeCardMenu = useCallback(() => setOpenCardMenuId(null), []);
	useCardMenuDismiss(openCardMenuId, closeCardMenu);

	const openCloneWorldDialog = (story: StoryView) => {
		setOpenCardMenuId(null);
		setDroppedFile(null);
		setInitialCanonBookId(null);
		setInitialWorldStoryId(story.id);
		setCreateMode("world");
	};

	const { mergedStories, allTags, sourceCounts } = useMemo(
		() => deriveShelfStories(stories.data, overrides),
		[stories.data, overrides],
	);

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
		saveShelfSort(next);
	};

	const changeViewMode = (next: ShelfViewMode) => {
		setViewMode(next);
		saveShelfView(next);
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
			if (archived.showArchived) {
				await Promise.all([stories.reload(), archived.loadArchived()]);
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
		batchMode: batch.batchMode,
	});
	const latest = showHero ? sorted[0] : undefined;
	const shelfItems = showHero ? sorted.slice(1) : sorted;

	return (
		<section
			data-view="library"
			data-dragging={batch.shelfDragging ? "true" : undefined}
			onDragEnter={batch.onShelfDragEnter}
			onDragOver={batch.onShelfDragOver}
			onDragLeave={batch.onShelfDragLeave}
			onDrop={batch.onShelfDrop}
		>
			{batch.shelfDragging ? (
				<div className="lib-drop-overlay" aria-hidden="true">
					<div className="lib-drop-card">
						<strong>松开自动识别导入</strong>
						<span>
							支持单张或批量拖入角色卡 (.png / .json / .charx)、聊天记录
							(.jsonl)、故事包 (.dramaticer.zip) 与原著文本 (.txt / .md)
						</span>
					</div>
				</div>
			) : null}

			<input
				ref={batch.batchInputRef}
				type="file"
				accept={BATCH_IMPORT_ACCEPT}
				multiple
				hidden
				aria-label="批量导入文件"
				onChange={(event) => {
					const picked = [...(event.target.files ?? [])];
					event.target.value = "";
					if (picked.length > 0) void batch.startBatchImport(picked);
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
							onKeyDown={(event) =>
								handleLibrarySearchKeyDown(event, {
									searchQuery,
									flatHits: globalSearchFlatHits,
									activeIndex: globalSearchIdx,
									onClear: () => setSearchQuery(""),
									onChangeIndex: setGlobalSearchIdx,
									onNavigate: navigate,
								})
							}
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
					{batch.batchMode ? (
						<button
							type="button"
							className="btn ghost sm"
							aria-pressed={true}
							onClick={batch.toggleBatchMode}
						>
							退出管理
						</button>
					) : null}
					<div className="lib-manage-wrap">
						<button
							type="button"
							className="btn ghost sm"
							data-testid="lib-manage-btn"
							aria-expanded={manageMenuOpen}
							onClick={() => setManageMenuOpen((v) => !v)}
						>
							管理 ▾
						</button>
						{manageMenuOpen ? (
							<div
								className="lib-manage-menu"
								data-testid="library-manage-menu"
								aria-label="书架管理菜单"
							>
								{mergedStories.length > 0 ? (
									<fieldset className="lib-view-seg" aria-label="视图切换">
										<button
											type="button"
											className="btn ghost sm"
											aria-pressed={viewMode === "grid"}
											onClick={() => {
												changeViewMode("grid");
												setManageMenuOpen(false);
											}}
										>
											书脊视图
										</button>
										<button
											type="button"
											className="btn ghost sm"
											aria-pressed={viewMode === "list"}
											onClick={() => {
												changeViewMode("list");
												setManageMenuOpen(false);
											}}
										>
											紧凑列表
										</button>
									</fieldset>
								) : null}
								<button
									type="button"
									className="btn ghost sm"
									data-testid="open-card-library-btn"
									onClick={() => {
										setManageMenuOpen(false);
										setCardLibOpen(true);
									}}
								>
									角色卡库
									{sourceCounts.card > 0 ? `（${sourceCounts.card}）` : ""}
								</button>
								{mergedStories.length > 0 ? (
									<button
										type="button"
										className="btn ghost sm"
										aria-pressed={batch.batchMode}
										onClick={() => {
											setManageMenuOpen(false);
											batch.toggleBatchMode();
										}}
									>
										{batch.batchMode ? "退出管理" : "批量管理"}
									</button>
								) : null}
								<button
									type="button"
									className="btn ghost sm"
									disabled={batch.batchImport?.running === true}
									onClick={() => {
										setManageMenuOpen(false);
										batch.batchInputRef.current?.click();
									}}
								>
									批量导入
								</button>
								{mergedStories.length > 0 ? (
									<button
										type="button"
										className="btn ghost sm"
										data-testid="try-demo-story-action"
										disabled={creatingDemo}
										onClick={() => {
											setManageMenuOpen(false);
											void startDemoStory();
										}}
									>
										{creatingDemo ? "准备示例中…" : "体验示例故事"}
									</button>
								) : null}
								<button
									type="button"
									className="btn ghost sm"
									aria-expanded={archived.showArchived}
									onClick={() => {
										setManageMenuOpen(false);
										void archived.toggleArchived();
									}}
								>
									{archived.showArchived ? "收起已移出书架" : "已移出书架"}
								</button>
							</div>
						) : null}
					</div>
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
				<LibraryFilterBar
					sourceFilter={sourceFilter}
					sourceCounts={sourceCounts}
					allTags={allTags}
					selectedTag={selectedTag}
					onSourceFilterChange={setSourceFilter}
					onSelectedTagChange={setSelectedTag}
				/>
			) : null}

			{batch.batchMode ? (
				<section className="lib-batch-bar" aria-label="批量管理栏">
					<span>
						已选 <b>{batch.selectedIds.size}</b> / {sorted.length} 项
					</span>
					<div className="lib-batch-ops">
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => batch.selectAll(sorted)}
						>
							全选当前
						</button>
						<button
							type="button"
							className="btn ghost sm"
							disabled={batch.selectedIds.size === 0}
							onClick={batch.clearSelection}
						>
							取消全选
						</button>
						{batch.confirmBatchArchive && batch.selectedIds.size > 0 ? (
							<>
								<span className="muted">
									确认移出这 {batch.selectedIds.size} 个故事？
								</span>
								<button
									type="button"
									className="btn gold sm"
									disabled={batch.batchArchiving}
									onClick={() => void batch.archiveSelected()}
								>
									{batch.batchArchiving ? "移出中…" : "确认移出"}
								</button>
								<button
									type="button"
									className="btn ghost sm"
									disabled={batch.batchArchiving}
									onClick={() => batch.setConfirmBatchArchive(false)}
								>
									取消
								</button>
							</>
						) : (
							<button
								type="button"
								className="btn sm"
								disabled={batch.selectedIds.size === 0 || batch.batchArchiving}
								onClick={() => batch.setConfirmBatchArchive(true)}
							>
								{batch.batchArchiving ? "移出中…" : "批量移出书架"}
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
					{globalSearchResult !== null &&
					globalSearchResult.groups.length > 0 ? (
						<LibraryGlobalSearchGroups
							result={globalSearchResult}
							activeIndex={globalSearchIdx}
							onHoverIndex={setGlobalSearchIdx}
						/>
					) : null}
				</section>
			) : null}

			{batch.batchImport !== null ? (
				<LibraryBatchImportQueue
					batchImport={batch.batchImport}
					onClose={() => batch.setBatchImport(null)}
				/>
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

			{archived.showArchived ? (
				<LibraryArchivedShelf
					archivedStories={archived.archivedStories}
					archivedLoading={archived.archivedLoading}
					archivedError={archived.archivedError}
					restoringId={archived.restoringId}
					onRetry={() => void archived.loadArchived()}
					onRestore={(story) => void archived.restoreStory(story)}
				/>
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
				<LibraryEmptyFilterNotice
					hasActiveFilter={
						sourceFilter !== "all" || selectedTag !== null || searchQuery !== ""
					}
					onReset={() => {
						setSearchQuery("");
						setSourceFilter("all");
						setSelectedTag(null);
					}}
				/>
			) : null}

			{latest === undefined ? null : (
				<LibraryHeroBanner
					story={latest}
					exportingId={exportingId}
					archivingId={archivingId}
					onTogglePin={(story) => void togglePin(story)}
					onCloneWorld={openCloneWorldDialog}
					onRename={(story) => setManageTarget({ story, focus: "rename" })}
					onExportPack={(story) => void exportPack(story)}
					onArchive={(story) => void archiveStory(story)}
				/>
			)}

			{viewMode === "list" ? (
				<LibraryCompactList
					stories={shelfItems}
					batchMode={batch.batchMode}
					selectedIds={batch.selectedIds}
					openCardMenuId={openCardMenuId}
					exportingId={exportingId}
					archivingId={archivingId}
					onToggleSelect={batch.toggleSelect}
					onSelectTag={setSelectedTag}
					onTogglePin={(story) => void togglePin(story)}
					setOpenCardMenuId={setOpenCardMenuId}
					onManage={(story, focus) => setManageTarget({ story, focus })}
					onCloneWorld={openCloneWorldDialog}
					onExportPack={(story) => void exportPack(story)}
					onArchive={(story) => void archiveStory(story)}
				/>
			) : (
				<div className="shelf">
					{shelfItems.map((story, index) => {
						const isPinned = story.pinned === true;
						const isSelected = batch.selectedIds.has(story.id);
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
								<LibraryBookCardBody
									story={story}
									isPinned={isPinned}
									isSelected={isSelected}
									batchMode={batch.batchMode}
									onToggleSelect={batch.toggleSelect}
								/>
								{!batch.batchMode ? (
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
								) : null}
							</div>
						);
					})}
					{!batch.batchMode ? (
						<NewStoryCard onOpen={() => setCreateMode("card")} />
					) : null}
				</div>
			)}
			{cardLibOpen ? (
				<Suspense fallback={null}>
					<CardLibraryModal
						open={cardLibOpen}
						stories={mergedStories}
						onClose={() => setCardLibOpen(false)}
						onImportNewCard={() => {
							setDroppedFile(null);
							setCreateMode("card");
						}}
						onStartFreshRun={(story) => openCloneWorldDialog(story)}
					/>
				</Suspense>
			) : null}
		</section>
	);
}
