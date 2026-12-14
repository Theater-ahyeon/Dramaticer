import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { exportStoryPack, importStoryPack } from "../src/index.js";
import { openTempStore } from "./temp-store.js";

interface Classification {
	readonly SQLITE_TABLE_CLASSIFICATION: Readonly<Record<string, string>>;
	readonly STORY_DOMAIN_FACT_TABLES: readonly string[];
	readonly STORY_PACK_FACT_FIELDS: Readonly<Record<string, string>>;
}

const classification = JSON.parse(
	readFileSync(
		new URL(
			"../../../scripts/sqlite-table-classification.json",
			import.meta.url,
		),
		"utf8",
	),
) as Classification;

function rowCount(value: unknown): number {
	if (value === null || value === undefined) return 0;
	return Array.isArray(value) ? value.length : 1;
}

describe("SQLite 表分类与故事包覆盖", () => {
	it("所有迁移 CREATE TABLE 均已登记，故事域 fact 均有快照字段", () => {
		const storeDir = join(import.meta.dirname, "..", "src", "store");
		const created = new Set<string>();
		const legacyDir = join(
			import.meta.dirname,
			"..",
			"..",
			"..",
			"scripts",
			"legacy-v109",
		);
		const schemaPath = join(
			import.meta.dirname,
			"..",
			"src",
			"storage",
			"schema.ts",
		);
		const files = [
			schemaPath,
			...readdirSync(storeDir)
				.filter((name) => /^migrations-(?:baseline|v)[^/]*\.ts$/.test(name))
				.map((name) => join(storeDir, name)),
			...readdirSync(legacyDir)
				.filter((name) => /^migrations.*\.ts$/.test(name))
				.map((name) => join(legacyDir, name)),
		];
		for (const path of files) {
			const source = readFileSync(path, "utf8");
			for (const match of source.matchAll(
				/CREATE\s+(VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]?([A-Za-z_][A-Za-z0-9_]*)/gi,
			)) {
				if (match[2] !== undefined) created.add(match[2]);
			}
		}
		for (const table of created) {
			expect(["fact", "derived", "diagnostic"]).toContain(
				classification.SQLITE_TABLE_CLASSIFICATION[table],
			);
		}
		expect([...created].sort()).toEqual(
			Object.keys(classification.SQLITE_TABLE_CLASSIFICATION).sort(),
		);

		const snapshotSource = readFileSync(
			join(storeDir, "story-pack-snapshot.ts"),
			"utf8",
		);
		for (const table of classification.STORY_DOMAIN_FACT_TABLES) {
			expect(classification.SQLITE_TABLE_CLASSIFICATION[table]).toBe("fact");
			const field = classification.STORY_PACK_FACT_FIELDS[table];
			expect(field).toBeDefined();
			expect(snapshotSource).toMatch(new RegExp(`\\b${field}\\s*\\??:`));
		}
	});

	it("分类门禁在分类清单或 story-pack-snapshot.ts 缺失时 fail-closed", async () => {
		const mod = (await import(
			"../../../scripts/sqlite-table-classification.mjs"
		)) as {
			auditSqliteTableClassification: (
				root: string,
				fail: (code: string, message: string) => void,
			) => void;
		};
		const tempRoot = mkdtempSync(
			join(import.meta.dirname, ".tmp-class-failclosed-"),
		);
		onTestFinished(() =>
			rmSync(tempRoot, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			}),
		);

		const missingJsonFailures: string[] = [];
		mod.auditSqliteTableClassification(tempRoot, (code, msg) =>
			missingJsonFailures.push(`${code}:${msg}`),
		);
		expect(missingJsonFailures).toEqual([
			expect.stringContaining("sqlite-table-classification.json"),
		]);

		mkdirSync(join(tempRoot, "scripts"), { recursive: true });
		mkdirSync(join(tempRoot, "packages", "core", "src", "store"), {
			recursive: true,
		});
		writeFileSync(
			join(tempRoot, "scripts", "sqlite-table-classification.json"),
			JSON.stringify({
				SQLITE_TABLE_CLASSIFICATION: { stories: "fact" },
				STORY_DOMAIN_FACT_TABLES: ["stories"],
				STORY_PACK_FACT_FIELDS: { stories: "story" },
			}),
		);
		writeFileSync(
			join(
				tempRoot,
				"packages",
				"core",
				"src",
				"store",
				"migrations-baseline.ts",
			),
			'export const S = ["CREATE TABLE stories (id TEXT PRIMARY KEY) STRICT"];',
		);

		const missingSnapshotFailures: string[] = [];
		mod.auditSqliteTableClassification(tempRoot, (code, msg) =>
			missingSnapshotFailures.push(`${code}:${msg}`),
		);
		expect(missingSnapshotFailures).toEqual([
			expect.stringContaining("story-pack-snapshot.ts"),
		]);
	});

	it("真实故事包往返保持全部故事域 fact 表字段与行数（含演职员与源媒体）", () => {
		const source = openTempStore().store;
		const target = openTempStore().store;
		const mediaDir = mkdtempSync(
			join(import.meta.dirname, ".tmp-table-class-"),
		);
		onTestFinished(() =>
			rmSync(mediaDir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			}),
		);
		const blob = source.putMediaBlob({
			content: new Uint8Array([1, 3, 5, 7]),
			mimeType: "image/png",
			kind: "avatar",
		});
		const sourceBlob = source.putMediaBlob({
			content: new Uint8Array([9, 8, 7, 6]),
			mimeType: "application/octet-stream",
			kind: "source_archive",
			filename: "origin.png",
		});
		const profile = source.createCharacterProfile({
			name: "旅人",
			payloadJson: "{}",
			avatarMediaId: blob.id,
			sourceBlobId: sourceBlob.id,
			ext: { imported: true },
		});
		const castProfile = source.createCharacterProfile({
			name: "向导",
			payloadJson: "{}",
		});
		const story = source.createStory({ title: "分类覆盖", cardId: profile.id });
		const castEntity = source.upsertEntity({
			storyId: story.id,
			kind: "character",
			name: "向导",
			description: "带路的伙伴",
			source: "player",
		});
		source.upsertStoryCastMember({
			storyId: story.id,
			profileId: castProfile.id,
			entityId: castEntity.id,
			talkativeness: 0.6,
			sortOrder: 1,
			triggerKeywords: ["向导"],
		});
		const node = source.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "出发。",
		});
		source.replaceDirectorCandidateActions({
			storyId: story.id,
			nodeId: node.id,
			actions: [{ kind: "action", text: "打开地图" }],
		});
		const library = source.createLoreLibrary({ name: "地理" });
		source.setLoreLibraryLink({
			storyId: story.id,
			libraryId: library.id,
			enabled: true,
			priority: 1,
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		source.createTextTransform({
			name: "清理",
			findRegex: "\\s+",
			replaceString: " ",
		});

		const exported = exportStoryPack(source, story.id, {
			imagesMediaDir: mediaDir,
		});
		const importedId = importStoryPack(target, exported.zipBytes, {
			imagesMediaDir: mediaDir,
		}).storyId;
		const sourceSnapshot = source.readStoryPackSnapshot(
			story.id,
		) as unknown as Record<string, unknown>;
		const targetSnapshot = target.readStoryPackSnapshot(
			importedId,
		) as unknown as Record<string, unknown>;
		for (const table of classification.STORY_DOMAIN_FACT_TABLES) {
			const field = classification.STORY_PACK_FACT_FIELDS[table];
			expect(field, table).toBeDefined();
			if (field === undefined) continue;
			if (table === "story_kv") {
				const sourceKeys = (sourceSnapshot[field] as { key: string }[]).map(
					(row) => row.key,
				);
				const targetKeys = new Set(
					(targetSnapshot[field] as { key: string }[]).map((row) => row.key),
				);
				for (const key of sourceKeys)
					expect(targetKeys.has(key), key).toBe(true);
				continue;
			}
			expect(rowCount(targetSnapshot[field]), table).toBe(
				rowCount(sourceSnapshot[field]),
			);
		}
		expect(target.getCharacterProfile(profile.id)?.avatarMediaId).toBe(blob.id);
		expect(target.getCharacterProfile(profile.id)?.sourceBlobId).toBe(
			sourceBlob.id,
		);
		expect(target.readMediaBlobContent(blob.id)).toEqual(
			source.readMediaBlobContent(blob.id),
		);
		expect(target.readMediaBlobContent(sourceBlob.id)).toEqual(
			source.readMediaBlobContent(sourceBlob.id),
		);
		const importedCast = target.listStoryCastMembers(importedId);
		expect(importedCast).toHaveLength(1);
		expect(importedCast[0]?.profileId).toBe(castProfile.id);
		expect(importedCast[0]?.entityId).not.toBeNull();
		expect(importedCast[0]?.entityId).not.toBe(castEntity.id);
	});
});
