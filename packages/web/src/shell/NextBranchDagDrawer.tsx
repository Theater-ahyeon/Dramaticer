import type { ReplayMode, StoryTree } from "@dramaticer/protocol";
import {
	Suspense,
	lazy,
	memo,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { api } from "../api";
import {
	DAG_NODE_H,
	DAG_NODE_W,
	type DagLayoutNode,
	buildDagLayout,
	defaultComparePair,
} from "../lib/dag-layout";
import { useOverlay } from "../lib/overlay-stack";
import { NEXT_TESTIDS } from "./testids";
import { replayStatusClass, useBranchReplay } from "./useBranchReplay";
import "./next-branch-dag.css";

const LazyBranchComparePanel = lazy(() =>
	import("../features/compare/BranchComparePanel").then((m) => ({
		default: m.BranchComparePanel,
	})),
);

export interface NextBranchDagDrawerProps {
	readonly storyId: string;
	readonly open: boolean;
	readonly active?: boolean;
	readonly initialNodeId?: string | null;
	readonly initialMode?: "inspect" | "compare" | "replay";
	readonly initialTree?: StoryTree | null;
	readonly headRevision?: number;
	readonly onClose: () => void;
	readonly onSelectHead: (nodeId: string) => void;
	readonly onRefreshStory?: () => void;
}

/** 交互式时空树 DAG 编辑器（懒加载）：缩放/平移 SVG、切支线、并排对比支线、节点重提取与中止。 */
export const NextBranchDagDrawer = memo(function NextBranchDagDrawer({
	storyId,
	open,
	active = true,
	initialNodeId = null,
	initialMode = "inspect",
	initialTree = null,
	headRevision,
	onClose,
	onSelectHead,
	onRefreshStory,
}: NextBranchDagDrawerProps) {
	const [tree, setTree] = useState<StoryTree | null>(initialTree);
	const [loadingTree, setLoadingTree] = useState(false);
	const [treeError, setTreeError] = useState<string | null>(null);
	const [selectedId, setSelectedId] = useState<string | null>(initialNodeId);
	const [leftId, setLeftId] = useState("");
	const [rightId, setRightId] = useState("");
	const [compareOpen, setCompareOpen] = useState(initialMode === "compare");
	const [zoom, setZoom] = useState(1);
	const [pan, setPan] = useState({ x: 0, y: 0 });
	const [panning, setPanning] = useState(false);
	const panStartRef = useRef<{
		readonly x: number;
		readonly y: number;
		readonly ox: number;
		readonly oy: number;
	} | null>(null);

	useOverlay({
		id: "next-branch-dag-drawer",
		open: active && open,
		onClose,
		kind: "drawer",
	});

	const replay = useBranchReplay({
		storyId,
		open,
		headRevision,
		onCompleted: onRefreshStory,
	});

	useEffect(() => {
		if (!open || !storyId) return;
		let cancelled = false;
		setCompareOpen(initialMode === "compare");
		const applyTree = (loaded: StoryTree) => {
			setTree(loaded);
			const nextSel =
				initialNodeId ?? loaded.headNodeId ?? loaded.nodes.at(-1)?.id ?? null;
			setSelectedId(nextSel);
			const pair = defaultComparePair(loaded, nextSel);
			setLeftId(pair.leftId);
			setRightId(pair.rightId);
		};
		if (initialTree) {
			applyTree(initialTree);
			return;
		}
		setLoadingTree(true);
		setTreeError(null);
		api
			.getTreeLazy(storyId, { force: true })
			.then((loaded) => {
				if (!cancelled) applyTree(loaded);
			})
			.catch((err) => {
				if (!cancelled) {
					setTreeError(err instanceof Error ? err.message : "加载时空树失败");
				}
			})
			.finally(() => {
				if (!cancelled) setLoadingTree(false);
			});
		return () => {
			cancelled = true;
		};
	}, [open, storyId, initialNodeId, initialMode, initialTree]);

	const graph = useMemo(() => (tree ? buildDagLayout(tree) : null), [tree]);
	const selectedNode: DagLayoutNode | null = useMemo(() => {
		if (!graph || graph.nodes.length === 0) return null;
		return (
			graph.nodes.find((n) => n.id === selectedId) ?? graph.nodes[0] ?? null
		);
	}, [graph, selectedId]);

	if (!open) return null;

	return (
		<div
			className="next-dag-backdrop"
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
				aria-label="时空树编辑器"
				className="next-dag-drawer"
				data-testid={NEXT_TESTIDS.branchDagDrawer}
			>
				<div className="next-dag-head">
					<div>
						<strong>时空树 · 支线与重提取</strong>
						<div className="next-muted">
							共 {graph?.nodes.length ?? 0} 个楼层节点 ·{" "}
							{graph?.leaves.length ?? 0} 条支线
						</div>
					</div>
					<div className="next-row">
						<button
							type="button"
							className="next-btn"
							data-testid={NEXT_TESTIDS.branchDagZoomOutBtn}
							onClick={() =>
								setZoom((z) => Math.max(0.5, Number((z - 0.2).toFixed(2))))
							}
						>
							缩小
						</button>
						<button
							type="button"
							className="next-btn"
							data-testid={NEXT_TESTIDS.branchDagZoomInBtn}
							onClick={() =>
								setZoom((z) => Math.min(2, Number((z + 0.2).toFixed(2))))
							}
						>
							放大
						</button>
						<button
							type="button"
							className="next-btn"
							data-testid={NEXT_TESTIDS.branchDagResetViewBtn}
							onClick={() => {
								setZoom(1);
								setPan({ x: 0, y: 0 });
							}}
						>
							重置视图
						</button>
						<button
							type="button"
							className="next-btn next-btn-ghost"
							onClick={onClose}
						>
							关闭
						</button>
					</div>
				</div>

				{loadingTree ? <p className="next-muted">正在加载时空树…</p> : null}
				{treeError ? (
					<div className="next-dag-alert" role="alert">
						{treeError}
					</div>
				) : null}

				{graph ? (
					<div
						className="next-dag-canvas-wrap"
						data-panning={panning ? "true" : undefined}
						onPointerDown={(e) => {
							if ((e.target as Element)?.closest?.("[data-dag-node='1']"))
								return;
							setPanning(true);
							panStartRef.current = {
								x: e.clientX,
								y: e.clientY,
								ox: pan.x,
								oy: pan.y,
							};
						}}
						onPointerMove={(e) => {
							if (!panStartRef.current) return;
							setPan({
								x: panStartRef.current.ox + (e.clientX - panStartRef.current.x),
								y: panStartRef.current.oy + (e.clientY - panStartRef.current.y),
							});
						}}
						onPointerUp={() => {
							setPanning(false);
							panStartRef.current = null;
						}}
					>
						<svg
							className="next-dag-svg"
							viewBox={`0 0 ${graph.width} ${graph.height}`}
							data-testid={NEXT_TESTIDS.branchDagSvg}
						>
							<title>时空树分支图</title>
							<g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
								{graph.edges.map((edge) => {
									const midY = (edge.y1 + edge.y2) / 2;
									return (
										<path
											key={edge.id}
											className="next-dag-edge"
											data-active={edge.isActivePath ? "true" : undefined}
											d={`M ${edge.x1} ${edge.y1} C ${edge.x1} ${midY}, ${edge.x2} ${midY}, ${edge.x2} ${edge.y2}`}
										/>
									);
								})}
								{graph.nodes.map((node) => (
									<g
										key={node.id}
										className="next-dag-node"
										data-dag-node="1"
										data-head={node.isHead ? "true" : undefined}
										data-active-path={node.isActivePath ? "true" : undefined}
										data-selected={
											selectedNode?.id === node.id ? "true" : undefined
										}
										data-testid={`${NEXT_TESTIDS.branchDagNodePrefix}${node.id}`}
										transform={`translate(${node.x}, ${node.y})`}
										onClick={() => setSelectedId(node.id)}
										onKeyDown={(e) => {
											if (e.key === "Enter" || e.key === " ") {
												e.preventDefault();
												setSelectedId(node.id);
											}
										}}
									>
										<rect
											className="next-dag-node-rect"
											width={DAG_NODE_W}
											height={DAG_NODE_H}
											rx={8}
										/>
										<text className="next-dag-node-title" x={10} y={18}>
											第 {node.floorNo} 楼 ·{" "}
											{node.role === "user" ? "你" : "叙事"}
											{node.isHead ? " · 当前楼层" : ""}
										</text>
										<text className="next-dag-node-sub" x={10} y={34}>
											{(node.preview || "空楼层").slice(0, 14)}
										</text>
									</g>
								))}
							</g>
						</svg>
					</div>
				) : null}

				{selectedNode ? (
					<div className="next-dag-detail">
						<div
							className="next-row"
							style={{ justifyContent: "space-between" }}
						>
							<div className="next-row">
								<strong>
									第 {selectedNode.floorNo} 楼（
									{selectedNode.role === "user" ? "你" : "叙事"}）
								</strong>
								{selectedNode.isHead ? (
									<span className="next-badge next-badge-accent">当前楼层</span>
								) : null}
								{selectedNode.isFork ? (
									<span className="next-badge">分叉点</span>
								) : null}
							</div>
							<div className="next-row">
								<button
									type="button"
									className="next-btn next-btn-primary"
									data-testid={NEXT_TESTIDS.branchDagSwitchBtn}
									disabled={selectedNode.isHead}
									onClick={() => {
										const nextId = selectedNode.id;
										onSelectHead(nextId);
										setTree((prev) =>
											prev ? { ...prev, headNodeId: nextId } : prev,
										);
									}}
								>
									切支线
								</button>
								<button
									type="button"
									className="next-btn"
									data-testid={NEXT_TESTIDS.branchDagCompareLeftBtn}
									onClick={() => setLeftId(selectedNode.id)}
								>
									设为支线 A
								</button>
								<button
									type="button"
									className="next-btn"
									data-testid={NEXT_TESTIDS.branchDagCompareRightBtn}
									onClick={() => setRightId(selectedNode.id)}
								>
									设为支线 B
								</button>
							</div>
						</div>
						<div className="next-muted">
							{selectedNode.preview || "（暂无摘要）"}
						</div>

						<div className="next-dag-replay-box">
							<div
								className="next-row"
								style={{ justifyContent: "space-between" }}
							>
								<strong>从此楼重新提取</strong>
								<div className="next-row">
									<select
										className="next-select"
										style={{ width: "auto" }}
										aria-label="重新提取方式"
										value={replay.replayMode}
										disabled={replay.replayState.phase === "running"}
										data-testid={NEXT_TESTIDS.branchDagReplayModeSelect}
										onChange={(e) =>
											replay.setReplayMode(e.target.value as ReplayMode)
										}
									>
										<option value="llm">模型重新提取</option>
										<option value="deterministic">确定性重新计算</option>
									</select>
									<button
										type="button"
										className="next-btn next-btn-primary"
										disabled={replay.replayState.phase === "running"}
										data-testid={NEXT_TESTIDS.branchDagReplayBtn}
										onClick={() => void replay.startReplay(selectedNode.id)}
									>
										{replay.replayState.phase === "running"
											? "提取中…"
											: "从此楼重新提取"}
									</button>
									{replay.replayState.phase === "running" ? (
										<button
											type="button"
											className="next-btn"
											data-testid={NEXT_TESTIDS.branchDagReplayAbortBtn}
											onClick={() => void replay.abortReplay()}
										>
											中止
										</button>
									) : null}
								</div>
							</div>
							{replay.replayState.message ? (
								<div
									role={
										replay.replayState.phase === "conflict" ||
										replay.replayState.phase === "error"
											? "alert"
											: "status"
									}
									className={replayStatusClass(replay.replayState.phase)}
									data-testid={NEXT_TESTIDS.branchDagReplayStatus}
								>
									{replay.replayState.message}
								</div>
							) : null}
						</div>

						{graph && graph.nodes.length >= 2 ? (
							<div
								className="next-row"
								style={{ justifyContent: "space-between" }}
							>
								<span className="next-muted">
									对比支线：A（第{" "}
									{graph.nodes.find((n) => n.id === leftId)?.floorNo ?? "?"}{" "}
									楼） vs B（第{" "}
									{graph.nodes.find((n) => n.id === rightId)?.floorNo ?? "?"}{" "}
									楼）
								</span>
								<button
									type="button"
									className="next-btn"
									data-testid={NEXT_TESTIDS.branchDagOpenCompareBtn}
									disabled={!leftId || !rightId}
									onClick={() => setCompareOpen((v) => !v)}
								>
									{compareOpen ? "收起对比支线" : "对比支线"}
								</button>
							</div>
						) : null}
					</div>
				) : null}

				{compareOpen && leftId && rightId ? (
					<Suspense fallback={<p className="next-muted">加载对比支线…</p>}>
						<LazyBranchComparePanel
							storyId={storyId}
							leftNodeId={leftId}
							rightNodeId={rightId}
							onSwitchHead={(nodeId) => {
								onSelectHead(nodeId);
								onClose();
							}}
							onClose={() => setCompareOpen(false)}
						/>
					</Suspense>
				) : null}
			</dialog>
		</div>
	);
});

export default NextBranchDagDrawer;
