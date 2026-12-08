import type { StoryFloorsView, StoryPath } from "@dramaticer/protocol";
import {
	type KeyboardEvent as ReactKeyboardEvent,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { api } from "../api";
import {
	type ChapterTocScene,
	buildChapterToc,
	resolveTocStartNodeId,
} from "./chapter-toc";
import type { MemoryView } from "./memory-types";
import {
	type FloorBookmark,
	extractCleanProse,
	parseFloorJumpQuery,
} from "./play-bookmarks";
import { isImeComposing, sp } from "./ui";
import { useStoryFloorSearch } from "./useStoryFloorSearch";

type StoryNode = StoryPath["nodes"][number];
type StoryFloorMeta = StoryFloorsView["floors"][number];

export type PlaySearchMode = "search" | "bookmarks" | "toc";

const TAB_ORDER: readonly PlaySearchMode[] = ["search", "bookmarks", "toc"];
const SECTION_LABELS: Readonly<Record<PlaySearchMode, string>> = {
	search: "楼层搜索与跳楼",
	bookmarks: "故事书签",
	toc: "章节与场次目录",
};

interface SearchHit {
	readonly nodeId: string;
	readonly floorNo: number | null;
	readonly role: StoryNode["role"];
	readonly snippet: string;
}

interface TocLoadState {
	readonly key: string | null;
	readonly loading: boolean;
	readonly error: string | null;
	readonly items: MemoryView["timeline"];
}

export interface PlaySearchBarProps {
	readonly open: boolean;
	readonly mode: PlaySearchMode;
	readonly onModeChange: (next: PlaySearchMode) => void;
	readonly onClose: () => void;
	readonly storyId?: string;
	readonly timelineTick?: number;
	readonly initialTimeline?: MemoryView["timeline"];
	readonly loadTimeline?: (storyId: string) => Promise<MemoryView["timeline"]>;
	readonly nodes: readonly StoryNode[];
	readonly metaById: ReadonlyMap<string, StoryFloorMeta>;
	readonly hasMore: boolean;
	readonly onLoadOlder: () => void;
	readonly bookmarks: readonly FloorBookmark[];
	readonly onJumpNode: (nodeId: string) => void;
	readonly onJumpFloorNo: (floorNo: number) => boolean;
	readonly onUpdateBookmarkNote: (nodeId: string, note: string) => void;
	readonly onRemoveBookmark: (nodeId: string) => void;
}

/** 检索栏三页签键盘导航目标解析（ArrowLeft/ArrowRight/Home/End）。 */
export function resolveNextSearchTab(
	current: PlaySearchMode,
	key: string,
): PlaySearchMode | null {
	const idx = TAB_ORDER.indexOf(current);
	if (key === "ArrowRight") return TAB_ORDER[(idx + 1) % 3] ?? null;
	if (key === "ArrowLeft") return TAB_ORDER[(idx + 2) % 3] ?? null;
	if (key === "Home") return "search";
	if (key === "End") return "toc";
	return null;
}

/** 执行目录场次快跳：优先按起始楼号直跳 `jumpToNode`，未加载时交由 `jumpToFloorNo` 自动回溯。 */
export function triggerTocSceneJump(
	scene: Pick<ChapterTocScene, "id" | "startFloorNo">,
	ctx: {
		readonly nodes: readonly { readonly id: string }[];
		readonly metaById: ReadonlyMap<string, { readonly no: number }>;
		readonly onJumpNode: (nodeId: string) => void;
		readonly onJumpFloorNo: (floorNo: number) => boolean;
	},
): string | null {
	const loaded = resolveTocStartNodeId(
		ctx.nodes,
		ctx.metaById,
		scene.startFloorNo,
	);
	if (loaded !== null) {
		ctx.onJumpNode(loaded);
		return null;
	}
	if (scene.startFloorNo !== null && ctx.onJumpFloorNo(scene.startFloorNo)) {
		return null;
	}
	if (ctx.nodes.some((n) => n.id === scene.id)) {
		ctx.onJumpNode(scene.id);
		return null;
	}
	return scene.startFloorNo !== null
		? `当前已加载楼层里未找到第 ${scene.startFloorNo} 楼`
		: null;
}

function makeSnippet(text: string, needle: string): string {
	const flat = text.replace(/\s+/g, " ").trim();
	const at = flat.toLowerCase().indexOf(needle.toLowerCase());
	if (at < 0) return flat.slice(0, 68);
	const start = Math.max(0, at - 20);
	const end = Math.min(flat.length, at + needle.length + 38);
	return `${start > 0 ? "…" : ""}${flat.slice(start, end)}${end < flat.length ? "…" : ""}`;
}

async function loadMemoryTimeline(
	storyId: string,
): Promise<MemoryView["timeline"]> {
	const view: MemoryView = await api.get(sp(storyId, "/memory"));
	return Array.isArray(view?.timeline) ? view.timeline : [];
}

/** 故事页内嵌搜索、跳楼、书签与场次目录条（Ctrl+Shift+F 或顶栏唤出）。 */
export function PlaySearchBar(props: PlaySearchBarProps) {
	const { open, mode, storyId, nodes, metaById, bookmarks } = props;
	const { onClose, initialTimeline, loadTimeline, timelineTick = 0 } = props;
	const panelId = useId();
	const [query, setQuery] = useState("");
	const [activeIdx, setActiveIdx] = useState(0);
	const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
	const [noteDraft, setNoteDraft] = useState("");
	const [jumpMiss, setJumpMiss] = useState<string | null>(null);
	const [tocJumpMiss, setTocJumpMiss] = useState<string | null>(null);
	const [tocRetrySeq, setTocRetrySeq] = useState(0);
	const [tocState, setTocState] = useState<TocLoadState>(() => ({
		key: initialTimeline !== undefined ? "__initial__" : null,
		loading: false,
		error: null,
		items: initialTimeline ?? [],
	}));
	const inputRef = useRef<HTMLInputElement | null>(null);
	const tabRefs = useRef<
		Partial<Record<PlaySearchMode, HTMLButtonElement | null>>
	>({});
	const hasJumpedRef = useRef(false);
	const wasOpenRef = useRef(false);

	useEffect(() => {
		const justOpened = open && !wasOpenRef.current;
		wasOpenRef.current = open;
		if (!open) return;
		hasJumpedRef.current = false;
		if (justOpened && mode === "search") {
			requestAnimationFrame(() => inputRef.current?.focus());
		}
		const onKey = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.key !== "Escape") return;
			event.preventDefault();
			onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, mode, onClose]);

	const tocKey = storyId ? `${storyId}:${timelineTick}:${tocRetrySeq}` : null;
	useEffect(() => {
		if (!open || mode !== "toc" || initialTimeline !== undefined) return;
		if (!storyId || tocKey === null || tocState.key === tocKey) return;
		let cancelled = false;
		const keep = (p: TocLoadState) =>
			p.key?.startsWith(`${storyId}:`) ? p.items : [];
		setTocState((p) => ({
			key: p.key,
			loading: true,
			error: null,
			items: keep(p),
		}));
		void (loadTimeline ?? loadMemoryTimeline)(storyId).then(
			(items) => {
				if (!cancelled) {
					setTocState({ key: tocKey, loading: false, error: null, items });
				}
			},
			() => {
				if (!cancelled) {
					setTocState((p) => ({
						key: tocKey,
						loading: false,
						error: "读取场次目录失败，请稍后重试。",
						items: keep(p),
					}));
				}
			},
		);
		return () => {
			cancelled = true;
		};
	}, [
		open,
		mode,
		storyId,
		tocKey,
		tocState.key,
		initialTimeline,
		loadTimeline,
	]);

	const timelineItems = initialTimeline ?? tocState.items;
	const tocChapters = useMemo(
		() => buildChapterToc(timelineItems),
		[timelineItems],
	);
	const jumpTargetNo = useMemo(() => parseFloorJumpQuery(query), [query]);
	const remoteSearch = useStoryFloorSearch({
		enabled:
			open && mode === "search" && props.hasMore && jumpTargetNo === null,
		storyId,
		query,
	});

	const hits = useMemo<readonly SearchHit[]>(() => {
		const trimmed = query.trim();
		if (trimmed === "" || jumpTargetNo !== null) return [];
		const needle = trimmed.toLowerCase();
		const out: SearchHit[] = [];
		const seen = new Set<string>();
		for (const node of nodes) {
			const clean = extractCleanProse(node.raw);
			if (clean.toLowerCase().includes(needle)) {
				seen.add(node.id);
				out.push({
					nodeId: node.id,
					floorNo: metaById.get(node.id)?.no ?? null,
					role: node.role,
					snippet: makeSnippet(clean, trimmed),
				});
			}
		}
		for (const hit of remoteSearch.hits) {
			if (seen.has(hit.nodeId)) continue;
			seen.add(hit.nodeId);
			out.push(hit);
		}
		return out;
	}, [nodes, metaById, query, jumpTargetNo, remoteSearch.hits]);

	if (!open) return null;

	const safeActiveIdx =
		hits.length === 0 ? 0 : Math.min(activeIdx, hits.length - 1);
	const currentHit = hits[safeActiveIdx] ?? null;

	const jumpToHitIndex = (index: number) => {
		const hit = hits[index];
		if (hit === undefined) return;
		setActiveIdx(index);
		hasJumpedRef.current = true;
		props.onJumpNode(hit.nodeId);
	};

	const stepHit = (delta: 1 | -1) => {
		if (hits.length > 0) {
			jumpToHitIndex((safeActiveIdx + delta + hits.length) % hits.length);
		}
	};

	const runJump = () => {
		if (jumpTargetNo !== null) {
			const ok = props.onJumpFloorNo(jumpTargetNo);
			setJumpMiss(ok ? null : `当前已加载楼层里未找到第 ${jumpTargetNo} 楼`);
			return;
		}
		if (currentHit !== null) jumpToHitIndex(safeActiveIdx);
	};

	const tabId = (tab: PlaySearchMode) => `${panelId}-tab-${tab}`;
	const onTabListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
		if (isImeComposing(event)) return;
		const nextMode = resolveNextSearchTab(mode, event.key);
		if (nextMode === null) return;
		event.preventDefault();
		setTocJumpMiss(null);
		props.onModeChange(nextMode);
		tabRefs.current[nextMode]?.focus();
	};
	const jumpToTocScene = (scene: ChapterTocScene) =>
		setTocJumpMiss(triggerTocSceneJump(scene, props));
	const tabs: readonly { id: PlaySearchMode; label: string }[] = [
		{ id: "search", label: "搜索 / 跳楼" },
		{
			id: "bookmarks",
			label: `书签${bookmarks.length > 0 ? ` · ${bookmarks.length}` : ""}`,
		},
		{
			id: "toc",
			label: `目录${timelineItems.length > 0 ? ` · ${timelineItems.length}` : ""}`,
		},
	];

	return (
		<section className="play-searchbar" aria-label={SECTION_LABELS[mode]}>
			<div className="play-searchbar-top">
				<div
					className="play-searchbar-tabs"
					role="tablist"
					aria-label="检索视图"
					onKeyDown={onTabListKeyDown}
				>
					{tabs.map((tab) => (
						<button
							key={tab.id}
							ref={(el) => {
								tabRefs.current[tab.id] = el;
							}}
							id={tabId(tab.id)}
							type="button"
							role="tab"
							aria-selected={mode === tab.id}
							tabIndex={mode === tab.id ? 0 : -1}
							className="btn ghost sm"
							onClick={() => {
								setTocJumpMiss(null);
								props.onModeChange(tab.id);
								if (tab.id === "search") {
									requestAnimationFrame(() => inputRef.current?.focus());
								}
							}}
						>
							{tab.label}
						</button>
					))}
				</div>
				<button
					type="button"
					className="btn ghost sm"
					aria-label="关闭检索栏"
					onClick={onClose}
				>
					×
				</button>
			</div>

			{mode === "search" ? (
				<div
					className="play-searchbar-body"
					role="tabpanel"
					aria-labelledby={tabId("search")}
				>
					<div className="play-search-row">
						<input
							ref={inputRef}
							type="search"
							className="v4in play-search-input"
							aria-label="搜索剧情关键词或输入楼层号"
							placeholder="搜索关键词，或输入 #12 跳到指定楼层"
							value={query}
							onChange={(event) => {
								setQuery(event.target.value);
								setActiveIdx(0);
								hasJumpedRef.current = false;
								setJumpMiss(null);
							}}
							onKeyDown={(event) => {
								if (isImeComposing(event) || event.key !== "Enter") return;
								event.preventDefault();
								if (jumpTargetNo !== null) runJump();
								else if (hits.length > 0) {
									if (!hasJumpedRef.current) {
										jumpToHitIndex(event.shiftKey ? hits.length - 1 : 0);
									} else stepHit(event.shiftKey ? -1 : 1);
								}
							}}
						/>
						{jumpTargetNo !== null ? (
							<button type="button" className="btn gold sm" onClick={runJump}>
								跳到第 {jumpTargetNo} 楼
							</button>
						) : query.trim() !== "" ? (
							<div className="play-search-nav">
								<span className="num play-search-count" aria-live="polite">
									{hits.length === 0
										? "0 处"
										: `${safeActiveIdx + 1} / ${hits.length}`}
								</span>
								<button
									type="button"
									className="btn ghost sm"
									disabled={hits.length === 0}
									aria-label="上一处匹配"
									onClick={() => stepHit(-1)}
								>
									↑
								</button>
								<button
									type="button"
									className="btn ghost sm"
									disabled={hits.length === 0}
									aria-label="下一处匹配"
									onClick={() => stepHit(1)}
								>
									↓
								</button>
							</div>
						) : null}
						{props.hasMore ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={props.onLoadOlder}
							>
								加载更早楼层
							</button>
						) : null}
					</div>
					{jumpMiss !== null ? (
						<p className="muted play-search-hint">{jumpMiss}</p>
					) : currentHit !== null ? (
						<button
							type="button"
							className="play-search-preview"
							onClick={() => jumpToHitIndex(safeActiveIdx)}
						>
							<span className="flr-no-pill">
								{currentHit.floorNo !== null
									? `第 ${currentHit.floorNo} 楼`
									: currentHit.role === "user"
										? "玩家"
										: "楼层"}
							</span>
							<span>{currentHit.snippet}</span>
						</button>
					) : query.trim() !== "" && jumpTargetNo === null ? (
						<p className="muted play-search-hint">
							{props.hasMore
								? "已加载楼层中无匹配结果，可点击「加载更早楼层」继续查找。"
								: "未找到匹配内容。"}
						</p>
					) : null}
				</div>
			) : mode === "bookmarks" ? (
				<div
					className="play-searchbar-body"
					role="tabpanel"
					aria-labelledby={tabId("bookmarks")}
				>
					{bookmarks.length === 0 ? (
						<p className="muted play-search-hint">
							还没有收藏书签。点击任意楼层右上角「⋯ →
							收藏书签」即可标记精彩片段。
						</p>
					) : (
						<ul className="bookmark-list" aria-label="已收藏楼层">
							{bookmarks.map((item) => (
								<li key={item.nodeId} className="bookmark-item">
									<button
										type="button"
										className="bookmark-jump"
										onClick={() => props.onJumpNode(item.nodeId)}
									>
										<span className="flr-no-pill">
											{item.floorNo !== null ? `第 ${item.floorNo} 楼` : "书签"}
										</span>
										<span className="bookmark-text">
											{item.note ? <strong>{item.note} · </strong> : null}
											{item.excerpt}
										</span>
									</button>
									<div className="bookmark-ops">
										{editingNoteId === item.nodeId ? (
											<form
												className="bookmark-note-form"
												onSubmit={(event) => {
													event.preventDefault();
													props.onUpdateBookmarkNote(item.nodeId, noteDraft);
													setEditingNoteId(null);
												}}
											>
												<input
													// biome-ignore lint/a11y/noAutofocus: 点击备注即输入
													autoFocus
													className="v4in"
													aria-label="书签备注"
													placeholder="加一句备注…"
													value={noteDraft}
													onChange={(event) => setNoteDraft(event.target.value)}
													onKeyDown={(event) => {
														if (event.key === "Escape") {
															event.stopPropagation();
															setEditingNoteId(null);
														}
													}}
												/>
												<button type="submit" className="btn gold sm">
													存
												</button>
											</form>
										) : (
											<button
												type="button"
												className="btn ghost sm"
												onClick={() => {
													setEditingNoteId(item.nodeId);
													setNoteDraft(item.note);
												}}
											>
												{item.note ? "改备注" : "备注"}
											</button>
										)}
										<button
											type="button"
											className="btn ghost sm"
											aria-label="移除书签"
											onClick={() => props.onRemoveBookmark(item.nodeId)}
										>
											移除
										</button>
									</div>
								</li>
							))}
						</ul>
					)}
				</div>
			) : (
				<div
					className="play-searchbar-body"
					role="tabpanel"
					aria-labelledby={tabId("toc")}
				>
					{tocState.loading && tocChapters.length === 0 ? (
						<p className="muted play-search-hint">正在读取场次目录…</p>
					) : tocState.error !== null && tocChapters.length === 0 ? (
						<div className="play-search-row">
							<span className="muted play-search-hint">{tocState.error}</span>
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => setTocRetrySeq((n) => n + 1)}
							>
								重试
							</button>
						</div>
					) : tocChapters.length === 0 ? (
						<p className="muted play-search-hint">
							剧情推进满一幕后将自动生成场次目录。
						</p>
					) : (
						<>
							{tocJumpMiss !== null ? (
								<p className="muted play-search-hint">{tocJumpMiss}</p>
							) : null}
							<div
								className="bookmark-list toc-list"
								aria-label="章节与场次目录"
							>
								{tocChapters.map((chapter) => (
									<div key={chapter.chapterNo} className="toc-chap">
										<div className="toc-chap-head">
											<span>{chapter.title}</span>
											<span className="num">
												{chapter.rangeLabel ? `${chapter.rangeLabel} · ` : ""}
												{chapter.scenes.length} 场
											</span>
										</div>
										{chapter.scenes.map((scene) => (
											<button
												key={scene.id}
												type="button"
												className="toc-btn"
												onClick={() => jumpToTocScene(scene)}
											>
												<span className="toc-btn-top">
													<strong>{scene.title}</strong>
													{scene.rangeLabel ? (
														<span className="flr-no-pill">
															{scene.rangeLabel}
														</span>
													) : null}
												</span>
												<span className="toc-summary">{scene.summary}</span>
											</button>
										))}
									</div>
								))}
							</div>
						</>
					)}
				</div>
			)}
		</section>
	);
}
