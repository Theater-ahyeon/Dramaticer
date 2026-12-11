import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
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
		for (const name of readdirSync(storeDir)) {
			if (!/^migrations-(?:baseline|v)[^/]*\.ts$/.test(name)) continue;
			const source = readFileSync(join(storeDir, name), "utf8");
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

	it("真实故事包往返保持全部故事域 fact 表字段与行数", () => {
		const source = openTempStore().store;
		const target = openTempStore().store;
		const mediaDir = mkdtempSync(
			join(import.meta.dirname, ".tmp-table-class-"),
		);
		onTestFinished(() => rmSync(mediaDir, { recursive: true, force: true }));
		const blob = source.putMediaBlob({
			content: new Uint8Array([1, 3, 5, 7]),
			mimeType: "image/png",
			kind: "avatar",
		});
		const card = source.createCharacterCard({
			name: "旅人",
			payloadJson: "{}",
			avatarMediaId: blob.id,
		});
		const story = source.createStory({ title: "分类覆盖", cardId: card.id });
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
		const lorebook = source.createGlobalLorebook({ name: "地理" });
		source.setStoryLorebookLink({
			storyId: story.id,
			lorebookId: lorebook.id,
			enabled: true,
			priority: 1,
			updatedAt: "2026-01-01T00:00:00.000Z",
		});
		source.createGlobalRegexScript({
			name: "清理",
			findRegex: "\\s+",
			replaceString: " ",
		});

		const exported = exportStoryPack(source, story.id, {});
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
		expect(target.getCharacterCard(card.id)?.avatarMediaId).toBe(blob.id);
		expect(target.readMediaBlobContent(blob.id)).toEqual(
			source.readMediaBlobContent(blob.id),
		);
	});
});
