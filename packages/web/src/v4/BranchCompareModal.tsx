import type {
	BranchCompareSide,
	BranchCompareView,
} from "@dramaticer/protocol";
import {
	Suspense,
	lazy,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
} from "react";
import { branchCompareApi } from "../api/branch-compare-api";
import { isAbortError } from "../api/http";
import {
	BRANCH_ROLE_LABEL,
	type BranchCompareStateRow,
	type BranchDiffFilterKind,
	bindModalDialogDismiss,
	buildBranchCompareStateRows,
	formatBranchFieldPath,
	formatBranchStateValue,
} from "./branch-tree-layout";
import { errorText } from "./ui";

const LazyStructuralComparePanel = lazy(
	() => import("./StructuralComparePanel"),
);

export interface BranchCompareModalProps {
	readonly open: boolean;
	readonly storyId: string;
	readonly leftNodeId: string;
	readonly rightNodeId: string;
	readonly currentHeadNodeId?: string | null;
	/** 可选初始对比结果（用于预览或单测，传入后跳过网络请求）。 */
	readonly initialData?: BranchCompareView | null;
	readonly busy?: boolean;
	readonly onClose: () => void;
	readonly onSwitchBranch?: (
		nodeId: string,
		floorNo: number,
	) => Promise<void> | void;
	readonly onSwap?: () => void;
}

const KIND_META: Readonly<
	Record<
		BranchCompareStateRow["kind"],
		{ readonly label: string; readonly cls: string }
	>
> = {
	added: { label: "新增", cls: "pill teal" },
	changed: { label: "变更", cls: "pill gold" },
	removed: { label: "移除", cls: "pill bad" },
	unchanged: { label: "未变化", cls: "pill mute" },
};

/** 双分支 / 双存档点差异对比弹窗（原生 <dialog> + 容器查询响应式台账表）。 */
export function BranchCompareModal({
	open,
	storyId,
	leftNodeId,
	rightNodeId,
	currentHeadNodeId = null,
	initialData = null,
	busy = false,
	onClose,
	onSwitchBranch,
	onSwap,
}: BranchCompareModalProps) {
	const titleId = useId();
	const tableCaptionId = useId();
	const dialogRef = useRef<HTMLDialogElement | null>(null);
	const [data, setData] = useState<BranchCompareView | null>(initialData);
	const [loading, setLoading] = useState(initialData === null && open);
	const [error, setError] = useState<string | null>(null);
	const [reloadTick, setReloadTick] = useState(0);
	const [onlyChanges, setOnlyChanges] = useState(true);
	const [kindFilter, setKindFilter] = useState<BranchDiffFilterKind>("all");
	const [switchingId, setSwitchingId] = useState<string | null>(null);
	const [showStructural, setShowStructural] = useState(false);

	useEffect(() => {
		if (reloadTick < 0) return;
		if (initialData !== null) {
			setData(initialData);
			setLoading(false);
			setError(null);
			return;
		}
		if (!open || !storyId || !leftNodeId || !rightNodeId) return;
		const controller = new AbortController();
		setLoading(true);
		setError(null);
		void branchCompareApi
			.compareBranches(storyId, leftNodeId, rightNodeId, controller.signal)
			.then((view) => {
				if (!controller.signal.aborted) {
					setData(view);
					setLoading(false);
				}
			})
			.catch((err: unknown) => {
				if (!controller.signal.aborted && !isAbortError(err)) {
					setError(errorText(err));
					setLoading(false);
				}
			});
		return () => controller.abort();
	}, [open, storyId, leftNodeId, rightNodeId, initialData, reloadTick]);

	useEffect(() => {
		const dialog = dialogRef.current;
		if (dialog === null) return;
		if (open && !dialog.open) {
			if (typeof dialog.showModal === "function") dialog.showModal();
			else dialog.setAttribute("open", "");
		} else if (!open && dialog.open) {
			if (typeof dialog.close === "function") dialog.close();
			else dialog.removeAttribute("open");
		}
	}, [open]);

	useEffect(() => {
		const dialog = dialogRef.current;
		if (dialog === null || !open) return;
		return bindModalDialogDismiss(dialog, onClose);
	}, [open, onClose]);

	const stateRows = useMemo(
		() => buildBranchCompareStateRows(data, onlyChanges, kindFilter),
		[data, onlyChanges, kindFilter],
	);

	if (!open) return null;

	const triggerSwitch = async (side: BranchCompareSide) => {
		if (!onSwitchBranch || busy || switchingId !== null) return;
		setSwitchingId(side.targetNodeId);
		try {
			await onSwitchBranch(side.targetNodeId, side.targetFloorNo);
		} finally {
			setSwitchingId(null);
		}
	};

	const renderSide = (side: BranchCompareSide, label: string) => {
		const isHead =
			currentHeadNodeId !== null && side.targetNodeId === currentHeadNodeId;
		return (
			<section className="brcmp-col" aria-label={label}>
				<div className="brcmp-col-head">
					<div className="brcmp-col-title">
						<strong>
							{label} · 第 {side.targetFloorNo} 楼
						</strong>
						<span className="pill mute">
							{BRANCH_ROLE_LABEL[side.targetRole] ?? "楼层"}
						</span>
						{side.checkpointLabel ? (
							<span className="pill teal">存档点 · {side.checkpointLabel}</span>
						) : null}
						{isHead ? <span className="pill gold">当前分支</span> : null}
					</div>
					{onSwitchBranch ? (
						<button
							type="button"
							className={isHead ? "btn ghost sm" : "btn gold sm"}
							disabled={busy || switchingId !== null || isHead}
							onClick={() => void triggerSwitch(side)}
						>
							{switchingId === side.targetNodeId
								? "切换中…"
								: isHead
									? "已在当前分支"
									: "切换到此分支"}
						</button>
					) : null}
				</div>
				<p className="muted brcmp-sub">
					分叉后 {side.divergedSteps} 楼 · 共{" "}
					<span className="num">{side.totalChars}</span> 字
				</p>
				{side.truncatedFloors ? (
					<p className="muted brcmp-sub">
						已省略分叉前段 {side.truncatedFloors} 个较早楼层
					</p>
				) : null}
				{side.floors.length === 0 ? (
					<p className="muted brcmp-sub">该节点即共同起点，之后无新增楼层。</p>
				) : (
					<ol className="brcmp-floors">
						{side.floors.map((floor) => (
							<li key={floor.nodeId} className="brcmp-floor">
								<div className="brcmp-floor-head">
									<strong>
										第 {floor.floorNo} 楼 ·{" "}
										{BRANCH_ROLE_LABEL[floor.role] ?? "楼层"}
									</strong>
									{floor.checkpointLabel ? (
										<span className="pill teal">{floor.checkpointLabel}</span>
									) : null}
									<span className="muted num">{floor.charCount} 字</span>
								</div>
								<p className="brcmp-excerpt">{floor.excerpt || "（空）"}</p>
							</li>
						))}
					</ol>
				)}
			</section>
		);
	};

	const summary = data?.stateSummary;
	return (
		<dialog
			ref={dialogRef}
			className="brcmp-dialog"
			aria-labelledby={titleId}
			{...({ closedby: "any" } as Record<string, string>)}
		>
			<header className="brcmp-head">
				<div>
					<h1 id={titleId} className="brcmp-title">
						分支差异对比
					</h1>
					{data ? (
						<p className="muted brcmp-sub">
							左分支第 {data.leftBranch.targetFloorNo} 楼 ↔ 右分支第{" "}
							{data.rightBranch.targetFloorNo} 楼
						</p>
					) : null}
				</div>
				<div className="brcmp-row">
					{onSwap ? (
						<button
							type="button"
							className="btn ghost sm"
							disabled={loading}
							onClick={onSwap}
						>
							互换左右
						</button>
					) : null}
					<form method="dialog">
						<button
							type="submit"
							className="btn ghost sm"
							// biome-ignore lint/a11y/noAutofocus: 原生 dialog 默认聚焦安全关闭按钮
							autoFocus
						>
							关闭
						</button>
					</form>
				</div>
			</header>
			<div className="brcmp-body">
				{loading ? (
					<p className="muted">正在计算分支路径与台账差异…</p>
				) : error !== null ? (
					<div className="v4err" role="alert">
						<span>{error}</span>
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => setReloadTick((t) => t + 1)}
						>
							重试
						</button>
					</div>
				) : data ? (
					<>
						<section className="brcmp-card" aria-label="共同起点">
							{data.lca ? (
								<>
									<div className="brcmp-row">
										<strong>
											共同起点：第 {data.lca.floorNo} 楼 ·{" "}
											{BRANCH_ROLE_LABEL[data.lca.role] ?? "楼层"}
										</strong>
										{data.lca.checkpointLabel ? (
											<span className="pill teal">
												存档点 · {data.lca.checkpointLabel}
											</span>
										) : null}
										<span className="pill mute">
											左 +{data.leftBranch.divergedSteps} 楼 / 右 +
											{data.rightBranch.divergedSteps} 楼
										</span>
										<span
											className={
												data.stateSummary.total > 0 ? "pill gold" : "pill mute"
											}
										>
											台账分歧 {data.stateSummary.total} 项
										</span>
									</div>
									<p className="brcmp-excerpt">
										{data.lca.excerpt || "（空）"}
									</p>
								</>
							) : (
								<div className="brcmp-row">
									<strong>无共同起点</strong>
									<span className="muted">
										两条分支分别位于不同的开场根节点下。
									</span>
								</div>
							)}
						</section>
						<div className="brcmp-grid">
							{renderSide(data.leftBranch, "左分支")}
							{renderSide(data.rightBranch, "右分支")}
						</div>
						<section className="brcmp-card" aria-label="台账状态分歧">
							<div className="brcmp-row">
								<h2 className="brcmp-h2">状态分歧</h2>
								<label className="brcmp-only-diff">
									<input
										type="checkbox"
										checked={onlyChanges}
										onChange={(ev) => {
											setOnlyChanges(ev.target.checked);
											if (!ev.target.checked) setKindFilter("all");
										}}
									/>
									<span>只看变化</span>
								</label>
								{onlyChanges && summary && summary.total > 0 ? (
									<div className="brcmp-row">
										{(
											[
												["all", `全部 (${summary.total})`],
												["added", `新增 (${summary.added})`],
												["changed", `变更 (${summary.changed})`],
												["removed", `移除 (${summary.removed})`],
											] as const
										).map(([kind, text]) => (
											<button
												key={kind}
												type="button"
												className="chip"
												aria-pressed={kindFilter === kind}
												onClick={() => setKindFilter(kind)}
											>
												{text}
											</button>
										))}
									</div>
								) : null}
							</div>
							{stateRows.length === 0 ? (
								<p className="muted brcmp-sub">
									{onlyChanges && summary && summary.total === 0
										? summary.unchangedKeys > 0
											? `两分支结构化台账状态完全一致（共 ${summary.unchangedKeys} 项一致状态，取消「只看变化」可查看）。`
											: "两分支均尚无结构化台账记录。"
										: "当前筛选下没有状态分歧。"}
								</p>
							) : (
								<section
									// biome-ignore lint/a11y/noNoninteractiveTabindex: 可滚动数据表容器支持纯键盘滚动
									tabIndex={0}
									aria-labelledby={tableCaptionId}
									className="brcmp-table-wrap"
								>
									<table className="brcmp-table">
										<caption id={tableCaptionId} className="brcmp-caption">
											结构化台账状态对照表
										</caption>
										<thead>
											<tr>
												<th scope="col">状态字段</th>
												<th scope="col">变化</th>
												<th scope="col">
													左分支（第 {data.leftBranch.targetFloorNo} 楼）
												</th>
												<th scope="col">
													右分支（第 {data.rightBranch.targetFloorNo} 楼）
												</th>
											</tr>
										</thead>
										<tbody>
											{stateRows.map((row) => (
												<tr key={row.key} data-kind={row.kind}>
													<th scope="row" title={row.key}>
														{formatBranchFieldPath(row.path, row.key)}
													</th>
													<td>
														<span className={KIND_META[row.kind].cls}>
															{KIND_META[row.kind].label}
														</span>
													</td>
													<td className="brcmp-val">
														{formatBranchStateValue(
															row.leftValue,
															row.kind !== "added",
														)}
													</td>
													<td className="brcmp-val">
														{formatBranchStateValue(
															row.rightValue,
															row.kind !== "removed",
														)}
													</td>
												</tr>
											))}
										</tbody>
									</table>
								</section>
							)}
						</section>
						{storyId ? (
							<section className="brcmp-card" aria-label="剧情线与知情差异">
								<div className="brcmp-row">
									<h2 className="brcmp-h2">剧情线与知情差异</h2>
									<button
										type="button"
										className="btn ghost sm"
										aria-expanded={showStructural}
										onClick={() => setShowStructural((prev) => !prev)}
									>
										{showStructural ? "收起" : "展开对照"}
									</button>
								</div>
								{showStructural ? (
									<Suspense
										fallback={<p className="muted">正在加载结构化对照…</p>}
									>
										<LazyStructuralComparePanel
											storyId={storyId}
											aNodeId={leftNodeId}
											bNodeId={rightNodeId}
										/>
									</Suspense>
								) : null}
							</section>
						) : null}
					</>
				) : null}
			</div>
		</dialog>
	);
}
