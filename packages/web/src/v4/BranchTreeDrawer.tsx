import type { StoryTree } from "@dramaticer/protocol";
import { useEffect, useMemo, useState } from "react";
import { buildBranchTreeRows } from "./branch-tree";
import { useToast } from "./ui";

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
	const toast = useToast();
	const [onlyKeyNodes, setOnlyKeyNodes] = useState(false);
	const [switchingId, setSwitchingId] = useState<string | null>(null);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				onClose();
			}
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
			<aside
				className="inspector branchtree branch-drawer"
				// biome-ignore lint/a11y/useSemanticElements: 侧滑抽屉按状态挂载
				role="dialog"
				aria-modal="true"
				aria-label="分支树"
			>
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
											disabled={busy || switchingId !== null}
											aria-current={row.isHead ? "location" : undefined}
											onClick={async () => {
												setSwitchingId(row.node.id);
												try {
													await onSelectNode(row.node.id);
													toast(`已切换到第 ${row.floorNo} 楼`);
												} finally {
													setSwitchingId(null);
												}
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
