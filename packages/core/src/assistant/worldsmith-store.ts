import { randomUUID } from "node:crypto";
import type { SqliteExtensionPort } from "../domain/ports.js";
import { isJsonObject } from "../json.js";
import type { StoryStore } from "../store/story-store.js";
import {
	type AssistantThinking,
	DEFAULT_ASSISTANT_THINKING,
	assertAssistantThinking,
} from "./types.js";
import {
	type WorldsmithDraft,
	type WorldsmithDraftPatch,
	emptyWorldsmithDraft,
	normalizeWorldsmithDraft,
	patchWorldsmithDraft,
} from "./worldsmith-draft.js";

export * from "./worldsmith-draft.js";

export const WORLDSMITH_SESSION_STATUSES = [
	"idle",
	"running",
	"interrupted",
	"error",
] as const;

export type WorldsmithSessionStatus =
	(typeof WORLDSMITH_SESSION_STATUSES)[number];

function readString(value: unknown, fallback = ""): string {
	return typeof value === "string" ? value.trim() : fallback;
}

export interface WorldsmithMessageToolCall {
	readonly name: string;
	readonly summary: string;
}

export interface WorldsmithMessage {
	readonly id: string;
	readonly role: "user" | "assistant";
	readonly text: string;
	readonly createdAt: string;
	readonly toolCalls?: readonly WorldsmithMessageToolCall[];
}

export interface WorldsmithSessionSummary {
	readonly id: string;
	readonly title: string;
	readonly status: WorldsmithSessionStatus;
	readonly modelAlias: string | null;
	readonly thinking: AssistantThinking;
	readonly finalizedStoryId: string | null;
	readonly finalizedStoryArchived: boolean;
	readonly createdAt: string;
	readonly updatedAt: string;
}

export interface WorldsmithSession extends WorldsmithSessionSummary {
	readonly draft: WorldsmithDraft;
	readonly messages: readonly WorldsmithMessage[];
}

interface WorldsmithSessionRow {
	readonly id: string;
	readonly title: string;
	readonly status: string;
	readonly model_alias: string | null;
	readonly thinking: string;
	readonly draft_json: string;
	readonly messages_json: string;
	readonly finalized_story_id: string | null;
	readonly story_row_id: string | null;
	readonly story_archived_at: string | null;
	readonly created_at: string;
	readonly updated_at: string;
}

function parseMessages(rawJson: string): WorldsmithMessage[] {
	try {
		const parsed: unknown = JSON.parse(rawJson);
		if (!Array.isArray(parsed)) return [];
		const out: WorldsmithMessage[] = [];
		for (const item of parsed) {
			if (!isJsonObject(item)) continue;
			if (item.role !== "user" && item.role !== "assistant") continue;
			const text = typeof item.text === "string" ? item.text : "";
			const id = readString(item.id) || randomUUID();
			const createdAt = readString(item.createdAt) || new Date().toISOString();
			const toolCalls: WorldsmithMessageToolCall[] = [];
			if (Array.isArray(item.toolCalls)) {
				for (const tc of item.toolCalls) {
					if (!isJsonObject(tc)) continue;
					const name = readString(tc.name);
					if (name.length > 0) {
						toolCalls.push({ name, summary: readString(tc.summary) });
					}
				}
			}
			out.push({
				id,
				role: item.role,
				text,
				createdAt,
				...(toolCalls.length > 0 ? { toolCalls } : {}),
			});
		}
		return out;
	} catch {
		return [];
	}
}

function toStatus(raw: string): WorldsmithSessionStatus {
	if (
		raw === "idle" ||
		raw === "running" ||
		raw === "interrupted" ||
		raw === "error"
	) {
		return raw;
	}
	return "idle";
}

function rowToSession(row: WorldsmithSessionRow): WorldsmithSession {
	let parsedDraft: unknown = {};
	try {
		parsedDraft = JSON.parse(row.draft_json);
	} catch {
		parsedDraft = {};
	}
	const storyExists = row.story_row_id !== null;
	const finalizedStoryId = storyExists ? row.finalized_story_id : null;
	const finalizedStoryArchived = storyExists && row.story_archived_at !== null;
	return {
		id: row.id,
		title: row.title,
		status: toStatus(row.status),
		modelAlias: row.model_alias,
		thinking:
			row.thinking === "off" ||
			row.thinking === "low" ||
			row.thinking === "high"
				? row.thinking
				: "low",
		finalizedStoryId,
		finalizedStoryArchived,
		draft: normalizeWorldsmithDraft(parsedDraft),
		messages: parseMessages(row.messages_json),
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export function createWorldsmithSession(
	store: Pick<StoryStore, "extensionDb">,
	input: {
		readonly id?: string;
		readonly title?: string;
		readonly modelAlias?: string | null;
		readonly thinking?: AssistantThinking;
		readonly draft?: WorldsmithDraft;
	} = {},
): WorldsmithSession {
	const id = input.id?.trim() || randomUUID();
	const title = input.title?.trim() || input.draft?.title || "未命名构思";
	const thinking = input.thinking ?? DEFAULT_ASSISTANT_THINKING;
	assertAssistantThinking(thinking, "创世工坊思考强度");
	const modelAlias =
		input.modelAlias === undefined || input.modelAlias === null
			? null
			: input.modelAlias.trim() || null;
	const draft = input.draft
		? normalizeWorldsmithDraft(input.draft)
		: emptyWorldsmithDraft(title);
	const nowIso = new Date().toISOString();
	store.extensionDb
		.prepare(
			`INSERT INTO worldsmith_sessions
				(id, title, status, model_alias, thinking, draft_json, messages_json, finalized_story_id, created_at, updated_at)
			VALUES (?, ?, 'idle', ?, ?, ?, '[]', NULL, ?, ?)`,
		)
		.run(
			id,
			title,
			modelAlias,
			thinking,
			JSON.stringify(draft),
			nowIso,
			nowIso,
		);
	const created = getWorldsmithSession(store, id);
	if (created === null) {
		throw new Error(`创世工坊会话写入失败：${id}`);
	}
	return created;
}

export function getWorldsmithSession(
	store: Pick<StoryStore, "extensionDb">,
	id: string,
): WorldsmithSession | null {
	const row = store.extensionDb
		.prepare(
			`SELECT ws.id, ws.title, ws.status, ws.model_alias, ws.thinking, ws.draft_json, ws.messages_json, ws.finalized_story_id, ws.created_at, ws.updated_at,
				s.id AS story_row_id, s.archived_at AS story_archived_at
			FROM worldsmith_sessions ws
			LEFT JOIN stories s ON s.id = ws.finalized_story_id
			WHERE ws.id = ?`,
		)
		.get(id) as WorldsmithSessionRow | undefined;
	return row ? rowToSession(row) : null;
}

export function listWorldsmithSessions(
	store: Pick<StoryStore, "extensionDb">,
	limit = 50,
): WorldsmithSessionSummary[] {
	const rows = store.extensionDb
		.prepare(
			`SELECT ws.id, ws.title, ws.status, ws.model_alias, ws.thinking, ws.draft_json, ws.messages_json, ws.finalized_story_id, ws.created_at, ws.updated_at,
				s.id AS story_row_id, s.archived_at AS story_archived_at
			FROM worldsmith_sessions ws
			LEFT JOIN stories s ON s.id = ws.finalized_story_id
			ORDER BY ws.updated_at DESC, ws.id ASC
			LIMIT ?`,
		)
		.all(limit) as WorldsmithSessionRow[];
	return rows.map((row) => {
		const session = rowToSession(row);
		return {
			id: session.id,
			title: session.title,
			status: session.status,
			modelAlias: session.modelAlias,
			thinking: session.thinking,
			finalizedStoryId: session.finalizedStoryId,
			finalizedStoryArchived: session.finalizedStoryArchived,
			createdAt: session.createdAt,
			updatedAt: session.updatedAt,
		};
	});
}

export function updateWorldsmithSession(
	store: Pick<StoryStore, "extensionDb">,
	id: string,
	update: {
		readonly title?: string;
		readonly modelAlias?: string | null;
		readonly thinking?: AssistantThinking;
		readonly draft?: WorldsmithDraftPatch;
	},
): WorldsmithSession {
	const existing = getWorldsmithSession(store, id);
	if (existing === null) {
		throw new Error(`创世工坊会话不存在：${id}`);
	}
	const nextDraft =
		update.draft !== undefined
			? patchWorldsmithDraft(existing.draft, update.draft)
			: existing.draft;
	const nextTitle =
		update.title !== undefined
			? update.title.trim() || existing.title
			: update.draft?.title !== undefined
				? nextDraft.title
				: existing.title;
	const nextModelAlias =
		update.modelAlias !== undefined
			? update.modelAlias === null
				? null
				: update.modelAlias.trim() || null
			: existing.modelAlias;
	const nextThinking = update.thinking ?? existing.thinking;
	assertAssistantThinking(nextThinking, "创世工坊思考强度");
	const updatedAt = new Date().toISOString();
	store.extensionDb
		.prepare(
			`UPDATE worldsmith_sessions
			SET title = ?, model_alias = ?, thinking = ?, draft_json = ?, updated_at = ?
			WHERE id = ?`,
		)
		.run(
			nextTitle,
			nextModelAlias,
			nextThinking,
			JSON.stringify(nextDraft),
			updatedAt,
			id,
		);
	const saved = getWorldsmithSession(store, id);
	if (saved === null) throw new Error(`创世工坊会话更新后读取失败：${id}`);
	return saved;
}

export function appendWorldsmithMessage(
	store: Pick<StoryStore, "extensionDb">,
	id: string,
	message: WorldsmithMessage,
): WorldsmithSession {
	const existing = getWorldsmithSession(store, id);
	if (existing === null) {
		throw new Error(`创世工坊会话不存在：${id}`);
	}
	const nextMessages = [...existing.messages, message];
	const updatedAt = new Date().toISOString();
	store.extensionDb
		.prepare(
			"UPDATE worldsmith_sessions SET messages_json = ?, updated_at = ? WHERE id = ?",
		)
		.run(JSON.stringify(nextMessages), updatedAt, id);
	const saved = getWorldsmithSession(store, id);
	if (saved === null) throw new Error(`创世工坊会话消息写入后读取失败：${id}`);
	return saved;
}

export function setWorldsmithSessionStatus(
	store: Pick<StoryStore, "extensionDb">,
	id: string,
	status: WorldsmithSessionStatus,
): WorldsmithSession {
	const updatedAt = new Date().toISOString();
	store.extensionDb
		.prepare(
			"UPDATE worldsmith_sessions SET status = ?, updated_at = ? WHERE id = ?",
		)
		.run(status, updatedAt, id);
	const saved = getWorldsmithSession(store, id);
	if (saved === null) throw new Error(`创世工坊会话状态更新失败：${id}`);
	return saved;
}

export function setWorldsmithFinalizedStoryId(
	sqlite: SqliteExtensionPort,
	id: string,
	storyId: string,
): void {
	sqlite
		.prepare(
			"UPDATE worldsmith_sessions SET finalized_story_id = ?, updated_at = ? WHERE id = ?",
		)
		.run(storyId, new Date().toISOString(), id);
}

export function markInterruptedWorldsmithSessions(
	store: Pick<StoryStore, "extensionDb">,
): number {
	const result = store.extensionDb
		.prepare(
			"UPDATE worldsmith_sessions SET status = 'interrupted', updated_at = ? WHERE status = 'running'",
		)
		.run(new Date().toISOString());
	return result.changes;
}

export function deleteWorldsmithSession(
	store: Pick<StoryStore, "extensionDb">,
	id: string,
): boolean {
	const result = store.extensionDb
		.prepare("DELETE FROM worldsmith_sessions WHERE id = ?")
		.run(id);
	return result.changes > 0;
}
