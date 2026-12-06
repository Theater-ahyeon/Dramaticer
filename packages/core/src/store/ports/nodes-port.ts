import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
	CasConflictError,
	type HeadCasGuard,
	type NodeReasoningMetadata,
	type NodeRewriteRange,
	type NodeTurnKind,
	type SaveNodeMetadataInput,
	type StoryHeadState,
} from "../../domain/cas.js";
import {
	type LlmAssistantNative,
	extractReasoningSignature,
} from "../../domain/llm.js";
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
import { isJsonObject } from "../../json.js";
import type { TimelineNode, TimelineRole } from "../../timeline.js";
import { assertNonEmptyString } from "../repos/shared.js";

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

interface StoryHeadRow {
	readonly head_node_id: string | null;
	readonly head_revision: number;
}

interface NodeMetadataRow {
	readonly node_id: string;
	readonly story_id: string;
	readonly reasoning_signature: string | null;
	readonly native_content: string | null;
	readonly ooc_directive: string | null;
	readonly turn_kind: string;
	readonly rewrite_source_node_id: string | null;
	readonly rewrite_range_json: string | null;
	readonly created_at: string;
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

function parseNativeContent(
	raw: string | null,
	nodeId: string,
): LlmAssistantNative | null {
	if (raw === null) return null;
	const parsed: unknown = JSON.parse(raw);
	if (
		!isJsonObject(parsed) ||
		!Array.isArray(parsed.content) ||
		!parsed.content.every((part) => isJsonObject(part))
	) {
		throw new Error(`楼层 ${nodeId} 的原生推理元数据格式非法`);
	}
	return { content: parsed.content };
}

function parseTurnKind(value: unknown): NodeTurnKind {
	return value === "director_cue" ? "director_cue" : "normal";
}

function parseRewriteRange(
	raw: string | null,
	nodeId: string,
): NodeRewriteRange | null {
	if (raw === null) return null;
	const parsed: unknown = JSON.parse(raw);
	if (
		!isJsonObject(parsed) ||
		typeof parsed.start !== "number" ||
		typeof parsed.end !== "number" ||
		(parsed.mode !== "replace" && parsed.mode !== "truncate_continue")
	) {
		throw new Error(`楼层 ${nodeId} 的局部重写范围元数据格式非法`);
	}
	return {
		start: parsed.start,
		end: parsed.end,
		mode: parsed.mode,
	};
}

function rowToNodeMetadata(row: NodeMetadataRow): NodeReasoningMetadata {
	const native = parseNativeContent(row.native_content, row.node_id);
	const rewriteRange = parseRewriteRange(row.rewrite_range_json, row.node_id);
	const turnKind = parseTurnKind(row.turn_kind);
	return {
		nodeId: row.node_id,
		storyId: row.story_id,
		reasoningSignature: row.reasoning_signature,
		...(native === null ? {} : { native }),
		...(row.ooc_directive === null ? {} : { oocDirective: row.ooc_directive }),
		...(turnKind === "normal" ? {} : { turnKind }),
		...(row.rewrite_source_node_id === null
			? {}
			: { rewriteSourceNodeId: row.rewrite_source_node_id }),
		...(rewriteRange === null ? {} : { rewriteRange }),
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
		assertNonEmptyString(input.nodeId, "楼层节点 id");
		assertNonEmptyString(input.storyId, "故事 id");
		const node = this.getNode(input.nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${input.nodeId}`);
		}
		if (node.storyId !== input.storyId) {
			throw new Error(
				`楼层元数据 storyId ${input.storyId} 与楼层所属故事 ${node.storyId} 不一致`,
			);
		}
		const existing = this.getNodeMetadata(input.nodeId);
		const reasoningSignature =
			input.reasoningSignature === undefined
				? (existing?.reasoningSignature ?? null)
				: input.reasoningSignature === null ||
						input.reasoningSignature.length === 0
					? null
					: input.reasoningSignature;
		const native =
			input.native === undefined ? (existing?.native ?? null) : input.native;
		const oocDirective =
			input.oocDirective === undefined
				? (existing?.oocDirective ?? null)
				: input.oocDirective === null || input.oocDirective.trim().length === 0
					? null
					: input.oocDirective.trim();
		const turnKind: NodeTurnKind =
			input.turnKind === undefined
				? (existing?.turnKind ?? "normal")
				: parseTurnKind(input.turnKind);
		const rewriteSourceNodeId =
			input.rewriteSourceNodeId === undefined
				? (existing?.rewriteSourceNodeId ?? null)
				: input.rewriteSourceNodeId;
		const rewriteRange =
			input.rewriteRange === undefined
				? (existing?.rewriteRange ?? null)
				: input.rewriteRange;
		const createdAt =
			existing?.createdAt ?? input.createdAt ?? new Date().toISOString();
		this.#db
			.prepare(
				`INSERT INTO node_metadata (
					node_id,
					story_id,
					reasoning_signature,
					native_content,
					ooc_directive,
					turn_kind,
					rewrite_source_node_id,
					rewrite_range_json,
					created_at
				)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(node_id) DO UPDATE SET
					reasoning_signature = excluded.reasoning_signature,
					native_content = excluded.native_content,
					ooc_directive = excluded.ooc_directive,
					turn_kind = excluded.turn_kind,
					rewrite_source_node_id = excluded.rewrite_source_node_id,
					rewrite_range_json = excluded.rewrite_range_json`,
			)
			.run(
				input.nodeId,
				input.storyId,
				reasoningSignature,
				native === null ? null : JSON.stringify(native),
				oocDirective,
				turnKind,
				rewriteSourceNodeId,
				rewriteRange === null ? null : JSON.stringify(rewriteRange),
				createdAt,
			);
		return {
			nodeId: input.nodeId,
			storyId: input.storyId,
			reasoningSignature,
			...(native === null ? {} : { native }),
			...(oocDirective === null ? {} : { oocDirective }),
			...(turnKind === "normal" ? {} : { turnKind }),
			...(rewriteSourceNodeId === null ? {} : { rewriteSourceNodeId }),
			...(rewriteRange === null ? {} : { rewriteRange }),
			createdAt,
		};
	}

	getNodeMetadata(nodeId: string): NodeReasoningMetadata | null {
		assertNonEmptyString(nodeId, "楼层节点 id");
		const row = this.#db
			.prepare(
				`SELECT node_id, story_id, reasoning_signature, native_content,
					ooc_directive, turn_kind, rewrite_source_node_id,
					rewrite_range_json, created_at
				FROM node_metadata WHERE node_id = ?`,
			)
			.get(nodeId) as NodeMetadataRow | undefined;
		return row === undefined ? null : rowToNodeMetadata(row);
	}

	listNodeMetadataForNodes(
		nodeIds: readonly string[],
	): ReadonlyMap<string, NodeReasoningMetadata> {
		const uniqueIds = [...new Set(nodeIds)];
		const result = new Map<string, NodeReasoningMetadata>();
		if (uniqueIds.length === 0) return result;
		for (let i = 0; i < uniqueIds.length; i += 400) {
			const chunk = uniqueIds.slice(i, i + 400);
			const placeholders = chunk.map(() => "?").join(", ");
			const rows = this.#db
				.prepare(
					`SELECT node_id, story_id, reasoning_signature, native_content,
						ooc_directive, turn_kind, rewrite_source_node_id,
						rewrite_range_json, created_at
					FROM node_metadata WHERE node_id IN (${placeholders})`,
				)
				.all(...chunk) as NodeMetadataRow[];
			for (const row of rows) {
				result.set(row.node_id, rowToNodeMetadata(row));
			}
		}
		return result;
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
