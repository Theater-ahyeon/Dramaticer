import type { FloorCandidate, NodeCandidatesView } from "@dramaticer/protocol";
import {
	type ReactNode,
	Suspense,
	lazy,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import { api } from "../../api";
import { extractCleanProse } from "../../lib/play-bookmarks";
import { computeTextDiff } from "../../lib/text-diff";
import { useToast } from "../../lib/toast";
import { errorText } from "../../lib/ui-helpers";
import { CandidateRemixPanel } from "./CandidateRemixPanel";
import { FloorEditModal } from "./FloorEditModal";

const LazyStructuralComparePanel = lazy(
	() => import("../../features/compare/BranchComparePanel"),
);

/** 同楼候选弹窗与版本抽屉共用的每页条数。 */
export const CANDIDATE_PAGE_SIZE = 10;
const PAGE_SIZE = CANDIDATE_PAGE_SIZE;

export async function fetchCandidateFullContent(
	fetchCandidates: (
		nodeId: string,
		options: { offset: number; limit: number; includeContent: boolean },
	) => Promise<NodeCandidatesView>,
	candidateId: string,
	offset: number,
): Promise<{ readonly content: string; readonly shifted: boolean } | null> {
	const targetOffset =
		Number.isFinite(offset) && offset >= 0 ? Math.floor(offset) : 0;
	const single = await fetchCandidates(candidateId, {
		offset: targetOffset,
		limit: 1,
		includeContent: true,
	});
	const direct = single.candidates.find((item) => item.id === candidateId);
	if (direct?.content !== undefined) {
		return { content: direct.content, shifted: false };
	}
	const SCAN_PAGE_SIZE = 50;
	for (
		let scanOffset = 0;
		scanOffset < single.total;
		scanOffset += SCAN_PAGE_SIZE
	) {
		const page = await fetchCandidates(candidateId, {
			offset: scanOffset,
			limit: SCAN_PAGE_SIZE,
			includeContent: false,
		});
		if (page.candidates.length === 0) break;
		const idx = page.candidates.findIndex((item) => item.id === candidateId);
		if (idx !== -1) {
			const exact = await fetchCandidates(candidateId, {
				offset: scanOffset + idx,
				limit: 1,
				includeContent: true,
			});
			const matched = exact.candidates.find((item) => item.id === candidateId);
			return matched?.content !== undefined
				? { content: matched.content, shifted: true }
				: null;
		}
	}
	return null;
}

export interface FloorSwipeControlProps {
	readonly nodeId: string;
	readonly storyId: string;
	readonly currentRaw?: string;
	readonly candidateCount: number;
	readonly candidateIndex: number;
	readonly siblingIds?: readonly string[];
	readonly busy?: boolean;
	readonly isUserFloor?: boolean;
	readonly onSelectCandidate: (targetNodeId: string) => Promise<void> | void;
	readonly onCreateCandidate: (
		nodeId: string,
		text: string,
	) => Promise<boolean>;
	readonly onEditCandidate?: (
		nodeId: string,
		text: string,
		options?: { readonly regenerateAfter?: boolean },
	) => Promise<boolean>;
	readonly onRegenerateCandidate?: () => void;
	readonly renderTriggers?: (controls: {
		readonly swipeNav: ReactNode;
		readonly openCreate: () => void;
		readonly openEdit: (() => void) | undefined;
	}) => ReactNode;
}

/** 同楼候选逐字差异对照视图（纯派生显示 I8，支持折叠未改动段落）。 */
export function CandidateDiffView({
	baseRaw,
	targetRaw,
	collapseUnchanged = true,
	onToggleCollapse,
}: {
	readonly baseRaw: string;
	readonly targetRaw: string;
	readonly collapseUnchanged?: boolean;
	readonly onToggleCollapse?: (next: boolean) => void;
}) {
	const [expandedBlocks, setExpandedBlocks] = useState<ReadonlySet<number>>(
		() => new Set(),
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 对比内容或折叠开关变更时重置局部展开状态
	useEffect(() => {
		setExpandedBlocks(new Set());
	}, [baseRaw, targetRaw, collapseUnchanged]);

	const { diff, onlyTagDiff } = useMemo(() => {
		const cleanBase = extractCleanProse(baseRaw);
		const cleanTarget = extractCleanProse(targetRaw);
		const compareClean = cleanBase !== cleanTarget || baseRaw === targetRaw;
		const left = compareClean ? cleanBase : baseRaw;
		const right = compareClean ? cleanTarget : targetRaw;
		return {
			diff: computeTextDiff(left, right, {
				collapseUnchanged,
				contextLines: 1,
			}),
			onlyTagDiff: !compareClean,
		};
	}, [baseRaw, targetRaw, collapseUnchanged]);

	return (
		<div className="candidate-diff-wrap" aria-label="逐字差异视图">
			<div className="candidate-diff-bar">
				<span className="candidate-diff-stats">
					{diff.hasChanges ? (
						<>
							<span className="diff-stat-add">+{diff.stats.addedChars} 字</span>
							<span className="diff-stat-del">
								-{diff.stats.removedChars} 字
							</span>
							{onlyTagDiff ? (
								<span className="muted">（仅原始标签有差异）</span>
							) : null}
						</>
					) : (
						<span className="muted">两版正文内容完全一致</span>
					)}
				</span>
				{onToggleCollapse !== undefined &&
				diff.hasChanges &&
				(diff.collapsedLineCount > 0 || !collapseUnchanged) ? (
					<button
						type="button"
						className="btn ghost sm"
						aria-pressed={collapseUnchanged}
						onClick={() => onToggleCollapse(!collapseUnchanged)}
					>
						{collapseUnchanged ? "展开全部未改段" : "折叠未改段落"}
					</button>
				) : null}
			</div>
			<div className="candidate-diff-body">
				{diff.blocks.map((block, index) => {
					if (block.kind === "collapsed") {
						if (expandedBlocks.has(index)) {
							return block.lines.map((line, lineIdx) => (
								<p
									// biome-ignore lint/suspicious/noArrayIndexKey: 折叠段内行序稳定
									key={`${index}-exp-${lineIdx}`}
									className="diff-line diff-eq"
								>
									{line || "\u00A0"}
								</p>
							));
						}
						return (
							<button
								// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
								key={`fold-${index}`}
								type="button"
								className="diff-fold-btn"
								onClick={() =>
									setExpandedBlocks((prev) => new Set(prev).add(index))
								}
							>
								已折叠 {block.count} 段未改内容 · 展开
							</button>
						);
					}
					if (block.kind === "equal") {
						return (
							<p
								// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
								key={`eq-${index}`}
								className="diff-line diff-eq"
							>
								{block.text || "\u00A0"}
							</p>
						);
					}
					if (block.kind === "del") {
						return (
							<p
								// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
								key={`del-${index}`}
								className="diff-line diff-line-del"
							>
								<del className="diff-del">{block.text || "\u00A0"}</del>
							</p>
						);
					}
					if (block.kind === "ins") {
						return (
							<p
								// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
								key={`ins-${index}`}
								className="diff-line diff-line-ins"
							>
								<ins className="diff-ins">{block.text || "\u00A0"}</ins>
							</p>
						);
					}
					return (
						<p
							// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
							key={`chg-${index}`}
							className="diff-line diff-line-change"
						>
							{block.tokens.map((tok, tokIdx) =>
								tok.op === "del" ? (
									<del
										// biome-ignore lint/suspicious/noArrayIndexKey: token 顺序稳定
										key={tokIdx}
										className="diff-del"
									>
										{tok.text}
									</del>
								) : tok.op === "ins" ? (
									<ins
										// biome-ignore lint/suspicious/noArrayIndexKey: token 顺序稳定
										key={tokIdx}
										className="diff-ins"
									>
										{tok.text}
									</ins>
								) : (
									<span
										// biome-ignore lint/suspicious/noArrayIndexKey: token 顺序稳定
										key={tokIdx}
									>
										{tok.text}
									</span>
								),
							)}
						</p>
					);
				})}
			</div>
		</div>
	);
}

/** 解析候选完整字数：仅使用完整正文或服务端精确字数，绝不误用截断摘要长度。 */
export function resolveCandidateCharCount(
	candidate: Pick<FloorCandidate, "content" | "charCount">,
	loadedBody?: string,
	currentRaw?: string,
): number | null {
	if (loadedBody !== undefined) return loadedBody.length;
	if (candidate.content !== undefined) return candidate.content.length;
	if (currentRaw !== undefined) return currentRaw.length;
	if (typeof candidate.charCount === "number" && candidate.charCount >= 0) {
		return candidate.charCount;
	}
	return null;
}

/**
 * 同楼候选切换与冷候选分页对比控件：
 * - 多候选楼层显示 `‹ k / N ›` 快速切换
 * - 20+ 冷候选弹窗按页（10 条）懒加载摘要，展开全文时才请求单条完整正文
 * - 提供「新增候选」与「整楼编辑」入口
 */
export function FloorSwipeControl({
	nodeId,
	storyId,
	currentRaw,
	candidateCount,
	candidateIndex,
	siblingIds,
	busy = false,
	isUserFloor = false,
	onSelectCandidate,
	onCreateCandidate,
	onEditCandidate,
	onRegenerateCandidate,
	renderTriggers,
}: FloorSwipeControlProps) {
	const toast = useToast();
	const [stepping, setStepping] = useState(false);
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [pageOffset, setPageOffset] = useState(0);
	const [pageView, setPageView] = useState<NodeCandidatesView | null>(null);
	const [loadingPage, setLoadingPage] = useState(false);
	const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [loadedContents, setLoadedContents] = useState<
		ReadonlyMap<string, string>
	>(() => new Map());
	const [loadingContentId, setLoadingContentId] = useState<string | null>(null);
	const [compareTarget, setCompareTarget] = useState<{
		readonly id: string;
		readonly ordinal: number;
		readonly text: string;
	} | null>(null);
	const [compareMode, setCompareMode] = useState<
		"side" | "diff" | "remix" | "struct"
	>("side");
	const [collapseUnchanged, setCollapseUnchanged] = useState(true);
	const [composerMode, setComposerMode] = useState<"swipe" | "edit" | null>(
		null,
	);
	const [saving, setSaving] = useState(false);

	const loadPage = useCallback(
		async (offset: number) => {
			setLoadingPage(true);
			try {
				const view = await api.getNodeCandidates(nodeId, {
					offset,
					limit: PAGE_SIZE,
					includeContent: false,
				});
				setPageView(view);
				setPageOffset(view.offset);
			} catch (error) {
				toast(errorText(error));
			} finally {
				setLoadingPage(false);
			}
		},
		[nodeId, toast],
	);

	useEffect(() => {
		if (!drawerOpen) {
			setCompareTarget(null);
			return;
		}
		const initialOffset =
			candidateIndex > PAGE_SIZE
				? Math.floor((candidateIndex - 1) / PAGE_SIZE) * PAGE_SIZE
				: 0;
		void loadPage(initialOffset);
	}, [drawerOpen, candidateIndex, loadPage]);

	useEffect(() => {
		if (!drawerOpen && composerMode === null) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.key !== "Escape") return;
			if (composerMode !== null && !saving) {
				event.preventDefault();
				setComposerMode(null);
			} else if (compareTarget !== null) {
				event.preventDefault();
				setCompareTarget(null);
			} else if (drawerOpen) {
				event.preventDefault();
				setDrawerOpen(false);
			}
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [drawerOpen, composerMode, compareTarget, saving]);

	const stepTo = async (targetOneBased: number) => {
		if (
			busy ||
			stepping ||
			targetOneBased < 1 ||
			targetOneBased > candidateCount
		) {
			return;
		}
		const targetIndex = targetOneBased - 1;
		const knownId =
			siblingIds !== undefined && siblingIds.length === candidateCount
				? siblingIds[targetIndex]
				: undefined;
		if (knownId !== undefined) {
			await onSelectCandidate(knownId);
			return;
		}
		setStepping(true);
		try {
			const page = await api.getNodeCandidates(nodeId, {
				offset: targetIndex,
				limit: 1,
				includeContent: false,
			});
			const target = page.candidates[0];
			if (target !== undefined) {
				await onSelectCandidate(target.id);
			}
		} catch (error) {
			toast(errorText(error));
		} finally {
			setStepping(false);
		}
	};

	const openCompare = async (
		candidate: FloorCandidate,
		targetOffset: number,
		ordinal: number,
		initialMode?: "side" | "diff" | "remix" | "struct",
	) => {
		if (compareTarget?.id === candidate.id) {
			if (initialMode !== undefined && compareMode !== initialMode) {
				setCompareMode(initialMode);
				return;
			}
			setCompareTarget(null);
			return;
		}
		if (initialMode !== undefined) {
			setCompareMode(initialMode);
		}
		let full = loadedContents.get(candidate.id) ?? candidate.content ?? null;
		if (full === null) {
			setLoadingContentId(candidate.id);
			try {
				const detail = await api.getNodeCandidates(nodeId, {
					offset: targetOffset,
					limit: 1,
					includeContent: true,
				});
				const matched =
					detail.candidates.find((item) => item.id === candidate.id) ??
					detail.candidates[0];
				full = matched?.content ?? candidate.preview;
				setLoadedContents((previous) => {
					const next = new Map(previous);
					next.set(candidate.id, full ?? "");
					return next;
				});
			} catch (error) {
				toast(errorText(error));
				return;
			} finally {
				setLoadingContentId(null);
			}
		}
		setCompareTarget({ id: candidate.id, ordinal, text: full });
	};

	const toggleFullContent = async (
		candidate: FloorCandidate,
		offset: number,
	) => {
		const id = candidate.id;
		if (expandedIds.has(id)) {
			setExpandedIds((prev) => {
				const next = new Set(prev);
				next.delete(id);
				return next;
			});
			return;
		}
		if (!loadedContents.has(id)) {
			setLoadingContentId(id);
			try {
				const loaded = await fetchCandidateFullContent(
					(targetId, opts) => api.getNodeCandidates(targetId, opts),
					id,
					offset,
				);
				if (loaded === null) {
					toast("未能加载该候选的完整正文");
					return;
				}
				setLoadedContents((prev) => new Map(prev).set(id, loaded.content));
				if (loaded.shifted) {
					void loadPage(pageOffset);
				}
			} catch (error) {
				toast(errorText(error));
				return;
			} finally {
				setLoadingContentId((cur) => (cur === id ? null : cur));
			}
		}
		setExpandedIds((prev) => new Set(prev).add(id));
	};

	const submitModalText = async (
		rawText: string,
		options?: { readonly regenerateAfter?: boolean },
	) => {
		if (rawText.trim() === "" || composerMode === null) return;
		setSaving(true);
		try {
			const ok =
				composerMode === "edit" && onEditCandidate !== undefined
					? await onEditCandidate(nodeId, rawText, options)
					: await onCreateCandidate(nodeId, rawText);
			if (ok) {
				setComposerMode(null);
				if (drawerOpen) {
					void loadPage(pageOffset);
				}
			}
		} finally {
			setSaving(false);
		}
	};

	const total = pageView?.total ?? candidateCount;
	const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
	const currentPage = Math.floor(pageOffset / PAGE_SIZE) + 1;

	const openCreate = () => {
		setComposerMode((prev) => (prev === "swipe" ? null : "swipe"));
	};

	const openEdit =
		onEditCandidate === undefined
			? undefined
			: () => {
					setComposerMode((prev) => (prev === "edit" ? null : "edit"));
				};

	const atLastCandidate = candidateIndex >= candidateCount;
	const canRightRegenerate =
		atLastCandidate && !isUserFloor && onRegenerateCandidate !== undefined;

	const swipeNav =
		candidateCount > 1 ? (
			<span className="swipe-nav" aria-label="同楼候选切换">
				<button
					type="button"
					aria-label="上一个候选"
					disabled={busy || stepping || candidateIndex <= 1}
					onClick={() => void stepTo(candidateIndex - 1)}
				>
					‹
				</button>
				<button
					type="button"
					className="swipe-count"
					aria-label={`查看全部 ${candidateCount} 个候选`}
					disabled={busy}
					onClick={() => setDrawerOpen(true)}
				>
					{candidateIndex} / {candidateCount}
				</button>
				{canRightRegenerate ? (
					<button
						type="button"
						className="swipe-gen-btn"
						aria-label="再写一版新候选"
						title="已在末位候选 · 点击直接生成新一版"
						disabled={busy || stepping}
						onClick={onRegenerateCandidate}
					>
						＋
					</button>
				) : (
					<button
						type="button"
						aria-label="下一个候选"
						disabled={busy || stepping || atLastCandidate}
						onClick={() => void stepTo(candidateIndex + 1)}
					>
						›
					</button>
				)}
			</span>
		) : null;

	return (
		<>
			{renderTriggers !== undefined ? (
				renderTriggers({ swipeNav, openCreate, openEdit })
			) : (
				<>
					{swipeNav}
					<button type="button" disabled={busy} onClick={openCreate}>
						新增候选
					</button>
					{openEdit === undefined ? null : (
						<button type="button" disabled={busy} onClick={openEdit}>
							整楼编辑
						</button>
					)}
				</>
			)}
			{composerMode !== null ? (
				<FloorEditModal
					mode={composerMode}
					currentRaw={currentRaw}
					isUserFloor={isUserFloor}
					saving={saving}
					canRegenerateAfter={isUserFloor && onEditCandidate !== undefined}
					onClose={() => setComposerMode(null)}
					onSubmitText={submitModalText}
				/>
			) : null}
			{drawerOpen ? (
				// biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在窗口上处理
				<div
					className="scrim"
					onClick={(event) => {
						if (event.target === event.currentTarget) setDrawerOpen(false);
					}}
				>
					<dialog
						open
						className="dialog candidate-dialog"
						aria-label="同楼候选列表"
					>
						<header className="candidate-head">
							<h2>同楼候选 · 共 {total} 项</h2>
							<div className="candidate-head-acts">
								<button
									type="button"
									className="btn sm"
									disabled={busy}
									onClick={() => {
										setDrawerOpen(false);
										setComposerMode("swipe");
									}}
								>
									新增候选
								</button>
								<button
									type="button"
									className="btn ghost sm"
									onClick={() => setDrawerOpen(false)}
								>
									关闭
								</button>
							</div>
						</header>
						{compareTarget === null ? null : (
							<section className="candidate-compare" aria-label="候选并排对比">
								{(() => {
									const baseText = currentRaw ?? "";
									const delta = compareTarget.text.length - baseText.length;
									return (
										<>
											<div className="candidate-compare-head">
												<strong>
													对比：当前版本（{baseText.length} 字） vs 候选 #
													{compareTarget.ordinal}（{compareTarget.text.length}{" "}
													字，{delta >= 0 ? `+${delta}` : `${delta}`} 字）
												</strong>
												<div className="candidate-head-acts">
													<fieldset
														className="candidate-compare-mode"
														aria-label="对比显示方式"
													>
														<button
															type="button"
															className="btn ghost sm"
															aria-pressed={compareMode === "side"}
															onClick={() => setCompareMode("side")}
														>
															并排对照
														</button>
														<button
															type="button"
															className="btn ghost sm"
															aria-pressed={compareMode === "diff"}
															onClick={() => setCompareMode("diff")}
														>
															逐字差异
														</button>
														<button
															type="button"
															className="btn ghost sm"
															aria-pressed={compareMode === "remix"}
															onClick={() => setCompareMode("remix")}
														>
															黄金拼稿
														</button>
														<button
															type="button"
															className="btn ghost sm"
															aria-pressed={compareMode === "struct"}
															onClick={() => setCompareMode("struct")}
														>
															结构后果
														</button>
													</fieldset>
													<button
														type="button"
														className="btn gold sm"
														disabled={busy}
														onClick={() => {
															setCompareTarget(null);
															setDrawerOpen(false);
															void onSelectCandidate(compareTarget.id);
														}}
													>
														切换到候选 #{compareTarget.ordinal}
													</button>
													<button
														type="button"
														className="btn ghost sm"
														onClick={() => setCompareTarget(null)}
													>
														关闭对比
													</button>
												</div>
											</div>
											{compareMode === "struct" ? (
												<Suspense
													fallback={
														<p className="v4empty">正在对照结构化后果…</p>
													}
												>
													<LazyStructuralComparePanel
														storyId={storyId}
														leftNodeId={nodeId}
														rightNodeId={compareTarget.id}
													/>
												</Suspense>
											) : compareMode === "remix" ? (
												<CandidateRemixPanel
													baseRaw={baseText}
													targetRaw={compareTarget.text}
													targetOrdinal={compareTarget.ordinal}
													busy={busy}
													onSaveRemix={async (remixedRaw) => {
														const ok = await onCreateCandidate(
															nodeId,
															remixedRaw,
														);
														if (ok) {
															setCompareTarget(null);
															setDrawerOpen(false);
														}
													}}
												/>
											) : compareMode === "diff" ? (
												<CandidateDiffView
													baseRaw={baseText}
													targetRaw={compareTarget.text}
													collapseUnchanged={collapseUnchanged}
													onToggleCollapse={setCollapseUnchanged}
												/>
											) : (
												<div className="candidate-compare-cols">
													<div className="candidate-compare-pane">
														<span className="label">当前版本</span>
														<p>{baseText}</p>
													</div>
													<div className="candidate-compare-pane">
														<span className="label">
															候选 #{compareTarget.ordinal}
														</span>
														<p>{compareTarget.text}</p>
													</div>
												</div>
											)}
										</>
									);
								})()}
							</section>
						)}
						{loadingPage && pageView === null ? (
							<p className="muted">正在加载候选列表…</p>
						) : (
							<ul className="candidate-list">
								{(pageView?.candidates ?? []).map((candidate, index) => {
									const targetOffset = (pageView?.offset ?? pageOffset) + index;
									const ordinal = targetOffset + 1;
									const expanded = expandedIds.has(candidate.id);
									const body = loadedContents.get(candidate.id);
									const isCurrent = candidate.isHead || candidate.id === nodeId;
									const charCount = resolveCandidateCharCount(
										candidate,
										body,
										isCurrent ? currentRaw : undefined,
									);
									return (
										<li
											key={candidate.id}
											className={
												isCurrent ? "candidate-item head" : "candidate-item"
											}
										>
											<div className="candidate-item-top">
												<strong>候选 #{ordinal}</strong>
												{charCount !== null ? (
													<span className="pill mute candidate-chars">
														{charCount} 字
													</span>
												) : null}
												{isCurrent ? (
													<span className="pill gold">当前</span>
												) : null}
												{candidate.hasChildren ? (
													<span className="pill teal">
														含后续 {candidate.childCount} 条
													</span>
												) : null}
											</div>
											<p className="candidate-body">
												{expanded && body !== undefined
													? body
													: candidate.preview || "（空）"}
											</p>
											<div className="candidate-item-acts">
												<button
													type="button"
													className="btn ghost sm"
													disabled={loadingContentId === candidate.id}
													onClick={() =>
														void toggleFullContent(candidate, targetOffset)
													}
												>
													{loadingContentId === candidate.id
														? "读取中…"
														: expanded
															? "收起全文"
															: "展开全文"}
												</button>
												{isCurrent ? null : (
													<>
														<button
															type="button"
															className="btn ghost sm"
															disabled={loadingContentId === candidate.id}
															onClick={() =>
																void openCompare(
																	candidate,
																	targetOffset,
																	ordinal,
																)
															}
														>
															{compareTarget?.id === candidate.id &&
															compareMode !== "remix"
																? "收起对比"
																: "对比当前"}
														</button>
														{onEditCandidate !== undefined ? (
															<button
																type="button"
																className="btn ghost sm"
																disabled={loadingContentId === candidate.id}
																onClick={() =>
																	void openCompare(
																		candidate,
																		targetOffset,
																		ordinal,
																		"remix",
																	)
																}
															>
																逐段拼稿
															</button>
														) : null}
														<button
															type="button"
															className="btn sm"
															disabled={busy}
															onClick={() => {
																setCompareTarget(null);
																setDrawerOpen(false);
																void onSelectCandidate(candidate.id);
															}}
														>
															切换到此候选
														</button>
													</>
												)}
												{candidate.hasChildren &&
												candidate.latestLeafId !== candidate.id ? (
													<button
														type="button"
														className="btn ghost sm"
														disabled={busy}
														onClick={() => {
															setDrawerOpen(false);
															void onSelectCandidate(candidate.latestLeafId);
														}}
													>
														切到分支末端
													</button>
												) : null}
											</div>
										</li>
									);
								})}
							</ul>
						)}
						{totalPages > 1 ? (
							<footer className="candidate-pager">
								<button
									type="button"
									className="btn ghost sm"
									disabled={loadingPage || pageOffset <= 0}
									onClick={() =>
										void loadPage(Math.max(0, pageOffset - PAGE_SIZE))
									}
								>
									上一页
								</button>
								<span className="muted">
									第 {currentPage} / {totalPages} 页
								</span>
								<button
									type="button"
									className="btn ghost sm"
									disabled={loadingPage || pageOffset + PAGE_SIZE >= total}
									onClick={() => void loadPage(pageOffset + PAGE_SIZE)}
								>
									下一页
								</button>
							</footer>
						) : null}
					</dialog>
				</div>
			) : null}
		</>
	);
}
