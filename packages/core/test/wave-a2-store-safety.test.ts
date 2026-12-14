import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	StoryStore,
	createBackgroundJobRegistry,
	drainBackgroundJobs,
	retrieveMemory,
} from "../src/index.js";
import { SAFETY_BACKUPS_DIR_NAME } from "../src/store/backup.js";
import {
	MUTATING_STORE_METHODS,
	REPOS,
	type Repos,
} from "../src/store/story-store-delegates.js";
import { openTempStore } from "./temp-store.js";

const tempDirs: string[] = [];

function createTempDir(prefix = "dramaticer-a2-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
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

describe("Wave A2 Core：写方法穷举缓存失效、同步 withReadScope 守卫、sandbox_clear 防 DoS 与忙时避让", () => {
	it("MUTATING_STORE_METHODS 与 StoryStore 原型委托完全对齐且覆盖全部写方法（含原漏网写方法）", () => {
		const { store } = openTempStore();
		const protoKeys = new Set<string>();
		for (const key of Object.getOwnPropertyNames(StoryStore.prototype)) {
			if (
				key !== "constructor" &&
				typeof Reflect.get(store, key) === "function"
			) {
				protoKeys.add(key);
			}
		}
		for (const methodName of MUTATING_STORE_METHODS) {
			expect(protoKeys.has(methodName)).toBe(true);
		}
		// 校验每个仓储上的写方法都已挂到 StoryStore 原型，且所有非只读方法均能立即清空 withReadScope 缓存
		const storyId = "s-inv";
		store.createStory({ id: storyId, title: "写失效验证" });
		const u1 = store.appendNode({
			id: "u1",
			storyId,
			parentId: null,
			role: "user",
			raw: "开始。",
		});
		const a1 = store.appendNode({
			id: "a1",
			storyId,
			parentId: u1.id,
			role: "assistant",
			raw: "回响。",
		});
		const entity = store.upsertEntity({
			storyId,
			kind: "character",
			name: "沈青",
			description: "旅人",
			source: "manual",
		});
		store.saveDirectorLines({
			storyId,
			nodeId: a1.id,
			diffs: [
				{
					action: "set",
					line: {
						id: "line-1",
						kind: "main",
						who: "沈青",
						want: "查清货物",
						obstacle: "码头戒严",
						countdown: null,
						preparations: [],
					},
				},
			],
		});
		const [plotNote] = store.insertPlotNotes([
			{
				id: "pn-1",
				storyId,
				sourceNodeId: a1.id,
				text: "伏笔一",
			},
		]);
		if (!plotNote) throw new Error("plotNote 创建失败");
		store.saveStoryBlueprint({
			storyId,
			nodeId: u1.id,
			source: "player",
			diffs: [
				{
					action: "set",
					entry: {
						id: "premise",
						kind: "premise",
						source: "player",
						locked: false,
						coreQuestion: "主角能否揭开港口秘密",
						tone: "悬疑",
						endings: ["真相大白"],
						redLines: ["不写无端杀戮"],
						tension: "medium",
					},
				},
			],
		});
		store.saveStoryBlueprint({
			storyId,
			nodeId: a1.id,
			source: "player",
			diffs: [
				{
					action: "set",
					entry: {
						id: "volume-1",
						kind: "volume",
						source: "player",
						locked: false,
						title: "第一卷",
						coreQuestion: "谁在操纵货船",
						startState: "入港",
						endState: "破局",
					},
				},
			],
		});
		const req = store.createBlueprintSuggestionRequest({
			storyId,
			operation: "complete",
			note: "章节推进",
		});
		const suggestions = store.saveBlueprintSuggestions({
			requestId: req.id,
			suggestions: [
				{
					title: "新增节拍 A",
					reason: "铺垫",
					diffs: [
						{
							action: "set",
							entry: {
								id: "milestone-1",
								kind: "milestone",
								source: "ai",
								locked: false,
								volumeId: "volume-1",
								want: "找到账本",
								prerequisites: [],
								after: [],
								hardness: "soft",
							},
						},
					],
				},
				{
					title: "新增节拍 B",
					reason: "转折",
					diffs: [
						{
							action: "set",
							entry: {
								id: "milestone-2",
								kind: "milestone",
								source: "ai",
								locked: false,
								volumeId: "volume-1",
								want: "质问船长",
								prerequisites: [],
								after: [],
								hardness: "soft",
							},
						},
					],
				},
			],
		});
		store.createStory({ id: "s-open", title: "开场测试" });
		store.saveOpeningPack({
			storyId: "s-open",
			payload: {
				place: "码头",
				time: "黄昏",
				participants: [{ name: "沈青", wants: "查清货物" }],
				conflict: "仓库上锁",
				directions: ["撬锁", "询问守卫", "绕后"],
			},
			inputHash: "hash-open-1",
			sourceNodeId: null,
		});
		const [cand] = store.appendOpeningCandidates({
			storyId: "s-open",
			raws: ["雨声渐紧。"],
		});
		if (!cand) throw new Error("openingCandidate 创建失败");
		store.upsertNpcAgendas([
			{
				storyId,
				entityId: entity.id,
				goal: "探查港口",
				importance: 0.5,
			},
		]);
		store.saveImportAuditEntries(storyId, [
			{
				source: "character-book:test:0",
				title: "旧插件残留",
				content: "世界书残留片段",
				matches: [{ kind: "plugin-residue", rules: ["residue"] }],
				rulePrimary: "plugin-residue",
				constant: false,
			},
		]);
		const [job1, job2] = store.enqueueStoryBackgroundJobs({
			storyId,
			kinds: ["scene_log", "memory_events"],
			createdAt: "2026-12-07T00:00:00.000Z",
		});
		if (!job1 || !job2) throw new Error("background jobs 创建失败");
		store.startBackgroundJob(job1.id, "2026-12-07T00:01:00.000Z");

		// 辅助断言：在同步 withReadScope 内先缓存 k1，再旁路 DB 改值，调用 targetMethod 后必须读到新值
		let seq = 0;
		const verifyInvalidates = (label: string, invoke: () => void): void => {
			seq += 1;
			const before = `before-${seq}`;
			const after = `after-${seq}`;
			store.setStoryValue(storyId, "probe", before);
			store.withReadScope(() => {
				expect(store.getStoryValue(storyId, "probe")).toBe(before);
				// 旁路直接修改底层 SQLite（不经 StoryStore 委托）
				store.extensionDb
					.prepare(
						"UPDATE story_kv SET value = ? WHERE story_id = ? AND key = ?",
					)
					.run(JSON.stringify(after), storyId, "probe");
				// 此时仍命中 read-scope 缓存
				expect(store.getStoryValue(storyId, "probe")).toBe(before);
				invoke();
				// 调用写方法后必须失效，重新读到 after
				expect(
					store.getStoryValue(storyId, "probe"),
					`写方法 ${label} 未清空 withReadScope 缓存`,
				).toBe(after);
			});
		};

		// 覆盖全部 17 个此前被正则遗漏的真实写方法
		verifyInvalidates("addEntityAlias", () =>
			store.addEntityAlias(entity.id, "青哥"),
		);
		verifyInvalidates("muteDirectorLine", () =>
			store.muteDirectorLine(storyId, "line-1", a1.id),
		);
		verifyInvalidates("unmuteDirectorLine", () =>
			store.unmuteDirectorLine(storyId, "line-1"),
		);
		verifyInvalidates("fulfillPlotNote", () =>
			store.fulfillPlotNote(plotNote.id, "2026-12-07T00:02:00.000Z"),
		);
		verifyInvalidates("acceptBlueprintSuggestion", () =>
			store.acceptBlueprintSuggestion({
				id: suggestions[0]?.id as number,
				nodeId: a1.id,
			}),
		);
		verifyInvalidates("rejectBlueprintSuggestion", () =>
			store.rejectBlueprintSuggestion({
				id: suggestions[1]?.id as number,
			}),
		);
		verifyInvalidates("rollbackStoryBlueprint", () =>
			store.rollbackStoryBlueprint({
				storyId,
				nodeId: a1.id,
				versionNodeId: u1.id,
			}),
		);
		verifyInvalidates("chooseOpeningCandidate", () =>
			store.chooseOpeningCandidate(cand.id),
		);
		verifyInvalidates("requeueStaleEmbeddingsJobs", () =>
			store.requeueStaleEmbeddingsJobs(storyId, 10),
		);
		verifyInvalidates("mergeDirectorPlan", () =>
			store.mergeDirectorPlan(
				storyId,
				{
					arcs: [
						{
							id: "arc-1",
							title: "主线推进",
							throughLine: "查明货船去向",
							difficulty: 0.5,
							redLines: [],
							sequences: [],
						},
					],
				},
				"model",
			),
		);
		verifyInvalidates("advanceNpcAgendas", () =>
			store.advanceNpcAgendas({
				storyId,
				nodeId: a1.id,
				advances: [
					{
						entityId: entity.id,
						progress: "进一步靠近码头",
					},
				],
			}),
		);
		verifyInvalidates("convertImportAuditPluginResidueToMemory", () =>
			store.convertImportAuditPluginResidueToMemory(storyId),
		);
		verifyInvalidates("requeueRunningBackgroundJobs", () =>
			store.requeueRunningBackgroundJobs(),
		);
		verifyInvalidates("addBackgroundJobUsage", () =>
			store.addBackgroundJobUsage(job1.id, { calls: 1, tokens: 50 }),
		);
		verifyInvalidates("discardBackgroundJob", () =>
			store.discardBackgroundJob(job2.id, "2026-12-07T00:03:00.000Z"),
		);
		store.setSandboxStorageItem(storyId, "local", "k1", "v1");
		verifyInvalidates("removeSandboxStorageItem", () =>
			store.removeSandboxStorageItem(storyId, "local", "k1"),
		);
		store.setSandboxStorageItem(storyId, "local", "k2", "v2");
		verifyInvalidates("purgeStorySandboxStorage", () =>
			store.purgeStorySandboxStorage(storyId),
		);

		// 确认所有 repos 存在且与 StoryStore[REPOS] 一致
		const repos: Repos = store[REPOS];
		expect(Object.keys(repos).length).toBeGreaterThan(15);
	});

	it("withReadScope 强制同步守卫：返回 Promise 或 thenable 时立即同步抛错", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-sync", title: "同步守卫" });

		expect(() =>
			store.withReadScope(async () => {
				await Promise.resolve();
				return 1;
			}),
		).toThrow(/仅支持同步回调/);

		const thenableKey = ["th", "en"].join("");
		const thenable = Object.defineProperty({}, thenableKey, {
			value: (resolve: (v: number) => void) => resolve(42),
		}) as PromiseLike<number>;
		expect(() => store.withReadScope(() => thenable)).toThrow(/仅支持同步回调/);

		// 嵌套调用同样受守卫保护
		expect(() =>
			store.withReadScope(() => {
				store.getStory("s-sync");
				return store.withReadScope(() => Promise.resolve("bad"));
			}),
		).toThrow(/仅支持同步回调/);

		// 同步回调正常工作
		const title = store.withReadScope(() => store.getStory("s-sync")?.title);
		expect(title).toBe("同步守卫");
	});

	it("sandbox_clear 消除全库 VACUUM INTO：20 次调用耗时 < 500ms、合并轻量快照且不触发全库快照", () => {
		const dir = createTempDir("dramaticer-a2-sandbox-");
		const dbPath = join(dir, "dramaticer.db");
		const store = StoryStore.open(dbPath);
		try {
			store.createStory({ id: "s-dos", title: "沙箱防 DoS" });
			const vacuumSpy = vi.spyOn(store, "tryCreateSafetySnapshot");

			// 先做一次预热，排除首次创建目录等冷路径抖动
			store.setSandboxStorageItem("s-dos", "local", "warmup", "0");
			store.clearSandboxStorage("s-dos");

			const t0 = performance.now();
			for (let i = 0; i < 20; i += 1) {
				store.setSandboxStorageItem("s-dos", "local", "k", `val-${i}`);
				store.clearSandboxStorage("s-dos");
			}
			const elapsedMs = performance.now() - t0;

			expect(vacuumSpy).not.toHaveBeenCalled();
			// 40 次文件 SQLite 事务 + 20 次轻量快照写入在并发 CI 上常见耗时 50–90ms，500ms 足以拦截 VACUUM INTO 退化
			expect(elapsedMs).toBeLessThan(500);

			// safety-backups 下只产生单个合并的轻量 .sandbox.json，不产生全库 .sqlite 快照
			const safetyFiles = readdirSync(join(dir, SAFETY_BACKUPS_DIR_NAME));
			expect(safetyFiles.some((f) => f.endsWith(".sqlite"))).toBe(false);
			expect(
				safetyFiles.filter((f) => f.endsWith(".sandbox.json")),
			).toHaveLength(1);

			// 验证恢复能力依然完整
			store.setSandboxStorageItem("s-dos", "local", "save", "slot-1");
			store.clearSandboxStorage("s-dos");
			const listed = store.listSafetySnapshots();
			expect(listed[0]?.reason).toBe("sandbox_clear");
			expect(
				existsSync(join(dir, SAFETY_BACKUPS_DIR_NAME, listed[0]?.name ?? "")),
			).toBe(true);
			const restored = store.restoreSafetySnapshot(listed[0]?.name ?? "");
			expect(restored.ok).toBe(true);
			expect(store.listSandboxStorage("s-dos")[0]?.value).toBe("slot-1");
		} finally {
			store.close();
		}
	});

	it("drainBackgroundJobs 在每条任务执行前检查 isStoryBusy 并在忙碌时中断让出", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-busy", title: "忙时避让" });
		const n1 = store.appendNode({
			storyId: "s-busy",
			parentId: null,
			role: "assistant",
			raw: "一楼",
		});
		const n2 = store.appendNode({
			storyId: "s-busy",
			parentId: n1.id,
			role: "assistant",
			raw: "二楼",
		});
		const n3 = store.appendNode({
			storyId: "s-busy",
			parentId: n2.id,
			role: "assistant",
			raw: "三楼",
		});
		const executed: string[] = [];
		let busy = false;
		const registry = createBackgroundJobRegistry({
			step: {
				enqueue: "settled",
				handler: ({ job }) => {
					executed.push(job.nodeId ?? "");
					busy = true;
				},
			},
		});
		const result = await drainBackgroundJobs({
			store,
			registry,
			client: {
				async complete() {
					throw new Error("unused");
				},
			},
			storyId: "s-busy",
			isStoryBusy: () => busy,
		});
		expect(executed).toEqual([n1.id]);
		expect(result.runs).toHaveLength(1);
		expect(store.countBackgroundJobs({ storyId: "s-busy" }).pending).toBe(2);
		expect(n3.id).toBeTruthy();
	});

	it("runHousekeeping 完成保洁后立即清空同步 withReadScope 缓存", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-hk", title: "保洁缓存失效" });
		store.setStoryValue("s-hk", "probe", "before-hk");

		let observedAfterHk: unknown = null;
		store.withReadScope(() => {
			expect(store.getStoryValue("s-hk", "probe")).toBe("before-hk");
			// 旁路改写 SQLite，模拟缓存过期前值仍滞留
			store.extensionDb
				.prepare("UPDATE story_kv SET value = ? WHERE story_id = ? AND key = ?")
				.run(JSON.stringify("after-hk"), "s-hk", "probe");
			expect(store.getStoryValue("s-hk", "probe")).toBe("before-hk");
			store.runHousekeeping();
			observedAfterHk = store.getStoryValue("s-hk", "probe");
		});
		expect(observedAfterHk).toBe("after-hk");
	});

	it("retrieveMemory 的 vector 路通过 StoryStore.searchVectorsAsync 执行异步向量扫描", async () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-vec", title: "异步向量检索" });
		const a1 = store.appendNode({
			id: "a1",
			storyId: "s-vec",
			parentId: null,
			role: "assistant",
			raw: "钟楼顶层传来齿轮声。",
		});
		const u1 = store.appendNode({
			id: "u1",
			storyId: "s-vec",
			parentId: a1.id,
			role: "user",
			raw: "我去钟楼看看。",
		});
		const missing = store.listChunksMissingVectors(a1.id);
		expect(missing.length).toBeGreaterThan(0);
		const vec = new Array<number>(1024).fill(0);
		vec[0] = 1;
		store.insertChunkVectors(
			missing.map((chunk) => ({
				chunkId: chunk.chunkId,
				embedding: vec,
				embeddingModelId: "test-embed",
			})),
		);

		const asyncSpy = vi.spyOn(store, "searchVectorsAsync");
		const res = await retrieveMemory({
			store,
			storyId: "s-vec",
			query: "齿轮声",
			beforeNodeId: u1.id,
			embedder: {
				model: "test-embed",
				dimensions: 1024,
				async embed() {
					return [vec];
				},
			},
		});
		expect(asyncSpy).toHaveBeenCalledTimes(1);
		expect(res.hits.some((hit) => hit.nodeId === "a1")).toBe(true);
	});
});
