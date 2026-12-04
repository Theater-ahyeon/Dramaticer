import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
	CONTEXT_TEMPLATE_UPDATE_KEYS,
	type ContextTemplateRecord,
	type CreateContextTemplateInput,
	type UpdateContextTemplateInput,
	assertStoredContextTemplate,
} from "../../domain/story-settings.js";
import { rejectUnknownKeys } from "../../json.js";
import { serializeJsonValue } from "../json-value.js";
import { assertNonEmptyString } from "./shared.js";

interface ContextTemplateRow {
	readonly id: string;
	readonly name: string;
	readonly template: string;
	readonly created_at: string;
	readonly updated_at: string;
}

function requireTemplateName(value: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error("上下文模板名称必须是非空字符串");
	}
	return value.trim();
}

function rowToContextTemplate(row: ContextTemplateRow): ContextTemplateRecord {
	const parsed: unknown = JSON.parse(row.template);
	assertStoredContextTemplate(parsed as ContextTemplateRecord["template"]);
	return {
		id: row.id,
		name: row.name,
		template: parsed as ContextTemplateRecord["template"],
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function findTemplateIdByName(
	db: Database.Database,
	name: string,
): string | null {
	const row = db
		.prepare("SELECT id FROM context_templates WHERE name = ?")
		.get(name) as { readonly id: string } | undefined;
	return row ? row.id : null;
}

export function createContextTemplate(
	db: Database.Database,
	input: CreateContextTemplateInput,
): ContextTemplateRecord {
	const name = requireTemplateName(input.name);
	assertStoredContextTemplate(input.template);
	if (findTemplateIdByName(db, name) !== null) {
		throw new Error(`上下文模板名称已存在：${name}`);
	}
	const id = randomUUID();
	const now = new Date().toISOString();
	db.prepare(
		`INSERT INTO context_templates (id, name, template, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?)`,
	).run(id, name, serializeJsonValue(input.template, "上下文模板"), now, now);
	const saved = getContextTemplate(db, id);
	if (!saved) {
		throw new Error(`上下文模板写入后读取失败：${id}`);
	}
	return saved;
}

export function getContextTemplate(
	db: Database.Database,
	id: string,
): ContextTemplateRecord | null {
	assertNonEmptyString(id, "上下文模板 id");
	const row = db
		.prepare("SELECT * FROM context_templates WHERE id = ?")
		.get(id) as ContextTemplateRow | undefined;
	return row ? rowToContextTemplate(row) : null;
}

export function listContextTemplates(
	db: Database.Database,
): ContextTemplateRecord[] {
	const rows = db
		.prepare("SELECT * FROM context_templates ORDER BY rowid ASC")
		.all() as ContextTemplateRow[];
	return rows.map(rowToContextTemplate);
}

export function updateContextTemplate(
	db: Database.Database,
	id: string,
	update: UpdateContextTemplateInput,
): ContextTemplateRecord {
	const current = getContextTemplate(db, id);
	if (!current) {
		throw new Error(`上下文模板不存在：${id}`);
	}
	rejectUnknownKeys(
		update as unknown as Record<string, unknown>,
		CONTEXT_TEMPLATE_UPDATE_KEYS,
		"上下文模板更新",
	);
	if (update.name === undefined && update.template === undefined) {
		throw new Error("上下文模板更新至少要包含 name 或 template");
	}
	const name =
		update.name === undefined ? current.name : requireTemplateName(update.name);
	if (name !== current.name) {
		const existingId = findTemplateIdByName(db, name);
		if (existingId !== null && existingId !== id) {
			throw new Error(`上下文模板名称已存在：${name}`);
		}
	}
	const template = update.template ?? current.template;
	assertStoredContextTemplate(template);
	db.prepare(
		`UPDATE context_templates
		SET name = ?, template = ?, updated_at = ?
		WHERE id = ?`,
	).run(
		name,
		serializeJsonValue(template, "上下文模板"),
		new Date().toISOString(),
		id,
	);
	const saved = getContextTemplate(db, id);
	if (!saved) {
		throw new Error(`上下文模板更新后读取失败：${id}`);
	}
	return saved;
}

export function findStoryUsingContextTemplate(
	db: Database.Database,
	id: string,
): string | null {
	const row = db
		.prepare(
			"SELECT story_id FROM story_settings WHERE template_id = ? LIMIT 1",
		)
		.get(id) as { readonly story_id: string } | undefined;
	return row ? row.story_id : null;
}

export function deleteContextTemplate(db: Database.Database, id: string): void {
	if (!getContextTemplate(db, id)) {
		throw new Error(`上下文模板不存在：${id}`);
	}
	const storyId = findStoryUsingContextTemplate(db, id);
	if (storyId !== null) {
		throw new Error(`上下文模板 ${id} 仍被故事 ${storyId} 引用，不能删除`);
	}
	db.prepare("DELETE FROM context_templates WHERE id = ?").run(id);
}
