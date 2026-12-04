import type Database from "better-sqlite3";
import {
	type AssistantAction,
	assertAssistantActionKind,
	isAssistantActionStatus,
} from "../../domain/assistant-actions.js";
import {
	type AssistantCompaction,
	type AssistantConversation,
	type AssistantEvent,
	type AssistantMessage,
	assertAssistantCompactionThreshold,
	assertAssistantContextBudget,
	assertAssistantConversationStatus,
	assertAssistantEventKind,
	assertAssistantMessageOrdinals,
	assertAssistantMessageRole,
	assertAssistantPermission,
	assertAssistantThinking,
} from "../../domain/assistant.js";
import {
	type JsonObject,
	type JsonValue,
	assertJsonValue,
	isJsonObject,
} from "../../json.js";
import { assertNonEmptyString } from "./shared.js";

export interface AssistantConversationRow {
	readonly id: string;
	readonly story_id: string | null;
	readonly skill: string;
	readonly title: string;
	readonly permission: string;
	readonly status: string;
	readonly model_alias: string | null;
	readonly thinking: string;
	readonly context_budget: number;
	readonly compaction_threshold: number;
	readonly created_at: string;
	readonly updated_at: string;
	readonly last_message_at: string | null;
}

export interface AssistantMessageRow {
	readonly conversation_id: string;
	readonly ordinal: number;
	readonly role: string;
	readonly text: string;
	readonly tool_name: string | null;
	readonly tool_result: string | null;
	readonly usage: string | null;
	readonly created_at: string;
}

export interface AssistantMessageSearchRow {
	readonly conversation_id: string;
	readonly ordinal: number;
	readonly snippet: string;
	readonly score: number;
}

export interface AssistantMessageLikeRow {
	readonly conversation_id: string;
	readonly ordinal: number;
	readonly text: string;
}

export interface AssistantEventRow {
	readonly conversation_id: string;
	readonly seq: number;
	readonly kind: string;
	readonly payload: string;
	readonly created_at: string;
}

export interface AssistantCompactionRow {
	readonly id: string;
	readonly conversation_id: string;
	readonly seq: number;
	readonly summary: string;
	readonly omitted_message_ids: string;
	readonly before_tokens: number;
	readonly after_tokens: number;
	readonly created_at: string;
}

export interface AssistantActionRow {
	readonly id: string;
	readonly conversation_id: string;
	readonly story_id: string | null;
	readonly kind: string;
	readonly summary: string;
	readonly payload: string;
	readonly status: string;
	readonly rejection_reason: string | null;
	readonly created_at: string;
	readonly decided_at: string | null;
}

export function rowToAssistantConversation(
	row: AssistantConversationRow,
): AssistantConversation {
	assertAssistantPermission(row.permission, `助手会话 ${row.id} 的权限`);
	assertAssistantConversationStatus(row.status, `助手会话 ${row.id} 的状态`);
	assertAssistantThinking(row.thinking, `助手会话 ${row.id} 的思考强度`);
	assertAssistantContextBudget(
		row.context_budget,
		`助手会话 ${row.id} 的上下文预算`,
	);
	assertAssistantCompactionThreshold(
		row.compaction_threshold,
		`助手会话 ${row.id} 的压缩阈值`,
	);
	return {
		id: row.id,
		storyId: row.story_id,
		skill: row.skill,
		title: row.title,
		permission: row.permission,
		status: row.status,
		modelAlias: row.model_alias,
		thinking: row.thinking,
		contextBudget: row.context_budget,
		compactionThreshold: row.compaction_threshold,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		lastMessageAt: row.last_message_at,
	};
}

export function rowToAssistantMessage(
	row: AssistantMessageRow,
): AssistantMessage {
	const label = `助手消息 ${row.conversation_id}#${row.ordinal}`;
	assertAssistantMessageRole(row.role, `${label} 的角色`);
	let toolResult: JsonValue | null = null;
	if (row.tool_result !== null) {
		const parsed: unknown = JSON.parse(row.tool_result);
		assertJsonValue(parsed, `${label} 的工具结果`);
		toolResult = parsed as JsonValue;
	}
	let usage: JsonObject | null = null;
	if (row.usage !== null) {
		const parsed: unknown = JSON.parse(row.usage);
		if (!isJsonObject(parsed)) {
			throw new Error(`${label} 的用量不是 JSON 对象`);
		}
		usage = parsed;
	}
	return {
		conversationId: row.conversation_id,
		ordinal: row.ordinal,
		role: row.role,
		text: row.text,
		toolName: row.tool_name,
		toolResult,
		usage,
		createdAt: row.created_at,
	};
}

export function rowToAssistantEvent(row: AssistantEventRow): AssistantEvent {
	assertAssistantEventKind(
		row.kind,
		`助手会话 ${row.conversation_id} 的事件 ${row.seq} 的种类`,
	);
	const payload: unknown = JSON.parse(row.payload);
	if (!isJsonObject(payload)) {
		throw new Error(
			`助手会话 ${row.conversation_id} 的事件 ${row.seq} 的载荷不是 JSON 对象`,
		);
	}
	return {
		conversationId: row.conversation_id,
		seq: row.seq,
		kind: row.kind,
		payload,
		createdAt: row.created_at,
	};
}

export function rowToAssistantCompaction(
	row: AssistantCompactionRow,
): AssistantCompaction {
	const label = `助手压缩记录 ${row.conversation_id}#${row.seq}`;
	let parsed: unknown;
	try {
		parsed = JSON.parse(row.omitted_message_ids);
	} catch {
		throw new Error(`${label} 的省略消息序号不是合法 JSON`);
	}
	assertAssistantMessageOrdinals(parsed, `${label} 的省略消息序号`);
	if (typeof row.summary !== "string" || row.summary.trim().length === 0) {
		throw new Error(`${label} 的摘要不能为空`);
	}
	return {
		id: row.id,
		conversationId: row.conversation_id,
		seq: row.seq,
		summary: row.summary,
		omittedMessageIds: parsed,
		beforeTokens: row.before_tokens,
		afterTokens: row.after_tokens,
		createdAt: row.created_at,
	};
}

export function rowToAssistantAction(row: AssistantActionRow): AssistantAction {
	assertAssistantActionKind(row.kind, `助手动作 ${row.id} 的种类`);
	if (!isAssistantActionStatus(row.status)) {
		throw new Error(`助手动作 ${row.id} 的状态不合法：${row.status}`);
	}
	const payload: unknown = JSON.parse(row.payload);
	if (!isJsonObject(payload)) {
		throw new Error(`助手动作 ${row.id} 的载荷不是 JSON 对象`);
	}
	return {
		id: row.id,
		conversationId: row.conversation_id,
		storyId: row.story_id,
		kind: row.kind,
		summary: row.summary,
		payload,
		status: row.status,
		rejectionReason: row.rejection_reason,
		createdAt: row.created_at,
		decidedAt: row.decided_at,
	};
}

const ASSISTANT_SNIPPET_RADIUS = 24;

/** 把命中位置前后各截一段，命中词用方括号标出。 */
export function createAssistantSnippet(text: string, query: string): string {
	const index = text.toLowerCase().indexOf(query.toLowerCase());
	if (index < 0) {
		return text.length <= ASSISTANT_SNIPPET_RADIUS * 2
			? text
			: `${text.slice(0, ASSISTANT_SNIPPET_RADIUS * 2)}…`;
	}
	const start = Math.max(0, index - ASSISTANT_SNIPPET_RADIUS);
	const end = Math.min(
		text.length,
		index + query.length + ASSISTANT_SNIPPET_RADIUS,
	);
	const prefix = start > 0 ? "…" : "";
	const suffix = end < text.length ? "…" : "";
	return `${prefix}${text.slice(start, index)}[${text.slice(index, index + query.length)}]${text.slice(index + query.length, end)}${suffix}`;
}

export function readAssistantConversation(
	db: Database.Database,
	id: string,
): AssistantConversation | null {
	assertNonEmptyString(id, "助手会话 id");
	const row = db
		.prepare("SELECT * FROM assistant_conversations WHERE id = ?")
		.get(id) as AssistantConversationRow | undefined;
	return row === undefined ? null : rowToAssistantConversation(row);
}
