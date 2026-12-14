import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	applyMigrations,
	buildMigrations,
} from "../../../scripts/legacy-v109/migrations.js";
import { migrateLegacyDatabase } from "../../../scripts/migrate-legacy-v109.js";
import { StoryStore } from "../src/index.js";

function createMigratedDatabaseAt(targetVersion: 103 | 104): string {
	const directory = mkdtempSync(
		join(import.meta.dirname, `.tmp-v${targetVersion}-`),
	);
	onTestFinished(() => {
		rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
	});
	const path = join(directory, "story.db");
	const inputPath = join(directory, "legacy.db");
	const db = new Database(inputPath);
	try {
		db.pragma("foreign_keys = ON");
		sqliteVec.load(db);
		applyMigrations(
			db,
			buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS).slice(0, targetVersion),
			{ forceIncremental: true },
		);
		const now = "2026-01-01T00:00:00.000Z";
		db.prepare(
			"INSERT INTO stories (id, title, created_at) VALUES (?, ?, ?)",
		).run("story-1", "升级前故事", now);
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, NULL, 'user', ?, ?)",
		).run("node-1", "story-1", "开场", now);
		db.prepare(
			`INSERT INTO character_cards (id, name, avatar_media_id, format, payload_json, tags_json, folder, favorite, creator_notes, created_at, updated_at)
			VALUES (?, ?, NULL, 'dramaticer', '{}', '["旧卡"]', NULL, 1, '备注', ?, ?)`,
		).run("legacy-card-1", "旧角色", now, now);
		db.prepare(
			`INSERT INTO global_lorebooks (id, name, description, entries_json, ext_json, created_at, updated_at)
			VALUES (?, ?, ?, '[]', '{"origin":"legacy"}', ?, ?)`,
		).run("legacy-lore-1", "旧设定书", "描述", now, now);
		db.prepare(
			`INSERT INTO story_lorebook_links (story_id, lorebook_id, enabled, priority, updated_at)
			VALUES (?, ?, 1, 5, ?)`,
		).run("story-1", "legacy-lore-1", now);
		db.prepare(
			`INSERT INTO global_regex_scripts (id, name, find_regex, replace_string, updated_at)
			VALUES (?, ?, 'foo', 'bar', ?)`,
		).run("legacy-regex-1", "旧正则", now);
		for (const [index, scope] of ["local", "session"].entries()) {
			if (targetVersion === 103) {
				db.prepare(
					"INSERT INTO sandbox_storage (story_id, scope, key, value, updated_at) VALUES (?, ?, ?, ?, ?)",
				).run("story-1", scope, `key-${index}`, `value-${index}`, now);
			} else {
				db.prepare(
					"INSERT INTO sandbox_storage (story_id, scope_kind, scope, node_id, script_id, key, value, updated_at) VALUES (?, ?, ?, NULL, NULL, ?, ?, ?)",
				).run("story-1", scope, scope, `key-${index}`, `value-${index}`, now);
			}
		}
		for (let index = 0; index < 2; index += 1) {
			if (targetVersion === 103) {
				db.prepare(
					`INSERT INTO player_edits
					(story_id, node_id, kind, target, value, locked, disabled, source, note, created_at)
					VALUES (?, NULL, 'state', ?, ?, 0, 0, 'player', NULL, ?)`,
				).run("story-1", `player.value-${index}`, index, now);
			} else {
				db.prepare(
					`INSERT INTO player_edits
					(story_id, node_id, kind, target, value, locked, disabled, source, note, created_at, sync_uid)
					VALUES (?, NULL, 'state', ?, ?, 0, 0, 'player', NULL, ?, ?)`,
				).run(
					"story-1",
					`player.value-${index}`,
					index,
					now,
					`pe_${String(index).padStart(32, "0")}`,
				);
			}
		}
	} finally {
		db.close();
	}
	migrateLegacyDatabase(inputPath, path, {
		mediaDir: join(directory, "media"),
		sourceMediaDir: join(directory, "legacy-media"),
	});
	return path;
}

function readColumns(store: StoryStore, table: string): readonly string[] {
	return (
		store.extensionDb.prepare(`PRAGMA table_info(${table})`).all() as {
			readonly name: string;
		}[]
	).map((row) => row.name);
}

describe("v103/v104 离线迁移与空库基线", () => {
	it.each([103, 104] as const)(
		"v%i 旧库离线迁移到版本 1 时无损迁移资产数据并清理旧 ST 表名",
		(startVersion) => {
			const path = createMigratedDatabaseAt(startVersion);
			const store = StoryStore.open(path);
			onTestFinished(() => store.close());

			expect(store.extensionDb.prepare("PRAGMA user_version").get()).toEqual({
				user_version: 1,
			});

			const existingTables = new Set(
				(
					store.extensionDb
						.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
						.all() as { readonly name: string }[]
				).map((row) => row.name),
			);
			for (const legacyTable of [
				"character_cards",
				"global_lorebooks",
				"story_lorebook_links",
				"global_regex_scripts",
			]) {
				expect(existingTables.has(legacyTable)).toBe(false);
			}
			for (const neutralTable of [
				"media_blobs",
				"character_profiles",
				"lore_libraries",
				"lore_library_links",
				"text_transforms",
				"story_cast_members",
			]) {
				expect(existingTables.has(neutralTable)).toBe(true);
			}

			expect(store.getCharacterProfile("legacy-card-1")).toMatchObject({
				name: "旧角色",
				sourceBlobId: null,
				ext: {},
				tags: ["旧卡"],
				favorite: true,
			});
			expect(store.getLoreLibrary("legacy-lore-1")).toMatchObject({
				name: "旧设定书",
				description: "描述",
				ext: { origin: "legacy" },
			});
			expect(store.listLoreLibraryLinks("story-1")).toEqual([
				expect.objectContaining({
					storyId: "story-1",
					libraryId: "legacy-lore-1",
					enabled: true,
					priority: 5,
				}),
			]);
			expect(store.getTextTransform("legacy-regex-1")).toMatchObject({
				name: "旧正则",
				findRegex: "foo",
				replaceString: "bar",
				ext: {},
			});
			expect(readColumns(store, "state_diffs")).toEqual(
				expect.arrayContaining(["anchor_start", "anchor_end"]),
			);

			const edits = store.extensionDb
				.prepare("SELECT sync_uid FROM player_edits ORDER BY id")
				.all() as { readonly sync_uid: string }[];
			expect(edits).toHaveLength(2);
			expect(
				edits.every((edit) => /^pe_[0-9a-f]{32}$/.test(edit.sync_uid)),
			).toBe(true);
			expect(new Set(edits.map((edit) => edit.sync_uid)).size).toBe(2);
			expect(() =>
				store.extensionDb
					.prepare("UPDATE player_edits SET note = '改写' WHERE id = 1")
					.run(),
			).toThrow("玩家的修改不可修改");
			expect(() =>
				store.extensionDb
					.prepare("DELETE FROM player_edits WHERE id = 1")
					.run(),
			).toThrow("玩家的修改不可删除");

			expect(store.listSandboxStorage("story-1")).toEqual([
				{
					storyId: "story-1",
					scopeKind: "local",
					scope: "local",
					nodeId: null,
					scriptId: null,
					key: "key-0",
					value: "value-0",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
				{
					storyId: "story-1",
					scopeKind: "session",
					scope: "session",
					nodeId: null,
					scriptId: null,
					key: "key-1",
					value: "value-1",
					updatedAt: "2026-01-01T00:00:00.000Z",
				},
			]);
		},
	);

	it("空库基线与增量迁移具有相同的最终表结构、索引与触发器", () => {
		const upgraded = StoryStore.open(createMigratedDatabaseAt(103));
		onTestFinished(() => upgraded.close());
		const baseline = StoryStore.open(":memory:");
		onTestFinished(() => baseline.close());

		for (const table of [
			"media_blobs",
			"character_profiles",
			"lore_libraries",
			"lore_library_links",
			"text_transforms",
			"story_cast_members",
			"state_diffs",
			"player_edits",
			"sandbox_storage",
		]) {
			expect(readColumns(baseline, table), table).toEqual(
				readColumns(upgraded, table),
			);
		}
		const readTriggers = (store: StoryStore) =>
			(
				store.extensionDb
					.prepare(
						"SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('player_edits', 'sandbox_storage', 'story_cast_members') ORDER BY name",
					)
					.all() as { readonly name: string; readonly tbl_name: string }[]
			).map(({ name, tbl_name: table }) => `${table}.${name}`);
		expect(readTriggers(baseline)).toEqual(readTriggers(upgraded));
		expect(readTriggers(upgraded)).toEqual([
			"player_edits.player_edits_immutable",
			"player_edits.player_edits_no_delete",
			"sandbox_storage.sandbox_storage_story_matches_node",
			"sandbox_storage.sandbox_storage_update_story_matches_node",
			"story_cast_members.story_cast_members_story_matches_entity",
			"story_cast_members.story_cast_members_update_story_matches_entity",
		]);
		const readIndexes = (store: StoryStore) =>
			store.extensionDb
				.prepare(
					`SELECT name FROM sqlite_master WHERE type = 'index' AND name IN (
						'idx_player_edits_sync_uid',
						'sandbox_storage_story_idx',
						'idx_lore_library_links_story',
						'idx_lore_library_links_library',
						'idx_story_cast_members_story',
						'idx_story_cast_members_entity'
					) ORDER BY name`,
				)
				.all();
		expect(readIndexes(baseline)).toEqual(readIndexes(upgraded));
	});
});
