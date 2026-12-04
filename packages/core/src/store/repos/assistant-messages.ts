import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
	type AssistantCompaction,
	type AssistantConversationSearchOptions,
	type AssistantMessage,
	type AssistantSearchHit,
	DEFAULT_ASSISTANT_LIST_LIMIT,
	type NewAssistantCompactionInput,
	type NewAssistantMessageInput,
	assertAssistantListLimit,
	assertAssistantMessageOrdinals,
	assertAssistantMessageRole,
} from "../../domain/assistant.js";
import { buildTrigramQuery } from "../../domain/retrieval.js";
import { serializeJsonValue } from "../json-value.js";
import {
	type AssistantCompactionRow,
	type AssistantConversationRow,
	type AssistantMessageLikeRow,
	type AssistantMessageRow,
	type AssistantMessageSearchRow,
	createAssistantSnippet,
	readAssistantConversation,
	rowToAssistantCompaction,
	rowToAssistantConversation,
	rowToAssistantMessage,
} from "./assistant-rows.js";
import { assertNonEmptyString } from "./shared.js";

export function searchAssistantConversations(
	db: Database.Database,
	storyExists: (storyId: string) => boolean,
	query: string,
	options: AssistantConversationSearchOptions = {},
): AssistantSearchHit[] {
	if (typeof query !== "string") {
		throw new Error("检索语句必须是字符串");
	}
	const trimmed = query.trim();
	if (trimmed.length === 0) {
		throw new Error("检索语句不能为空");
	}
	if (trimmed.includes("\u0000")) {
		throw new Error("检索语句不能包含空字符");
	}
	const limit = options.limit ?? DEFAULT_ASSISTANT_LIST_LIMIT;
	assertAssistantListLimit(limit, "检索条数");
	const storyId = options.storyId ?? null;
	if (storyId !== null) {
		assertNonEmptyString(storyId, "助手会话的故事 id");
		if (!storyExists(storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
	}
	const likePattern = `%${trimmed
		.replaceAll("\\", "\\\\")
		.replaceAll("%", "\\%")
		.replaceAll("_", "\\_")}%`;
	const titleRows = db
		.prepare(
			`SELECT * FROM assistant_conversations
			WHERE title LIKE @pattern ESCAPE '\\'
				AND (@storyId IS NULL OR story_id = @storyId)
			ORDER BY COALESCE(last_message_at, updated_at) DESC,
				created_at DESC, id ASC
			LIMIT @limit`,
		)
		.all({
			pattern: likePattern,
			storyId,
			limit,
		}) as AssistantConversationRow[];

	const messageHits: {
		conversationId: string;
		ordinal: number;
		snippet: string;
		score: number;
	}[] = [];
	const ftsQuery = buildTrigramQuery(trimmed);
	if (ftsQuery !== null) {
		const rows = db
			.prepare(
				`WITH matches AS (
					SELECT m.conversation_id AS conversation_id,
						m.ordinal AS ordinal,
						snippet(assistant_message_text, 2, '[', ']', '…', 12) AS snippet,
						bm25(assistant_message_text) AS score
					FROM assistant_message_text
					JOIN assistant_messages AS m
						ON m.rowid = assistant_message_text.rowid
					WHERE assistant_message_text MATCH @query
						AND (@storyId IS NULL OR m.conversation_id IN (
							SELECT id FROM assistant_conversations
							WHERE story_id = @storyId
						))
				),
				ranked AS (
					SELECT conversation_id, ordinal, snippet, score,
						ROW_NUMBER() OVER (
							PARTITION BY conversation_id
							ORDER BY score ASC, ordinal ASC
						) AS position
					FROM matches
				)
				SELECT conversation_id, ordinal, snippet, score
				FROM ranked WHERE position = 1
				ORDER BY score ASC, ordinal ASC, conversation_id ASC
				LIMIT @limit`,
			)
			.all({
				query: ftsQuery,
				storyId,
				limit,
			}) as AssistantMessageSearchRow[];
		for (const row of rows) {
			messageHits.push({
				conversationId: row.conversation_id,
				ordinal: row.ordinal,
				snippet: row.snippet,
				score: row.score,
			});
		}
	} else {
		const rows = db
			.prepare(
				`WITH matches AS (
					SELECT conversation_id, ordinal, text,
						ROW_NUMBER() OVER (
							PARTITION BY conversation_id ORDER BY ordinal ASC
						) AS position
					FROM assistant_messages
					WHERE text LIKE @pattern ESCAPE '\\'
						AND (@storyId IS NULL OR conversation_id IN (
							SELECT id FROM assistant_conversations
							WHERE story_id = @storyId
						))
				)
				SELECT conversation_id, ordinal, text
				FROM matches WHERE position = 1
				ORDER BY ordinal ASC, conversation_id ASC
				LIMIT @limit`,
			)
			.all({
				pattern: likePattern,
				storyId,
				limit,
			}) as AssistantMessageLikeRow[];
		for (const row of rows) {
			messageHits.push({
				conversationId: row.conversation_id,
				ordinal: row.ordinal,
				snippet: createAssistantSnippet(row.text, trimmed),
				score: 0,
			});
		}
	}

	const results: AssistantSearchHit[] = [];
	const used = new Set<string>();
	for (const hit of messageHits) {
		if (results.length >= limit) break;
		const conversation = readAssistantConversation(db, hit.conversationId);
		if (conversation === null) {
			throw new Error(`助手会话不存在：${hit.conversationId}`);
		}
		used.add(hit.conversationId);
		results.push({
			conversation,
			matchedIn: "message",
			snippet: hit.snippet,
			messageOrdinal: hit.ordinal,
			score: hit.score,
		});
	}
	for (const row of titleRows) {
		if (results.length >= limit) break;
		if (used.has(row.id)) continue;
		results.push({
			conversation: rowToAssistantConversation(row),
			matchedIn: "title",
			snippet: createAssistantSnippet(row.title, trimmed),
			messageOrdinal: null,
			score: 0,
		});
	}
	return results;
}

export function getAssistantMessages(
	db: Database.Database,
	conversationId: string,
): AssistantMessage[] {
	assertNonEmptyString(conversationId, "助手会话 id");
	if (readAssistantConversation(db, conversationId) === null) {
		throw new Error(`助手会话不存在：${conversationId}`);
	}
	const rows = db
		.prepare(
			`SELECT conversation_id, ordinal, role, text, tool_name,
				tool_result, usage, created_at
			FROM assistant_messages
			WHERE conversation_id = ?
			ORDER BY ordinal ASC`,
		)
		.all(conversationId) as AssistantMessageRow[];
	return rows.map(rowToAssistantMessage);
}

export function createAssistantCompaction(
	db: Database.Database,
	input: NewAssistantCompactionInput,
): AssistantCompaction {
	assertNonEmptyString(input.conversationId, "助手会话 id");
	if (typeof input.summary !== "string" || input.summary.trim().length === 0) {
		throw new Error("助手压缩摘要不能为空");
	}
	assertAssistantMessageOrdinals(
		input.omittedMessageIds,
		"助手压缩的省略消息序号",
	);
	if (
		!Number.isInteger(input.beforeTokens) ||
		input.beforeTokens < 0 ||
		!Number.isInteger(input.afterTokens) ||
		input.afterTokens < 0
	) {
		throw new Error("助手压缩前后的 token 必须是非负整数");
	}
	const id = input.id ?? randomUUID();
	assertNonEmptyString(id, "助手压缩记录 id");
	if (readAssistantConversation(db, input.conversationId) === null) {
		throw new Error(`助手会话不存在：${input.conversationId}`);
	}
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyString(createdAt, "助手压缩记录时间");
	return db.transaction((): AssistantCompaction => {
		db.prepare(
			`INSERT INTO assistant_compactions
			(id, conversation_id, seq, summary, omitted_message_ids,
				before_tokens, after_tokens, created_at)
			SELECT ?, ?, COALESCE(MAX(seq), 0) + 1, ?, ?, ?, ?, ?
			FROM assistant_compactions WHERE conversation_id = ?`,
		).run(
			id,
			input.conversationId,
			input.summary,
			JSON.stringify(input.omittedMessageIds),
			input.beforeTokens,
			input.afterTokens,
			createdAt,
			input.conversationId,
		);
		db.prepare(
			"UPDATE assistant_conversations SET updated_at = ? WHERE id = ?",
		).run(createdAt, input.conversationId);
		const row = db
			.prepare(
				`SELECT id, conversation_id, seq, summary, omitted_message_ids,
					before_tokens, after_tokens, created_at
				FROM assistant_compactions
				WHERE conversation_id = ?
				ORDER BY seq DESC LIMIT 1`,
			)
			.get(input.conversationId) as AssistantCompactionRow | undefined;
		if (row === undefined) {
			throw new Error(`助手压缩记录写入后读取失败：${input.conversationId}`);
		}
		return rowToAssistantCompaction(row);
	})();
}

export function getAssistantCompaction(
	db: Database.Database,
	conversationId: string,
): AssistantCompaction | null {
	assertNonEmptyString(conversationId, "助手会话 id");
	if (readAssistantConversation(db, conversationId) === null) {
		throw new Error(`助手会话不存在：${conversationId}`);
	}
	const row = db
		.prepare(
			`SELECT id, conversation_id, seq, summary, omitted_message_ids,
				before_tokens, after_tokens, created_at
			FROM assistant_compactions
			WHERE conversation_id = ?
			ORDER BY seq DESC LIMIT 1`,
		)
		.get(conversationId) as AssistantCompactionRow | undefined;
	return row === undefined ? null : rowToAssistantCompaction(row);
}

export function listAssistantCompactions(
	db: Database.Database,
	conversationId: string,
): AssistantCompaction[] {
	assertNonEmptyString(conversationId, "助手会话 id");
	if (readAssistantConversation(db, conversationId) === null) {
		throw new Error(`助手会话不存在：${conversationId}`);
	}
	const rows = db
		.prepare(
			`SELECT id, conversation_id, seq, summary, omitted_message_ids,
				before_tokens, after_tokens, created_at
			FROM assistant_compactions
			WHERE conversation_id = ?
			ORDER BY seq ASC`,
		)
		.all(conversationId) as AssistantCompactionRow[];
	return rows.map(rowToAssistantCompaction);
}

export function appendAssistantMessage(
	db: Database.Database,
	input: NewAssistantMessageInput,
): AssistantMessage {
	assertNonEmptyString(input.conversationId, "助手会话 id");
	assertAssistantMessageRole(input.role, "助手消息角色");
	if (typeof input.text !== "string") {
		throw new Error("助手消息正文必须是字符串");
	}
	if (input.role !== "tool" && input.text.trim().length === 0) {
		throw new Error("助手消息正文不能为空");
	}
	const toolName = input.toolName ?? null;
	const toolResult = input.toolResult;
	if (input.role === "tool") {
		if (toolName === null) {
			throw new Error("工具消息必须提供工具名");
		}
		assertNonEmptyString(toolName, "工具名");
	} else if (toolName !== null || toolResult !== undefined) {
		throw new Error("只有工具消息可以携带工具名与工具结果");
	}
	const usage = input.usage;
	if (input.role !== "assistant" && usage !== undefined) {
		throw new Error("只有助手消息可以携带用量");
	}
	const toolResultJson =
		toolResult === undefined
			? null
			: serializeJsonValue(toolResult, "助手消息的工具结果");
	const usageJson =
		usage === undefined ? null : serializeJsonValue(usage, "助手消息的用量");
	if (readAssistantConversation(db, input.conversationId) === null) {
		throw new Error(`助手会话不存在：${input.conversationId}`);
	}
	const createdAt = input.createdAt ?? new Date().toISOString();
	assertNonEmptyString(createdAt, "助手消息时间");
	return db.transaction((): AssistantMessage => {
		db.prepare(
			`INSERT INTO assistant_messages
			(conversation_id, ordinal, role, text, tool_name, tool_result,
				usage, created_at)
			SELECT ?, COALESCE(MAX(ordinal), 0) + 1, ?, ?, ?, ?, ?, ?
			FROM assistant_messages WHERE conversation_id = ?`,
		).run(
			input.conversationId,
			input.role,
			input.text,
			toolName,
			toolResultJson,
			usageJson,
			createdAt,
			input.conversationId,
		);
		db.prepare(
			`UPDATE assistant_conversations
			SET updated_at = ?, last_message_at = ?
			WHERE id = ?`,
		).run(createdAt, createdAt, input.conversationId);
		const row = db
			.prepare(
				`SELECT conversation_id, ordinal, role, text, tool_name,
					tool_result, usage, created_at
				FROM assistant_messages
				WHERE conversation_id = ?
				ORDER BY ordinal DESC LIMIT 1`,
			)
			.get(input.conversationId) as AssistantMessageRow | undefined;
		if (row === undefined) {
			throw new Error(`助手消息写入后读取失败：${input.conversationId}`);
		}
		return rowToAssistantMessage(row);
	})();
}
