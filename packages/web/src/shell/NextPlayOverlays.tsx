import type {
	FloorCandidate,
	StoryPathNode,
	StoryTree,
} from "@dramaticer/protocol";
import { memo, useEffect, useState, useSyncExternalStore } from "react";
import { api } from "../api";
import type { ComposerStore } from "../lib/composer-store";
import type { EntityTextMatch } from "../lib/entity-matcher";
import { useOverlay } from "../lib/overlay-stack";
import {
	type ReadingPrefs,
	setReadingPrefs,
	storedReadingPrefs,
} from "../lib/stage";
import {
	type BranchComparePairState,
	NextBranchCompareModal,
} from "./NextPlayStageExtras";
import { NEXT_TESTIDS } from "./testids";

export type { BranchComparePairState };

export interface BranchSummaryItem {
	readonly leafId: string;
	readonly forkExcerpt: string;
	readonly divergenceLines: readonly string[];
	readonly isCurrent: boolean;
}

/** 从树节点中提取每个叶子分支的「分叉句 + 3 行分歧摘要」（U11）。 */
export function summarizeBranches(
	tree: StoryTree,
): readonly BranchSummaryItem[] {
	const byId = new Map(tree.nodes.map((n) => [n.id, n]));
	const leaves = tree.nodes.filter((n) => n.childIds.length === 0);
	return leaves.map((leaf) => {
		const lineage: (typeof tree.nodes)[number][] = [];
		let cur: (typeof tree.nodes)[number] | undefined = leaf;
		while (cur !== undefined) {
			lineage.push(cur);
			cur = cur.parentId ? byId.get(cur.parentId) : undefined;
		}
		lineage.reverse();
		// 找到离叶子最近的分叉祖先。
		let forkIdx = 0;
		for (let i = lineage.length - 1; i >= 0; i -= 1) {
			const candidate = lineage[i];
			if (candidate && candidate.childIds.length > 1) {
				forkIdx = i;
				break;
			}
		}
		const forkNode = lineage[forkIdx] ?? leaf;
		const afterFork = lineage.slice(forkIdx + 1);
		const divergenceLines = afterFork
			.slice(-3)
			.map((item) => item.preview.trim().slice(0, 48))
			.filter((s) => s.length > 0);
		return {
			leafId: leaf.id,
			forkExcerpt: forkNode.preview.trim().slice(0, 56) || "起点分支",
			divergenceLines:
				divergenceLines.length > 0
					? divergenceLines
					: [leaf.preview.trim().slice(0, 48) || "当前分支末端"],
			isCurrent: leaf.id === tree.headNodeId,
		};
	});
}

export interface NextBranchDropdownProps {
	readonly storyId: string;
	readonly open: boolean;
	readonly onClose: () => void;
	readonly onSelectHead: (nodeId: string) => void;
	readonly onOpenCompare?: (leftNodeId: string, rightNodeId: string) => void;
}

export const NextBranchDropdown = memo(function NextBranchDropdown({
	storyId,
	open,
	onClose,
	onSelectHead,
	onOpenCompare,
}: NextBranchDropdownProps) {
	const [branches, setBranches] = useState<readonly BranchSummaryItem[]>([]);
	const [loading, setLoading] = useState(false);

	useOverlay({
		id: "next-branch-dropdown",
		open,
		onClose,
		kind: "menu",
	});

	useEffect(() => {
		if (!open || !storyId) return;
		let cancelled = false;
		setLoading(true);
		api
			.getTreeLazy(storyId)
			.then((tree) => {
				if (!cancelled) setBranches(summarizeBranches(tree));
			})
			.catch(() => {
				if (!cancelled) setBranches([]);
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [open, storyId]);

	if (!open) return null;

	return (
		<div
			role="menu"
			aria-label="切换分支"
			className="next-popover"
			style={{ top: "52px", left: "16px" }}
			data-testid={NEXT_TESTIDS.branchDropdownMenu}
		>
			<div className="next-stack">
				<div className="next-row" style={{ justifyContent: "space-between" }}>
					<strong>故事分支</strong>
					{onOpenCompare !== undefined && branches.length >= 2 ? (
						<button
							type="button"
							className="next-btn"
							data-testid={NEXT_TESTIDS.branchCompareBtn}
							onClick={() => {
								const current =
									branches.find((b) => b.isCurrent) ?? branches[0];
								const other =
									branches.find((b) => b.leafId !== current?.leafId) ??
									branches[1];
								if (current && other) {
									onClose();
									onOpenCompare(current.leafId, other.leafId);
								}
							}}
						>
							并排对比
						</button>
					) : null}
				</div>
				{loading ? (
					<p className="next-muted">加载分支摘要…</p>
				) : branches.length === 0 ? (
					<p className="next-muted">当前只有主线分支</p>
				) : (
					branches.map((branch, idx) => (
						<button
							key={branch.leafId}
							type="button"
							role="menuitem"
							className="next-push-item"
							style={{ flexDirection: "column", alignItems: "flex-start" }}
							data-testid={`${NEXT_TESTIDS.branchOptionPrefix}${idx}`}
							onClick={() => {
								onSelectHead(branch.leafId);
								onClose();
							}}
						>
							<div className="next-row">
								<strong>分叉：{branch.forkExcerpt}</strong>
								{branch.isCurrent ? (
									<span className="next-badge next-badge-accent">当前</span>
								) : null}
							</div>
							{branch.divergenceLines.map((line, lIdx) => (
								<span key={`${branch.leafId}-${lIdx}`} className="next-muted">
									· {line}
								</span>
							))}
						</button>
					))
				)}
			</div>
		</div>
	);
});

export interface NextTypographyPopoverProps {
	readonly open: boolean;
	readonly entityUnderlines: boolean;
	readonly onToggleEntityUnderlines: (enabled: boolean) => void;
	readonly onClose: () => void;
}

export const NextTypographyPopover = memo(function NextTypographyPopover({
	open,
	entityUnderlines,
	onToggleEntityUnderlines,
	onClose,
}: NextTypographyPopoverProps) {
	const [prefs, setPrefs] = useState<ReadingPrefs>(storedReadingPrefs);

	useOverlay({
		id: "next-typography-popover",
		open,
		onClose,
		kind: "popover",
	});

	if (!open) return null;

	const patch = (next: Partial<ReadingPrefs>) => {
		setPrefs(setReadingPrefs(next));
	};

	return (
		<dialog
			open
			aria-label="排版设置"
			className="next-popover"
			style={{ top: "52px", right: "16px", left: "auto" }}
			data-testid={NEXT_TESTIDS.typographyPopover}
		>
			<div className="next-stack">
				<strong>阅读排版</strong>
				<div className="next-row">
					<button
						type="button"
						className={
							prefs.font === "sans" ? "next-btn next-btn-primary" : "next-btn"
						}
						onClick={() => patch({ font: "sans" })}
					>
						无衬线
					</button>
					<button
						type="button"
						className={
							prefs.font === "serif" ? "next-btn next-btn-primary" : "next-btn"
						}
						onClick={() => patch({ font: "serif" })}
					>
						衬线
					</button>
				</div>
				<div className="next-row">
					{(["sm", "md", "lg", "xl"] as const).map((sz) => (
						<button
							key={sz}
							type="button"
							className={
								prefs.size === sz ? "next-btn next-btn-primary" : "next-btn"
							}
							onClick={() => patch({ size: sz })}
						>
							{sz.toUpperCase()}
						</button>
					))}
				</div>
				<label className="next-row" style={{ cursor: "pointer" }}>
					<input
						type="checkbox"
						checked={entityUnderlines}
						data-testid={NEXT_TESTIDS.entityUnderlineToggle}
						onChange={(event) => onToggleEntityUnderlines(event.target.checked)}
					/>
					<span>正文显示实体下划线（默认关，点实体名随时速览）</span>
				</label>
			</div>
		</dialog>
	);
});

export interface EntityQuickCardState {
	readonly match: EntityTextMatch;
	readonly x: number;
	readonly y: number;
}

export const NextEntityQuickCard = memo(function NextEntityQuickCard({
	card,
	onClose,
	onOpenMemory,
}: {
	readonly card: EntityQuickCardState | null;
	readonly onClose: () => void;
	readonly onOpenMemory: () => void;
}) {
	useOverlay({
		id: "next-entity-quick-card",
		open: card !== null,
		onClose,
		kind: "popover",
	});

	if (card === null) return null;

	const left = Math.max(12, Math.min(card.x, 820));
	const top = Math.max(56, Math.min(card.y + 12, 520));

	return (
		<dialog
			open
			aria-label={`实体速览：${card.match.entityName}`}
			className="next-popover"
			style={{ left: `${left}px`, top: `${top}px` }}
			data-testid={NEXT_TESTIDS.entityQuickCard}
		>
			<div className="next-stack">
				<div className="next-row" style={{ justifyContent: "space-between" }}>
					<strong>{card.match.entityName}</strong>
					<span className="next-badge">{card.match.kind}</span>
				</div>
				<p className="next-muted" style={{ margin: 0 }}>
					命中文本：「{card.match.matchedText}」
				</p>
				<div className="next-row">
					<button
						type="button"
						className="next-btn next-btn-primary"
						onClick={() => {
							onOpenMemory();
							onClose();
						}}
					>
						在工作台查看档案
					</button>
					<button
						type="button"
						className="next-btn next-btn-ghost"
						data-testid={NEXT_TESTIDS.entityQuickCardClose}
						onClick={onClose}
					>
						关闭
					</button>
				</div>
			</div>
		</dialog>
	);
});

export const NextVersionDrawer = memo(function NextVersionDrawer({
	node,
	onClose,
	onSelectCandidate,
}: {
	readonly node: StoryPathNode | null;
	readonly onClose: () => void;
	readonly onSelectCandidate: (candidateId: string) => void;
}) {
	const [candidates, setCandidates] = useState<readonly FloorCandidate[]>([]);
	const [loading, setLoading] = useState(false);

	useOverlay({
		id: "next-version-drawer",
		open: node !== null,
		onClose,
		kind: "sheet",
	});

	useEffect(() => {
		if (node === null) return;
		let cancelled = false;
		setLoading(true);
		api
			.getNodeCandidates(node.id, { limit: 20 })
			.then((res) => {
				if (!cancelled) setCandidates(res.candidates);
			})
			.catch(() => {
				if (!cancelled) setCandidates([]);
			})
			.finally(() => {
				if (!cancelled) setLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [node]);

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
					<strong>本楼全部版本（{candidates.length}）</strong>
					<button
						type="button"
						className="next-btn next-btn-ghost"
						onClick={onClose}
					>
						关闭
					</button>
				</div>
				{loading ? (
					<p className="next-muted">加载候选版本…</p>
				) : (
					candidates.map((cand, idx) => (
						<button
							key={cand.id}
							type="button"
							className="next-push-item"
							onClick={() => {
								onSelectCandidate(cand.latestLeafId || cand.id);
								onClose();
							}}
						>
							<span className="next-badge">
								{cand.isHead ? "当前" : `#${idx + 1}`}
							</span>
							<span>{cand.preview.slice(0, 72)}</span>
						</button>
					))
				)}
			</dialog>
		</div>
	);
});

export interface PushDirectionItemView {
	readonly id: string;
	readonly text: string;
}

/**
 * 推进方向流尾区（§一 / I9）：
 * - 独立订阅 `composerStore` 是否有字（布尔值），打字第 2..50 字零重绘，更不会牵连正文楼层列表；
 * - 单击直接发送；焦点不在可编辑区时按裸键 1/2/3 填入写作台而不自动发送。
 */
export const NextPushDirectionsTail = memo(function NextPushDirectionsTail({
	composerStore,
	items,
	visible,
	onDirectSend,
}: {
	readonly composerStore: ComposerStore;
	readonly items: readonly PushDirectionItemView[];
	readonly visible: boolean;
	readonly onDirectSend: (text: string) => void;
}) {
	const getHasDraft = () => composerStore.getSnapshot().text.trim().length > 0;
	const hasDraft = useSyncExternalStore(
		composerStore.subscribe,
		getHasDraft,
		getHasDraft,
	);

	if (!visible || items.length === 0) return null;

	return (
		<section
			className="next-push-tail"
			data-faded={hasDraft ? "true" : undefined}
			aria-label="推进方向"
			data-testid={NEXT_TESTIDS.pushDirectionsTail}
		>
			<span className="next-muted">
				推进方向（单击直接发送，或按数字键 1–{items.length} 填入写作台）
			</span>
			{items.slice(0, 3).map((item, idx) => (
				<button
					key={item.id}
					type="button"
					className="next-push-item"
					data-testid={`${NEXT_TESTIDS.pushDirectionItemPrefix}${idx}`}
					onClick={() => onDirectSend(item.text)}
				>
					<span className="next-badge">{idx + 1}</span>
					<span>{item.text}</span>
				</button>
			))}
		</section>
	);
});

export interface NextPlayModalsProps {
	readonly storyId: string;
	readonly branchOpen: boolean;
	readonly comparePair?: BranchComparePairState | null;
	readonly typoOpen: boolean;
	readonly entityUnderlines: boolean;
	readonly quickCard: EntityQuickCardState | null;
	readonly versionNode: StoryPathNode | null;
	readonly onCloseBranch: () => void;
	readonly onOpenCompare?: (leftNodeId: string, rightNodeId: string) => void;
	readonly onCloseCompare?: () => void;
	readonly onCloseTypo: () => void;
	readonly onToggleEntityUnderlines: (enabled: boolean) => void;
	readonly onCloseQuickCard: () => void;
	readonly onOpenMemory: () => void;
	readonly onCloseVersion: () => void;
	readonly onSelectHead: (nodeId: string) => void;
}

export const NextPlayModals = memo(function NextPlayModals(
	props: NextPlayModalsProps,
) {
	return (
		<>
			<NextBranchDropdown
				storyId={props.storyId}
				open={props.branchOpen}
				onClose={props.onCloseBranch}
				onSelectHead={props.onSelectHead}
				onOpenCompare={props.onOpenCompare}
			/>
			<NextBranchCompareModal
				storyId={props.storyId}
				pair={props.comparePair ?? null}
				onClose={props.onCloseCompare ?? props.onCloseBranch}
				onSelectHead={props.onSelectHead}
			/>
			<NextTypographyPopover
				open={props.typoOpen}
				entityUnderlines={props.entityUnderlines}
				onToggleEntityUnderlines={props.onToggleEntityUnderlines}
				onClose={props.onCloseTypo}
			/>
			<NextEntityQuickCard
				card={props.quickCard}
				onClose={props.onCloseQuickCard}
				onOpenMemory={props.onOpenMemory}
			/>
			<NextVersionDrawer
				node={props.versionNode}
				onClose={props.onCloseVersion}
				onSelectCandidate={props.onSelectHead}
			/>
		</>
	);
});
