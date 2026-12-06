import type { StoryOverviewView, StoryView } from "@dramaticer/protocol";
import {
	type DragEvent,
	Suspense,
	lazy,
	useEffect,
	useRef,
	useState,
} from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api";
import type { NewStoryMode } from "./NewStoryDialog";
import { Cover, Num, TLink, errorText, sp, useLoad, useToast } from "./ui";

const NewStoryDialog = lazy(() =>
	import("./NewStoryDialog").then((m) => ({ default: m.NewStoryDialog })),
);

type ShelfSort = "recent" | "floors" | "title";

const PINNED_STORIES_KEY = "dramaticer.pinnedStories";
const SHELF_SORT_KEY = "dramaticer.shelfSort";

function loadPinnedStories(): string[] {
	try {
		const raw = localStorage.getItem(PINNED_STORIES_KEY);
		if (!raw) return [];
		const list = JSON.parse(raw);
		return Array.isArray(list)
			? list.filter((item): item is string => typeof item === "string")
			: [];
	} catch {
		return [];
	}
}

function savePinnedStories(ids: readonly string[]): void {
	try {
		if (ids.length === 0) localStorage.removeItem(PINNED_STORIES_KEY);
		else localStorage.setItem(PINNED_STORIES_KEY, JSON.stringify(ids));
	} catch {
		// 隐私模式静默忽略。
	}
}

function loadShelfSort(): ShelfSort {
	try {
		const raw = localStorage.getItem(SHELF_SORT_KEY);
		return raw === "floors" || raw === "title" ? raw : "recent";
	} catch {
		return "recent";
	}
}

function detectDroppedMode(file: File): NewStoryMode | null {
	const low = file.name.toLowerCase();
	if (low.endsWith(".zip")) return "pack";
	if (low.endsWith(".jsonl")) return "chat";
	if (low.endsWith(".png") || low.endsWith(".json") || low.endsWith(".charx")) {
		return "card";
	}
	return null;
}

function ago(iso: string | null): string {
	if (iso === null) return "还没开始";
	const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
	if (days <= 0) return "今天";
	return `${days} 天前`;
}

/** 书架：最近写过的故事放在最上面，其余排成书脊；卡面图来自卡片本身。 */
export function Library() {
	const stories = useLoad(() => api.listStories(), []);
	const channels = useLoad(() => api.getChannels(), []);
	const toast = useToast();
	const needsModel =
		channels.data !== null && channels.data.roles.writer === null;
	const [searchParams, setSearchParams] = useSearchParams();
	const [createMode, setCreateMode] = useState<NewStoryMode | null>(null);
	const [initialCanonBookId, setInitialCanonBookId] = useState<string | null>(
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
	const [pinnedIds, setPinnedIds] = useState<readonly string[]>(() =>
		loadPinnedStories(),
	);
	const [sortBy, setSortBy] = useState<ShelfSort>(() => loadShelfSort());
	const [showArchived, setShowArchived] = useState(false);
	const [archivedStories, setArchivedStories] = useState<
		readonly StoryView[] | null
	>(null);
	const [archivedLoading, setArchivedLoading] = useState(false);
	const [archivedError, setArchivedError] = useState<string | null>(null);
	const [restoringId, setRestoringId] = useState<string | null>(null);
	const [overviews, setOverviews] = useState<
		ReadonlyMap<string, StoryOverviewView>
	>(new Map());
	const [searchQuery, setSearchQuery] = useState("");
	const [archivingId, setArchivingId] = useState<string | null>(null);

	const togglePin = (story: StoryView) => {
		const wasPinned = pinnedIds.includes(story.id);
		const next = wasPinned
			? pinnedIds.filter((id) => id !== story.id)
			: [story.id, ...pinnedIds];
		setPinnedIds(next);
		savePinnedStories(next);
		toast(
			wasPinned ? `已取消置顶《${story.title}》` : `已置顶《${story.title}》`,
		);
	};

	const changeSort = (next: ShelfSort) => {
		setSortBy(next);
		try {
			localStorage.setItem(SHELF_SORT_KEY, next);
		} catch {
			// 隐私模式静默忽略。
		}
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
		const file = event.dataTransfer.files[0];
		if (file === undefined) return;
		const mode = detectDroppedMode(file);
		if (mode === null) {
			toast(
				"暂不支持此文件格式；请拖入角色卡 (.png/.json/.charx)、聊天记录 (.jsonl) 或故事包 (.dramaticer.zip)",
			);
			return;
		}
		setDroppedFile(file);
		setCreateMode(mode);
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
			stories.reload();
			await loadArchived();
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
			stories.reload();
			if (showArchived) await loadArchived();
		} catch (value: unknown) {
			toast(errorText(value));
		} finally {
			setArchivingId(null);
		}
	};

	useEffect(() => {
		if (stories.data === null) return;
		if (stories.data.length === 0) {
			setOverviews(new Map());
			return;
		}
		let active = true;
		Promise.all(
			stories.data.map((story) =>
				api.get<StoryOverviewView>(sp(story.id, "/overview")).catch(() => null),
			),
		).then((list) => {
			if (!active) return;
			const map = new Map<string, StoryOverviewView>();
			for (const item of list) if (item !== null) map.set(item.storyId, item);
			setOverviews(map);
		});
		return () => {
			active = false;
		};
	}, [stories.data]);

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

	const trimmedQuery = searchQuery.trim().toLowerCase();
	const filteredStories =
		trimmedQuery === ""
			? stories.data
			: stories.data.filter((story) =>
					story.title.toLowerCase().includes(trimmedQuery),
				);
	const pinnedSet = new Set(pinnedIds);
	const sorted = [...filteredStories].sort((left, right) => {
		const leftPinned = pinnedSet.has(left.id) ? 1 : 0;
		const rightPinned = pinnedSet.has(right.id) ? 1 : 0;
		if (leftPinned !== rightPinned) return rightPinned - leftPinned;
		if (sortBy === "floors") {
			const fa = overviews.get(left.id)?.floors ?? 0;
			const fb = overviews.get(right.id)?.floors ?? 0;
			if (fa !== fb) return fb - fa;
		}
		if (sortBy === "title") {
			return left.title.localeCompare(right.title, "zh-CN");
		}
		const a = overviews.get(left.id)?.updatedAt ?? left.createdAt;
		const b = overviews.get(right.id)?.updatedAt ?? right.createdAt;
		return a < b ? 1 : a > b ? -1 : 0;
	});
	const [latest, ...rest] = sorted;
	const link = (story: StoryView) =>
		`/stories/${encodeURIComponent(story.id)}/play`;
	const latestOverview =
		latest === undefined ? undefined : overviews.get(latest.id);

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
							自动识别角色卡 (.png / .json / .charx)、聊天记录 (.jsonl) 与故事包
							(.dramaticer.zip)
						</span>
					</div>
				</div>
			) : null}
			<div className="lib-bar">
				{stories.data.length > 0 ? (
					<div className="lib-search">
						<input
							type="search"
							className="v4in"
							aria-label="搜索故事"
							placeholder={`搜索 ${stories.data.length} 个故事…`}
							value={searchQuery}
							onChange={(event) => setSearchQuery(event.target.value)}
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
						{stories.data.length > 1 ? (
							<select
								className="v4in lib-sort"
								aria-label="书架排序方式"
								value={sortBy}
								onChange={(event) =>
									changeSort(event.target.value as ShelfSort)
								}
							>
								<option value="recent">最近更新</option>
								<option value="floors">楼层最多</option>
								<option value="title">按标题</option>
							</select>
						) : null}
					</div>
				) : (
					<div className="lib-title">
						<h1>书架</h1>
					</div>
				)}
				<div className="lib-actions">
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
			{createMode !== null ? (
				<Suspense fallback={null}>
					<NewStoryDialog
						initialMode={createMode}
						initialFile={droppedFile}
						initialCanonBookId={initialCanonBookId}
						onClose={() => {
							setCreateMode(null);
							setDroppedFile(null);
							setInitialCanonBookId(null);
						}}
					/>
				</Suspense>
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
			{stories.data.length === 0 ? (
				<section className="welcome-card" aria-label="快速开始">
					<span className="label">欢迎来到 DRAMATICER</span>
					<h1>把故事当作有结构的世界来运行</h1>
					<p className="muted">
						两步即可开演：先连接你的 AI
						模型，再导入熟悉的角色卡或从零开启一部新故事。
					</p>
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
			{stories.data.length > 0 && latest === undefined ? (
				<p className="v4empty">没有找到匹配「{searchQuery}」的故事。</p>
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
								继续上次 · 第 {latestOverview?.chapter ?? 1} 章
							</span>
							<div className="stats">
								<span>
									<b>
										<Num value={latestOverview?.floors ?? 0} />
									</b>
									楼
								</span>
								<span>
									<b>
										<Num value={latestOverview?.lines ?? 0} />
									</b>
									剧情线
								</span>
								{(latestOverview?.openPromises ?? 0) > 0 ? (
									<span>
										<b>
											<Num value={latestOverview?.openPromises ?? 0} />
										</b>
										未收的线
									</span>
								) : null}
								<span>
									<b className="stat-text">
										{latestOverview === undefined
											? "…"
											: ago(latestOverview.updatedAt)}
									</b>
								</span>
							</div>
						</div>
						<h1 title={latest.title}>{latest.title}</h1>
						<p className="recap">
							{latestOverview === undefined
								? "正在读取概要…"
								: latestOverview.recap === ""
									? "暂无内容"
									: latestOverview.recap}
						</p>
					</div>
					<div className="hero-cta">
						<TLink className="btn gold" to={link(latest)}>
							继续 ▸
						</TLink>
						<button
							type="button"
							className="btn ghost sm"
							aria-pressed={pinnedSet.has(latest.id)}
							aria-label={
								pinnedSet.has(latest.id)
									? `取消置顶：${latest.title}`
									: `置顶故事：${latest.title}`
							}
							onClick={() => togglePin(latest)}
						>
							{pinnedSet.has(latest.id) ? "★ 已置顶" : "☆ 置顶"}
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
			<div className="shelf">
				{rest.map((story, index) => {
					const overview = overviews.get(story.id);
					const isPinned = pinnedSet.has(story.id);
					return (
						<div
							className={isPinned ? "book-wrap is-pinned" : "book-wrap"}
							key={story.id}
							style={{ "--n": Math.min(index, 10) } as React.CSSProperties}
						>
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
										第 {overview?.chapter ?? 1} 章 · {overview?.floors ?? 0} 楼
										· {ago(overview?.updatedAt ?? story.createdAt)}
									</span>
									{overview?.recap ? <p>{overview.recap}</p> : null}
								</div>
							</TLink>
							<div className="book-hover-ops">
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
									onClick={() => togglePin(story)}
								>
									{isPinned ? "★" : "☆"}
								</button>
								<button
									type="button"
									className="btn ghost sm book-archive-btn"
									aria-label={`移出书架：${story.title}`}
									title="移出书架（保留全部楼层，可随时恢复）"
									disabled={archivingId === story.id}
									onClick={() => void archiveStory(story)}
								>
									移出
								</button>
							</div>
						</div>
					);
				})}
				<NewStoryCard onOpen={() => setCreateMode("card")} />
			</div>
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
