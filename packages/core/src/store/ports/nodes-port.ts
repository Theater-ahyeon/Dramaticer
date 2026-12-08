import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
	CasConflictError,
	type HeadCasGuard,
	type NodeReasoningMetadata,
	type SaveNodeMetadataInput,
	type StoryHeadState,
} from "../../domain/cas.js";
import { extractReasoningSignature } from "../../domain/llm.js";
import type {
	AppendNodeInput,
	ListNodeCandidatesOptions,
	NodeCandidateEntry,
	NodeCandidatesPage,
	NodeIndexCallback,
	NodeSiblingMeta,
	NodesPort,
	StoryNodeSummary,
} from "../../domain/ports.js";
import { assertPreferencePayload } from "../../domain/preferences.js";
import type { TimelineNode, TimelineRole } from "../../timeline.js";
import { assertNonEmptyString } from "../repos/shared.js";
import {
	getNodeMetadataRecord,
	listNodeMetadataRecordsForNodes,
	saveNodeMetadataRecord,
} from "./node-metadata-codec.js";

/** 路径节点轻元数据（不含正文，用于分页定界、书架汇总与楼层元数据计算）。 */
export interface PathNodeMeta {
	readonly id: string;
	readonly storyId: string;
	readonly parentId: string | null;
	readonly role: TimelineRole;
	readonly createdAt: string;
}

export interface GetPathPageOptions {
	readonly nodeId?: string | null;
	readonly before?: string | null;
	/** 围绕该节点居中取一页（单次跳转深楼层，无需链式 before 翻页）。 */
	readonly around?: string | null;
	readonly limit?: number;
}

export interface StoryPathPage {
	readonly nodes: TimelineNode[];
	readonly hasMore: boolean;
	readonly hasMoreAfter?: boolean;
	readonly totalFloors: number;
	readonly startFloorNo: number;
}

interface NodeRow {
	readonly id: string;
	readonly story_id: string;
	readonly parent_id: string | null;
	readonly role: string;
	readonly raw: string;
	readonly created_at: string;
}

interface NodeSummaryRow {
	readonly id: string;
	readonly story_id: string;
	readonly parent_id: string | null;
	readonly role: string;
	readonly snippet: string;
	readonly created_at: string;
}

interface CandidateRow {
	readonly id: string;
	readonly parent_id: string | null;
	readonly role: string;
	readonly created_at: string;
	readonly snippet: string;
	readonly raw_length: number;
	readonly body?: string;
	readonly child_count: number;
}

function formatNodePreview(snippet: string): string {
	return snippet.replace(/\s+/g, " ").trim().slice(0, 80);
}

interface PathNodeMetaRow {
	readonly id: string;
	readonly story_id: string;
	readonly parent_id: string | null;
	readonly role: string;
	readonly created_at: string;
}

interface StoryHeadRow {
	readonly head_node_id: string | null;
	readonly head_revision: number;
}

function isTimelineRole(value: unknown): value is TimelineRole {
	return value === "system" || value === "user" || value === "assistant";
}

function storyExists(db: Database.Database, storyId: string): boolean {
	const row = db
		.prepare("SELECT 1 AS present FROM stories WHERE id = ?")
		.get(storyId) as { readonly present: number } | undefined;
	return row !== undefined;
}

function rowToNode(row: NodeRow): TimelineNode {
	return {
		id: row.id,
		storyId: row.story_id,
		parentId: row.parent_id,
		role: row.role as TimelineRole,
		raw: row.raw,
		createdAt: row.created_at,
	};
}

function rowToPathNodeMeta(row: PathNodeMetaRow): PathNodeMeta {
	return {
		id: row.id,
		storyId: row.story_id,
		parentId: row.parent_id,
		role: row.role as TimelineRole,
		createdAt: row.created_at,
	};
}

/**
 * `nodes` 核心表的规范 SQLite 窄端口实现（零 L2/L3 反向依赖，I4 只增不改原文）。
 * 写楼/切分支/swipe/编辑支持 head_revision CAS 乐观锁；推理签名落独立 node_metadata 表。
 */
export class SqliteNodesPort implements NodesPort {
	readonly #db: Database.Database;
	readonly #onNodeInserted?: NodeIndexCallback;

	constructor(db: Database.Database, onNodeInserted?: NodeIndexCallback) {
		this.#db = db;
		this.#onNodeInserted = onNodeInserted;
	}

	appendNode(input: AppendNodeInput): TimelineNode {
		assertNonEmptyString(input.storyId, "故事 id");
		if (!isTimelineRole(input.role)) {
			throw new Error(`楼层角色不合法：${String(input.role)}`);
		}
		if (typeof input.raw !== "string") {
			throw new Error("楼层原文必须是字符串");
		}
		if (input.parentId !== null) {
			assertNonEmptyString(input.parentId, "父节点 id");
		}
		if (!storyExists(this.#db, input.storyId)) {
			throw new Error(`故事不存在：${input.storyId}`);
		}
		if (input.parentId !== null) {
			const parent = this.getNode(input.parentId);
			if (!parent) {
				throw new Error(`父节点不存在：${input.parentId}`);
			}
			if (parent.storyId !== input.storyId) {
				throw new Error(
					`父节点 ${input.parentId} 属于另一个故事 ${parent.storyId}`,
				);
			}
		}
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "楼层 id");
		if (this.getNode(id)) {
			throw new Error(`楼层节点已存在：${id}`);
		}
		const createdAt = input.createdAt ?? new Date().toISOString();
		const insertNode = this.#db.prepare(
			`INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at)
			VALUES (?, ?, ?, ?, ?, ?)`,
		);
		const moveHead = this.#db.prepare(
			`UPDATE stories
			SET head_node_id = ?, head_revision = head_revision + 1
			WHERE id = ? AND head_revision = ?`,
		);
		return this.#db.transaction((): TimelineNode => {
			const current = this.#assertCas(input.storyId, input.cas);
			insertNode.run(
				id,
				input.storyId,
				input.parentId,
				input.role,
				input.raw,
				createdAt,
			);
			if (input.moveHead !== false) {
				const info = moveHead.run(id, input.storyId, current.headRevision);
				if (info.changes !== 1) {
					const latest = this.getHeadState(input.storyId);
					throw new CasConflictError({
						code: "CAS_CONFLICT",
						storyId: input.storyId,
						expectedHeadId: input.cas?.expectedHeadId ?? current.headNodeId,
						actualHeadId: latest.headNodeId,
						expectedRevision:
							input.cas?.expectedRevision ?? current.headRevision,
						actualRevision: latest.headRevision,
					});
				}
			}
			this.#onNodeInserted?.({
				id,
				storyId: input.storyId,
				raw: input.raw,
			});
			if (input.reasoningNative !== undefined || input.metadata !== undefined) {
				this.saveNodeMetadata({
					...(input.metadata ?? {}),
					nodeId: id,
					storyId: input.storyId,
					...(input.reasoningNative === undefined
						? {}
						: {
								reasoningSignature: extractReasoningSignature(
									input.reasoningNative,
								),
								native: input.reasoningNative,
							}),
					createdAt: input.metadata?.createdAt ?? createdAt,
				});
			}
			const node = this.getNode(id);
			if (!node) {
				throw new Error(`楼层节点写入后读取失败：${id}`);
			}
			return node;
		})();
	}

	getNode(id: string): TimelineNode | null {
		const row = this.#db
			.prepare(
				"SELECT id, story_id, parent_id, role, raw, created_at FROM nodes WHERE id = ?",
			)
			.get(id) as NodeRow | undefined;
		return row ? rowToNode(row) : null;
	}

	listStoryNodes(storyId: string): TimelineNode[] {
		assertNonEmptyString(storyId, "故事 id");
		if (!storyExists(this.#db, storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const rows = this.#db
			.prepare(
				`SELECT id, story_id, parent_id, role, raw, created_at
				FROM nodes
				WHERE story_id = ?
				ORDER BY created_at ASC, row_id ASC`,
			)
			.all(storyId) as NodeRow[];
		return rows.map(rowToNode);
	}

	listStoryNodeSummaries(storyId: string): StoryNodeSummary[] {
		assertNonEmptyString(storyId, "故事 id");
		if (!storyExists(this.#db, storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const rows = this.#db
			.prepare(
				`SELECT id, story_id, parent_id, role, substr(raw, 1, 160) AS snippet, created_at
				FROM nodes
				WHERE story_id = ?
				ORDER BY created_at ASC, row_id ASC`,
			)
			.all(storyId) as NodeSummaryRow[];
		return rows.map((row) => ({
			id: row.id,
			storyId: row.story_id,
			parentId: row.parent_id,
			role: row.role as TimelineRole,
			preview: formatNodePreview(row.snippet),
			createdAt: row.created_at,
		}));
	}

	countSiblingsForNodes(
		storyId: string,
		nodeIds: readonly string[],
	): ReadonlyMap<string, NodeSiblingMeta> {
		assertNonEmptyString(storyId, "故事 id");
		if (!storyExists(this.#db, storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const uniqueIds = [...new Set(nodeIds)];
		const result = new Map<string, NodeSiblingMeta>();
		if (uniqueIds.length === 0) return result;
		const requested = new Set(uniqueIds);
		const parentIds = new Set<string>();
		let hasNullParent = false;
		for (let i = 0; i < uniqueIds.length; i += 400) {
			const chunk = uniqueIds.slice(i, i + 400);
			const placeholders = chunk.map(() => "?").join(", ");
			const rows = this.#db
				.prepare(
					`SELECT parent_id FROM nodes WHERE story_id = ? AND id IN (${placeholders})`,
				)
				.all(storyId, ...chunk) as { readonly parent_id: string | null }[];
			for (const row of rows) {
				if (row.parent_id === null) hasNullParent = true;
				else parentIds.add(row.parent_id);
			}
		}
		const nonNullParents = [...parentIds];
		for (let i = 0; i < nonNullParents.length; i += 400) {
			const chunk = nonNullParents.slice(i, i + 400);
			const placeholders = chunk.map(() => "?").join(", ");
			const rows = this.#db
				.prepare(
					`SELECT id,
						ROW_NUMBER() OVER (PARTITION BY parent_id ORDER BY created_at ASC, row_id ASC) AS idx,
						COUNT(*) OVER (PARTITION BY parent_id) AS cnt
					FROM nodes
					WHERE story_id = ? AND parent_id IN (${placeholders})`,
				)
				.all(storyId, ...chunk) as {
				readonly id: string;
				readonly idx: number;
				readonly cnt: number;
			}[];
			for (const row of rows) {
				if (requested.has(row.id)) {
					result.set(row.id, { count: row.cnt, index: row.idx });
				}
			}
		}
		if (hasNullParent) {
			const rows = this.#db
				.prepare(
					`SELECT id,
						ROW_NUMBER() OVER (ORDER BY created_at ASC, row_id ASC) AS idx,
						COUNT(*) OVER () AS cnt
					FROM nodes
					WHERE story_id = ? AND parent_id IS NULL`,
				)
				.all(storyId) as {
				readonly id: string;
				readonly idx: number;
				readonly cnt: number;
			}[];
			for (const row of rows) {
				if (requested.has(row.id)) {
					result.set(row.id, { count: row.cnt, index: row.idx });
				}
			}
		}
		return result;
	}

	listNodeCandidates(
		nodeId: string,
		options: ListNodeCandidatesOptions = {},
	): NodeCandidatesPage {
		assertNonEmptyString(nodeId, "楼层节点 id");
		const anchor = this.#db
			.prepare("SELECT id, story_id, parent_id FROM nodes WHERE id = ?")
			.get(nodeId) as
			| {
					readonly id: string;
					readonly story_id: string;
					readonly parent_id: string | null;
			  }
			| undefined;
		if (!anchor) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const offset =
			typeof options.offset === "number" && Number.isFinite(options.offset)
				? Math.max(0, Math.floor(options.offset))
				: 0;
		const limit =
			typeof options.limit === "number" && Number.isFinite(options.limit)
				? Math.max(1, Math.min(50, Math.floor(options.limit)))
				: 10;
		const includeContent = options.includeContent === true;
		const headNodeId = this.getHeadState(anchor.story_id).headNodeId;
		const totalRow = (
			anchor.parent_id === null
				? this.#db
						.prepare(
							"SELECT COUNT(*) AS cnt FROM nodes WHERE story_id = ? AND parent_id IS NULL",
						)
						.get(anchor.story_id)
				: this.#db
						.prepare(
							"SELECT COUNT(*) AS cnt FROM nodes WHERE story_id = ? AND parent_id = ?",
						)
						.get(anchor.story_id, anchor.parent_id)
		) as { readonly cnt: number };
		const bodyCol = includeContent ? ", raw AS body" : "";
		const parentFilter =
			anchor.parent_id === null ? "parent_id IS NULL" : "parent_id = ?";
		const queryParams: unknown[] =
			anchor.parent_id === null
				? [anchor.story_id, limit, offset]
				: [anchor.story_id, anchor.parent_id, limit, offset];
		const rows = this.#db
			.prepare(
				`SELECT id, parent_id, role, created_at,
					substr(raw, 1, 160) AS snippet, length(raw) AS raw_length${bodyCol},
					(SELECT COUNT(*) FROM nodes AS c WHERE c.parent_id = nodes.id) AS child_count
				FROM nodes
				WHERE story_id = ? AND ${parentFilter}
				ORDER BY created_at ASC, row_id ASC
				LIMIT ? OFFSET ?`,
			)
			.all(...queryParams) as CandidateRow[];
		const leafStmt = this.#db.prepare(
			`WITH RECURSIVE sub(id, depth, created_at, row_id) AS (
				SELECT id, 0, created_at, row_id FROM nodes WHERE id = ?
				UNION ALL
				SELECT n.id, sub.depth + 1, n.created_at, n.row_id
				FROM nodes n JOIN sub ON n.parent_id = sub.id
			)
			SELECT id FROM sub
			WHERE NOT EXISTS (SELECT 1 FROM nodes c WHERE c.parent_id = sub.id)
			ORDER BY depth DESC, created_at DESC, row_id DESC
			LIMIT 1`,
		);
		const candidates = rows.map((row): NodeCandidateEntry => {
			const hasChildren = row.child_count > 0;
			const leafRow = hasChildren
				? (leafStmt.get(row.id) as { readonly id: string } | undefined)
				: undefined;
			return {
				id: row.id,
				parentId: row.parent_id,
				role: row.role as TimelineRole,
				createdAt: row.created_at,
				preview: formatNodePreview(row.snippet),
				charCount: row.raw_length,
				...(includeContent && row.body !== undefined
					? { content: row.body }
					: {}),
				hasChildren,
				childCount: row.child_count,
				latestLeafId: leafRow?.id ?? row.id,
				isHead: row.id === headNodeId,
			};
		});
		return {
			nodeId: anchor.id,
			parentId: anchor.parent_id,
			storyId: anchor.story_id,
			total: totalRow.cnt,
			offset,
			limit,
			candidates,
		};
	}

	getPathToNode(nodeId: string): TimelineNode[] {
		const rows = this.#db
			.prepare(
				`WITH RECURSIVE chain(id, story_id, parent_id, role, raw, created_at, depth) AS (
					SELECT id, story_id, parent_id, role, raw, created_at, 0
					FROM nodes
					WHERE id = ?
					UNION ALL
					SELECT n.id, n.story_id, n.parent_id, n.role, n.raw, n.created_at, chain.depth + 1
					FROM nodes n
					JOIN chain ON n.id = chain.parent_id
				)
				SELECT id, story_id, parent_id, role, raw, created_at
				FROM chain
				ORDER BY depth DESC`,
			)
			.all(nodeId) as NodeRow[];
		if (rows.length === 0) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const root = rows[0] as NodeRow;
		if (root.parent_id !== null) {
			throw new Error(`楼层树断裂：${root.id} 的父节点缺失`);
		}
		return rows.map(rowToNode);
	}

	/** 轻量路径元查询：仅返回 (id, storyId, parentId, role, createdAt)，不读入整条路径的正文。 */
	getPathMetaToNode(nodeId: string): PathNodeMeta[] {
		const rows = this.#db
			.prepare(
				`WITH RECURSIVE chain(id, story_id, parent_id, role, created_at, depth) AS (
					SELECT id, story_id, parent_id, role, created_at, 0
					FROM nodes
					WHERE id = ?
					UNION ALL
					SELECT n.id, n.story_id, n.parent_id, n.role, n.created_at, chain.depth + 1
					FROM nodes n
					JOIN chain ON n.id = chain.parent_id
				)
				SELECT id, story_id, parent_id, role, created_at
				FROM chain
				ORDER BY depth DESC`,
			)
			.all(nodeId) as PathNodeMetaRow[];
		if (rows.length === 0) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const root = rows[0] as PathNodeMetaRow;
		if (root.parent_id !== null) {
			throw new Error(`楼层树断裂：${root.id} 的父节点缺失`);
		}
		return rows.map(rowToPathNodeMeta);
	}

	/**
	 * 窄分页路径查询：先以轻 CTE 定位本页楼层 ID 范围，再仅按 ID 读取本页（≤200 行）完整节点。
	 */
	getPathPage(
		storyId: string,
		options: GetPathPageOptions = {},
	): StoryPathPage {
		assertNonEmptyString(storyId, "故事 id");
		if (!storyExists(this.#db, storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const limit =
			typeof options.limit === "number" && Number.isFinite(options.limit)
				? Math.max(1, Math.min(200, Math.floor(options.limit)))
				: 60;
		const headState = this.getHeadState(storyId);
		const anchorId =
			options.nodeId !== undefined && options.nodeId !== null
				? options.nodeId
				: headState.headNodeId;
		if (anchorId === null) {
			if (options.before !== undefined && options.before !== null) {
				throw new Error(`楼层节点不在锚点路径上：${options.before}`);
			}
			if (options.around !== undefined && options.around !== null) {
				throw new Error(`楼层节点不在锚点路径上：${options.around}`);
			}
			return {
				nodes: [],
				hasMore: false,
				hasMoreAfter: false,
				totalFloors: 0,
				startFloorNo: 1,
			};
		}
		const meta = this.getPathMetaToNode(anchorId);
		const anchorMeta = meta[meta.length - 1];
		if (anchorMeta !== undefined && anchorMeta.storyId !== storyId) {
			throw new Error(
				`楼层节点 ${anchorId} 属于另一个故事 ${anchorMeta.storyId}`,
			);
		}
		let pageStart: number;
		let pageEnd: number;
		if (options.around !== undefined && options.around !== null) {
			const idx = meta.findIndex((item) => item.id === options.around);
			if (idx < 0) {
				throw new Error(`楼层节点不在锚点路径上：${options.around}`);
			}
			const half = Math.floor(limit / 2);
			pageStart = Math.max(0, idx - half);
			pageEnd = Math.min(meta.length, pageStart + limit);
			pageStart = Math.max(0, pageEnd - limit);
		} else {
			pageEnd = meta.length;
			if (options.before !== undefined && options.before !== null) {
				const idx = meta.findIndex((item) => item.id === options.before);
				if (idx < 0) {
					throw new Error(`楼层节点不在锚点路径上：${options.before}`);
				}
				pageEnd = idx;
			}
			pageStart = Math.max(0, pageEnd - limit);
		}
		const hasMoreAfter = pageEnd < meta.length;
		const pageIds = meta.slice(pageStart, pageEnd).map((item) => item.id);
		if (pageIds.length === 0) {
			return {
				nodes: [],
				hasMore: pageStart > 0,
				hasMoreAfter,
				totalFloors: meta.length,
				startFloorNo: pageStart + 1,
			};
		}
		const byId = new Map<string, TimelineNode>();
		for (let i = 0; i < pageIds.length; i += 400) {
			const chunk = pageIds.slice(i, i + 400);
			const placeholders = chunk.map(() => "?").join(", ");
			const rows = this.#db
				.prepare(
					`SELECT id, story_id, parent_id, role, raw, created_at
					FROM nodes
					WHERE id IN (${placeholders})`,
				)
				.all(...chunk) as NodeRow[];
			for (const row of rows) {
				byId.set(row.id, rowToNode(row));
			}
		}
		const nodes: TimelineNode[] = [];
		for (const id of pageIds) {
			const node = byId.get(id);
			if (node !== undefined) nodes.push(node);
		}
		return {
			nodes,
			hasMore: pageStart > 0,
			hasMoreAfter,
			totalFloors: meta.length,
			startFloorNo: pageStart + 1,
		};
	}

	/** 按角色统计故事楼层数（走 idx_nodes_story_role 覆盖索引，不扫描正文）。 */
	countStoryNodesByRole(storyId: string, role: TimelineRole): number {
		assertNonEmptyString(storyId, "故事 id");
		if (!isTimelineRole(role)) {
			throw new Error(`楼层角色不合法：${String(role)}`);
		}
		if (!storyExists(this.#db, storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const row = this.#db
			.prepare(
				"SELECT COUNT(*) AS count FROM nodes WHERE story_id = ? AND role = ?",
			)
			.get(storyId, role) as { readonly count: number };
		return row.count;
	}

	getHeadState(storyId: string): StoryHeadState {
		assertNonEmptyString(storyId, "故事 id");
		const row = this.#db
			.prepare("SELECT head_node_id, head_revision FROM stories WHERE id = ?")
			.get(storyId) as StoryHeadRow | undefined;
		if (row === undefined) {
			throw new Error(`故事不存在：${storyId}`);
		}
		return {
			storyId,
			headNodeId: row.head_node_id,
			headRevision: row.head_revision,
		};
	}

	getHead(storyId: string): TimelineNode | null {
		const state = this.getHeadState(storyId);
		if (state.headNodeId === null) return null;
		const node = this.getNode(state.headNodeId);
		if (!node) {
			throw new Error(
				`楼层树断裂：故事 ${storyId} 的 head 节点 ${state.headNodeId} 缺失`,
			);
		}
		return node;
	}

	setHead(storyId: string, nodeId: string, cas?: HeadCasGuard): TimelineNode {
		assertNonEmptyString(storyId, "故事 id");
		assertNonEmptyString(nodeId, "楼层节点 id");
		if (!storyExists(this.#db, storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const node = this.getNode(nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		if (node.storyId !== storyId) {
			throw new Error(`楼层节点 ${nodeId} 属于另一个故事 ${node.storyId}`);
		}
		return this.#db.transaction((): TimelineNode => {
			const current = this.#assertCas(storyId, cas);
			const info = this.#db
				.prepare(
					`UPDATE stories
					SET head_node_id = ?, head_revision = head_revision + 1
					WHERE id = ? AND head_revision = ?`,
				)
				.run(nodeId, storyId, current.headRevision);
			if (info.changes !== 1) {
				const latest = this.getHeadState(storyId);
				throw new CasConflictError({
					code: "CAS_CONFLICT",
					storyId,
					expectedHeadId: cas?.expectedHeadId ?? current.headNodeId,
					actualHeadId: latest.headNodeId,
					expectedRevision: cas?.expectedRevision ?? current.headRevision,
					actualRevision: latest.headRevision,
				});
			}
			return node;
		})();
	}

	getPathToHead(storyId: string): TimelineNode[] {
		const head = this.getHead(storyId);
		return head === null ? [] : this.getPathToNode(head.id);
	}

	swipeNode(nodeId: string, raw: string, cas?: HeadCasGuard): TimelineNode {
		return this.#db.transaction((): TimelineNode => {
			const node = this.#appendSibling(nodeId, raw, cas);
			const payload = assertPreferencePayload("swipe", {
				abandonedNodeId: nodeId,
				acceptedNodeId: node.id,
			});
			this.#db
				.prepare(
					`INSERT INTO preference_events (id, story_id, node_id, kind, payload, created_at)
					VALUES (?, ?, ?, ?, ?, ?)`,
				)
				.run(
					randomUUID(),
					node.storyId,
					node.id,
					"swipe",
					JSON.stringify(payload),
					node.createdAt,
				);
			return node;
		})();
	}

	appendReplyVariant(nodeId: string, raw: string): TimelineNode {
		assertNonEmptyString(nodeId, "楼层节点 id");
		if (typeof raw !== "string" || raw.trim().length === 0) {
			throw new Error("回复版本的原文必须是非空字符串");
		}
		const original = this.getNode(nodeId);
		if (!original) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		return this.appendNode({
			storyId: original.storyId,
			parentId: original.parentId,
			role: original.role,
			raw,
			moveHead: false,
		});
	}

	editNode(nodeId: string, raw: string, cas?: HeadCasGuard): TimelineNode {
		return this.#db.transaction((): TimelineNode => {
			const node = this.#appendSibling(nodeId, raw, cas);
			const payload = assertPreferencePayload("edit", {
				beforeNodeId: nodeId,
				afterNodeId: node.id,
			});
			this.#db
				.prepare(
					`INSERT INTO preference_events (id, story_id, node_id, kind, payload, created_at)
					VALUES (?, ?, ?, ?, ?, ?)`,
				)
				.run(
					randomUUID(),
					node.storyId,
					node.id,
					"edit",
					JSON.stringify(payload),
					node.createdAt,
				);
			return node;
		})();
	}

	isNodeConfirmed(nodeId: string): boolean {
		if (!this.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const row = this.#db
			.prepare("SELECT 1 AS present FROM nodes WHERE parent_id = ? LIMIT 1")
			.get(nodeId) as { readonly present: number } | undefined;
		return row !== undefined;
	}

	countConfirmedAssistantNodesOnPath(nodeId: string): number {
		assertNonEmptyString(nodeId, "楼层节点 id");
		if (!this.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const row = this.#db
			.prepare(
				`WITH RECURSIVE path(node_id) AS (
					SELECT id FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id
					FROM path JOIN nodes ON nodes.id = path.node_id
					WHERE nodes.parent_id IS NOT NULL
				)
				SELECT COUNT(*) AS count
				FROM path
				JOIN nodes ON nodes.id = path.node_id
				WHERE nodes.role = 'assistant'
					AND EXISTS (
						SELECT 1 FROM nodes AS child WHERE child.parent_id = nodes.id
					)`,
			)
			.get(nodeId) as { readonly count: number };
		return row.count;
	}

	/** 写入楼层独立推理签名及创作元数据（落 node_metadata 表，绝不改写 nodes 表）。 */
	saveNodeMetadata(input: SaveNodeMetadataInput): NodeReasoningMetadata {
		return saveNodeMetadataRecord(this.#db, (id) => this.getNode(id), input);
	}

	getNodeMetadata(nodeId: string): NodeReasoningMetadata | null {
		return getNodeMetadataRecord(this.#db, nodeId);
	}

	listNodeMetadataForNodes(
		nodeIds: readonly string[],
	): ReadonlyMap<string, NodeReasoningMetadata> {
		return listNodeMetadataRecordsForNodes(this.#db, nodeIds);
	}

	#assertCas(storyId: string, cas?: HeadCasGuard): StoryHeadState {
		const current = this.getHeadState(storyId);
		if (cas === undefined) return current;
		const headMismatch =
			cas.expectedHeadId !== undefined &&
			cas.expectedHeadId !== current.headNodeId;
		const revisionMismatch =
			cas.expectedRevision !== undefined &&
			cas.expectedRevision !== current.headRevision;
		if (headMismatch || revisionMismatch) {
			throw new CasConflictError({
				code: "CAS_CONFLICT",
				storyId,
				...(cas.expectedHeadId === undefined
					? {}
					: { expectedHeadId: cas.expectedHeadId }),
				actualHeadId: current.headNodeId,
				...(cas.expectedRevision === undefined
					? {}
					: { expectedRevision: cas.expectedRevision }),
				actualRevision: current.headRevision,
			});
		}
		return current;
	}

	#appendSibling(
		nodeId: string,
		raw: string,
		cas?: HeadCasGuard,
	): TimelineNode {
		assertNonEmptyString(nodeId, "楼层节点 id");
		if (typeof raw !== "string" || raw.length === 0) {
			throw new Error("新建楼层的原文必须是非空字符串");
		}
		const original = this.getNode(nodeId);
		if (!original) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		return this.appendNode({
			storyId: original.storyId,
			parentId: original.parentId,
			role: original.role,
			raw,
			...(cas === undefined ? {} : { cas }),
		});
	}
}
