import type {
	BranchCompareSide,
	BranchCompareView,
	BranchStateDiffItem,
} from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { branchCompareApi } from "../../api/branch-compare-api";
import { describeLedgerValue } from "../../lib/ledger-view";
import "./branch-compare.css";

export interface BranchComparePanelProps {
	readonly storyId: string;
	readonly leftNodeId: string;
	readonly rightNodeId: string;
	/** 可选预加载数据（用于无网络单测或 SSR 预览）。 */
	readonly initialData?: BranchCompareView | null;
	readonly onSwitchHead?: (nodeId: string) => void;
	readonly onClose?: () => void;
}

const DIFF_LABELS: Readonly<Record<BranchStateDiffItem["kind"], string>> = {
	added: "右分支新增",
	removed: "左分支独有",
	changed: "状态分歧",
};

function BranchSideColumn({
	label,
	side,
	onSwitchHead,
}: {
	readonly label: string;
	readonly side: BranchCompareSide;
	readonly onSwitchHead?: (nodeId: string) => void;
}) {
	return (
		<div
			className="bcmp-card"
			data-testid={`branch-compare-side-${label === "分支 A" ? "left" : "right"}`}
		>
			<div className="bcmp-row" style={{ justifyContent: "space-between" }}>
				<strong>
					{label} · 第 {side.targetFloorNo} 楼
				</strong>
				{onSwitchHead !== undefined ? (
					<button
						type="button"
						className="bcmp-btn bcmp-btn-primary"
						onClick={() => onSwitchHead(side.targetNodeId)}
					>
						切到此分支
					</button>
				) : null}
			</div>
			<div className="bcmp-muted">
				分叉后推进 {side.divergedSteps} 步 · 共 {side.totalChars} 字
				{side.checkpointLabel ? ` · 存档点：${side.checkpointLabel}` : ""}
			</div>
			{side.floors.length === 0 ? (
				<p className="bcmp-muted">与共同起点之间暂无新增楼层</p>
			) : (
				side.floors.slice(0, 6).map((floor) => (
					<div key={floor.nodeId} className="bcmp-floor">
						<div className="bcmp-muted">
							第 {floor.floorNo} 楼（{floor.role === "user" ? "你" : "叙事"} ·{" "}
							{floor.charCount} 字）
						</div>
						<div>{floor.excerpt}</div>
					</div>
				))
			)}
			{side.truncatedFloors && side.truncatedFloors > 0 ? (
				<div className="bcmp-muted">其余 {side.truncatedFloors} 楼已折叠</div>
			) : null}
		</div>
	);
}

/**
 * P2 并排结构化分支对比面板（零 v4/shell 依赖，严格遵循 D2 & G9）。
 * 通过 `branchCompareApi.compareBranches` 对比两条分支的分叉正文与结构化台账差异。
 */
export function BranchComparePanel({
	storyId,
	leftNodeId,
	rightNodeId,
	initialData = null,
	onSwitchHead,
	onClose,
}: BranchComparePanelProps) {
	const [data, setData] = useState<BranchCompareView | null>(initialData);
	const [loading, setLoading] = useState(initialData === null);
	const [error, setError] = useState<string | null>(null);
	const [onlyChanged, setOnlyChanged] = useState(true);

	useEffect(() => {
		if (initialData !== null) {
			setData(initialData);
			setLoading(false);
			return;
		}
		if (!storyId || !leftNodeId || !rightNodeId) {
			setLoading(false);
			return;
		}
		const controller = new AbortController();
		setLoading(true);
		setError(null);
		branchCompareApi
			.compareBranches(storyId, leftNodeId, rightNodeId, controller.signal)
			.then((res) => {
				setData(res);
			})
			.catch((err) => {
				if (!controller.signal.aborted) {
					setError(err instanceof Error ? err.message : "加载分支对比失败");
				}
			})
			.finally(() => {
				if (!controller.signal.aborted) {
					setLoading(false);
				}
			});
		return () => {
			controller.abort();
		};
	}, [storyId, leftNodeId, rightNodeId, initialData]);

	return (
		<section
			className="bcmp-root"
			aria-label="分支并排结构化对比"
			data-testid="branch-compare-panel"
		>
			<header className="bcmp-head">
				<div>
					<h2 className="bcmp-title">分支并排对比</h2>
					<span className="bcmp-muted">
						并排对照共同起点、分叉剧情与结构化台账状态差异
					</span>
				</div>
				<div className="bcmp-row">
					<label className="bcmp-row" style={{ cursor: "pointer" }}>
						<input
							type="checkbox"
							checked={onlyChanged}
							onChange={(e) => setOnlyChanged(e.target.checked)}
						/>
						<span className="bcmp-muted">仅看变化</span>
					</label>
					{onClose !== undefined ? (
						<button type="button" className="bcmp-btn" onClick={onClose}>
							关闭
						</button>
					) : null}
				</div>
			</header>

			{loading ? (
				<p className="bcmp-muted">正在计算分支分歧与状态差异…</p>
			) : null}
			{error !== null ? <p role="alert">{error}</p> : null}

			{data !== null ? (
				<>
					<div className="bcmp-lca" data-testid="branch-compare-lca">
						{data.lca !== null ? (
							<>
								<strong>共同起点 · 第 {data.lca.floorNo} 楼</strong>
								<div className="bcmp-muted">{data.lca.excerpt}</div>
							</>
						) : (
							<strong>两条分支来自不同的开场根节点</strong>
						)}
					</div>

					<div className="bcmp-sides">
						<BranchSideColumn
							label="分支 A"
							side={data.leftBranch}
							onSwitchHead={onSwitchHead}
						/>
						<BranchSideColumn
							label="分支 B"
							side={data.rightBranch}
							onSwitchHead={onSwitchHead}
						/>
					</div>

					<div className="bcmp-diff-list" data-testid="branch-compare-diffs">
						<div
							className="bcmp-row"
							style={{ justifyContent: "space-between" }}
						>
							<strong>
								台账状态差异（新增 {data.stateSummary.added} · 仅左{" "}
								{data.stateSummary.removed} · 变化 {data.stateSummary.changed}）
							</strong>
							<span className="bcmp-muted">
								相同项 {data.stateSummary.unchangedKeys} 条
							</span>
						</div>

						{data.stateDiffs.length === 0 ? (
							<p className="bcmp-muted">两条分支的台账状态完全一致</p>
						) : (
							data.stateDiffs.map((diff) => (
								<div key={diff.key} className="bcmp-diff-item">
									<div className="bcmp-row">
										<span className="bcmp-badge" data-kind={diff.kind}>
											{DIFF_LABELS[diff.kind]}
										</span>
										<strong>{diff.key}</strong>
									</div>
									<div className="bcmp-val">
										A：
										{diff.leftValue === undefined
											? "—"
											: describeLedgerValue(diff.leftValue).inline}
										{" → "}
										B：
										{diff.rightValue === undefined
											? "—"
											: describeLedgerValue(diff.rightValue).inline}
									</div>
								</div>
							))
						)}

						{!onlyChanged &&
						data.unchangedStates !== undefined &&
						data.unchangedStates.length > 0 ? (
							<>
								<div className="bcmp-muted">一致状态项</div>
								{data.unchangedStates.slice(0, 20).map((item) => (
									<div key={item.key} className="bcmp-diff-item">
										<strong>{item.key}</strong>
										<div className="bcmp-val">
											{describeLedgerValue(item.value).inline}
										</div>
									</div>
								))}
							</>
						) : null}
					</div>
				</>
			) : null}
		</section>
	);
}

export default BranchComparePanel;
