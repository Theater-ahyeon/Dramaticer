import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
	type AssistantAction,
	type AssistantActionStatus,
	DEFAULT_ASSISTANT_ACTION_LIST_LIMIT,
	type ListAssistantActionsOptions,
	type NewAssistantActionInput,
	assertAssistantActionKind,
	assertAssistantActionListLimit,
	assertAssistantActionPayload,
	assertAssistantActionStatus,
	canonicalAssistantActionPayload,
} from "../../domain/assistant-actions.js";
import {
	type AssistantEvent,
	type AssistantEventKind,
	type ListAssistantEventsOptions,
	assertAssistantEventKind,
} from "../../domain/assistant.js";
import { type JsonObject, isJsonObject } from "../../json.js";
import {
	type AssistantActionRow,
	type AssistantEventRow,
	readAssistantConversation,
	rowToAssistantAction,
	rowToAssistantEvent,
} from "./assistant-rows.js";
import { assertNonEmptyString } from "./shared.js";

export function appendAssistantEvent(
	db: Database.Database,
	input: {
		readonly conversationId: string;
		readonly kind: AssistantEventKind;
		readonly payload: JsonObject;
		readonly createdAt?: string;
	},
): AssistantEvent {
	assertNonEmptyString(input.conversationId, "助手会话 id");
	assertAssistantEventKind(input.kind, "助手事件种类");
	if (!isJsonObject(input.payload)) {
		throw new Error("助手事件载荷必须是 JSON 对象");
	}
	if (readAssistantConversation(db, input.conversationId) === null) {
		throw new Error(`助手会话不存在：${input.conversationId}`);
	}
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyString(createdAt, "助手事件时间");
	db.prepare(
		`INSERT INTO assistant_events
		(conversation_id, seq, kind, payload, created_at)
		SELECT ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?
		FROM assistant_events WHERE conversation_id = ?`,
	).run(
		input.conversationId,
		input.kind,
		JSON.stringify(input.payload),
		createdAt,
		input.conversationId,
	);
	const row = db
		.prepare(
			`SELECT conversation_id, seq, kind, payload, created_at
			FROM assistant_events WHERE conversation_id = ?
			ORDER BY seq DESC LIMIT 1`,
		)
		.get(input.conversationId) as AssistantEventRow | undefined;
	if (row === undefined) {
		throw new Error(`助手事件写入后读取失败：${input.conversationId}`);
	}
	return rowToAssistantEvent(row);
}

export function listAssistantEvents(
	db: Database.Database,
	conversationId: string,
	options: ListAssistantEventsOptions = {},
): AssistantEvent[] {
	assertNonEmptyString(conversationId, "助手会话 id");
	const afterSeq = options.afterSeq ?? 0;
	if (!Number.isInteger(afterSeq) || afterSeq < 0) {
		throw new Error(`助手事件起始序号必须是非负整数：${String(afterSeq)}`);
	}
	if (readAssistantConversation(db, conversationId) === null) {
		throw new Error(`助手会话不存在：${conversationId}`);
	}
	const rows = db
		.prepare(
			`SELECT conversation_id, seq, kind, payload, created_at
			FROM assistant_events
			WHERE conversation_id = ? AND seq > ?
			ORDER BY seq ASC`,
		)
		.all(conversationId, afterSeq) as AssistantEventRow[];
	return rows.map(rowToAssistantEvent);
}

export function countAssistantEvents(
	db: Database.Database,
	conversationId: string,
): number {
	assertNonEmptyString(conversationId, "助手会话 id");
	if (readAssistantConversation(db, conversationId) === null) {
		throw new Error(`助手会话不存在：${conversationId}`);
	}
	const row = db
		.prepare(
			"SELECT COUNT(*) AS count FROM assistant_events WHERE conversation_id = ?",
		)
		.get(conversationId) as { readonly count: number };
	return row.count;
}

export function createAssistantAction(
	db: Database.Database,
	storyExists: (storyId: string) => boolean,
	input: NewAssistantActionInput,
): AssistantAction {
	assertNonEmptyString(input.conversationId, "助手会话 id");
	assertAssistantActionKind(input.kind, "助手动作种类");
	if (typeof input.summary !== "string" || input.summary.trim().length === 0) {
		throw new Error("助手动作的摘要必须是非空字符串");
	}
	assertAssistantActionPayload(input.kind, input.payload);
	const conversation = readAssistantConversation(db, input.conversationId);
	if (conversation === null) {
		throw new Error(`助手会话不存在：${input.conversationId}`);
	}
	const storyId = conversation.storyId;
	if (storyId === null && input.kind !== "channels") {
		throw new Error(`动作 ${input.kind} 必须来自关联故事的会话`);
	}
	if (storyId !== null && !storyExists(storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyString(createdAt, "助手动作的创建时间");
	const payload = canonicalAssistantActionPayload(input.payload);
	const existing = db
		.prepare(
			`SELECT * FROM assistant_actions
			WHERE conversation_id = ? AND kind = ? AND payload = ?
				AND status = 'pending'
			LIMIT 1`,
		)
		.get(input.conversationId, input.kind, payload) as
		| AssistantActionRow
		| undefined;
	if (existing !== undefined) return rowToAssistantAction(existing);
	const id = input.id ?? randomUUID();
	assertNonEmptyString(id, "助手动作 id");
	if (getAssistantAction(db, id) !== null) {
		throw new Error(`助手动作已存在：${id}`);
	}
	db.prepare(
		`INSERT INTO assistant_actions
		(id, conversation_id, story_id, kind, summary, payload, status,
			rejection_reason, created_at, decided_at)
		VALUES (?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`,
	).run(
		id,
		input.conversationId,
		storyId,
		input.kind,
		input.summary.trim(),
		payload,
		createdAt,
	);
	const action = getAssistantAction(db, id);
	if (action === null) {
		throw new Error(`助手动作写入后读取失败：${id}`);
	}
	return action;
}

export function getAssistantAction(
	db: Database.Database,
	id: string,
): AssistantAction | null {
	assertNonEmptyString(id, "助手动作 id");
	const row = db
		.prepare("SELECT * FROM assistant_actions WHERE id = ?")
		.get(id) as AssistantActionRow | undefined;
	return row === undefined ? null : rowToAssistantAction(row);
}

export function listAssistantActions(
	db: Database.Database,
	storyExists: (storyId: string) => boolean,
	options: ListAssistantActionsOptions = {},
): AssistantAction[] {
	const limit = options.limit ?? DEFAULT_ASSISTANT_ACTION_LIST_LIMIT;
	assertAssistantActionListLimit(limit, "助手动作条数");
	const conditions: string[] = [];
	const params: (string | number)[] = [];
	if (options.conversationId !== undefined) {
		assertNonEmptyString(options.conversationId, "助手会话 id");
		if (readAssistantConversation(db, options.conversationId) === null) {
			throw new Error(`助手会话不存在：${options.conversationId}`);
		}
		conditions.push("conversation_id = ?");
		params.push(options.conversationId);
	}
	if (options.storyId !== undefined) {
		assertNonEmptyString(options.storyId, "助手动作的故事 id");
		if (!storyExists(options.storyId)) {
			throw new Error(`故事不存在：${options.storyId}`);
		}
		conditions.push("story_id = ?");
		params.push(options.storyId);
	}
	if (options.status !== undefined) {
		assertAssistantActionStatus(options.status, "助手动作状态");
		conditions.push("status = ?");
		params.push(options.status);
	}
	const where =
		conditions.length === 0 ? "" : `WHERE ${conditions.join(" AND ")}`;
	params.push(limit);
	const rows = db
		.prepare(
			`SELECT * FROM assistant_actions
			${where}
			ORDER BY created_at ASC, rowid ASC
			LIMIT ?`,
		)
		.all(...params) as AssistantActionRow[];
	return rows.map(rowToAssistantAction);
}

export function countPendingAssistantActions(
	db: Database.Database,
	options: {
		readonly conversationId?: string;
		readonly storyId?: string;
	} = {},
): number {
	const conditions = ["status = 'pending'"];
	const params: string[] = [];
	if (options.conversationId !== undefined) {
		assertNonEmptyString(options.conversationId, "助手会话 id");
		conditions.push("conversation_id = ?");
		params.push(options.conversationId);
	}
	if (options.storyId !== undefined) {
		assertNonEmptyString(options.storyId, "助手动作的故事 id");
		conditions.push("story_id = ?");
		params.push(options.storyId);
	}
	const row = db
		.prepare(
			`SELECT COUNT(*) AS count FROM assistant_actions
			WHERE ${conditions.join(" AND ")}`,
		)
		.get(...params) as { readonly count: number };
	return row.count;
}

export function setAssistantActionDecision(
	db: Database.Database,
	id: string,
	status: Exclude<AssistantActionStatus, "pending">,
	options: {
		readonly decidedAt?: string;
		readonly rejectionReason?: string | null;
	} = {},
): AssistantAction {
	assertNonEmptyString(id, "助手动作 id");
	if (status !== "approved" && status !== "rejected") {
		throw new Error("助手动作的结束状态只能是 approved 或 rejected");
	}
	const decidedAt = options.decidedAt ?? new Date().toISOString();
	assertNonEmptyString(decidedAt, "助手动作的决定时间");
	const rejectionReason =
		status === "rejected" ? (options.rejectionReason ?? null) : null;
	if (
		status === "rejected" &&
		(rejectionReason === null || rejectionReason.trim().length === 0)
	) {
		throw new Error("拒绝助手动作必须写明原因");
	}
	return db.transaction((): AssistantAction => {
		const existing = getAssistantAction(db, id);
		if (existing === null) {
			throw new Error(`助手动作不存在：${id}`);
		}
		if (existing.status !== "pending") {
			throw new Error(`助手动作 ${id} 的状态是 ${existing.status}，不能再决定`);
		}
		db.prepare(
			`UPDATE assistant_actions
			SET status = ?, rejection_reason = ?, decided_at = ?
			WHERE id = ?`,
		).run(status, rejectionReason, decidedAt, id);
		const action = getAssistantAction(db, id);
		if (action === null) {
			throw new Error(`助手动作 ${id} 更新后读取失败`);
		}
		return action;
	})();
}
