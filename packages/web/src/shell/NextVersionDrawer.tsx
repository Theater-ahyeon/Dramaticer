import type {
	FloorCandidate,
	NodeCandidatesView,
	StoryPathNode,
} from "@dramaticer/protocol";
import { memo, useEffect, useState } from "react";
import { api } from "../api";
import {
	CANDIDATE_PAGE_SIZE,
	fetchCandidateFullContent,
} from "../components/chat/FloorSwipeControl";
import { useOverlay } from "../lib/overlay-stack";
import { errorText } from "../lib/ui-helpers";
import { NEXT_TESTIDS } from "./testids";

/**
 * 本楼版本抽屉：按页懒加载同楼候选摘要，展开时才取单条完整正文。
 * 分页、每页条数与全文抓取都复用同楼候选弹窗的实现，避免出现两套规则。
 */
export const NextVersionDrawer = memo(function NextVersionDrawer({
	node,
	onClose,
	onSelectCandidate,
}: {
	readonly node: StoryPathNode | null;
	readonly onClose: () => void;
	readonly onSelectCandidate: (candidateId: string) => void;
}) {
	const [page, setPage] = useState<NodeCandidatesView | null>(null);
	const [offset, setOffset] = useState(0);
	const [loading, setLoading] = useState(false);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [contents, setContents] = useState<ReadonlyMap<string, string>>(
		() => new Map(),
	);
	const [loadingContentId, setLoadingContentId] = useState<string | null>(null);

	useOverlay({
		id: "next-version-drawer",
		open: node !== null,
		onClose,
		kind: "sheet",
	});

	// 打开时定位到当前候选所在页，和同楼候选弹窗的行为一致。
	useEffect(() => {
		if (node === null) return;
		setExpandedIds(new Set());
		setContents(new Map());
		const index = node.candidateIndex ?? 1;
		setOffset(
			index > CANDIDATE_PAGE_SIZE
				? Math.floor((index - 1) / CANDIDATE_PAGE_SIZE) * CANDIDATE_PAGE_SIZE
				: 0,
		);
	}, [node]);

	useEffect(() => {
		if (node === null) return;
		let cancelled = false;
		setLoading(true);
		setLoadError(null);
		api
			.getNodeCandidates(node.id, {
				offset,
				limit: CANDIDATE_PAGE_SIZE,
				includeContent: false,
			})
			.then((res) => {
				if (cancelled) return;
				setPage(res);
				setOffset(res.offset);
			})
			.catch((err: unknown) => {
				if (!cancelled) setLoadError(errorText(err));
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [node, offset]);

	const total = page?.total ?? 0;
	const totalPages = Math.max(1, Math.ceil(total / CANDIDATE_PAGE_SIZE));
	const currentPage = Math.floor(offset / CANDIDATE_PAGE_SIZE) + 1;

	const toggleFullContent = async (
		candidate: FloorCandidate,
		candidateOffset: number,
	): Promise<void> => {
		if (expandedIds.has(candidate.id)) {
			setExpandedIds((prev) => {
				const next = new Set(prev);
				next.delete(candidate.id);
				return next;
			});
			return;
		}
		if (!contents.has(candidate.id)) {
			setLoadingContentId(candidate.id);
			try {
				const loaded = await fetchCandidateFullContent(
					(targetId, opts) => api.getNodeCandidates(targetId, opts),
					candidate.id,
					candidateOffset,
				);
				if (loaded === null) {
					setLoadError("未能加载该候选的完整正文");
					return;
				}
				setContents((prev) => new Map(prev).set(candidate.id, loaded.content));
			} catch (err) {
				setLoadError(errorText(err));
				return;
			} finally {
				setLoadingContentId((cur) => (cur === candidate.id ? null : cur));
			}
		}
		setExpandedIds((prev) => new Set(prev).add(candidate.id));
	};

	if (node === null) return null;

	return (
		<div
			className="next-workbench-backdrop"
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
			onKeyDown={(event) => {
				if (event.key === "Escape") onClose();
			}}
		>
			<dialog
				open
				aria-modal="true"
				aria-label="切换楼层版本"
				className="next-sheet"
				data-testid={NEXT_TESTIDS.versionDrawer}
			>
				<div className="next-row" style={{ justifyContent: "space-between" }}>
					<strong>本楼全部版本（{total}）</strong>
					<button
						type="button"
						className="next-btn next-btn-ghost"
						onClick={onClose}
					>
						关闭
					</button>
				</div>
				{loadError === null ? null : (
					<p className="next-health-alert" role="alert">
						{loadError}
					</p>
				)}
				{loading && page === null ? (
					<p className="next-muted">加载候选版本…</p>
				) : (
					<ul
						className="candidate-list"
						data-testid={NEXT_TESTIDS.versionDrawerItems}
					>
						{(page?.candidates ?? []).map((cand, index) => {
							const candidateOffset = (page?.offset ?? offset) + index;
							const ordinal = candidateOffset + 1;
							const expanded = expandedIds.has(cand.id);
							const full = contents.get(cand.id);
							return (
								<li
									key={cand.id}
									className={
										cand.isHead ? "candidate-item head" : "candidate-item"
									}
								>
									<div
										className="next-row"
										style={{ justifyContent: "space-between" }}
									>
										<strong>候选 #{ordinal}</strong>
										{cand.isHead ? (
											<span className="next-badge">当前</span>
										) : null}
									</div>
									<p className="candidate-body">
										{expanded && full !== undefined
											? full
											: cand.preview || "（空）"}
									</p>
									<div className="next-row">
										<button
											type="button"
											className="next-btn next-btn-ghost"
											disabled={loadingContentId === cand.id}
											onClick={() =>
												void toggleFullContent(cand, candidateOffset)
											}
										>
											{loadingContentId === cand.id
												? "读取中…"
												: expanded
													? "收起全文"
													: "展开全文"}
										</button>
										{cand.isHead ? null : (
											<button
												type="button"
												className="next-btn next-btn-primary"
												onClick={() => {
													onSelectCandidate(cand.latestLeafId || cand.id);
													onClose();
												}}
											>
												切换到此候选
											</button>
										)}
									</div>
								</li>
							);
						})}
					</ul>
				)}
				{totalPages > 1 ? (
					<div
						className="next-row candidate-pager"
						data-testid={NEXT_TESTIDS.versionDrawerPager}
					>
						<button
							type="button"
							className="next-btn next-btn-ghost"
							disabled={loading || offset <= 0}
							data-testid={NEXT_TESTIDS.versionDrawerPrevPageBtn}
							onClick={() =>
								setOffset(Math.max(0, offset - CANDIDATE_PAGE_SIZE))
							}
						>
							上一页
						</button>
						<span className="next-muted">
							第 {currentPage} / {totalPages} 页
						</span>
						<button
							type="button"
							className="next-btn next-btn-ghost"
							disabled={loading || offset + CANDIDATE_PAGE_SIZE >= total}
							data-testid={NEXT_TESTIDS.versionDrawerNextPageBtn}
							onClick={() => setOffset(offset + CANDIDATE_PAGE_SIZE)}
						>
							下一页
						</button>
					</div>
				) : null}
			</dialog>
		</div>
	);
});
