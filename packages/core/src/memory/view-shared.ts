import type { EditReadStore } from "../edits/index.js";

/** 不当作状态项展示的台账命名空间：它们有自己的分页。 */
export const NON_STATE_NAMESPACES = new Set(["userWill", "knowledge"]);

/** 章末反思以一条记录的形式追加；来源名用于在记录里认出它。 */
export const REFLECTION_EVENT_SOURCE = "reflection";

export interface PathIndex {
	readonly nodeId: string;
	readonly floorOf: ReadonlyMap<string, number>;
}

export function indexPath(store: EditReadStore, nodeId: string): PathIndex {
	const path = store.getPathToNode(nodeId);
	return {
		nodeId,
		floorOf: new Map(path.map((node, index) => [node.id, index + 1] as const)),
	};
}

export function requireAnchor(
	store: EditReadStore,
	storyId: string,
	nodeId: string | null,
) {
	return nodeId ?? store.getHead(storyId)?.id ?? null;
}

export function show(value: unknown): string {
	if (typeof value === "string") return value;
	const text = JSON.stringify(value);
	return text === undefined ? "" : text;
}
