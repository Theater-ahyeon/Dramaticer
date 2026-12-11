import type { StoryTree, StoryTreeNode } from "@dramaticer/protocol";

export interface BranchOption {
	readonly id: string;
	readonly label: string;
}

export interface BranchTreeRow {
	readonly node: StoryTreeNode;
	readonly floorNo: number;
	readonly branchDepth: number;
	readonly isHead: boolean;
	readonly isActivePath: boolean;
	readonly isFork: boolean;
	readonly isLeaf: boolean;
	readonly siblingCount: number;
	readonly siblingIndex: number;
	readonly isBranchStart: boolean;
}

export interface BranchTreeLayout {
	readonly rows: readonly BranchTreeRow[];
	readonly activePathIds: ReadonlySet<string>;
	readonly isHeadMidBranch: boolean;
	readonly leafCount: number;
	readonly forkCount: number;
}

/** 叶子节点下拉列表（兼容故事页分支选择器）。 */
export function buildBranchOptions(
	tree: StoryTree | null,
): readonly BranchOption[] {
	if (tree === null) return [];
	const byId = new Map(tree.nodes.map((node) => [node.id, node] as const));
	const depth = (id: string): number => {
		let count = 0;
		let current = byId.get(id);
		while (current !== undefined) {
			count += 1;
			current =
				current.parentId === null ? undefined : byId.get(current.parentId);
		}
		return count;
	};
	return tree.nodes
		.filter((node) => node.childIds.length === 0)
		.map((node) => {
			const cleanPreview = node.preview
				.replace(/\[igs-[a-z-]+:[^\]]*\]/gi, "")
				.replace(/<[^>]+>/g, "")
				.replace(/\s+/g, " ")
				.trim();
			const short = cleanPreview.slice(0, 12);
			return {
				id: node.id,
				label:
					short.length > 0
						? `第 ${depth(node.id)} 楼 · ${short}${cleanPreview.length > 12 ? "…" : ""}`
						: `第 ${depth(node.id)} 楼`,
			};
		});
}

/** 按创建时间升序返回同一个父节点下的所有兄弟节点 id。 */
export function collectSiblingIds(
	tree: StoryTree | null,
	parentId: string | null,
): readonly string[] {
	if (tree === null) return [];
	if (parentId === null) return tree.roots;
	const parent = tree.nodes.find((node) => node.id === parentId);
	return parent?.childIds ?? [];
}

/** 把 StoryTree 展平为适合抽屉渲染的拓扑行，仅在分叉点递增缩进层级。 */
export function buildBranchTreeRows(tree: StoryTree): BranchTreeLayout {
	const byId = new Map(tree.nodes.map((node) => [node.id, node] as const));
	const activePathIds = new Set<string>();
	let cursor = tree.headNodeId === null ? undefined : byId.get(tree.headNodeId);
	while (cursor !== undefined) {
		activePathIds.add(cursor.id);
		cursor = cursor.parentId === null ? undefined : byId.get(cursor.parentId);
	}
	const headNode =
		tree.headNodeId === null ? undefined : byId.get(tree.headNodeId);
	const isHeadMidBranch =
		headNode !== undefined && headNode.childIds.length > 0;
	let leafCount = 0;
	let forkCount = 0;
	for (const node of tree.nodes) {
		if (node.childIds.length === 0) leafCount += 1;
		if (node.childIds.length > 1) forkCount += 1;
	}
	if (tree.roots.length > 1) forkCount += 1;

	const rows: BranchTreeRow[] = [];
	const visit = (
		nodeId: string,
		floorNo: number,
		branchDepth: number,
		siblingCount: number,
		siblingIndex: number,
		isBranchStart: boolean,
	) => {
		const node = byId.get(nodeId);
		if (node === undefined) return;
		const isFork = node.childIds.length > 1;
		const isLeaf = node.childIds.length === 0;
		rows.push({
			node,
			floorNo,
			branchDepth,
			isHead: node.id === tree.headNodeId,
			isActivePath: activePathIds.has(node.id),
			isFork,
			isLeaf,
			siblingCount,
			siblingIndex,
			isBranchStart,
		});
		const nextDepth = isFork ? branchDepth + 1 : branchDepth;
		node.childIds.forEach((childId, index) => {
			visit(
				childId,
				floorNo + 1,
				nextDepth,
				node.childIds.length,
				index + 1,
				isFork,
			);
		});
	};

	const rootForks = tree.roots.length > 1;
	tree.roots.forEach((rootId, index) => {
		visit(
			rootId,
			1,
			rootForks ? 1 : 0,
			tree.roots.length,
			index + 1,
			rootForks,
		);
	});

	return {
		rows,
		activePathIds,
		isHeadMidBranch,
		leafCount,
		forkCount,
	};
}
