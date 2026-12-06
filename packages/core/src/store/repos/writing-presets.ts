import { randomUUID } from "node:crypto";
import {
	type CreateWritingPresetInput,
	type UpdateWritingPresetInput,
	type WritingPresetRecord,
	assertWritingPresetJson,
	assertWritingPresetName,
} from "../../domain/writing-presets.js";
import { StoreRepo } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

interface WritingPresetRow {
	readonly id: string;
	readonly name: string;
	readonly raw_json: string;
	readonly is_default: number;
	readonly created_at: string;
	readonly updated_at: string;
}

function rowToWritingPreset(row: WritingPresetRow): WritingPresetRecord {
	return {
		id: row.id,
		name: row.name,
		rawJson: row.raw_json,
		isDefault: row.is_default === 1,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
	};
}

export class WritingPresetsRepo extends StoreRepo {
	listWritingPresets(): WritingPresetRecord[] {
		const rows = this.db
			.prepare(
				`SELECT id, name, raw_json, is_default, created_at, updated_at
				FROM writing_presets
				ORDER BY is_default DESC, updated_at DESC, name ASC`,
			)
			.all() as WritingPresetRow[];
		return rows.map(rowToWritingPreset);
	}

	getWritingPreset(id: string): WritingPresetRecord | null {
		assertNonEmptyString(id, "预设 id");
		const row = this.db
			.prepare(
				`SELECT id, name, raw_json, is_default, created_at, updated_at
				FROM writing_presets
				WHERE id = ?`,
			)
			.get(id) as WritingPresetRow | undefined;
		return row === undefined ? null : rowToWritingPreset(row);
	}

	getDefaultWritingPreset(): WritingPresetRecord | null {
		const row = this.db
			.prepare(
				`SELECT id, name, raw_json, is_default, created_at, updated_at
				FROM writing_presets
				WHERE is_default = 1
				LIMIT 1`,
			)
			.get() as WritingPresetRow | undefined;
		return row === undefined ? null : rowToWritingPreset(row);
	}

	createWritingPreset(input: CreateWritingPresetInput): WritingPresetRecord {
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "预设 id");
		const name = assertWritingPresetName(input.name);
		const rawJson = assertWritingPresetJson(input.rawJson);
		const isDefault = input.isDefault === true;
		const createdAt = input.createdAt ?? new Date().toISOString();
		return this.db.transaction((): WritingPresetRecord => {
			if (this.getWritingPreset(id) !== null) {
				throw new Error(`预设已存在：${id}`);
			}
			if (isDefault) {
				this.db
					.prepare(
						"UPDATE writing_presets SET is_default = 0 WHERE is_default = 1",
					)
					.run();
			}
			this.db
				.prepare(
					`INSERT INTO writing_presets (id, name, raw_json, is_default, created_at, updated_at)
					VALUES (?, ?, ?, ?, ?, ?)`,
				)
				.run(id, name, rawJson, isDefault ? 1 : 0, createdAt, createdAt);
			const saved = this.getWritingPreset(id);
			if (saved === null) {
				throw new Error(`预设写入后读取失败：${id}`);
			}
			return saved;
		})();
	}

	updateWritingPreset(
		id: string,
		patch: UpdateWritingPresetInput,
	): WritingPresetRecord {
		assertNonEmptyString(id, "预设 id");
		return this.db.transaction((): WritingPresetRecord => {
			const existing = this.getWritingPreset(id);
			if (existing === null) {
				throw new Error(`预设不存在：${id}`);
			}
			const name =
				patch.name === undefined
					? existing.name
					: assertWritingPresetName(patch.name);
			const rawJson =
				patch.rawJson === undefined
					? existing.rawJson
					: assertWritingPresetJson(patch.rawJson);
			const isDefault =
				patch.isDefault === undefined ? existing.isDefault : patch.isDefault;
			const updatedAt = new Date().toISOString();
			if (isDefault && !existing.isDefault) {
				this.db
					.prepare(
						"UPDATE writing_presets SET is_default = 0 WHERE is_default = 1",
					)
					.run();
			}
			this.db
				.prepare(
					`UPDATE writing_presets
					SET name = ?, raw_json = ?, is_default = ?, updated_at = ?
					WHERE id = ?`,
				)
				.run(name, rawJson, isDefault ? 1 : 0, updatedAt, id);
			const saved = this.getWritingPreset(id);
			if (saved === null) {
				throw new Error(`预设更新后读取失败：${id}`);
			}
			return saved;
		})();
	}

	setDefaultWritingPreset(id: string | null): WritingPresetRecord | null {
		return this.db.transaction((): WritingPresetRecord | null => {
			if (id === null) {
				this.db
					.prepare(
						"UPDATE writing_presets SET is_default = 0 WHERE is_default = 1",
					)
					.run();
				return null;
			}
			assertNonEmptyString(id, "预设 id");
			const existing = this.getWritingPreset(id);
			if (existing === null) {
				throw new Error(`预设不存在：${id}`);
			}
			const updatedAt = new Date().toISOString();
			this.db
				.prepare(
					"UPDATE writing_presets SET is_default = 0 WHERE is_default = 1 AND id <> ?",
				)
				.run(id);
			this.db
				.prepare(
					"UPDATE writing_presets SET is_default = 1, updated_at = ? WHERE id = ?",
				)
				.run(updatedAt, id);
			const saved = this.getWritingPreset(id);
			if (saved === null) {
				throw new Error(`预设设为默认后读取失败：${id}`);
			}
			return saved;
		})();
	}

	deleteWritingPreset(id: string): boolean {
		assertNonEmptyString(id, "预设 id");
		const info = this.db
			.prepare("DELETE FROM writing_presets WHERE id = ?")
			.run(id);
		return info.changes > 0;
	}
}
