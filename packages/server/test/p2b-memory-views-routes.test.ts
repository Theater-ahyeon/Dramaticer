import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	StoryStore,
	readGlobalPluginSettings,
	updateGlobalPluginSettings,
} from "@dramaticer/core";
import type {
	EvidenceView,
	KnowledgeView,
	RelationHistoryView,
	StructuralCompareView,
} from "@dramaticer/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { startServer } from "../src/index.js";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
	while (cleanups.length > 0) {
		const fn = cleanups.pop();
		await fn?.();
	}
});

describe("Phase 2b：零 LLM 记忆派生视图路由与 SQLite app_kv 全局插件持久化", () => {
	it("4 个派生视图路由返回正确结构且校验缺失参数", async () => {
		const dir = mkdtempSync(join(tmpdir(), "dramaticer-p2b-routes-"));
		cleanups.push(() =>
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			}),
		);
		const started = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: null,
			port: 0,
			host: "127.0.0.1",
			password: null,
			heartbeatMs: 60_000,
		});
		cleanups.push(async () => {
			await started.close();
		});
		const store = started.store;
		const story = store.createStory({ title: "雨夜钟楼" });
		const root = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "钟楼大门缓缓开启，林疏与陈墨对视。",
		});
		const u1 = store.appendNode({
			storyId: story.id,
			parentId: root.id,
			role: "user",
			raw: "你压低声音询问密信下落。",
		});
		const a1 = store.appendNode({
			storyId: story.id,
			parentId: u1.id,
			role: "assistant",
			raw: "林疏把真钥匙藏进袖口，只告诉了你。",
		});
		const a1Alt = store.appendNode({
			storyId: story.id,
			parentId: u1.id,
			role: "assistant",
			raw: "林疏当场摊牌，把钥匙交给了陈墨。",
		});
		store.setHead(story.id, a1.id);

		store.appendStateDiffs([
			{
				storyId: story.id,
				nodeId: a1.id,
				op: "set",
				path: ["characters", "林疏", "location"],
				value: "钟楼二层",
				reason: "上楼查看",
				source: "settler",
			},
			{
				storyId: story.id,
				nodeId: a1Alt.id,
				op: "set",
				path: ["characters", "林疏", "location"],
				value: "钟楼门厅",
				reason: "留在门厅",
				source: "settler",
			},
			{
				storyId: story.id,
				nodeId: a1.id,
				op: "set",
				path: ["relation", "林疏", "陈墨", "affectionInner"],
				value: "冷淡",
				reason: "怀疑对方",
				source: "settler",
			},
		]);

		store.insertMemoryEvents([
			{
				id: "ev-public",
				storyId: story.id,
				sourceNodeId: root.id,
				ordinal: 0,
				text: "林疏与陈墨在钟楼汇合",
				participants: ["林疏", "陈墨"],
				importance: 0.7,
				epistemic: "public",
				knowers: ["林疏", "陈墨"],
			},
			{
				id: "ev-secret",
				storyId: story.id,
				sourceNodeId: a1.id,
				ordinal: 0,
				text: "真钥匙藏在林疏袖口",
				participants: ["林疏"],
				importance: 0.9,
				epistemic: "restricted",
				knowers: ["林疏"],
			},
		]);

		const base = `${started.origin}/api/stories/${encodeURIComponent(story.id)}`;

		const knowledgeRes = await fetch(
			`${base}/knowledge?who=${encodeURIComponent("林疏")}`,
		);
		expect(knowledgeRes.status).toBe(200);
		const knowledge = (await knowledgeRes.json()) as KnowledgeView;
		expect(knowledge.selected?.who).toBe("林疏");
		expect(knowledge.selected?.known.length).toBeGreaterThanOrEqual(1);

		const evidenceRes = await fetch(
			`${base}/evidence?target=${encodeURIComponent("characters/林疏/location")}`,
		);
		expect(evidenceRes.status).toBe(200);
		const evidence = (await evidenceRes.json()) as EvidenceView;
		expect(evidence.selected?.path).toEqual(["characters", "林疏", "location"]);
		expect(evidence.selected?.history[0]?.value).toBe("钟楼二层");

		const relationsRes = await fetch(
			`${base}/relations?from=${encodeURIComponent("林疏")}&to=${encodeURIComponent("陈墨")}`,
		);
		expect(relationsRes.status).toBe(200);
		const relations = (await relationsRes.json()) as RelationHistoryView;
		expect(relations.pairs.length).toBeGreaterThanOrEqual(1);
		expect(relations.selected?.current.affectionInner).toBe("冷淡");

		const compareRes = await fetch(
			`${base}/compare?a=${encodeURIComponent(a1.id)}&b=${encodeURIComponent(a1Alt.id)}`,
		);
		expect(compareRes.status).toBe(200);
		const compare = (await compareRes.json()) as StructuralCompareView;
		expect(compare.ancestor?.nodeId).toBe(u1.id);
		expect(
			compare.state.some(
				(diff) =>
					diff.path.join("/") === "characters/林疏/location" &&
					diff.a === "钟楼二层" &&
					diff.b === "钟楼门厅",
			),
		).toBe(true);

		const badCompare = await fetch(
			`${base}/compare?a=${encodeURIComponent(a1.id)}`,
		);
		expect(badCompare.status).toBe(400);
	});

	it("全局插件开关持久化至 SQLite app_kv 并自动迁入旧版 .plugins.json", () => {
		const dir = mkdtempSync(join(tmpdir(), "dramaticer-p2b-appkv-"));
		const dbPath = join(dir, "story.db");
		cleanups.push(() =>
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 6,
				retryDelay: 50,
			}),
		);

		// 模拟旧版单库旁边的 .plugins.json 文件
		writeFileSync(
			`${dbPath}.plugins.json`,
			JSON.stringify({ "compat.st-importer": false }),
			"utf8",
		);

		const store1 = StoryStore.open(dbPath);
		expect(readGlobalPluginSettings(store1)["compat.st-importer"]).toBe(false);
		expect(store1.getAppValue("global.plugins")).toEqual({
			"compat.st-importer": false,
		});

		updateGlobalPluginSettings(store1, { "compat.st-importer": true });
		store1.close();

		// 删掉旧 sidecar 后重新打开 SQLite，仍从 app_kv 读取最新值
		rmSync(`${dbPath}.plugins.json`, {
			force: true,
			maxRetries: 6,
			retryDelay: 50,
		});
		const store2 = StoryStore.open(dbPath);
		expect(readGlobalPluginSettings(store2)["compat.st-importer"]).toBe(true);
		store2.close();
	});
});
