import { randomUUID } from "node:crypto";
import {
	type CreatePersonaInput,
	type PersonaRecord,
	type UpdatePersonaInput,
	assertPersonaDescription,
	assertPersonaName,
	normalizeDefaultRoleSlot,
	normalizeOptionalPersonaText,
	normalizePersonaInjectDepth,
} from "../../domain/personas.js";
import { StoreRepo } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

interface PersonaRow {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly default_role_slot: string | null;
	readonly avatar_media_id: string | null;
	readonly inject_position: string | null;
	readonly inject_depth: number | null;
	readonly inject_role: string | null;
	readonly default_card_id: string | null;
	readonly created_at: string;
	readonly updated_at: string;
}

const COLUMNS = `id, name, description, default_role_slot, avatar_media_id,
	inject_position, inject_depth, inject_role, default_card_id, created_at, updated_at`;

function rowToPersona(row: PersonaRow): PersonaRecord {
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		defaultRoleSlot: row.default_role_slot,
		avatarMediaId: row.avatar_media_id,
		injectPosition: row.inject_position,
		injectDepth: row.inject_depth,
		injectRole: row.inject_role,
		defaultCardId: row.default_card_id,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

function optionalId(value: unknown, label: string): string | null {
	const normalized = normalizeOptionalPersonaText(value, label);
	if (normalized !== null) assertNonEmptyString(normalized, label);
	return normalized;
}

export class PersonasRepo extends StoreRepo {
	listPersonas(): PersonaRecord[] {
		return (
			this.db
				.prepare(
					`SELECT ${COLUMNS} FROM personas ORDER BY updated_at DESC, name ASC`,
				)
				.all() as PersonaRow[]
		).map(rowToPersona);
	}

	getPersona(id: string): PersonaRecord | null {
		assertNonEmptyString(id, "人设 id");
		const row = this.db
			.prepare(`SELECT ${COLUMNS} FROM personas WHERE id = ?`)
			.get(id) as PersonaRow | undefined;
		return row === undefined ? null : rowToPersona(row);
	}

	createPersona(input: CreatePersonaInput): PersonaRecord {
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "人设 id");
		const values = this.validateInput(input);
		const createdAt = input.createdAt ?? new Date().toISOString();
		if (this.getPersona(id) !== null) throw new Error(`人设已存在：${id}`);
		this.db
			.prepare(
				`INSERT INTO personas (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				id,
				values.name,
				values.description,
				values.defaultRoleSlot,
				values.avatarMediaId,
				values.injectPosition,
				values.injectDepth,
				values.injectRole,
				values.defaultCardId,
				createdAt,
				createdAt,
			);
		const saved = this.getPersona(id);
		if (saved === null) throw new Error(`人设写入后读取失败：${id}`);
		return saved;
	}

	updatePersona(id: string, patch: UpdatePersonaInput): PersonaRecord {
		assertNonEmptyString(id, "人设 id");
		const existing = this.getPersona(id);
		if (existing === null) throw new Error(`人设不存在：${id}`);
		const values = {
			name:
				patch.name === undefined
					? existing.name
					: assertPersonaName(patch.name),
			description:
				patch.description === undefined
					? existing.description
					: assertPersonaDescription(patch.description),
			defaultRoleSlot:
				patch.defaultRoleSlot === undefined
					? existing.defaultRoleSlot
					: normalizeDefaultRoleSlot(patch.defaultRoleSlot),
			avatarMediaId:
				patch.avatarMediaId === undefined
					? (existing.avatarMediaId ?? null)
					: optionalId(patch.avatarMediaId, "头像媒体 id"),
			injectPosition:
				patch.injectPosition === undefined
					? (existing.injectPosition ?? null)
					: normalizeOptionalPersonaText(patch.injectPosition, "注入位置"),
			injectDepth:
				patch.injectDepth === undefined
					? (existing.injectDepth ?? null)
					: normalizePersonaInjectDepth(patch.injectDepth),
			injectRole:
				patch.injectRole === undefined
					? (existing.injectRole ?? null)
					: normalizeOptionalPersonaText(patch.injectRole, "注入角色"),
			defaultCardId:
				patch.defaultCardId === undefined
					? (existing.defaultCardId ?? null)
					: optionalId(patch.defaultCardId, "默认角色卡 id"),
		};
		this.db
			.prepare(`UPDATE personas SET name = ?, description = ?, default_role_slot = ?,
			avatar_media_id = ?, inject_position = ?, inject_depth = ?, inject_role = ?, default_card_id = ?, updated_at = ? WHERE id = ?`)
			.run(
				values.name,
				values.description,
				values.defaultRoleSlot,
				values.avatarMediaId,
				values.injectPosition,
				values.injectDepth,
				values.injectRole,
				values.defaultCardId,
				new Date().toISOString(),
				id,
			);
		const saved = this.getPersona(id);
		if (saved === null) throw new Error(`人设更新后读取失败：${id}`);
		return saved;
	}

	deletePersona(id: string): boolean {
		assertNonEmptyString(id, "人设 id");
		return (
			this.db.prepare("DELETE FROM personas WHERE id = ?").run(id).changes > 0
		);
	}

	private validateInput(input: CreatePersonaInput | UpdatePersonaInput): {
		name: string;
		description: string;
		defaultRoleSlot: string | null;
		avatarMediaId: string | null;
		injectPosition: string | null;
		injectDepth: number | null;
		injectRole: string | null;
		defaultCardId: string | null;
	} {
		if (input.name === undefined || input.description === undefined) {
			throw new Error("人设名称与描述不能为空");
		}
		return {
			name: assertPersonaName(input.name),
			description: assertPersonaDescription(input.description),
			defaultRoleSlot: normalizeDefaultRoleSlot(input.defaultRoleSlot),
			avatarMediaId: optionalId(input.avatarMediaId, "头像媒体 id"),
			injectPosition: normalizeOptionalPersonaText(
				input.injectPosition,
				"注入位置",
			),
			injectDepth: normalizePersonaInjectDepth(input.injectDepth),
			injectRole: normalizeOptionalPersonaText(input.injectRole, "注入角色"),
			defaultCardId: optionalId(input.defaultCardId, "默认角色卡 id"),
		};
	}
}
