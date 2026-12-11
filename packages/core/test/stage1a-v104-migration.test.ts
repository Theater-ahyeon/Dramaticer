import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { describe, expect, it, onTestFinished } from "vitest";
import { StoryStore } from "../src/index.js";
import {
	DEFAULT_EMBEDDING_DIMENSIONS,
	applyMigrations,
	buildMigrations,
} from "../src/store/migrations.js";

function createV103Database(): string {
	const directory = mkdtempSync(join(import.meta.dirname, ".tmp-v104-"));
	onTestFinished(() => {
		rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
	});
	const path = join(directory, "story.db");
	const db = new Database(path);
	try {
		db.pragma("foreign_keys = ON");
		sqliteVec.load(db);
		applyMigrations(
			db,
			buildMigrations(DEFAULT_EMBEDDING_DIMENSIONS).slice(0, 103),
			{ forceIncremental: true },
		);
		const now = "2026-01-01T00:00:00.000Z";
		db.prepare(
			"INSERT INTO stories (id, title, created_at) VALUES (?, ?, ?)",
		).run("story-1", "升级前故事", now);
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, NULL, 'user', ?, ?)",
		).run("node-1", "story-1", "开场", now);
		for (const [index, scope] of ["local", "session"].entries()) {
			db.prepare(
				"INSERT INTO sandbox_storage (story_id, scope, key, value, updated_at) VALUES (?, ?, ?, ?, ?)",
			).run("story-1", scope, `key-${index}`, `value-${index}`, now);
		}
		for (let index = 0; index < 2; index += 1) {
			db.prepare(
				`INSERT INTO player_edits
				(story_id, node_id, kind, target, value, locked, disabled, source, note, created_at)
				VALUES (?, NULL, 'state', ?, ?, 0, 0, 'player', NULL, ?)`,
			).run("story-1", `player.value-${index}`, index, now);
		}
	} finally {
		db.close();
	}
	return path;
}

function readColumns(store: StoryStore, table: string): readonly string[] {
	return (
		store.extensionDb.prepare(`PRAGMA table_info(${table})`).all() as {
			readonly name: string;
		}[]
	).map((row) => row.name);
}

describe("v104 迁移与空库基线", () => {
	it("从 v103 升级时回填同步标识并保留旧沙箱数据", () => {
		const path = createV103Database();
		const store = StoryStore.open(path);
		onTestFinished(() => store.close());

		expect(store.extensionDb.prepare("PRAGMA user_version").get()).toEqual({
			user_version: 104,
		});
		expect(readColumns(store, "media_blobs")).toEqual([
			"id",
			"sha256",
			"mime_type",
			"byte_size",
			"kind",
			"filename",
			"created_at",
		]);
		for (const table of [
			"character_cards",
			"global_lorebooks",
			"story_lorebook_links",
			"global_regex_scripts",
		]) {
			expect(readColumns(store, table)).toContain("deleted_at");
		}

		const edits = store.extensionDb
			.prepare("SELECT sync_uid FROM player_edits ORDER BY id")
			.all() as { readonly sync_uid: string }[];
		expect(edits).toHaveLength(2);
		expect(edits.every((edit) => /^pe_[0-9a-f]{32}$/.test(edit.sync_uid))).toBe(
			true,
		);
		expect(new Set(edits.map((edit) => edit.sync_uid)).size).toBe(2);
		expect(() =>
			store.extensionDb
				.prepare("UPDATE player_edits SET note = '改写' WHERE id = 1")
				.run(),
		).toThrow("玩家的修改不可修改");
		expect(() =>
			store.extensionDb.prepare("DELETE FROM player_edits WHERE id = 1").run(),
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
	});

	it("空库基线与增量迁移具有相同的最终表结构", () => {
		const upgraded = StoryStore.open(createV103Database());
		onTestFinished(() => upgraded.close());
		const baseline = StoryStore.open(":memory:");
		onTestFinished(() => baseline.close());

		for (const table of [
			"media_blobs",
			"character_cards",
			"global_lorebooks",
			"story_lorebook_links",
			"global_regex_scripts",
			"player_edits",
			"sandbox_storage",
		]) {
			expect(readColumns(baseline, table)).toEqual(
				readColumns(upgraded, table),
			);
		}
		const readTriggers = (store: StoryStore) =>
			(
				store.extensionDb
					.prepare(
						"SELECT name, tbl_name FROM sqlite_master WHERE type = 'trigger' AND tbl_name IN ('player_edits', 'sandbox_storage') ORDER BY name",
					)
					.all() as { readonly name: string; readonly tbl_name: string }[]
			).map(({ name, tbl_name: table }) => `${table}.${name}`);
		expect(readTriggers(baseline)).toEqual(readTriggers(upgraded));
		expect(readTriggers(upgraded)).toEqual([
			"player_edits.player_edits_immutable",
			"player_edits.player_edits_no_delete",
			"sandbox_storage.sandbox_storage_story_matches_node",
			"sandbox_storage.sandbox_storage_update_story_matches_node",
		]);
		expect(
			baseline.extensionDb
				.prepare(
					"SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_player_edits_sync_uid', 'sandbox_storage_story_idx') ORDER BY name",
				)
				.all(),
		).toEqual([
			{ name: "idx_player_edits_sync_uid" },
			{ name: "sandbox_storage_story_idx" },
		]);
	});
});
