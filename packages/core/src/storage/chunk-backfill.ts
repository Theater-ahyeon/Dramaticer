import type Database from "better-sqlite3";

export interface ChunkBackfillNode {
	readonly id: string;
	readonly storyId: string;
	readonly raw: string;
}

/** 旧库缺少文本块时，从不可变楼层原文补建派生索引。 */
export function backfillMissingChunks(
	db: Database.Database,
	indexNodeChunks: (node: ChunkBackfillNode) => void,
): void {
	const nodes = db
		.prepare(
			`SELECT id, story_id, raw FROM nodes
			WHERE NOT EXISTS (SELECT 1 FROM chunks WHERE chunks.node_id = nodes.id)
			ORDER BY row_id ASC`,
		)
		.all() as {
		readonly id: string;
		readonly story_id: string;
		readonly raw: string;
	}[];
	if (nodes.length === 0) return;
	db.transaction(() => {
		for (const node of nodes) {
			indexNodeChunks({
				id: node.id,
				storyId: node.story_id,
				raw: node.raw,
			});
		}
	})();
}
