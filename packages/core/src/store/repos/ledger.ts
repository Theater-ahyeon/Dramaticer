import {
	LEDGER_CHANGE_CARD_SOURCES,
	LEDGER_CHANGE_CARD_STATUSES,
	type LedgerChangeCard,
	type LedgerChangeCardSource,
	type LedgerChangeCardStatus,
	type LedgerSettlement,
	type NewLedgerChangeCardInput,
	type NewLedgerSettlement,
	assertLedgerBeforeEntries,
	assertLedgerChangeCardDiffs,
	assertLedgerRepairs,
	isLedgerChangeCardStatus,
} from "../../domain/ledger-records.js";
// StoryStore 的领域仓储：结算记录与变更卡；状态 diff、状态快照与玩家修改已迁入规范窄端口。
import { LEDGER_SOURCES, type LedgerSource } from "../../domain/ledger.js";
import { StoreRepo } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

interface LedgerSettlementRow {
	readonly node_id: string;
	readonly story_id: string;
	readonly source: string;
	readonly added_count: number;
	readonly repairs: string;
	readonly created_at: string;
}

interface LedgerChangeCardRow {
	readonly id: string;
	readonly story_id: string;
	readonly source: string;
	readonly assistant_conversation_id: string | null;
	readonly source_node_id: string;
	readonly text: string;
	readonly diffs: string;
	readonly before: string;
	readonly status: string;
	readonly rejection_reason: string | null;
	readonly created_at: string;
	readonly decided_at: string | null;
}

function rowToLedgerSettlement(row: LedgerSettlementRow): LedgerSettlement {
	if (!(LEDGER_SOURCES as readonly string[]).includes(row.source)) {
		throw new Error(`楼层 ${row.node_id} 的结算来源不合法：${row.source}`);
	}
	const rawRepairs: unknown = JSON.parse(row.repairs);
	return {
		nodeId: row.node_id,
		storyId: row.story_id,
		source: row.source as LedgerSource,
		addedCount: row.added_count,
		repairs: assertLedgerRepairs(rawRepairs, `楼层 ${row.node_id} 的结算记录`),
		createdAt: row.created_at,
	};
}

function rowToLedgerChangeCard(row: LedgerChangeCardRow): LedgerChangeCard {
	if (!(LEDGER_CHANGE_CARD_SOURCES as readonly string[]).includes(row.source)) {
		throw new Error(`变更卡 ${row.id} 的来源不合法：${row.source}`);
	}
	if (!isLedgerChangeCardStatus(row.status)) {
		throw new Error(`变更卡 ${row.id} 的状态不合法：${row.status}`);
	}
	const rawDiffs: unknown = JSON.parse(row.diffs);
	const diffs = assertLedgerChangeCardDiffs(
		rawDiffs,
		`变更卡 ${row.id} 的 diffs`,
	);
	const rawBefore: unknown = JSON.parse(row.before);
	return {
		id: row.id,
		storyId: row.story_id,
		source: row.source as LedgerChangeCardSource,
		assistantConversationId: row.assistant_conversation_id,
		sourceNodeId: row.source_node_id,
		text: row.text,
		diffs,
		before: assertLedgerBeforeEntries(
			rawBefore,
			diffs,
			`变更卡 ${row.id} 的 before`,
		),
		status: row.status,
		rejectionReason: row.rejection_reason,
		createdAt: row.created_at,
		decidedAt: row.decided_at,
	};
}

export class LedgerRepo extends StoreRepo {
	/** 记录一个楼层的结算结果；同一楼层只允许结算一次。 */
	recordLedgerSettlement(input: NewLedgerSettlement): LedgerSettlement {
		return this.#saveLedgerSettlement(input, false);
	}

	/** 原子重放提交专用：写入或更新楼层结算结果。 */
	upsertLedgerSettlement(input: NewLedgerSettlement): LedgerSettlement {
		return this.#saveLedgerSettlement(input, true);
	}

	#saveLedgerSettlement(
		input: NewLedgerSettlement,
		allowOverwrite: boolean,
	): LedgerSettlement {
		assertNonEmptyString(input.nodeId, "结算记录的楼层 id");
		assertNonEmptyString(input.storyId, "结算记录的故事 id");
		const node = this.deps.nodes.getNode(input.nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${input.nodeId}`);
		}
		if (node.storyId !== input.storyId) {
			throw new Error(
				`结算记录的 storyId 与楼层所属故事不一致：${input.storyId}`,
			);
		}
		if (!(LEDGER_SOURCES as readonly string[]).includes(input.source)) {
			throw new Error(
				`结算记录的来源只能是 ${LEDGER_SOURCES.join("、")}，收到 ${JSON.stringify(input.source)}`,
			);
		}
		if (!Number.isInteger(input.addedCount) || input.addedCount < 0) {
			throw new Error("结算记录的新增条数必须是非负整数");
		}
		const repairs = assertLedgerRepairs(input.repairs, `楼层 ${input.nodeId}`);
		if (!allowOverwrite && this.getLedgerSettlement(input.nodeId) !== null) {
			throw new Error(`楼层 ${input.nodeId} 已经结算过`);
		}
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "结算记录的创建时间");
		this.db
			.prepare(
				`INSERT INTO ledger_settlements
					(node_id, story_id, source, added_count, repairs, created_at)
				VALUES (?, ?, ?, ?, ?, ?)
				ON CONFLICT (node_id) DO UPDATE SET
					source = excluded.source,
					added_count = excluded.added_count,
					repairs = excluded.repairs,
					created_at = excluded.created_at`,
			)
			.run(
				input.nodeId,
				input.storyId,
				input.source,
				input.addedCount,
				JSON.stringify(repairs),
				createdAt,
			);
		return {
			nodeId: input.nodeId,
			storyId: input.storyId,
			source: input.source,
			addedCount: input.addedCount,
			repairs,
			createdAt,
		};
	}

	/** 读取某个楼层的结算结果；没有结算过时返回 null。 */
	getLedgerSettlement(nodeId: string): LedgerSettlement | null {
		if (!this.deps.nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const row = this.db
			.prepare("SELECT * FROM ledger_settlements WHERE node_id = ?")
			.get(nodeId) as LedgerSettlementRow | undefined;
		return row === undefined ? null : rowToLedgerSettlement(row);
	}

	/** 按创建顺序列出故事的结算记录。 */
	listLedgerSettlements(storyId: string): LedgerSettlement[] {
		assertNonEmptyString(storyId, "结算记录的故事 id");
		if (!this.storyExists(storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const rows = this.db
			.prepare(
				`SELECT * FROM ledger_settlements
				WHERE story_id = ?
				ORDER BY created_at ASC, node_id ASC`,
			)
			.all(storyId) as LedgerSettlementRow[];
		return rows.map(rowToLedgerSettlement);
	}

	/**
	 * 沿当前路径取最多 limit 个已落定、尚未结算的助手楼层，按从旧到新排列。
	 * 已落定指正文生成完成；中止保存的部分正文不算。
	 */
	listUnsettledSettledAssistantNodes(storyId: string, limit: number): string[] {
		assertNonEmptyString(storyId, "故事 id");
		if (!this.storyExists(storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		if (!Number.isInteger(limit) || limit < 1) {
			throw new Error("结算窗口的楼层数必须是正整数");
		}
		const head = this.deps.nodes.getHead(storyId);
		if (head === null) return [];
		const rows = this.db
			.prepare(
				`WITH RECURSIVE chain(node_id, depth) AS (
					SELECT id, 0 FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id, chain.depth + 1
					FROM nodes JOIN chain ON nodes.id = chain.node_id
					WHERE nodes.parent_id IS NOT NULL
				)
				SELECT nodes.id AS node_id
				FROM nodes
				JOIN chain ON nodes.id = chain.node_id
				LEFT JOIN traces ON traces.node_id = nodes.id
				WHERE nodes.role = 'assistant'
					AND COALESCE(json_extract(traces.trace, '$.llm.stopReason'), '') <> 'aborted'
					AND COALESCE(json_extract(traces.trace, '$.profile'), 'native') <> 'naive'
					AND NOT EXISTS (
						SELECT 1 FROM ledger_settlements
						WHERE ledger_settlements.node_id = nodes.id
					)
				ORDER BY chain.depth DESC
				LIMIT ?`,
			)
			.all(head.id, limit) as { readonly node_id: string }[];
		return rows.map((row) => row.node_id);
	}

	/** 写入一张变更卡；同一 id 只能写一次。 */
	insertLedgerChangeCard(input: NewLedgerChangeCardInput): LedgerChangeCard {
		return this.#saveLedgerChangeCard(input, false);
	}

	/** 重放原子提交专用：若同 id 卡片尚未存在则写入，已存在且仍为 pending 则更新内容。 */
	upsertLedgerChangeCard(input: NewLedgerChangeCardInput): LedgerChangeCard {
		return this.#saveLedgerChangeCard(input, true);
	}

	#saveLedgerChangeCard(
		input: NewLedgerChangeCardInput,
		allowOverwrite: boolean,
	): LedgerChangeCard {
		assertNonEmptyString(input.id, "变更卡 id");
		assertNonEmptyString(input.storyId, "变更卡的故事 id");
		if (!this.storyExists(input.storyId)) {
			throw new Error(`故事不存在：${input.storyId}`);
		}
		if (
			!(LEDGER_CHANGE_CARD_SOURCES as readonly string[]).includes(input.source)
		) {
			throw new Error(
				`变更卡的来源只能是 ${LEDGER_CHANGE_CARD_SOURCES.join("、")}，收到 ${JSON.stringify(input.source)}`,
			);
		}
		const assistantConversationId = input.assistantConversationId ?? null;
		if (input.source === "assistant") {
			if (assistantConversationId === null) {
				throw new Error("助手生成的变更卡必须写明 assistantConversationId");
			}
			const conversation = this.deps.cross.getAssistantConversation(
				assistantConversationId,
			);
			if (conversation === null) {
				throw new Error(`助手会话不存在：${assistantConversationId}`);
			}
			if (
				conversation.storyId !== null &&
				conversation.storyId !== input.storyId
			) {
				throw new Error(
					`变更卡的 storyId 与会话所属故事不一致：${input.storyId}`,
				);
			}
		} else if (assistantConversationId !== null) {
			throw new Error("只有助手生成的变更卡可以带 assistantConversationId");
		}
		const node = this.deps.nodes.getNode(input.sourceNodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${input.sourceNodeId}`);
		}
		if (node.storyId !== input.storyId) {
			throw new Error(
				`变更卡的 storyId 与来源楼层所属故事不一致：${input.storyId}`,
			);
		}
		if (typeof input.text !== "string" || input.text.trim().length === 0) {
			throw new Error("变更卡的说明必须是非空字符串");
		}
		if (!isLedgerChangeCardStatus(input.status)) {
			throw new Error(
				`变更卡的状态只能是 ${LEDGER_CHANGE_CARD_STATUSES.join("、")}，收到 ${String(input.status)}`,
			);
		}
		const diffs = assertLedgerChangeCardDiffs(
			input.diffs,
			`变更卡 ${input.id}`,
		);
		if (diffs.length === 0 && input.status !== "rejected") {
			throw new Error(`变更卡 ${input.id} 没有修改内容`);
		}
		const before = assertLedgerBeforeEntries(
			input.before,
			diffs,
			`变更卡 ${input.id} 的 before`,
		);
		const rejectionReason = input.rejectionReason ?? null;
		if (input.status === "rejected") {
			if (rejectionReason === null || rejectionReason.trim().length === 0) {
				throw new Error("被拒绝的变更卡必须写明原因");
			}
		} else if (rejectionReason !== null) {
			throw new Error("只有被拒绝的变更卡可以带拒绝原因");
		}
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "变更卡的创建时间");
		const decidedAt = input.decidedAt ?? null;
		if (input.status === "pending") {
			if (decidedAt !== null) {
				throw new Error("待定变更卡不能有决定时间");
			}
		} else if (decidedAt === null) {
			throw new Error("已决定的变更卡必须有决定时间");
		}
		const existing = this.getLedgerChangeCard(input.id);
		if (existing !== null) {
			if (!allowOverwrite) {
				throw new Error(`变更卡已存在：${input.id}`);
			}
			if (existing.status !== "pending") {
				return existing;
			}
			this.db
				.prepare(
					`UPDATE ledger_change_cards
					SET text = ?, diffs = ?, before = ?, created_at = ?
					WHERE id = ?`,
				)
				.run(
					input.text,
					JSON.stringify(diffs),
					JSON.stringify(before),
					createdAt,
					input.id,
				);
			const updated = this.getLedgerChangeCard(input.id);
			if (updated === null) {
				throw new Error(`变更卡 ${input.id} 更新后读取失败`);
			}
			return updated;
		}
		this.db
			.prepare(
				`INSERT INTO ledger_change_cards
					(id, story_id, source, assistant_conversation_id, source_node_id, text, diffs, before, status, rejection_reason, created_at, decided_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				input.id,
				input.storyId,
				input.source,
				assistantConversationId,
				input.sourceNodeId,
				input.text,
				JSON.stringify(diffs),
				JSON.stringify(before),
				input.status,
				rejectionReason,
				createdAt,
				decidedAt,
			);
		const card = this.getLedgerChangeCard(input.id);
		if (card === null) {
			throw new Error(`变更卡 ${input.id} 写入后读取失败`);
		}
		return card;
	}

	/** 读取一张变更卡；不存在时返回 null。 */
	getLedgerChangeCard(cardId: string): LedgerChangeCard | null {
		assertNonEmptyString(cardId, "变更卡 id");
		const row = this.db
			.prepare("SELECT * FROM ledger_change_cards WHERE id = ?")
			.get(cardId) as LedgerChangeCardRow | undefined;
		return row === undefined ? null : rowToLedgerChangeCard(row);
	}

	/** 按创建顺序列出故事的变更卡，可以按状态过滤。 */
	listLedgerChangeCards(
		storyId: string,
		options: { readonly status?: LedgerChangeCardStatus } = {},
	): LedgerChangeCard[] {
		assertNonEmptyString(storyId, "变更卡的故事 id");
		if (!this.storyExists(storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const status = options.status;
		if (status !== undefined && !isLedgerChangeCardStatus(status)) {
			throw new Error(
				`变更卡的状态只能是 ${LEDGER_CHANGE_CARD_STATUSES.join("、")}，收到 ${String(status)}`,
			);
		}
		const rows =
			status === undefined
				? (this.db
						.prepare(
							`SELECT * FROM ledger_change_cards
							WHERE story_id = ?
							ORDER BY created_at ASC, id ASC`,
						)
						.all(storyId) as LedgerChangeCardRow[])
				: (this.db
						.prepare(
							`SELECT * FROM ledger_change_cards
							WHERE story_id = ? AND status = ?
							ORDER BY created_at ASC, id ASC`,
						)
						.all(storyId, status) as LedgerChangeCardRow[]);
		return rows.map(rowToLedgerChangeCard);
	}

	/** 更新变更卡的状态与决定时间；卡片不能退回待定。 */
	updateLedgerChangeCardStatus(
		cardId: string,
		status: LedgerChangeCardStatus,
		decidedAt: string,
	): LedgerChangeCard {
		assertNonEmptyString(cardId, "变更卡 id");
		if (!isLedgerChangeCardStatus(status)) {
			throw new Error(
				`变更卡的状态只能是 ${LEDGER_CHANGE_CARD_STATUSES.join("、")}，收到 ${String(status)}`,
			);
		}
		if (status === "pending") {
			throw new Error("变更卡不能退回待定状态");
		}
		assertNonEmptyString(decidedAt, "变更卡的决定时间");
		return this.db.transaction((): LedgerChangeCard => {
			const existing = this.getLedgerChangeCard(cardId);
			if (existing === null) {
				throw new Error(`变更卡不存在：${cardId}`);
			}
			const info = this.db
				.prepare(
					"UPDATE ledger_change_cards SET status = ?, decided_at = ? WHERE id = ?",
				)
				.run(status, decidedAt, cardId);
			if (info.changes !== 1) {
				throw new Error(`变更卡不存在：${cardId}`);
			}
			if (status === "approved" || status === "rejected") {
				this.deps.cross.recordPreference({
					storyId: existing.storyId,
					nodeId: existing.sourceNodeId,
					kind: "card_decision",
					payload: { cardId, decision: status },
					createdAt: decidedAt,
				});
			}
			const card = this.getLedgerChangeCard(cardId);
			if (card === null) {
				throw new Error(`变更卡 ${cardId} 更新后读取失败`);
			}
			return card;
		})();
	}
}
