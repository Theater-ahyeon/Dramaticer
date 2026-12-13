import type { StoryTree, StoryTreeNode } from "@dramaticer/protocol";

export interface DagLayoutNode {
	readonly id: string;
	readonly parentId: string | null;
	readonly role: StoryTreeNode["role"];
	readonly preview: string;
	readonly childIds: readonly string[];
	readonly floorNo: number;
	readonly depth: number;
	readonly lane: number;
	readonly x: number;
	readonly y: number;
	readonly isHead: boolean;
	readonly isActivePath: boolean;
	readonly isLeaf: boolean;
	readonly isFork: boolean;
}

export interface DagLayoutEdge {
	readonly id: string;
	readonly fromId: string;
	readonly toId: string;
	readonly x1: number;
	readonly y1: number;
	readonly x2: number;
	readonly y2: number;
	readonly isActivePath: boolean;
}

export interface DagLayoutGraph {
	readonly nodes: readonly DagLayoutNode[];
	readonly edges: readonly DagLayoutEdge[];
	readonly leaves: readonly DagLayoutNode[];
	readonly width: number;
	readonly height: number;
}

export const DAG_NODE_W = 136;
export const DAG_NODE_H = 44;
const DAG_COL_GAP = 160;
const DAG_ROW_GAP = 74;
const DAG_PAD_X = 24;
const DAG_PAD_Y = 24;

/** 将 StoryTree 布局为二维时空树（当前主线优先贴左，分叉按深度依次向右展开）。 */
export function buildDagLayout(tree: StoryTree): DagLayoutGraph {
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

	const roots =
		tree.roots.length > 0
			? tree.roots
			: tree.nodes.filter((n) => n.parentId === null).map((n) => n.id);

	const laidOut: DagLayoutNode[] = [];
	const nodeById = new Map<string, DagLayoutNode>();
	const visited = new Set<string>();
	let nextLane = 0;
	let maxDepth = 0;

	const visit = (nodeId: string, depth: number, assignedLane: number): void => {
		if (visited.has(nodeId)) return;
		const raw = byId.get(nodeId);
		if (!raw) return;
		visited.add(nodeId);
		maxDepth = Math.max(maxDepth, depth);
		const x = DAG_PAD_X + assignedLane * DAG_COL_GAP;
		const y = DAG_PAD_Y + depth * DAG_ROW_GAP;
		const placed: DagLayoutNode = {
			id: raw.id,
			parentId: raw.parentId,
			role: raw.role,
			preview: raw.preview,
			childIds: raw.childIds,
			floorNo: depth + 1,
			depth,
			lane: assignedLane,
			x,
			y,
			isHead: raw.id === tree.headNodeId,
			isActivePath: activePathIds.has(raw.id),
			isLeaf: raw.childIds.length === 0,
			isFork: raw.childIds.length > 1,
		};
		laidOut.push(placed);
		nodeById.set(placed.id, placed);

		const orderedChildren = [...raw.childIds].sort((a, b) => {
			const aActive = activePathIds.has(a) ? 0 : 1;
			const bActive = activePathIds.has(b) ? 0 : 1;
			return aActive - bActive;
		});
		orderedChildren.forEach((childId, idx) => {
			const childLane = idx === 0 ? assignedLane : ++nextLane;
			visit(childId, depth + 1, childLane);
		});
	};

	roots.forEach((rootId, idx) => {
		const lane = idx === 0 ? 0 : ++nextLane;
		visit(rootId, 0, lane);
	});

	for (const orphan of tree.nodes) {
		if (!visited.has(orphan.id)) {
			visit(orphan.id, 0, ++nextLane);
		}
	}

	const edges: DagLayoutEdge[] = [];
	for (const node of laidOut) {
		if (!node.parentId) continue;
		const parent = nodeById.get(node.parentId);
		if (!parent) continue;
		edges.push({
			id: `${parent.id}->${node.id}`,
			fromId: parent.id,
			toId: node.id,
			x1: parent.x + DAG_NODE_W / 2,
			y1: parent.y + DAG_NODE_H,
			x2: node.x + DAG_NODE_W / 2,
			y2: node.y,
			isActivePath: parent.isActivePath && node.isActivePath,
		});
	}

	const leaves = laidOut.filter((n) => n.isLeaf);
	const width = Math.max(360, DAG_PAD_X * 2 + (nextLane + 1) * DAG_COL_GAP);
	const height = Math.max(240, DAG_PAD_Y * 2 + (maxDepth + 1) * DAG_ROW_GAP);
	return { nodes: laidOut, edges, leaves, width, height };
}

export function defaultComparePair(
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
