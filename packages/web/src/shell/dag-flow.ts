import { Graph, layout } from "@dagrejs/dagre";
import type { StoryTree, StoryTreeNode } from "@dramaticer/protocol";
import type { Edge, Node } from "@xyflow/react";

export const DAG_FLOW_NODE_W = 176;
export const DAG_FLOW_NODE_H = 56;
export const STORY_DAG_NODE_TYPE = "storyFloor";

export interface DagFlowNodeData extends Record<string, unknown> {
	readonly nodeId: string;
	readonly parentId: string | null;
	readonly role: StoryTreeNode["role"];
	readonly preview: string;
	readonly floorNo: number;
	readonly depth: number;
	readonly isHead: boolean;
	readonly isActivePath: boolean;
	readonly isLeaf: boolean;
	readonly isFork: boolean;
	readonly isSelected: boolean;
	readonly isMatch: boolean;
	readonly dimmed: boolean;
}

export type StoryDagFlowNode = Node<
	DagFlowNodeData,
	typeof STORY_DAG_NODE_TYPE
>;

export interface DagFlowBuildOptions {
	readonly selectedId?: string | null;
	readonly searchQuery?: string;
}

export interface DagFlowGraph {
	readonly nodes: StoryDagFlowNode[];
	readonly edges: Edge[];
	readonly metaById: ReadonlyMap<string, DagFlowNodeData>;
	readonly leaves: readonly DagFlowNodeData[];
	readonly matchIds: readonly string[];
}

function computeDepths(
	tree: StoryTree,
	byId: ReadonlyMap<string, StoryTreeNode>,
): ReadonlyMap<string, number> {
	const depths = new Map<string, number>();
	const roots =
		tree.roots.length > 0
			? tree.roots
			: tree.nodes.filter((n) => n.parentId === null).map((n) => n.id);

	const visit = (id: string, depth: number) => {
		if (depths.has(id)) return;
		const node = byId.get(id);
		if (!node) return;
		depths.set(id, depth);
		for (const childId of node.childIds) {
			visit(childId, depth + 1);
		}
	};

	for (const rootId of roots) visit(rootId, 0);
	for (const node of tree.nodes) {
		if (!depths.has(node.id)) visit(node.id, 0);
	}
	return depths;
}

function matchesSearch(
	node: StoryTreeNode,
	floorNo: number,
	needle: string,
): boolean {
	if (!needle) return false;
	const roleText = node.role === "user" ? "你 user" : "叙事 assistant";
	const hay =
		`第${floorNo}楼 第 ${floorNo} 楼 ${node.id} ${roleText} ${node.preview}`.toLowerCase();
	return hay.includes(needle);
}

/**
 * 使用 `@dagrejs/dagre` 自动分层排版 `StoryTree`，生成 `@xyflow/react` 节点、边与搜索高亮集合。
 * 为兼容无头 / `happy-dom` 渲染，每个节点均提供显式 `initialWidth` / `initialHeight`。
 */
export function buildDagreFlowGraph(
	tree: StoryTree,
	options: DagFlowBuildOptions = {},
): DagFlowGraph {
	const byId = new Map<string, StoryTreeNode>(
		tree.nodes.map((node) => [node.id, node]),
	);
	const activePathIds = new Set<string>();
	let cursor: StoryTreeNode | undefined = tree.headNodeId
		? byId.get(tree.headNodeId)
		: undefined;
	while (cursor !== undefined) {
		if (activePathIds.has(cursor.id)) break;
		activePathIds.add(cursor.id);
		cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
	}

	const depths = computeDepths(tree, byId);
	const needle = (options.searchQuery ?? "").trim().toLowerCase();
	const hasSearch = needle.length > 0;

	const graph = new Graph();
	graph.setGraph({
		rankdir: "TB",
		nodesep: 28,
		ranksep: 46,
		marginx: 20,
		marginy: 20,
	});
	graph.setDefaultEdgeLabel(() => ({}));

	for (const node of tree.nodes) {
		graph.setNode(node.id, { width: DAG_FLOW_NODE_W, height: DAG_FLOW_NODE_H });
	}
	for (const node of tree.nodes) {
		if (node.parentId && byId.has(node.parentId)) {
			graph.setEdge(node.parentId, node.id);
		}
	}
	if (tree.nodes.length > 0) {
		layout(graph);
	}

	const metaById = new Map<string, DagFlowNodeData>();
	const leaves: DagFlowNodeData[] = [];
	const matchIds: string[] = [];
	const nodes: StoryDagFlowNode[] = [];
	const edges: Edge[] = [];

	for (const raw of tree.nodes) {
		const depth = depths.get(raw.id) ?? 0;
		const floorNo = depth + 1;
		const isMatch = hasSearch && matchesSearch(raw, floorNo, needle);
		if (isMatch) matchIds.push(raw.id);

		const data: DagFlowNodeData = {
			nodeId: raw.id,
			parentId: raw.parentId,
			role: raw.role,
			preview: raw.preview,
			floorNo,
			depth,
			isHead: raw.id === tree.headNodeId,
			isActivePath: activePathIds.has(raw.id),
			isLeaf: raw.childIds.length === 0,
			isFork: raw.childIds.length > 1,
			isSelected: options.selectedId === raw.id,
			isMatch,
			dimmed: hasSearch && !isMatch,
		};
		metaById.set(raw.id, data);
		if (data.isLeaf) leaves.push(data);

		const pos = graph.node(raw.id);
		const x = pos ? Math.round(pos.x - DAG_FLOW_NODE_W / 2) : 0;
		const y = pos ? Math.round(pos.y - DAG_FLOW_NODE_H / 2) : depth * 84;
		nodes.push({
			id: raw.id,
			type: STORY_DAG_NODE_TYPE,
			position: { x, y },
			initialWidth: DAG_FLOW_NODE_W,
			initialHeight: DAG_FLOW_NODE_H,
			draggable: false,
			selectable: true,
			data,
		});
	}

	for (const raw of tree.nodes) {
		if (!raw.parentId || !metaById.has(raw.parentId)) continue;
		const parentActive = activePathIds.has(raw.parentId);
		const childActive = activePathIds.has(raw.id);
		const isActive = parentActive && childActive;
		edges.push({
			id: `${raw.parentId}->${raw.id}`,
			source: raw.parentId,
			target: raw.id,
			type: "smoothstep",
			animated: false,
			style: {
				stroke: isActive ? "var(--cinnabar)" : "var(--line-strong)",
				strokeWidth: isActive ? 2.4 : 1.4,
				opacity: hasSearch ? 0.55 : 1,
			},
		});
	}

	return { nodes, edges, metaById, leaves, matchIds };
}

export function findDefaultComparePair(
	tree: StoryTree,
	preferredId: string | null,
): { readonly leftId: string; readonly rightId: string } {
	const headId = tree.headNodeId ?? tree.nodes.at(-1)?.id ?? "";
	const leaves = tree.nodes.filter((n) => n.childIds.length === 0);
	const alt =
		(preferredId && preferredId !== headId ? preferredId : null) ??
		leaves.find((n) => n.id !== headId)?.id ??
		tree.nodes.find((n) => n.id !== headId)?.id ??
		headId;
	return { leftId: headId, rightId: alt };
}
