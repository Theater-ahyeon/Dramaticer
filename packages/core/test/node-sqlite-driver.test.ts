import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	AsyncUnitOfWorkError,
	ChunkIndex,
	StoryStore,
	exportStoryPack,
	importStoryPack,
} from "../src/index.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(path.join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	Reflect.deleteProperty(process.env, "DRAMATICER_SQLITE_DRIVER");
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir !== undefined) {
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			});
		}
	}
});

describe("node:sqlite 兼容驱动与纯 JS 向量检索回退（Android 独立运行时基座）", () => {
	it("在 DRAMATICER_SQLITE_DRIVER=node 下完整跑通 97 版迁移、I4 双触发器、UoW、中文 FTS5、L2 向量检索与备份恢复", async () => {
		process.env.DRAMATICER_SQLITE_DRIVER = "node";
		const dir = makeTempDir("dramaticer-node-sqlite-");
		const dbPath = path.join(dir, "dramaticer.db");
		const backupPath = path.join(dir, "light-backup.db");
		const mediaDir = path.join(dir, "images");

		const store = StoryStore.open(dbPath, { embeddingDimensions: 4 });
		try {
			expect(store.getSchemaVersion()).toBeGreaterThanOrEqual(97);

			// 1. 创建故事与楼层树
			const story = store.createStory({ title: "安卓独立运行测试" });
			const n1 = store.appendNode({
				storyId: story.id,
				parentId: null,
				role: "assistant",
				raw: "雾港码头的灯塔在午夜亮起，沈岚递来一把黄铜钥匙。",
			});
			const n2 = store.appendNode({
				storyId: story.id,
				parentId: n1.id,
				role: "user",
				raw: "我接过黄铜钥匙，询问沉船档案的下落。",
			});

			// 2. 验证 I4 不可变双 Trigger 与同步 UoW 嵌套保存点 / 拒绝 async
			expect(() =>
				store.extensionDb.exec(
					`UPDATE nodes SET raw = 'tampered' WHERE id = '${n1.id}'`,
				),
			).toThrow();
			expect(() =>
				store.extensionDb.exec(`DELETE FROM nodes WHERE id = '${n1.id}'`),
			).toThrow();
			expect(() =>
				store.uow.run((() => Promise.resolve("bad")) as unknown as () => void),
			).toThrow(AsyncUnitOfWorkError);

			// 3. 中文 FTS5（trigram + bigram）检索
			const ftsHits = store.searchChunks("雾港", { storyId: story.id });
			expect(ftsHits.length).toBeGreaterThan(0);
			expect(ftsHits[0]?.nodeId).toBe(n1.id);

			// 4. 纯 JS Float32 L2 向量写入与检索（含分支祖先过滤 beforeNodeId）
			const pendingN1 = store.listChunksMissingVectors(n1.id);
			const pendingN2 = store.listChunksMissingVectors(n2.id);
			expect(pendingN1.length).toBeGreaterThanOrEqual(1);
			expect(pendingN2.length).toBeGreaterThanOrEqual(1);
			const c1 = pendingN1[0];
			const c2 = pendingN2[0];
			expect(c1).toBeDefined();
			expect(c2).toBeDefined();
			store.insertChunkVectors([
				{
					chunkId: c1?.chunkId ?? 1,
					embedding: [1, 0, 0, 0],
					embeddingModelId: "test-embed",
				},
				{
					chunkId: c2?.chunkId ?? 2,
					embedding: [0, 1, 0, 0],
					embeddingModelId: "test-embed",
				},
			]);
			expect(store.listChunkVectorsForNode(n1.id).length).toBe(1);
			const vecHits = store.searchVectors([0.98, 0.02, 0, 0], {
				storyId: story.id,
				limit: 2,
			});
			expect(vecHits.length).toBe(2);
			expect(vecHits[0]?.chunkId).toBe(c1?.chunkId);
			expect((vecHits[0]?.distance ?? 99) < (vecHits[1]?.distance ?? 0)).toBe(
				true,
			);

			// 祖先过滤：仅 n2 之前的祖先（应包含 n1，排除 n2）
			const ancestorHits = store.searchVectors([0, 1, 0, 0], {
				storyId: story.id,
				beforeNodeId: n2.id,
				limit: 5,
			});
			expect(ancestorHits.every((h) => h.nodeId === n1.id)).toBe(true);

			// 5. 在线热备份 + .dramaticer.zip 导出导入往返
			const backupMeta = await store.exportLightBackup(backupPath);
			expect(backupMeta.schemaVersion).toBe(store.getSchemaVersion());
			expect(backupMeta.sizeBytes).toBeGreaterThan(0);

			const pack = exportStoryPack(store, story.id, {
				imagesMediaDir: mediaDir,
			});
			const imported = importStoryPack(store, pack.zipBytes, {
				imagesMediaDir: mediaDir,
				titleOverride: "导入副本",
			});
			expect(imported.counts.nodes).toBe(2);

			// 6. 独立 ChunkIndex 也在 node:sqlite 下正常工作
			const idx = ChunkIndex.open(":memory:");
			try {
				idx.add([
					{ storyId: "s1", nodeId: "n1", text: "雨夜电车站亮起琥珀灯" },
				]);
				expect(idx.count()).toBe(1);
				expect(idx.search("雨夜").length).toBe(1);
			} finally {
				idx.close();
			}
		} finally {
			store.close();
		}
	});
});
