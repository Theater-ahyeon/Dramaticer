import type { ReplayMode, StoryTree } from "@dramaticer/protocol";
import {
	Background,
	Handle,
	type NodeProps,
	type NodeTypes,
	Position,
	ReactFlow,
	type ReactFlowInstance,
	ReactFlowProvider,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import {
	Suspense,
	lazy,
	memo,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { api } from "../api";
import { useOverlay } from "../lib/overlay-stack";
import {
	DAG_FLOW_NODE_H,
	DAG_FLOW_NODE_W,
	type DagFlowNodeData,
	STORY_DAG_NODE_TYPE,
	type StoryDagFlowNode,
	buildDagreFlowGraph,
	findDefaultComparePair,
} from "./dag-flow";
import "./next-branch-dag.css";
import { NEXT_TESTIDS } from "./testids";
import { replayStatusClass, useBranchReplay } from "./useBranchReplay";

const LazyBranchComparePanel = lazy(() =>
	import("../features/compare/BranchComparePanel").then((m) => ({
		default: m.BranchComparePanel,
	})),
);

const StoryDagNodeCard = memo(function StoryDagNodeCard({
	data,
}: NodeProps<StoryDagFlowNode>) {
	const borderColor = data.isSelected
		? "var(--ink)"
		: data.isMatch
			? "var(--warn)"
			: data.isHead || data.isActivePath
				? "var(--cinnabar)"
				: "var(--line-strong)";
	const bgColor = data.isMatch
		? "var(--warn-wash)"
		: data.isHead
			? "var(--cinnabar-wash)"
			: "var(--sheet)";

	return (
		<div
			className="next-dag-node"
			data-dag-node="1"
			data-head={data.isHead ? "true" : undefined}
			data-active-path={data.isActivePath ? "true" : undefined}
			data-selected={data.isSelected ? "true" : undefined}
			data-match={data.isMatch ? "true" : undefined}
			data-dimmed={data.dimmed ? "true" : undefined}
			data-testid={`${NEXT_TESTIDS.branchDagNodePrefix}${data.nodeId}`}
			style={{
				width: `${DAG_FLOW_NODE_W}px`,
				minHeight: `${DAG_FLOW_NODE_H}px`,
				padding: "6px 10px",
				borderRadius: "var(--r-md)",
				border: `${data.isSelected || data.isHead || data.isMatch ? 2 : 1.25}px solid ${borderColor}`,
				background: bgColor,
				color: "var(--ink)",
				opacity: data.dimmed ? 0.35 : 1,
				boxSizing: "border-box",
				display: "flex",
				flexDirection: "column",
				justifyContent: "center",
				gap: "2px",
			}}
		>
			<Handle
				type="target"
				position={Position.Top}
				style={{ opacity: 0, pointerEvents: "none" }}
			/>
			<div
				style={{
					fontSize: "11px",
					fontWeight: 600,
					whiteSpace: "nowrap",
					overflow: "hidden",
					textOverflow: "ellipsis",
				}}
			>
				第 {data.floorNo} 楼 · {data.role === "user" ? "你" : "叙事"}
				{data.isHead ? " · 当前楼层" : ""}
			</div>
			<div
				style={{
					fontSize: "10px",
					color: "var(--muted)",
					whiteSpace: "nowrap",
					overflow: "hidden",
					textOverflow: "ellipsis",
				}}
			>
				{(data.preview || "空楼层").slice(0, 18)}
			</div>
			<Handle
				type="source"
				position={Position.Bottom}
				style={{ opacity: 0, pointerEvents: "none" }}
			/>
		</div>
	);
});

const NODE_TYPES: NodeTypes = {
	[STORY_DAG_NODE_TYPE]: StoryDagNodeCard,
};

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

/** 王牌 ⑤ `@xyflow/react` + `@dagrejs/dagre` 满血时空树 DAG（懒加载隔离）：缩放/平移/搜索高亮/分支对比/节点重放。 */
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
	const [searchQuery, setSearchQuery] = useState("");
	const [leftId, setLeftId] = useState("");
	const [rightId, setRightId] = useState("");
	const [compareOpen, setCompareOpen] = useState(initialMode === "compare");
	const flowRef = useRef<ReactFlowInstance<StoryDagFlowNode> | null>(null);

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
			const pair = findDefaultComparePair(loaded, nextSel);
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

	const graph = useMemo(
		() =>
			tree ? buildDagreFlowGraph(tree, { selectedId, searchQuery }) : null,
		[tree, selectedId, searchQuery],
	);

	const selectedNode: DagFlowNodeData | null = useMemo(() => {
		if (!graph || graph.nodes.length === 0) return null;
		return (
			(selectedId ? graph.metaById.get(selectedId) : undefined) ??
			graph.nodes[0]?.data ??
			null
		);
	}, [graph, selectedId]);

	const handleSearchChange = useCallback(
		(nextQuery: string) => {
			setSearchQuery(nextQuery);
			if (!tree) return;
			const trimmed = nextQuery.trim();
			if (!trimmed) return;
			const preview = buildDagreFlowGraph(tree, {
				selectedId,
				searchQuery: trimmed,
			});
			const firstMatch = preview.matchIds[0];
			if (firstMatch) {
				setSelectedId(firstMatch);
				void flowRef.current?.fitView({
					nodes: preview.matchIds.map((id) => ({ id })),
					padding: 0.25,
					duration: 200,
				});
			}
		},
		[selectedId, tree],
	);

	const handleZoomIn = useCallback(() => {
		void flowRef.current?.zoomIn({ duration: 150 });
	}, []);
	const handleZoomOut = useCallback(() => {
		void flowRef.current?.zoomOut({ duration: 150 });
	}, []);
	const handleResetView = useCallback(() => {
		void flowRef.current?.fitView({ padding: 0.2, duration: 200 });
	}, []);

	if (!open) return null;

	const hasSearch = searchQuery.trim().length > 0;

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
							onClick={handleZoomOut}
						>
							缩小
						</button>
						<button
							type="button"
							className="next-btn"
							data-testid={NEXT_TESTIDS.branchDagZoomInBtn}
							onClick={handleZoomIn}
						>
							放大
						</button>
						<button
							type="button"
							className="next-btn"
							data-testid={NEXT_TESTIDS.branchDagResetViewBtn}
							onClick={handleResetView}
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

				<div className="next-row" style={{ gap: "6px", alignItems: "center" }}>
					<input
						type="search"
						className="next-input"
						style={{ flex: 1 }}
						aria-label="搜索时空树节点"
						placeholder="搜索节点文本、角色或楼号高亮定位…"
						value={searchQuery}
						data-testid={NEXT_TESTIDS.branchDagSearchInput}
						onChange={(e) => handleSearchChange(e.target.value)}
					/>
					{hasSearch ? (
						<>
							<span
								className="next-badge next-badge-accent"
								data-testid={NEXT_TESTIDS.branchDagSearchCount}
							>
								匹配 {graph?.matchIds.length ?? 0} / {graph?.nodes.length ?? 0}
							</span>
							<button
								type="button"
								className="next-btn next-btn-ghost"
								data-testid={NEXT_TESTIDS.branchDagSearchClearBtn}
								onClick={() => setSearchQuery("")}
							>
								清空
							</button>
						</>
					) : null}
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
						style={{ height: "340px" }}
						data-flow-engine="xyflow"
						data-testid={NEXT_TESTIDS.branchDagSvg}
					>
						<div
							style={{ width: "100%", height: "100%" }}
							data-testid={NEXT_TESTIDS.branchDagFlowWrap}
						>
							<ReactFlowProvider>
								<ReactFlow
									nodes={graph.nodes}
									edges={graph.edges}
									nodeTypes={NODE_TYPES}
									fitView
									fitViewOptions={{ padding: 0.2 }}
									minZoom={0.35}
									maxZoom={2.2}
									nodesDraggable={false}
									nodesConnectable={false}
									elementsSelectable
									proOptions={{ hideAttribution: true }}
									onInit={(instance) => {
										flowRef.current = instance;
									}}
									onNodeClick={(_event, node) => {
										setSelectedId(node.id);
									}}
								>
									<Background gap={18} size={1} color="var(--line)" />
								</ReactFlow>
							</ReactFlowProvider>
						</div>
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
										const nextId = selectedNode.nodeId;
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
									onClick={() => setLeftId(selectedNode.nodeId)}
								>
									设为支线 A
								</button>
								<button
									type="button"
									className="next-btn"
									data-testid={NEXT_TESTIDS.branchDagCompareRightBtn}
									onClick={() => setRightId(selectedNode.nodeId)}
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
										onClick={() => void replay.startReplay(selectedNode.nodeId)}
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
									对比支线：A（第 {graph.metaById.get(leftId)?.floorNo ?? "?"}{" "}
									楼） vs B（第 {graph.metaById.get(rightId)?.floorNo ?? "?"}{" "}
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
