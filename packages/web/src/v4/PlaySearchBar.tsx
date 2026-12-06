import type { StoryFloorsView, StoryPath } from "@dramaticer/protocol";

type StoryNode = StoryPath["nodes"][number];
type StoryFloorMeta = StoryFloorsView["floors"][number];
import { useEffect, useMemo, useRef, useState } from "react";
import {
	type FloorBookmark,
	extractCleanProse,
	parseFloorJumpQuery,
} from "./play-bookmarks";
import { isImeComposing } from "./ui";

export type PlaySearchMode = "search" | "bookmarks";

interface SearchHit {
	readonly nodeId: string;
	readonly floorNo: number | null;
	readonly role: StoryNode["role"];
	readonly snippet: string;
}

function makeSnippet(text: string, needle: string): string {
	const flat = text.replace(/\s+/g, " ").trim();
	const at = flat.toLowerCase().indexOf(needle.toLowerCase());
	if (at < 0) return flat.slice(0, 68);
	const start = Math.max(0, at - 20);
	const end = Math.min(flat.length, at + needle.length + 38);
	const prefix = start > 0 ? "…" : "";
	const suffix = end < flat.length ? "…" : "";
	return `${prefix}${flat.slice(start, end)}${suffix}`;
}

/** 故事页内嵌搜索、跳楼与书签条（Ctrl+Shift+F 或顶栏唤出）。 */
export function PlaySearchBar({
	open,
	mode,
	onModeChange,
	onClose,
	nodes,
	metaById,
	hasMore,
	onLoadOlder,
	bookmarks,
	onJumpNode,
	onJumpFloorNo,
	onUpdateBookmarkNote,
	onRemoveBookmark,
}: {
	readonly open: boolean;
	readonly mode: PlaySearchMode;
	readonly onModeChange: (next: PlaySearchMode) => void;
	readonly onClose: () => void;
	readonly nodes: readonly StoryNode[];
	readonly metaById: ReadonlyMap<string, StoryFloorMeta>;
	readonly hasMore: boolean;
	readonly onLoadOlder: () => void;
	readonly bookmarks: readonly FloorBookmark[];
	readonly onJumpNode: (nodeId: string) => void;
	readonly onJumpFloorNo: (floorNo: number) => boolean;
	readonly onUpdateBookmarkNote: (nodeId: string, note: string) => void;
	readonly onRemoveBookmark: (nodeId: string) => void;
}) {
	const [query, setQuery] = useState("");
	const [activeIdx, setActiveIdx] = useState(0);
	const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
	const [noteDraft, setNoteDraft] = useState("");
	const [jumpMiss, setJumpMiss] = useState<string | null>(null);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const hasJumpedRef = useRef(false);

	useEffect(() => {
		if (!open) return;
		hasJumpedRef.current = false;
		if (mode === "search") {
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

	const jumpTargetNo = useMemo(() => parseFloorJumpQuery(query), [query]);

	const hits = useMemo<readonly SearchHit[]>(() => {
		const trimmed = query.trim();
		if (trimmed === "" || jumpTargetNo !== null) return [];
		const needle = trimmed.toLowerCase();
		const out: SearchHit[] = [];
		for (const node of nodes) {
			const clean = extractCleanProse(node.raw);
			if (clean.toLowerCase().includes(needle)) {
				out.push({
					nodeId: node.id,
					floorNo: metaById.get(node.id)?.no ?? null,
					role: node.role,
					snippet: makeSnippet(clean, trimmed),
				});
			}
		}
		return out;
	}, [nodes, metaById, query, jumpTargetNo]);

	if (!open) return null;

	const safeActiveIdx =
		hits.length === 0 ? 0 : Math.min(activeIdx, hits.length - 1);
	const currentHit = hits[safeActiveIdx] ?? null;

	const jumpToHitIndex = (index: number) => {
		const hit = hits[index];
		if (hit === undefined) return;
		setActiveIdx(index);
		hasJumpedRef.current = true;
		onJumpNode(hit.nodeId);
	};

	const stepHit = (delta: 1 | -1) => {
		if (hits.length === 0) return;
		const nextIdx = (safeActiveIdx + delta + hits.length) % hits.length;
		jumpToHitIndex(nextIdx);
	};

	const runJump = () => {
		if (jumpTargetNo !== null) {
			const ok = onJumpFloorNo(jumpTargetNo);
			setJumpMiss(ok ? null : `当前已加载楼层里未找到第 ${jumpTargetNo} 楼`);
			return;
		}
		if (currentHit !== null) {
			jumpToHitIndex(safeActiveIdx);
		}
	};

	return (
		<section
			className="play-searchbar"
			aria-label={mode === "search" ? "楼层搜索与跳楼" : "故事书签"}
		>
			<div className="play-searchbar-top">
				<div
					className="play-searchbar-tabs"
					role="tablist"
					aria-label="检索视图"
				>
					<button
						type="button"
						role="tab"
						aria-selected={mode === "search"}
						className="btn ghost sm"
						onClick={() => onModeChange("search")}
					>
						搜索 / 跳楼
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={mode === "bookmarks"}
						className="btn ghost sm"
						onClick={() => onModeChange("bookmarks")}
					>
						书签{bookmarks.length > 0 ? ` · ${bookmarks.length}` : ""}
					</button>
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
				<div className="play-searchbar-body">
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
								if (isImeComposing(event)) return;
								if (event.key === "Enter") {
									event.preventDefault();
									if (jumpTargetNo !== null) {
										runJump();
									} else if (hits.length > 0) {
										if (!hasJumpedRef.current) {
											jumpToHitIndex(event.shiftKey ? hits.length - 1 : 0);
										} else {
											stepHit(event.shiftKey ? -1 : 1);
										}
									}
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
						{hasMore ? (
							<button
								type="button"
								className="btn ghost sm"
								onClick={onLoadOlder}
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
							{hasMore
								? "已加载楼层中无匹配结果，可点击「加载更早楼层」继续查找。"
								: "未找到匹配内容。"}
						</p>
					) : null}
				</div>
			) : (
				<div className="play-searchbar-body">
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
										onClick={() => onJumpNode(item.nodeId)}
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
													onUpdateBookmarkNote(item.nodeId, noteDraft);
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
											onClick={() => onRemoveBookmark(item.nodeId)}
										>
											移除
										</button>
									</div>
								</li>
							))}
						</ul>
					)}
				</div>
			)}
		</section>
	);
}
