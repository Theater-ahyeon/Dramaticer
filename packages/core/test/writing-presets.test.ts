import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { afterEach, describe, expect, it } from "vitest";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	applyMigrations,
	buildMigrations,
} from "../../../scripts/legacy-v109/migrations.js";
import { migrateLegacyDatabase } from "../../../scripts/migrate-legacy-v109.js";
import {
	StoryStore,
	assertWritingPresetJson,
	assertWritingPresetName,
} from "../src/index.js";

const tempDirs: string[] = [];

function createTempDbPath(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-preset-lib-"));
	tempDirs.push(dir);
	return join(dir, "story.sqlite");
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 50,
			});
		}
	}
});

describe("WritingPresetsRepo 全局写作预设库", () => {
	it("校验名称与 JSON 对象输入", () => {
		expect(assertWritingPresetName("  长篇细腻  ")).toBe("长篇细腻");
		expect(() => assertWritingPresetName("   ")).toThrow(/必须是非空字符串/);
		expect(assertWritingPresetJson('  {"temperature":0.8}  ')).toBe(
			'{"temperature":0.8}',
		);
		expect(() => assertWritingPresetJson("")).toThrow(/必须是非空 JSON/);
		expect(() => assertWritingPresetJson("{bad")).toThrow(/不是合法的 JSON/);
		expect(() => assertWritingPresetJson("[1,2,3]")).toThrow(
			/必须是 JSON 对象/,
		);
	});

	it("支持完整 CRUD、单默认互斥与取消默认", () => {
		const store = StoryStore.open(":memory:");
		try {
			expect(store.listWritingPresets()).toEqual([]);
			expect(store.getDefaultWritingPreset()).toBeNull();

			const first = store.createWritingPreset({
				name: "沉静长文",
				rawJson: JSON.stringify({ temperature: 0.7, max_tokens: 2048 }),
				isDefault: true,
			});
			expect(first.name).toBe("沉静长文");
			expect(first.isDefault).toBe(true);
			expect(store.getDefaultWritingPreset()?.id).toBe(first.id);

			const second = store.createWritingPreset({
				name: "紧凑对白",
				rawJson: JSON.stringify({ temperature: 0.9 }),
			});
			expect(second.isDefault).toBe(false);
			// 默认项始终排在列表最前
			expect(store.listWritingPresets().map((item) => item.id)).toEqual([
				first.id,
				second.id,
			]);

			// 切换默认预设：原默认自动清除，全局始终至多 1 个默认
			const promoted = store.setDefaultWritingPreset(second.id);
			expect(promoted?.id).toBe(second.id);
			expect(promoted?.isDefault).toBe(true);
			expect(store.getWritingPreset(first.id)?.isDefault).toBe(false);
			expect(store.getDefaultWritingPreset()?.id).toBe(second.id);
			expect(
				store.listWritingPresets().filter((item) => item.isDefault),
			).toHaveLength(1);

			// 重命名与更新 JSON
			const renamed = store.updateWritingPreset(first.id, {
				name: "沉静长文 v2",
				rawJson: JSON.stringify({ temperature: 0.65 }),
			});
			expect(renamed.name).toBe("沉静长文 v2");
			expect(renamed.rawJson).toBe('{"temperature":0.65}');
			expect(renamed.isDefault).toBe(false);

			// 取消默认
			expect(store.setDefaultWritingPreset(null)).toBeNull();
			expect(store.getDefaultWritingPreset()).toBeNull();
			expect(store.getWritingPreset(second.id)?.isDefault).toBe(false);

			// 通过 updateWritingPreset 设为默认
			const viaUpdate = store.updateWritingPreset(first.id, {
				isDefault: true,
			});
			expect(viaUpdate.isDefault).toBe(true);
			expect(store.getDefaultWritingPreset()?.id).toBe(first.id);

			// 删除默认预设后不再有默认项
			expect(store.deleteWritingPreset(first.id)).toBe(true);
			expect(store.deleteWritingPreset(first.id)).toBe(false);
			expect(store.getDefaultWritingPreset()).toBeNull();
			expect(store.listWritingPresets().map((item) => item.id)).toEqual([
				second.id,
			]);
		} finally {
			store.close();
		}
	});

	it("支持通过 UoW 事务端口读写并在异常时回滚", () => {
		const store = StoryStore.open(":memory:");
		try {
			expect(() =>
				store.uow.run((ports) => {
					ports.writingPresets.createWritingPreset({
						id: "uow-preset",
						name: "事务预设",
						rawJson: '{"temperature":0.75}',
						isDefault: true,
					});
					throw new Error("rollback");
				}),
			).toThrow("rollback");

			expect(store.getWritingPreset("uow-preset")).toBeNull();
			expect(store.getDefaultWritingPreset()).toBeNull();
		} finally {
			store.close();
		}
	});

	it("v97 旧库离线迁移后可用 writing_presets 表并保留旧故事", () => {
		const dbPath = createTempDbPath();
		const inputPath = createTempDbPath();
		const raw = new Database(inputPath);
		try {
			raw.pragma("foreign_keys = ON");
			sqliteVec.load(raw);
			const migrationsUpTo97 = buildMigrations(
				DEFAULT_EMBEDDING_DIMENSIONS,
			).slice(0, 97);
			applyMigrations(raw, migrationsUpTo97);
			raw
				.prepare(
					"INSERT INTO stories (id, title, created_at, head_node_id) VALUES (?, ?, ?, NULL)",
				)
				.run("legacy-v97", "旧故事", "2026-01-15T08:00:00.000Z");
		} finally {
			raw.close();
		}

		migrateLegacyDatabase(inputPath, dbPath);
		const store = StoryStore.open(dbPath);
		try {
			expect(store.getSchemaVersion()).toBe(1);
			expect(store.getStory("legacy-v97")?.title).toBe("旧故事");
			const created = store.createWritingPreset({
				name: "迁移后预设",
				rawJson: '{"temperature":0.8}',
				isDefault: true,
			});
			expect(store.getDefaultWritingPreset()?.id).toBe(created.id);
		} finally {
			store.close();
		}
	});
});
