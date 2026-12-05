import { randomUUID } from "node:crypto";
import {
	type CreatePersonaInput,
	type PersonaRecord,
	type UpdatePersonaInput,
	assertPersonaDescription,
	assertPersonaName,
	normalizeDefaultRoleSlot,
} from "../../domain/personas.js";
import { StoreRepo } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

interface PersonaRow {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly default_role_slot: string | null;
	readonly created_at: string;
	readonly updated_at: string;
}

function rowToPersona(row: PersonaRow): PersonaRecord {
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		defaultRoleSlot: row.default_role_slot,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export class PersonasRepo extends StoreRepo {
	listPersonas(): PersonaRecord[] {
		const rows = this.db
			.prepare(
				"SELECT id, name, description, default_role_slot, created_at, updated_at FROM personas ORDER BY updated_at DESC, name ASC",
			)
			.all() as PersonaRow[];
		return rows.map(rowToPersona);
	}

	getPersona(id: string): PersonaRecord | null {
		assertNonEmptyString(id, "人设 id");
		const row = this.db
			.prepare(
				"SELECT id, name, description, default_role_slot, created_at, updated_at FROM personas WHERE id = ?",
			)
			.get(id) as PersonaRow | undefined;
		return row === undefined ? null : rowToPersona(row);
	}

	createPersona(input: CreatePersonaInput): PersonaRecord {
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "人设 id");
		const name = assertPersonaName(input.name);
		const description = assertPersonaDescription(input.description);
		const defaultRoleSlot = normalizeDefaultRoleSlot(input.defaultRoleSlot);
		const createdAt = input.createdAt ?? new Date().toISOString();
		if (this.getPersona(id) !== null) {
			throw new Error(`人设已存在：${id}`);
		}
		this.db
			.prepare(
				`INSERT INTO personas (id, name, description, default_role_slot, created_at, updated_at)
				VALUES (?, ?, ?, ?, ?, ?)`,
			)
			.run(id, name, description, defaultRoleSlot, createdAt, createdAt);
		const saved = this.getPersona(id);
		if (saved === null) {
			throw new Error(`人设写入后读取失败：${id}`);
		}
		return saved;
	}

	updatePersona(id: string, patch: UpdatePersonaInput): PersonaRecord {
		assertNonEmptyString(id, "人设 id");
		const existing = this.getPersona(id);
		if (existing === null) {
			throw new Error(`人设不存在：${id}`);
		}
		const name =
			patch.name === undefined ? existing.name : assertPersonaName(patch.name);
		const description =
			patch.description === undefined
				? existing.description
				: assertPersonaDescription(patch.description);
		const defaultRoleSlot =
			patch.defaultRoleSlot === undefined
				? existing.defaultRoleSlot
				: normalizeDefaultRoleSlot(patch.defaultRoleSlot);
		const updatedAt = new Date().toISOString();
		this.db
			.prepare(
				`UPDATE personas
				SET name = ?, description = ?, default_role_slot = ?, updated_at = ?
				WHERE id = ?`,
			)
			.run(name, description, defaultRoleSlot, updatedAt, id);
		const saved = this.getPersona(id);
		if (saved === null) {
			throw new Error(`人设更新后读取失败：${id}`);
		}
		return saved;
	}

	deletePersona(id: string): boolean {
		assertNonEmptyString(id, "人设 id");
		const info = this.db.prepare("DELETE FROM personas WHERE id = ?").run(id);
		return info.changes > 0;
	}
}
