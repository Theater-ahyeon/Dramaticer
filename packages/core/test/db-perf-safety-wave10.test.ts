import {
	existsSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, StoryStore } from "../src/index.js";
import {
	MAX_SAFETY_SNAPSHOTS,
	SAFETY_BACKUPS_DIR_NAME,
	assertSafeSafetySnapshotName,
	createSafetySnapshot,
	listSafetySnapshots,
	restoreSafetySnapshot,
} from "../src/store/backup.js";

const tempDirs: string[] = [];

function createTempDir(prefix = "dramaticer-w10-"): string {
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

describe("Wave 10A Core：v100 复合索引、千楼分页、批量读、无重放 O(1) 短路与安全点", () => {
	it("Migration v100 建齐 3 条复合索引且查询计划命中索引、无兄弟排序 temp B-tree", () => {
		const dir = createTempDir();
		const dbPath = join(dir, "perf-idx.db");
		const store = StoryStore.open(dbPath);
		expect(store.getSchemaVersion()).toBe(LATEST_SCHEMA_VERSION);
		expect(LATEST_SCHEMA_VERSION).toBeGreaterThanOrEqual(100);
		store.close();

		const raw = new Database(dbPath, { readonly: true });
		try {
			const indexes = (
				raw
					.prepare(
						"SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('idx_nodes_story_parent_created', 'idx_nodes_story_role', 'idx_traces_created_at')",
					)
					.all() as { readonly name: string }[]
			).map((r) => r.name);
			expect(indexes).toHaveLength(3);

			const siblingPlan = (
				raw
					.prepare(
						`EXPLAIN QUERY PLAN
						SELECT id FROM nodes
						WHERE story_id = ? AND parent_id = ?
						ORDER BY created_at ASC, row_id ASC`,
					)
					.all("s1", "n1") as { readonly detail: string }[]
			)
				.map((r) => r.detail)
				.join(" | ");
			expect(siblingPlan).toContain("idx_nodes_story_parent_created");
			expect(siblingPlan).not.toContain("TEMP B-TREE");

			const rolePlan = (
				raw
					.prepare(
						"EXPLAIN QUERY PLAN SELECT COUNT(*) FROM nodes WHERE story_id = ? AND role = ?",
					)
					.all("s1", "assistant") as { readonly detail: string }[]
			)
				.map((r) => r.detail)
				.join(" | ");
			expect(rolePlan).toContain("idx_nodes_story_role");

			const tracePlan = (
				raw
					.prepare(
						"EXPLAIN QUERY PLAN SELECT node_id FROM traces WHERE created_at >= ?",
					)
					.all("2026-01-01") as { readonly detail: string }[]
			)
				.map((r) => r.detail)
				.join(" | ");
			expect(tracePlan).toContain("idx_traces_created_at");
		} finally {
			raw.close();
		}
	});

	it("千楼路径轻元数据、窄分页 getPathPage、角色计数与 node_metadata 编解码正确", () => {
		const store = StoryStore.open(":memory:");
		try {
			store.createStory({ id: "s-1000", title: "千楼测试" });
			let parentId: string | null = null;
			const ids: string[] = [];
			const total = 1000;
			const bigText = "甲".repeat(512);
			for (let i = 0; i < total; i += 1) {
				const role = i % 2 === 0 ? "user" : "assistant";
				const id = `n-${String(i + 1).padStart(4, "0")}`;
				store.appendNode({
					id,
					storyId: "s-1000",
					parentId,
					role,
					raw: `第${i + 1}楼 ${bigText}`,
					createdAt: new Date(
						Date.UTC(2026, 0, 1, 0, 0, 0) + i * 1000,
					).toISOString(),
				});
				parentId = id;
				ids.push(id);
			}
			// 旁支 1 楼
			store.appendNode({
				id: "n-side",
				storyId: "s-1000",
				parentId: ids[10] ?? null,
				role: "assistant",
				raw: "旁支回复",
				moveHead: false,
			});

			const meta = store.getPathMetaToNode(ids[total - 1] as string);
			expect(meta).toHaveLength(total);
			expect(meta[0]?.id).toBe("n-0001");
			expect(meta[total - 1]?.id).toBe("n-1000");
			expect("raw" in (meta[0] as object)).toBe(false);

			expect(store.countStoryNodesByRole("s-1000", "assistant")).toBe(501);
			expect(store.countStoryNodesByRole("s-1000", "user")).toBe(500);

			// 默认取最后 60 楼
			const page1 = store.getPathPage("s-1000", { limit: 60 });
			expect(page1.nodes).toHaveLength(60);
			expect(page1.hasMore).toBe(true);
			expect(page1.totalFloors).toBe(1000);
			expect(page1.startFloorNo).toBe(941);
			expect(page1.nodes[0]?.id).toBe("n-0941");
			expect(page1.nodes[59]?.id).toBe("n-1000");

			// 向前翻页
			const page2 = store.getPathPage("s-1000", {
				before: page1.nodes[0]?.id,
				limit: 60,
			});
			expect(page2.nodes).toHaveLength(60);
			expect(page2.hasMore).toBe(true);
			expect(page2.nodes[0]?.id).toBe("n-0881");
			expect(page2.nodes[59]?.id).toBe("n-0940");

			// 翻到根节点
			const rootPage = store.getPathPage("s-1000", {
				before: "n-0006",
				limit: 60,
			});
			expect(rootPage.nodes.map((n) => n.id)).toEqual([
				"n-0001",
				"n-0002",
				"n-0003",
				"n-0004",
				"n-0005",
			]);
			expect(rootPage.hasMore).toBe(false);
			expect(rootPage.startFloorNo).toBe(1);

			// 旁支锚点分页 & 非锚点路径 before 抛错
			const sidePage = store.getPathPage("s-1000", {
				nodeId: "n-side",
				limit: 5,
			});
			expect(sidePage.nodes.at(-1)?.id).toBe("n-side");
			expect(sidePage.totalFloors).toBe(12);
			expect(() =>
				store.getPathPage("s-1000", { before: "n-side", limit: 10 }),
			).toThrow(/不在锚点路径上/);

			// node_metadata 编解码拆出后回归验证
			const savedMeta = store.saveNodeMetadata({
				nodeId: "n-1000",
				storyId: "s-1000",
				reasoningSignature: "sig-abc",
				oocDirective: "保持克制节奏",
				turnKind: "director_cue",
				rewriteSourceNodeId: "n-0999",
				rewriteRange: { start: 0, end: 5, mode: "replace" },
			});
			expect(savedMeta.reasoningSignature).toBe("sig-abc");
			expect(store.getNodeMetadata("n-1000")).toEqual(savedMeta);
			const batchMeta = store.listNodeMetadataForNodes(["n-1000", "n-0001"]);
			expect(batchMeta.size).toBe(1);
			expect(batchMeta.get("n-1000")?.oocDirective).toBe("保持克制节奏");
		} finally {
			store.close();
		}
	});

	it("批量查询与无重放 O(1) 短路（未重放直走 gen=0，提交重放后自动切换有效代次）", () => {
		const store = StoryStore.open(":memory:");
		try {
			store.createStory({ id: "s-batch", title: "批量与短路测试" });
			const u1 = store.appendNode({
				id: "u1",
				storyId: "s-batch",
				parentId: null,
				role: "user",
				raw: "开场行动",
			});
			const a1 = store.appendNode({
				id: "a1",
				storyId: "s-batch",
				parentId: u1.id,
				role: "assistant",
				raw: "第一楼回应。",
			});
			const u2 = store.appendNode({
				id: "u2",
				storyId: "s-batch",
				parentId: a1.id,
				role: "user",
				raw: "继续探索",
			});
			const a2 = store.appendNode({
				id: "a2",
				storyId: "s-batch",
				parentId: u2.id,
				role: "assistant",
				raw: "第二楼回应。",
			});

			expect(store.hasCommittedReplay("s-batch")).toBe(false);

			store.saveSceneLog({
				nodeId: a1.id,
				storyId: "s-batch",
				beat: "抵达港湾",
				present: ["主角"],
				sceneEnds: false,
				sceneCard: null,
				bits: [],
				conditions: [],
				states: [],
				quotes: { submitted: 0, verified: 0 },
				repairs: [],
			});
			store.saveDirectorDecision({
				nodeId: u1.id,
				storyId: "s-batch",
				directive: null,
				mechanisms: [{ name: "pacing", triggered: false, reason: "节奏平稳" }],
				signals: {},
			});
			store.appendStateDiffs([
				{
					storyId: "s-batch",
					nodeId: a1.id,
					path: ["hp"],
					op: "set",
					value: 90,
					source: "model",
				},
				{
					storyId: "s-batch",
					nodeId: a2.id,
					path: ["hp"],
					op: "set",
					value: 80,
					source: "model",
				},
			]);
			store.insertMemoryEvents([
				{
					id: "ev-a1-0",
					storyId: "s-batch",
					sourceNodeId: a1.id,
					ordinal: 0,
					participants: ["主角"],
					importance: 0.7,
					knowers: ["*"],
					text: "进入港口",
				},
			]);
			store.saveTurnTrace({
				nodeId: a1.id,
				storyId: "s-batch",
				parentNodeId: u1.id,
				createdAt: "2026-12-06T10:00:00.000Z",
				turnMode: "fast",
				templateId: "test-template",
				profile: "native",
				run: null,
				context: {
					budgetTokens: 4096,
					totalTokens: 120,
					entries: [],
				},
				llm: {
					role: "writer",
					model: "test-m",
					channel: "ch1",
					attempts: 1,
					rounds: 1,
					stopReason: "stop",
					finishReason: "stop",
					truncations: [],
					usage: {
						promptTokens: 100,
						completionTokens: 20,
						totalTokens: 120,
						reasoningTokens: null,
						cachedTokens: 50,
					},
					cached: false,
				},
				timing: { firstTokenMs: 100, durationMs: 300 },
				tools: {
					transport: "native",
					rounds: 0,
					maxRounds: 3,
					capped: false,
					calls: [],
					rejected: [],
				},
				deep: null,
				structured: {
					mode: "text-tags",
					acceptedStateUpdates: 0,
					acceptedNotes: 0,
					issues: [],
				},
			});

			// 验证 4 个批量查询在未重放时结果与单查一致
			expect(store.listSceneLogsForNodes([a1.id, a2.id]).get(a1.id)?.beat).toBe(
				"抵达港湾",
			);
			expect(store.listSceneLogsForNodes([a1.id, a2.id]).has(a2.id)).toBe(
				false,
			);
			expect(
				store.listDirectorDecisionsForNodes([u1.id, a1.id, a2.id]).get(u1.id)
					?.mechanisms[0]?.reason,
			).toBe("节奏平稳");
			expect(
				store.listStateDiffsForNodes("s-batch", [a1.id, a2.id]).get(a1.id)?.[0]
					?.value,
			).toBe(90);
			expect(
				store.listStateDiffsForNodes("s-batch", [a1.id, a2.id]).get(a2.id)?.[0]
					?.value,
			).toBe(80);
			expect(
				store.listTurnTracesForNodes([a1.id, a2.id]).get(a1.id)?.llm.model,
			).toBe("test-m");

			// 未提交的 staging 重放仍保持 O(1) 短路为 false
			const gen = store.allocateNextGeneration("s-batch");
			const run = store.createReplayRun({
				storyId: "s-batch",
				mode: "llm",
				status: "staging",
				branchPathHash: "hash-1",
				startNodeId: a1.id,
				endNodeId: a2.id,
				replayGeneration: gen,
			});
			expect(store.hasCommittedReplay("s-batch")).toBe(false);

			// 写入 gen=1 新 diff 与新事件并提交重放
			store.appendStateDiff({
				storyId: "s-batch",
				nodeId: a1.id,
				path: ["hp"],
				op: "set",
				value: 95,
				source: "model",
				replayGeneration: gen,
			});
			store.insertMemoryEvents([
				{
					id: "ev-a1-1",
					storyId: "s-batch",
					sourceNodeId: a1.id,
					ordinal: 0,
					participants: ["主角"],
					importance: 0.9,
					knowers: ["*"],
					text: "重放后事件",
					replayGeneration: gen,
				},
			]);
			store.commitReplayRun({
				runId: run.id,
				nodes: [{ nodeId: a1.id, diffsReplayed: true, eventsReplayed: true }],
			});
			store.invalidateStateSnapshots([a1.id]);

			expect(store.hasCommittedReplay("s-batch")).toBe(true);
			// a1 切至 gen=1（95），未重放的 a2 仍保留 gen=0（80）
			const diffsMap = store.listStateDiffsForNodes("s-batch", [a1.id, a2.id]);
			expect(diffsMap.get(a1.id)?.[0]?.value).toBe(95);
			expect(diffsMap.get(a2.id)?.[0]?.value).toBe(80);
			expect(store.getStateSnapshot(a1.id).state).toEqual({ hp: 95 });
			expect(store.getStateSnapshot(a2.id).state).toEqual({ hp: 80 });
			expect(store.getEventsForPath(a2.id).map((e) => e.text)).toEqual([
				"重放后事件",
			]);
			expect(store.getEventsForNode(a1.id).map((e) => e.text)).toEqual([
				"重放后事件",
			]);
			expect(store.countEventsForNode(a1.id)).toBe(1);
		} finally {
			store.close();
		}
	});

	it("queryUsageStats 下推时间条件且通过 NOT EXISTS 跳过已入主账本的 traces/jobs/assistant", () => {
		const dir = createTempDir();
		const dbPath = join(dir, "usage-pushdown.db");
		const store = StoryStore.open(dbPath);
		const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
		try {
			store.createStory({ id: "s-u", title: "用量测试" });
			const nOld = store.appendNode({
				id: "n-old",
				storyId: "s-u",
				parentId: null,
				role: "assistant",
				raw: "旧楼层正文",
				createdAt: "2026-09-01T10:00:00.000Z",
			});
			const nDup = store.appendNode({
				id: "n-dup",
				storyId: "s-u",
				parentId: nOld.id,
				role: "assistant",
				raw: "已入账楼层正文",
				createdAt: "2026-12-05T10:00:00.000Z",
			});
			const nLegacy = store.appendNode({
				id: "n-legacy",
				storyId: "s-u",
				parentId: nDup.id,
				role: "assistant",
				raw: "仅存 traces 的旧楼层正文",
				createdAt: "2026-12-05T11:00:00.000Z",
			});

			// 主账本写入 nDup（带 source_ref = trace:n-dup）与 1 条窗口外记录
			store.recordLlmUsage({
				createdAt: "2026-12-05T10:00:00.000Z",
				role: "writer",
				source: "turn",
				mode: "fast",
				model: "m-main",
				channel: "ch1",
				calls: 1,
				promptTokens: 400,
				completionTokens: 100,
				sourceRef: `trace:${nDup.id}`,
			});
			store.recordLlmUsage({
				createdAt: "2026-09-01T10:00:00.000Z",
				role: "writer",
				source: "turn",
				mode: "fast",
				model: "m-old",
				channel: "ch1",
				calls: 9,
				promptTokens: 9000,
				completionTokens: 9000,
			});

			// 写入 1 条窗口内有效存量 trace（未入主账本）
			store.saveTurnTrace({
				nodeId: nLegacy.id,
				storyId: "s-u",
				parentNodeId: nDup.id,
				createdAt: "2026-12-05T11:00:00.000Z",
				turnMode: "fast",
				templateId: "test-template",
				profile: "native",
				run: null,
				context: {
					budgetTokens: 4096,
					totalTokens: 200,
					entries: [],
				},
				llm: {
					role: "writer",
					model: "m-legacy",
					channel: "ch2",
					attempts: 1,
					rounds: 1,
					stopReason: "stop",
					finishReason: "stop",
					truncations: [],
					usage: {
						promptTokens: 200,
						completionTokens: 50,
						totalTokens: 250,
						reasoningTokens: null,
						cachedTokens: null,
					},
					cached: false,
				},
				timing: { firstTokenMs: 50, durationMs: 120 },
				tools: {
					transport: "native",
					rounds: 0,
					maxRounds: 3,
					capped: false,
					calls: [],
					rejected: [],
				},
				deep: null,
				structured: {
					mode: "text-tags",
					acceptedStateUpdates: 0,
					acceptedNotes: 0,
					issues: [],
				},
			});
			// 写入 1 条已入主账本的 trace（若未跳过会重复计数）+ 1 条窗口外旧 trace
			store.saveTurnTrace({
				nodeId: nDup.id,
				storyId: "s-u",
				parentNodeId: nOld.id,
				createdAt: "2026-12-05T10:00:00.000Z",
				turnMode: "fast",
				templateId: "test-template",
				profile: "native",
				run: null,
				context: {
					budgetTokens: 4096,
					totalTokens: 400,
					entries: [],
				},
				llm: {
					role: "writer",
					model: "m-main",
					channel: "ch1",
					attempts: 1,
					rounds: 1,
					stopReason: "stop",
					finishReason: "stop",
					truncations: [],
					usage: {
						promptTokens: 400,
						completionTokens: 100,
						totalTokens: 500,
						reasoningTokens: null,
						cachedTokens: null,
					},
					cached: false,
				},
				timing: { firstTokenMs: 50, durationMs: 120 },
				tools: {
					transport: "native",
					rounds: 0,
					maxRounds: 3,
					capped: false,
					calls: [],
					rejected: [],
				},
				deep: null,
				structured: {
					mode: "text-tags",
					acceptedStateUpdates: 0,
					acceptedNotes: 0,
					issues: [],
				},
			});
			store.saveTurnTrace({
				nodeId: nOld.id,
				storyId: "s-u",
				parentNodeId: null,
				createdAt: "2026-09-01T10:00:00.000Z",
				turnMode: "fast",
				templateId: "test-template",
				profile: "native",
				run: null,
				context: {
					budgetTokens: 4096,
					totalTokens: 999,
					entries: [],
				},
				llm: {
					role: "writer",
					model: "m-old",
					channel: "ch1",
					attempts: 1,
					rounds: 1,
					stopReason: "stop",
					finishReason: "stop",
					truncations: [],
					usage: {
						promptTokens: 999,
						completionTokens: 999,
						totalTokens: 1998,
						reasoningTokens: null,
						cachedTokens: null,
					},
					cached: false,
				},
				timing: { firstTokenMs: 50, durationMs: 120 },
				tools: {
					transport: "native",
					rounds: 0,
					maxRounds: 3,
					capped: false,
					calls: [],
					rejected: [],
				},
				deep: null,
				structured: {
					mode: "text-tags",
					acceptedStateUpdates: 0,
					acceptedNotes: 0,
					issues: [],
				},
			});

			const stats = store.queryUsageStats({ days: 30, nowMs });
			expect(stats.totalCalls).toBe(2);
			expect(stats.totalInputTokens).toBe(600);
			expect(stats.totalOutputTokens).toBe(150);
			expect(stats.totalTokens).toBe(750);
		} finally {
			store.close();
		}
	});

	it("自动本地安全点：滚动保留最新 3 份、防路径穿越、无绝对路径泄露、清空沙箱自动落盘并可回滚", () => {
		const dir = createTempDir();
		const dbPath = join(dir, "dramaticer.db");
		const store = StoryStore.open(dbPath);
		try {
			store.createStory({ id: "s-1", title: "原始故事" });
			store.setSandboxStorageItem("s-1", "local", "progress", "chapter-1");

			// 连续创建 4 份安全点，滚动保留最新 3 份
			const s1 = store.createSafetySnapshot("replay", {
				now: new Date("2026-12-06T01:00:00.000Z"),
			});
			const s2 = store.createSafetySnapshot("archive", {
				now: new Date("2026-12-06T02:00:00.000Z"),
			});
			const s3 = store.createSafetySnapshot("sandbox_clear", {
				now: new Date("2026-12-06T03:00:00.000Z"),
			});
			const s4 = store.createSafetySnapshot("replay", {
				now: new Date("2026-12-06T04:00:00.000Z"),
			});
			if (!s1 || !s2 || !s3 || !s4) {
				throw new Error("安全点创建失败");
			}

			const listed = listSafetySnapshots(dir);
			expect(listed).toHaveLength(MAX_SAFETY_SNAPSHOTS);
			expect(listed.map((item) => item.name)).toEqual([
				s4.name,
				s3.name,
				s2.name,
			]);
			// I2：返回值不得泄露任何绝对路径或目录分隔符
			for (const item of listed) {
				expect(item.name).not.toContain("/");
				expect(item.name).not.toContain("\\");
				expect(item.name).not.toContain(dir);
				expect(item.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
			}
			const diskFiles = readdirSync(join(dir, SAFETY_BACKUPS_DIR_NAME)).filter(
				(f) => f.endsWith(".sqlite"),
			);
			expect(diskFiles).toHaveLength(3);
			expect(existsSync(join(dir, SAFETY_BACKUPS_DIR_NAME, s1.name))).toBe(
				false,
			);

			// 路径穿越全部拒绝
			for (const bad of [
				"../dramaticer.db",
				"..\\dramaticer.db",
				"sub/a.sqlite",
				"C:evil.sqlite",
				"bad.txt",
				"",
			]) {
				expect(() => assertSafeSafetySnapshotName(bad)).toThrow();
				expect(() => store.restoreSafetySnapshot(bad)).toThrow();
			}

			// 清空沙箱存储前自动创建 sandbox_clear 安全点（包含清空前的数据）
			const purged = store.purgeStorySandboxStorage("s-1");
			expect(purged).toBe(1);
			expect(store.listSandboxStorage("s-1")).toHaveLength(0);
			const afterPurgeList = store.listSafetySnapshots();
			expect(afterPurgeList).toHaveLength(3);
			expect(afterPurgeList[0]?.reason).toBe("sandbox_clear");

			// 空存储再次清空不会浪费安全点槽位
			const latestNameBeforeNoop = afterPurgeList[0]?.name;
			store.clearSandboxStorage("s-1");
			expect(store.listSafetySnapshots()[0]?.name).toBe(latestNameBeforeNoop);

			// 一键回滚到清空前自动安全点，沙箱数据完整恢复
			const latestSnap = afterPurgeList[0];
			if (!latestSnap) throw new Error("缺少 sandbox_clear 安全点");
			const restored = store.restoreSafetySnapshot(latestSnap.name);
			expect(restored.ok).toBe(true);
			expect(restored.restoredStoriesCount).toBe(1);
			const restoredEntries = store.listSandboxStorage("s-1");
			expect(restoredEntries).toHaveLength(1);
			expect(restoredEntries[0]?.value).toBe("chapter-1");
		} finally {
			store.close();
		}

		// 独立文件级 API（不传 db，按 dataDir 直接快照与回滚）
		const standaloneSnap = createSafetySnapshot(dir, "manual", {
			now: new Date("2026-12-06T05:00:00.000Z"),
		});
		expect(standaloneSnap.reason).toBe("manual");
		// 写入非法文件验证不会污染列表
		writeFileSync(join(dir, SAFETY_BACKUPS_DIR_NAME, "note.txt"), "ignored");
		expect(
			listSafetySnapshots(dir).every((item) => item.name.endsWith(".sqlite")),
		).toBe(true);
		const fileRestore = restoreSafetySnapshot(dir, standaloneSnap.name);
		expect(fileRestore.ok).toBe(true);
		expect(fileRestore.restoredStoriesCount).toBe(1);
	});
});
