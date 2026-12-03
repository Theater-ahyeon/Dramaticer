import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
	CasConflictError,
	type HeadCasGuard,
	type NodeReasoningMetadata,
	type SaveNodeMetadataInput,
	type StoryHeadState,
} from "../../domain/cas.js";
import {
	type LlmAssistantNative,
	extractReasoningSignature,
} from "../../domain/llm.js";
import type {
	AppendNodeInput,
	NodeIndexCallback,
	NodesPort,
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

interface StoryHeadRow {
	readonly head_node_id: string | null;
	readonly head_revision: number;
}

interface NodeMetadataRow {
	readonly node_id: string;
	readonly story_id: string;
	readonly reasoning_signature: string | null;
	readonly native_content: string | null;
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
			if (input.reasoningNative !== undefined) {
				this.saveNodeMetadata({
					nodeId: id,
					storyId: input.storyId,
					reasoningSignature: extractReasoningSignature(input.reasoningNative),
					native: input.reasoningNative,
					createdAt,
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

	getPathToNode(nodeId: string): TimelineNode[] {
		const start = this.getNode(nodeId);
		if (!start) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const path: TimelineNode[] = [start];
		let current = start;
		while (current.parentId !== null) {
			const parent = this.getNode(current.parentId);
			if (!parent) {
				throw new Error(`楼层树断裂：${current.id} 的父节点缺失`);
			}
			path.push(parent);
			current = parent;
		}
		return path.reverse();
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

	/** 写入楼层独立推理签名元数据（落 node_metadata 表，绝不改写 nodes 表）。 */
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
		const reasoningSignature =
			input.reasoningSignature === undefined ||
			input.reasoningSignature === null ||
			input.reasoningSignature.length === 0
				? null
				: input.reasoningSignature;
		const native = input.native ?? null;
		const createdAt = input.createdAt ?? new Date().toISOString();
		this.#db
			.prepare(
				`INSERT INTO node_metadata (node_id, story_id, reasoning_signature, native_content, created_at)
				VALUES (?, ?, ?, ?, ?)`,
			)
			.run(
				input.nodeId,
				input.storyId,
				reasoningSignature,
				native === null ? null : JSON.stringify(native),
				createdAt,
			);
		return {
			nodeId: input.nodeId,
			storyId: input.storyId,
			reasoningSignature,
			...(native === null ? {} : { native }),
			createdAt,
		};
	}

	getNodeMetadata(nodeId: string): NodeReasoningMetadata | null {
		assertNonEmptyString(nodeId, "楼层节点 id");
		const row = this.#db
			.prepare(
				`SELECT node_id, story_id, reasoning_signature, native_content, created_at
				FROM node_metadata WHERE node_id = ?`,
			)
			.get(nodeId) as NodeMetadataRow | undefined;
		if (row === undefined) return null;
		const native = parseNativeContent(row.native_content, row.node_id);
		return {
			nodeId: row.node_id,
			storyId: row.story_id,
			reasoningSignature: row.reasoning_signature,
			...(native === null ? {} : { native }),
			createdAt: row.created_at,
		};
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
