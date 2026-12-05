// StoryStore 的领域仓储：偏好记录与分块索引回调；楼层树核心 CRUD 已迁入 SqliteNodesPort。
import { randomUUID } from "node:crypto";
import type { AppendNodeInput } from "../../domain/ports.js";
import {
	type CardDecisionPreferencePayload,
	type EditPreferencePayload,
	type ListPreferenceEventsOptions,
	type NewPreferenceEventInput,
	type PreferenceEvent,
	type PreferenceEventKind,
	type PreferenceEventPayload,
	type SwipePreferencePayload,
	assertPreferencePayload,
	isPreferenceEventKind,
} from "../../domain/preferences.js";
import {
	chunkText,
	chunkTextByParent,
	extractCjkBigrams,
	normalizeRetrievalText,
} from "../../domain/retrieval.js";
import { StoreRepo } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

export type { AppendNodeInput };

interface PreferenceEventRow {
	readonly id: string;
	readonly story_id: string;
	readonly node_id: string;
	readonly kind: string;
	readonly payload: string;
	readonly created_at: string;
}

function rowToPreferenceEvent(row: PreferenceEventRow): PreferenceEvent {
	if (!isPreferenceEventKind(row.kind)) {
		throw new Error(`偏好记录 ${row.id} 的种类不合法：${row.kind}`);
	}
	const rawPayload: unknown = JSON.parse(row.payload);
	return {
		id: row.id,
		storyId: row.story_id,
		nodeId: row.node_id,
		kind: row.kind,
		payload: assertPreferencePayload(
			row.kind,
			rawPayload,
			`偏好记录 ${row.id} 的载荷`,
		),
		createdAt: row.created_at,
	};
}

export class NodesRepo extends StoreRepo {
	/**
	 * 追加一条偏好信号。只写本表，不进入剧情上下文、预算、检索与导演。
	 * 与对应操作放在同一个事务里，任一步失败时操作与记录一起回滚。
	 */
	recordPreference(input: NewPreferenceEventInput): PreferenceEvent {
		assertNonEmptyString(input.storyId, "偏好记录的故事 id");
		assertNonEmptyString(input.nodeId, "偏好记录的楼层 id");
		if (!this.storyExists(input.storyId)) {
			throw new Error(`故事不存在：${input.storyId}`);
		}
		if (!isPreferenceEventKind(input.kind)) {
			throw new Error(`偏好记录的种类不合法：${String(input.kind)}`);
		}
		const node = this.deps.nodes.getNode(input.nodeId);
		if (!node) {
			throw new Error(`偏好记录的楼层不存在：${input.nodeId}`);
		}
		if (node.storyId !== input.storyId) {
			throw new Error(
				`偏好记录的 storyId 与楼层所属故事不一致：${input.storyId}`,
			);
		}
		const payload = assertPreferencePayload(input.kind, input.payload);
		this.#assertPreferenceReferences(
			input.kind,
			input.storyId,
			input.nodeId,
			payload,
		);
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "偏好记录 id");
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "偏好记录时间");
		this.db
			.prepare(
				`INSERT INTO preference_events (id, story_id, node_id, kind, payload, created_at)
				VALUES (?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				input.storyId,
				input.nodeId,
				input.kind,
				JSON.stringify(payload),
				createdAt,
			);
		return {
			id,
			storyId: input.storyId,
			nodeId: input.nodeId,
			kind: input.kind,
			payload,
			createdAt,
		};
	}

	/** 按创建顺序列出故事的偏好记录，可以按种类过滤。 */
	listPreferenceEvents(
		storyId: string,
		options: ListPreferenceEventsOptions = {},
	): PreferenceEvent[] {
		assertNonEmptyString(storyId, "偏好记录的故事 id");
		if (!this.storyExists(storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const kind = options.kind;
		if (kind !== undefined && !isPreferenceEventKind(kind)) {
			throw new Error(`偏好记录的种类不合法：${String(kind)}`);
		}
		const rows =
			kind === undefined
				? (this.db
						.prepare(
							`SELECT * FROM preference_events
							WHERE story_id = ?
							ORDER BY created_at ASC, rowid ASC`,
						)
						.all(storyId) as PreferenceEventRow[])
				: (this.db
						.prepare(
							`SELECT * FROM preference_events
							WHERE story_id = ? AND kind = ?
							ORDER BY created_at ASC, rowid ASC`,
						)
						.all(storyId, kind) as PreferenceEventRow[]);
		return rows.map(rowToPreferenceEvent);
	}

	#assertPreferenceReferences(
		kind: PreferenceEventKind,
		storyId: string,
		nodeId: string,
		payload: PreferenceEventPayload,
	): void {
		if (kind === "swipe") {
			const { abandonedNodeId, acceptedNodeId } =
				payload as SwipePreferencePayload;
			if (acceptedNodeId !== nodeId) {
				throw new Error(
					`swipe 的 acceptedNodeId ${acceptedNodeId} 必须等于记录的所在楼层 ${nodeId}`,
				);
			}
			this.#assertPreferenceNodeInStory(
				abandonedNodeId,
				storyId,
				"被放弃的楼层",
			);
		} else if (kind === "edit") {
			const { beforeNodeId, afterNodeId } = payload as EditPreferencePayload;
			if (afterNodeId !== nodeId) {
				throw new Error(
					`edit 的 afterNodeId ${afterNodeId} 必须等于记录的所在楼层 ${nodeId}`,
				);
			}
			this.#assertPreferenceNodeInStory(beforeNodeId, storyId, "编辑前的楼层");
		} else if (kind === "card_decision") {
			const { cardId } = payload as CardDecisionPreferencePayload;
			const card = this.deps.cross.getLedgerChangeCard(cardId);
			if (card === null) {
				throw new Error(`变更卡不存在：${cardId}`);
			}
			if (card.storyId !== storyId) {
				throw new Error(`变更卡 ${cardId} 属于另一个故事 ${card.storyId}`);
			}
			if (card.sourceNodeId !== nodeId) {
				throw new Error(
					`card_decision 的所在楼层 ${nodeId} 必须与变更卡的来源楼层 ${card.sourceNodeId} 一致`,
				);
			}
		}
	}

	#assertPreferenceNodeInStory(
		nodeId: string,
		storyId: string,
		label: string,
	): void {
		const node = this.deps.nodes.getNode(nodeId);
		if (!node) {
			throw new Error(`${label}不存在：${nodeId}`);
		}
		if (node.storyId !== storyId) {
			throw new Error(`${label} ${nodeId} 属于另一个故事 ${node.storyId}`);
		}
	}

	/** 把楼层的原文切成检索块并写入 FTS；已存在的块由唯一约束挡住，可重复调用。 */
	indexNodeChunks(node: {
		readonly id: string;
		readonly storyId: string;
		readonly raw: string;
	}): void {
		const insertChunk = this.db.prepare(
			`INSERT INTO chunks (story_id, node_id, ordinal, text, parent_ordinal, parent_text)
			VALUES (?, ?, ?, ?, ?, ?)
			ON CONFLICT (node_id, ordinal) DO NOTHING`,
		);
		const insertText = this.db.prepare(
			`INSERT INTO chunks_fts (rowid, text, node_id, story_id)
			VALUES (?, ?, ?, ?)`,
		);
		const insertBigram = this.db.prepare(
			`INSERT INTO chunks_fts_bigram (rowid, bigrams, node_id, story_id)
			VALUES (?, ?, ?, ?)`,
		);
		const fragments =
			this.deps.chunkStrategy === "parent-child"
				? chunkTextByParent(node.raw)
				: chunkText(node.raw).map((text) => ({
						parentOrdinal: null,
						parentText: null,
						text,
					}));
		for (const [ordinal, fragment] of fragments.entries()) {
			const normalized = normalizeRetrievalText(fragment.text);
			if (normalized === "") continue;
			const info = insertChunk.run(
				node.storyId,
				node.id,
				ordinal,
				fragment.text,
				fragment.parentOrdinal,
				fragment.parentText,
			);
			if (info.changes !== 1) continue;
			insertText.run(info.lastInsertRowid, normalized, node.id, node.storyId);
			const bigrams = extractCjkBigrams(normalized);
			if (bigrams.length > 0) {
				insertBigram.run(
					info.lastInsertRowid,
					bigrams.join(" "),
					node.id,
					node.storyId,
				);
			}
		}
	}
}
