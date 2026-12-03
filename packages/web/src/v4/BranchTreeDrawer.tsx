import type { StoryTree } from "@dramaticer/protocol";
import { useEffect, useMemo, useState } from "react";
import { buildBranchTreeRows } from "./branch-tree";

export interface BranchTreeDrawerProps {
	readonly open: boolean;
	readonly tree: StoryTree | null;
	readonly busy: boolean;
	readonly onClose: () => void;
	readonly onSelectNode: (nodeId: string) => Promise<void> | void;
}

const ROLE_LABEL: Readonly<Record<string, string>> = {
	user: "你",
	assistant: "故事",
	system: "开场",
};

/** 分支树导航抽屉：按需懒加载，支持任意分叉点与中段非叶节点切回。 */
export function BranchTreeDrawer({
	open,
	tree,
	busy,
	onClose,
	onSelectNode,
}: BranchTreeDrawerProps) {
	const [onlyKeyNodes, setOnlyKeyNodes] = useState(false);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [open, onClose]);

	const layout = useMemo(
		() => (tree === null ? null : buildBranchTreeRows(tree)),
		[tree],
	);

	if (!open) return null;

	const rows = layout?.rows ?? [];
	const visibleRows = onlyKeyNodes
		? rows.filter(
				(row) =>
					row.isHead ||
					row.isFork ||
					row.isLeaf ||
					row.isBranchStart ||
					row.siblingCount > 1,
			)
		: rows;

	return (
		<>
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在窗口上处理 */}
			<div className="inspscrim" aria-hidden="true" onClick={onClose} />
			{/* biome-ignore lint/a11y/useSemanticElements: 侧滑抽屉按状态挂载 */}
			<aside className="inspector branchtree" role="dialog" aria-label="分支树">
				<header>
					<h2>分支树</h2>
					<button type="button" className="btn ghost sm" onClick={onClose}>
						关闭
					</button>
				</header>
				{tree === null || layout === null ? (
					<p className="muted">正在读取分支结构…</p>
				) : rows.length === 0 ? (
					<p className="muted">还没有楼层</p>
				) : (
					<>
						<div className="branchtree-meta">
							<span className="muted">
								共 {rows.length} 楼 · {layout.leafCount} 条分支
							</span>
							{layout.isHeadMidBranch ? (
								<span className="pill gold">当前停在中段</span>
							) : null}
						</div>
						<div className="branchtree-filter">
							<button
								type="button"
								className="chip"
								aria-pressed={!onlyKeyNodes}
								onClick={() => setOnlyKeyNodes(false)}
							>
								全部楼层
							</button>
							<button
								type="button"
								className="chip"
								aria-pressed={onlyKeyNodes}
								onClick={() => setOnlyKeyNodes(true)}
							>
								分叉与端点
							</button>
						</div>
						<ul className="branchtree-list" aria-label="分支节点列表">
							{visibleRows.map((row) => {
								const indent = Math.min(row.branchDepth, 6);
								return (
									<li
										key={row.node.id}
										className={[
											"branchtree-item",
											row.isActivePath ? "active" : "",
											row.isHead ? "head" : "",
											row.isBranchStart ? "forked" : "",
										]
											.filter(Boolean)
											.join(" ")}
										style={
											{
												"--branch-depth": indent,
											} as React.CSSProperties
										}
									>
										<button
											type="button"
											className="branchtree-node"
											disabled={busy}
											aria-current={row.isHead ? "location" : undefined}
											onClick={() => {
												void onSelectNode(row.node.id);
											}}
										>
											<span className="branchtree-head">
												<strong>
													第 {row.floorNo} 楼 ·{" "}
													{ROLE_LABEL[row.node.role] ?? "楼层"}
												</strong>
												{row.siblingCount > 1 ? (
													<span className="pill mute">
														候选 {row.siblingIndex}/{row.siblingCount}
													</span>
												) : null}
												{row.isHead ? (
													<span className="pill gold">
														{row.isLeaf ? "当前位置" : "当前 · 中段"}
													</span>
												) : row.isFork ? (
													<span className="pill teal">
														分叉 · {row.node.childIds.length} 支
													</span>
												) : row.isLeaf ? (
													<span className="pill mute">末端</span>
												) : null}
											</span>
											<span className="branchtree-preview">
												{row.node.preview || "（空）"}
											</span>
										</button>
									</li>
								);
							})}
						</ul>
					</>
				)}
			</aside>
		</>
	);
}
