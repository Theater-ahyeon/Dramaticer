// StoryStore 的领域仓储：楼层可见性与分支归档标记（v106 node_flags）。
import { StoreRepo } from "./base.js";
import { assertNonEmptyString, storyExists } from "./shared.js";

export interface NodeFlagsRecord {
	readonly storyId: string;
	readonly nodeId: string;
	readonly hiddenFromPrompt: boolean;
	readonly branchArchived: boolean;
	readonly updatedAt: string;
}

export interface UpdateNodeFlagsInput {
	readonly hiddenFromPrompt?: boolean;
	readonly branchArchived?: boolean;
	readonly updatedAt?: string;
}

export interface SetNodeFlagsResult {
	readonly flags: NodeFlagsRecord;
	readonly editRevision: number;
}

interface NodeFlagsRow {
	readonly story_id: string;
	readonly node_id: string;
	readonly hidden_from_prompt: number;
	readonly branch_archived: number;
	readonly updated_at: string;
}

function rowToNodeFlags(row: NodeFlagsRow): NodeFlagsRecord {
	return {
		storyId: row.story_id,
		nodeId: row.node_id,
		hiddenFromPrompt: row.hidden_from_prompt === 1,
		branchArchived: row.branch_archived === 1,
		updatedAt: row.updated_at,
	};
}

export class NodeFlagsRepo extends StoreRepo {
	getNodeFlags(nodeId: string): NodeFlagsRecord | null {
		assertNonEmptyString(nodeId, "楼层节点 id");
		const row = this.db
			.prepare(
				`SELECT story_id, node_id, hidden_from_prompt, branch_archived, updated_at
				FROM node_flags
				WHERE node_id = ?`,
			)
			.get(nodeId) as NodeFlagsRow | undefined;
		return row === undefined ? null : rowToNodeFlags(row);
	}

	listNodeFlagsForStory(storyId: string): NodeFlagsRecord[] {
		assertNonEmptyString(storyId, "故事 id");
		if (!storyExists(this.db, storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const rows = this.db
			.prepare(
				`SELECT story_id, node_id, hidden_from_prompt, branch_archived, updated_at
				FROM node_flags
				WHERE story_id = ?
				ORDER BY node_id ASC`,
			)
			.all(storyId) as NodeFlagsRow[];
		return rows.map(rowToNodeFlags);
	}

	listHiddenNodeIdsForStory(storyId: string): string[] {
		assertNonEmptyString(storyId, "故事 id");
		const rows = this.db
			.prepare(
				`SELECT node_id
				FROM node_flags
				WHERE story_id = ? AND hidden_from_prompt = 1
				ORDER BY node_id ASC`,
			)
			.all(storyId) as { readonly node_id: string }[];
		return rows.map((row) => row.node_id);
	}

	/** 供 history 槽位计算隐藏指纹（走 idx_node_flags_story_hidden 覆盖索引）。 */
	listAllHiddenNodeIds(): string[] {
		const rows = this.db
			.prepare(
				`SELECT story_id, node_id
				FROM node_flags
				WHERE hidden_from_prompt = 1
				ORDER BY story_id ASC, node_id ASC`,
			)
			.all() as { readonly story_id: string; readonly node_id: string }[];
		return rows.map((row) => `${row.story_id}:${row.node_id}`);
	}

	listNodeFlagsForNodes(
		nodeIds: readonly string[],
	): ReadonlyMap<string, NodeFlagsRecord> {
		const out = new Map<string, NodeFlagsRecord>();
		const unique = [...new Set(nodeIds)];
		if (unique.length === 0) return out;
		for (let i = 0; i < unique.length; i += 400) {
			const batch = unique.slice(i, i + 400);
			const placeholders = batch.map(() => "?").join(", ");
			const rows = this.db
				.prepare(
					`SELECT story_id, node_id, hidden_from_prompt, branch_archived, updated_at
					FROM node_flags
					WHERE node_id IN (${placeholders})`,
				)
				.all(...batch) as NodeFlagsRow[];
			for (const row of rows) {
				out.set(row.node_id, rowToNodeFlags(row));
			}
		}
		return out;
	}

	setNodeFlags(
		storyId: string,
		nodeId: string,
		patch: UpdateNodeFlagsInput,
		options: { readonly bumpEditRevision?: boolean } = {},
	): SetNodeFlagsResult {
		assertNonEmptyString(storyId, "故事 id");
		assertNonEmptyString(nodeId, "楼层节点 id");
		if (
			patch.hiddenFromPrompt === undefined &&
			patch.branchArchived === undefined
		) {
			throw new Error("至少需要提供一个楼层标记字段");
		}
		if (
			patch.hiddenFromPrompt !== undefined &&
			typeof patch.hiddenFromPrompt !== "boolean"
		) {
			throw new Error("hiddenFromPrompt 必须是布尔值");
		}
		if (
			patch.branchArchived !== undefined &&
			typeof patch.branchArchived !== "boolean"
		) {
			throw new Error("branchArchived 必须是布尔值");
		}
		const node = this.deps.nodes.getNode(nodeId);
		if (node === null || node.storyId !== storyId) {
			throw new Error(`楼层节点不存在或不属于当前故事：${nodeId}`);
		}
		const updatedAt = patch.updatedAt ?? new Date().toISOString();
		const shouldBump = options.bumpEditRevision !== false;
		return this.db.transaction((): SetNodeFlagsResult => {
			const existing = this.getNodeFlags(nodeId);
			const hiddenFromPrompt =
				patch.hiddenFromPrompt ?? existing?.hiddenFromPrompt ?? false;
			const branchArchived =
				patch.branchArchived ?? existing?.branchArchived ?? false;
			this.db
				.prepare(
					`INSERT INTO node_flags (story_id, node_id, hidden_from_prompt, branch_archived, updated_at)
					VALUES (?, ?, ?, ?, ?)
					ON CONFLICT(story_id, node_id) DO UPDATE SET
						hidden_from_prompt = excluded.hidden_from_prompt,
						branch_archived = excluded.branch_archived,
						updated_at = excluded.updated_at`,
				)
				.run(
					storyId,
					nodeId,
					hiddenFromPrompt ? 1 : 0,
					branchArchived ? 1 : 0,
					updatedAt,
				);
			if (existing?.hiddenFromPrompt !== hiddenFromPrompt) {
				this.deps.cross.clearContextPacks(storyId);
			}
			if (shouldBump) {
				this.db
					.prepare(
						"UPDATE stories SET edit_revision = edit_revision + 1 WHERE id = ?",
					)
					.run(storyId);
			}
			const revRow = this.db
				.prepare("SELECT edit_revision FROM stories WHERE id = ?")
				.get(storyId) as { readonly edit_revision: number } | undefined;
			return {
				flags: {
					storyId,
					nodeId,
					hiddenFromPrompt,
					branchArchived,
					updatedAt,
				},
				editRevision: revRow?.edit_revision ?? 0,
			};
		})();
	}
}
