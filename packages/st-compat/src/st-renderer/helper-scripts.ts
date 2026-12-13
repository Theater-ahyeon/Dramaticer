import { type JsonObject, isJsonObject } from "@dramaticer/core";
import type { StCharacterCard } from "../character-card.js";

/** 酒馆助手脚本常用的事件名；值是字符串，脚本也可以监听自定义事件。 */
export const ST_HELPER_TAVERN_EVENTS = {
	MESSAGE_SENT: "message_sent",
	MESSAGE_RECEIVED: "message_received",
	MESSAGE_EDITED: "message_edited",
	MESSAGE_DELETED: "message_deleted",
	MESSAGE_SWIPED: "message_swiped",
	MESSAGE_UPDATED: "message_updated",
	MESSAGE_SWIPE_DELETED: "message_swipe_deleted",
	MESSAGE_REASONING_EDITED: "message_reasoning_edited",
	MESSAGE_REASONING_DELETED: "message_reasoning_deleted",
	MESSAGE_FILE_EMBEDDED: "message_file_embedded",
	MORE_MESSAGES_LOADED: "more_messages_loaded",
	GENERATION_STARTED: "generation_started",
	GENERATION_STOPPED: "generation_stopped",
	GENERATION_ENDED: "generation_ended",
	GENERATION_BEFORE_COMMANDS: "generation_before_commands",
	GENERATION_AFTER_COMMANDS: "generation_after_commands",
	CHAT_CHANGED: "chat_changed",
	CHAT_CREATED: "chat_created",
	CHAT_DELETED: "chat_deleted",
	CHARACTER_EDITED: "character_edited",
	CHARACTER_DELETED: "character_deleted",
	CHARACTER_DUPLICATED: "character_duplicated",
	CHARACTER_RENAMED: "character_renamed",
	GROUP_UPDATED: "group_updated",
	WORLDINFO_UPDATED: "worldinfo_updated",
	SETTINGS_LOADED: "settings_loaded",
	SETTINGS_UPDATED: "settings_updated",
	EXTENSIONS_FIRST_LOAD: "extensions_first_load",
	EXTENSION_SETTINGS_LOADED: "extension_settings_loaded",
	APP_READY: "app_ready",
	USER_MESSAGE_RENDERED: "user_message_rendered",
	CHARACTER_MESSAGE_RENDERED: "character_message_rendered",
	IMPERSONATE_READY: "impersonate_ready",
} as const;

export type StHelperTavernEvent =
	(typeof ST_HELPER_TAVERN_EVENTS)[keyof typeof ST_HELPER_TAVERN_EVENTS];

/** 角色卡里酒馆助手脚本库的一条脚本；正文保持原样。 */
export interface StHelperScript {
	readonly id: string;
	readonly name: string;
	readonly content: string;
	readonly enabled: boolean;
	readonly type: string;
	readonly info: string;
	readonly button: JsonObject;
	readonly data: JsonObject;
	readonly source: "card";
}

/**
 * 读取 `extensions.tavern_helper.scripts`（同时兼容对象形式 `{ scripts }` 与酒馆助手 v3 元组数组形式
 * `[["scripts", [...]], ["variables", {...}]]`）。上游脚本库允许禁用脚本留在卡里，
 * 所以禁用的条目照常返回；重复 id 与错误结构直接失败，不猜测修复。
 */
export function discoverStHelperScripts(
	card: StCharacterCard,
): readonly StHelperScript[] {
	const tavernHelper = card.extensions.tavern_helper;
	if (tavernHelper === undefined || tavernHelper === null) return [];
	let rawScripts: unknown;
	if (Array.isArray(tavernHelper)) {
		const isTupleEntries = tavernHelper.every(
			(item) =>
				Array.isArray(item) && item.length >= 2 && typeof item[0] === "string",
		);
		if (!isTupleEntries) {
			throw new Error("角色卡 extensions.tavern_helper 必须是对象");
		}
		const scriptsEntry = tavernHelper.find(
			(item) => Array.isArray(item) && item[0] === "scripts",
		);
		rawScripts = Array.isArray(scriptsEntry) ? scriptsEntry[1] : undefined;
	} else if (isJsonObject(tavernHelper)) {
		rawScripts = tavernHelper.scripts;
	} else {
		throw new Error("角色卡 extensions.tavern_helper 必须是对象");
	}
	if (rawScripts === undefined || rawScripts === null) return [];
	if (!Array.isArray(rawScripts)) {
		throw new Error("角色卡 extensions.tavern_helper.scripts 必须是数组");
	}
	const seen = new Set<string>();
	const scripts: StHelperScript[] = [];
	for (const [index, raw] of rawScripts.entries()) {
		const label = `角色卡 extensions.tavern_helper.scripts[${index}]`;
		if (!isJsonObject(raw)) {
			throw new Error(`${label} 必须是对象`);
		}
		const id = readString(raw, "id", label);
		if (seen.has(id)) {
			throw new Error(`${label}.id 重复：${id}`);
		}
		seen.add(id);
		scripts.push({
			id,
			name: readString(raw, "name", label),
			content: readString(raw, "content", label),
			enabled: readBoolean(raw, "enabled", label),
			type: readString(raw, "type", label),
			info: readOptionalString(raw, "info", label),
			button: readOptionalObject(raw, "button", label),
			data: readOptionalObject(raw, "data", label),
			source: "card",
		});
	}
	return scripts;
}

function readString(source: JsonObject, key: string, label: string): string {
	const value = source[key];
	if (typeof value !== "string" || value.length === 0) {
		throw new Error(`${label}.${key} 必须是非空字符串`);
	}
	return value;
}

function readOptionalString(
	source: JsonObject,
	key: string,
	label: string,
): string {
	const value = source[key];
	if (value === undefined || value === null) return "";
	if (typeof value !== "string") {
		throw new Error(`${label}.${key} 必须是字符串`);
	}
	return value;
}

function readBoolean(source: JsonObject, key: string, label: string): boolean {
	const value = source[key];
	if (typeof value !== "boolean") {
		throw new Error(`${label}.${key} 必须是布尔值`);
	}
	return value;
}

function readOptionalObject(
	source: JsonObject,
	key: string,
	label: string,
): JsonObject {
	const value = source[key];
	if (value === undefined || value === null) return {};
	if (!isJsonObject(value)) {
		throw new Error(`${label}.${key} 必须是对象`);
	}
	return value;
}
