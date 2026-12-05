import { describe, expect, it } from "vitest";
import {
	ChunkIndex,
	EMBEDDINGS_JOB_KIND,
	type EmbeddingClient,
	buildLorePrefilterInput,
	createEmbeddingsHandler,
	readEffectiveLore,
	reconcileEmbeddingModelDrift,
	retrieveMemory,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

describe("2 字中文 FTS5 召回（chunks_fts_bigram）、向量模型漂移守卫与 excludedLorePatterns", () => {
	it("ChunkIndex 与 StoryStore.searchChunks / retrieveMemory 对 2 字中文（林雪、旧信）实现 100% 召回", async () => {
		const idx = ChunkIndex.open(":memory:");
		try {
			idx.add([
				{
					storyId: "s1",
					nodeId: "n1",
					text: "林雪把那封旧信藏进了抽屉底层。",
				},
				{
					storyId: "s1",
					nodeId: "n2",
					text: "走廊外下着细雨，没人说话。",
				},
			]);
			const m1 = idx.search("林雪", { storyId: "s1" });
			expect(m1.map((m) => m.nodeId)).toEqual(["n1"]);
			const m2 = idx.search("旧信", { storyId: "s1" });
			expect(m2.map((m) => m.nodeId)).toEqual(["n1"]);
		} finally {
			idx.close();
		}

		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "双字召回" });
		store.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "林雪将旧信交到管理员手中。",
		});
		store.appendNode({
			id: "n2",
			storyId: "s1",
			parentId: "n1",
			role: "user",
			raw: "问起往事。",
		});
		expect(
			store.searchChunks("林雪", { storyId: "s1" }).map((m) => m.nodeId),
		).toEqual(["n1"]);
		expect(
			store.searchChunks("旧信", { storyId: "s1" }).map((m) => m.nodeId),
		).toEqual(["n1"]);

		const retrieved = await retrieveMemory({
			store,
			storyId: "s1",
			query: "旧信",
			beforeNodeId: "n2",
		});
		expect(retrieved.hits.map((h) => h.nodeId)).toContain("n1");
	});

	it("embedding_model_id 漂移检测标记 stale=1、受 batchMaxFloors 增量限制，且重建后清零不触发 vec0 主键冲突", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "漂移测试" });
		store.updateStorySettings("s1", { batchMaxFloors: 2 });
		let parent: string | null = null;
		for (let i = 1; i <= 3; i += 1) {
			const id = `n${i}`;
			store.appendNode({
				id,
				storyId: "s1",
				parentId: parent,
				role: "assistant",
				raw: `第 ${i} 楼文本块内容，包含林雪。`,
			});
			parent = id;
		}
		store.appendNode({
			id: "n4",
			storyId: "s1",
			parentId: parent,
			role: "user",
			raw: "确认前 3 楼",
		});
		store.enqueueMissingBackgroundJobs({
			storyId: "s1",
			kinds: [EMBEDDINGS_JOB_KIND],
		});

		const makeEmbedder = (model: string, val: number): EmbeddingClient => ({
			dimensions: 1024,
			model,
			async embed(texts) {
				return texts.map(() => new Array<number>(1024).fill(val));
			},
		});

		const handlerV1 = createEmbeddingsHandler({
			embedder: makeEmbedder("text-embed-v1", 0.1),
		});
		for (const job of store.listBackgroundJobs({ storyId: "s1" })) {
			const running = store.startBackgroundJob(job.id);
			await handlerV1({ store, client: {} as never, job: running });
			store.finishBackgroundJob(job.id);
		}
		expect(store.getStaleVectorStats("s1").staleCount).toBe(0);

		// 切换到新模型 -> 标脏全部 3 楼，按 batchMaxFloors=2 仅入队前 2 楼
		const drift = reconcileEmbeddingModelDrift(store, "text-embed-v2", {
			storyId: "s1",
		});
		expect(drift.markedStale).toBe(3);
		expect(drift.requeued).toBe(2);
		expect(store.getStaleVectorStats("s1")).toEqual({
			staleCount: 3,
			driftedModel: "text-embed-v1",
		});

		// 对第 1 楼执行 v2 重建，vec0 替换不报主键冲突且 stale 减少
		const pending = store
			.listBackgroundJobs({ storyId: "s1" })
			.filter((j) => j.status === "pending");
		expect(pending).toHaveLength(2);
		const handlerV2 = createEmbeddingsHandler({
			embedder: makeEmbedder("text-embed-v2", 0.2),
		});
		const firstPending = pending[0];
		if (firstPending === undefined) throw new Error("missing pending job");
		const running = store.startBackgroundJob(firstPending.id);
		await handlerV2({ store, client: {} as never, job: running });
		store.finishBackgroundJob(firstPending.id);
		expect(store.getStaleVectorStats("s1").staleCount).toBe(2);

		// 第 2 楼仍处于 pending 时，再次按 batchMaxFloors=1 增量入队，能跳过 pending 节点推进到第 3 楼
		const advanced = store.requeueStaleEmbeddingsJobs("s1", 1);
		expect(advanced).toBe(1);
		const allPending = store
			.listBackgroundJobs({ storyId: "s1", kind: EMBEDDINGS_JOB_KIND })
			.filter((j) => j.status === "pending");
		expect(allPending.map((j) => j.nodeId)).toEqual(["n2", "n3"]);
	});

	it("excludedLorePatterns 从 readEffectiveLore、lore_prefilter 与 retrieveMemory 排除匹配噪音", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s1", title: "排除规则" });
		store.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "旧宅里有一把生锈的钥匙，旁边贴着系统说明模板。",
		});
		store.appendNode({
			id: "u2",
			storyId: "s1",
			parentId: "n1",
			role: "user",
			raw: "查钥匙和系统说明",
		});
		store.insertLoreEntries([
			{
				storyId: "s1",
				name: "OOC_AuthorNote",
				keywords: ["作者注", "系统说明"],
				content: "这是一段噪声设定。",
				constant: false,
				order: 0,
				source: "lore-ooc",
			},
			{
				storyId: "s1",
				name: "旧宅钥匙",
				keywords: ["钥匙"],
				content: "银质钥匙可打开地下室。",
				constant: false,
				order: 1,
				source: "lore-key",
			},
		]);
		store.updateStorySettings("s1", {
			excludedLorePatterns: ["^OOC_", "系统说明"],
		});

		const effective = readEffectiveLore(store, "s1", "u2");
		expect(effective.map((e) => e.name)).toEqual(["旧宅钥匙"]);

		const prefilterInput = buildLorePrefilterInput(store, "s1", "u2", 10);
		expect(prefilterInput.candidates.map((c) => c.name)).toEqual(["旧宅钥匙"]);

		const retrieval = await retrieveMemory({
			store,
			storyId: "s1",
			query: "系统说明",
			beforeNodeId: "u2",
		});
		expect(retrieval.hits.some((h) => h.parentText?.includes("系统说明"))).toBe(
			false,
		);
	});
});
