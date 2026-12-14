import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEffectiveLore, readLoreCopy } from "@dramaticer/core";
import type {
	ExportChatResult,
	ImportChatResult,
	ImportStoryPackResult,
	ImportStoryResult,
	StoryFloorsView,
	StoryMetaView,
	StoryView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-roundtrip-lib-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startTestServer(): Promise<RunningServer> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
	});
	onTestFinished(() => running.close());
	return running;
}

describe("Wave 6C/7B 跨格式往返与书架聚合接口", () => {
	it(".dramaticer.zip 导出并导回含 Trace 的已玩故事后 GET /context 与 GET /floors 均返回 200 零 500", async () => {
		const running = await startTestServer();
		const createdRes = await fetch(`${running.origin}/api/stories`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: "s-played", title: "沈砚" }),
		});
		expect(createdRes.status).toBe(201);

		const nUser = running.store.appendNode({
			id: "u-1",
			storyId: "s-played",
			parentId: null,
			role: "user",
			raw: "叩门入室。",
		});
		const nAssistant = running.store.appendNode({
			id: "a-1",
			storyId: "s-played",
			parentId: nUser.id,
			role: "assistant",
			raw: "灯火微明，沈砚合上账册。",
		});
		running.store.saveTurnTrace({
			storyId: "s-played",
			nodeId: nAssistant.id,
			parentNodeId: nUser.id,
			templateId: "default",
			turnMode: "fast",
			profile: "native",
			createdAt: "2026-12-06T01:00:00.000Z",
			context: { budgetTokens: 8000, totalTokens: 120, entries: [] },
			llm: {
				role: "writer",
				model: "mock-writer",
				channel: "mock",
				stopReason: "stop",
				finishReason: "stop",
				truncations: [],
				usage: {
					promptTokens: 120,
					completionTokens: 40,
					totalTokens: 160,
					reasoningTokens: null,
					cachedTokens: 0,
				},
				attempts: 1,
				rounds: 1,
				cached: false,
			},
			tools: {
				transport: "native",
				rounds: 0,
				maxRounds: 3,
				capped: false,
				calls: [],
				rejected: [],
			},
			structured: {
				mode: "text-tags",
				acceptedStateUpdates: 0,
				acceptedNotes: 0,
				issues: [],
			},
			timing: { firstTokenMs: 80, durationMs: 220 },
			deep: null,
			run: null,
		});

		const exportRes = await fetch(
			`${running.origin}/api/stories/s-played/export-pack`,
		);
		expect(exportRes.status).toBe(200);
		const zipBytes = new Uint8Array(await exportRes.arrayBuffer());

		const importRes = await fetch(`${running.origin}/api/stories/from-pack`, {
			method: "POST",
			headers: { "Content-Type": "application/zip" },
			body: zipBytes,
		});
		expect(importRes.status).toBe(201);
		const imported = (await importRes.json()) as ImportStoryPackResult;
		expect(imported.story.id).not.toBe("s-played");
		expect(imported.counts.nodes).toBe(2);

		const floorsRes = await fetch(
			`${running.origin}/api/stories/${encodeURIComponent(imported.story.id)}/floors`,
		);
		expect(floorsRes.status).toBe(200);
		const floorsView = (await floorsRes.json()) as StoryFloorsView;
		expect(floorsView.floors).toHaveLength(2);
		expect(floorsView.floors[1]?.cost?.output).toBe(40);

		const contextRes = await fetch(
			`${running.origin}/api/stories/${encodeURIComponent(imported.story.id)}/context`,
		);
		expect(contextRes.status).toBe(200);
	});

	it("角色卡导入保留 enabled: false 世界书条目并自动写入卡标签，单次 GET /api/stories 返回聚合摘要且 PATCH /meta 持久化置顶与标签", async () => {
		const running = await startTestServer();
		const card = {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "林清霜",
				description: "江南书院先生",
				first_mes: "细雨打在青瓦上，林清霜合上书卷。",
				tags: ["古风", "悬疑"],
				character_book: {
					name: "书院设定",
					entries: [
						{
							id: 1,
							keys: ["藏书阁"],
							comment: "藏书阁",
							content: "藏书阁子时落锁。",
							enabled: true,
						},
						{
							id: 2,
							keys: ["密道"],
							comment: "地下密道",
							content: "默认停用的剧透条目。",
							enabled: false,
						},
					],
				},
			},
		};

		const cardRes = await fetch(`${running.origin}/api/stories/from-card`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				card: { format: "json", data: JSON.stringify(card) },
			}),
		});
		expect(cardRes.status).toBe(201);
		const imported = (await cardRes.json()) as ImportStoryResult;

		// 停用世界书条目完整保留且默认停用
		const loreCopy = readLoreCopy(running.store, imported.story.id);
		expect(loreCopy).toHaveLength(2);
		expect(loreCopy.find((e) => e.entry.name === "藏书阁")?.disabled).toBe(
			false,
		);
		expect(loreCopy.find((e) => e.entry.name === "地下密道")?.disabled).toBe(
			true,
		);
		expect(
			readEffectiveLore(running.store, imported.story.id).map((e) => e.name),
		).toEqual(["藏书阁"]);

		// 再建一个空白故事
		const blankRes = await fetch(`${running.origin}/api/stories`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: "s-blank", title: "空白测试" }),
		});
		expect(blankRes.status).toBe(201);

		// PATCH /api/stories/:id/meta 持久化置顶与自定义标签
		const pinRes = await fetch(
			`${running.origin}/api/stories/${encodeURIComponent(imported.story.id)}/meta`,
			{
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ pinned: true }),
			},
		);
		expect(pinRes.status).toBe(200);
		const pinMeta = (await pinRes.json()) as StoryMetaView;
		expect(pinMeta).toEqual({
			storyId: imported.story.id,
			pinned: true,
			tags: ["古风", "悬疑"],
		});

		const tagRes = await fetch(
			`${running.origin}/api/stories/${encodeURIComponent(imported.story.id)}/meta`,
			{
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ tags: ["古风", "长篇"] }),
			},
		);
		expect(tagRes.status).toBe(200);
		expect((await tagRes.json()) as StoryMetaView).toEqual({
			storyId: imported.story.id,
			pinned: true,
			tags: ["古风", "长篇"],
		});

		// 非法请求返回 400
		const badRes = await fetch(
			`${running.origin}/api/stories/${encodeURIComponent(imported.story.id)}/meta`,
			{
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({}),
			},
		);
		expect(badRes.status).toBe(400);

		// 单次 GET /api/stories 直接返回聚合摘要
		const listRes = await fetch(`${running.origin}/api/stories`);
		expect(listRes.status).toBe(200);
		const list = (await listRes.json()) as StoryView[];
		const cardView = list.find((s) => s.id === imported.story.id);
		const blankView = list.find((s) => s.id === "s-blank");
		expect(cardView).toMatchObject({
			title: "林清霜",
			floors: 1,
			chapter: 1,
			lines: 0,
			openPromises: 0,
			pinned: true,
			tags: ["古风", "长篇"],
			sourceKind: "card",
			hasCardFrontend: false,
			forkedFromTitle: null,
		});
		expect(cardView?.recap).toContain("细雨打在青瓦上");
		expect(cardView?.updatedAt).not.toBeNull();
		expect(blankView).toMatchObject({
			title: "空白测试",
			floors: 0,
			chapter: 1,
			pinned: false,
			tags: [],
			sourceKind: "blank",
			updatedAt: null,
		});
	});

	it("ST .jsonl HTTP 导出与导回保留 OOC 语义并支持 ?excludeOoc=1 排除纯 OOC 楼层", async () => {
		const running = await startTestServer();
		await fetch(`${running.origin}/api/stories`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: "s-ooc", title: "OOC 接口往返" }),
		});
		const n0 = running.store.appendNode({
			storyId: "s-ooc",
			parentId: null,
			role: "assistant",
			raw: "开场正文。",
		});
		const n1 = running.store.appendNode({
			storyId: "s-ooc",
			parentId: n0.id,
			role: "user",
			raw: "请转场到次日清晨。",
		});
		running.store.saveNodeMetadata({
			storyId: "s-ooc",
			nodeId: n1.id,
			turnKind: "director_cue",
			oocDirective: "请转场到次日清晨。",
		});

		const expRes = await fetch(
			`${running.origin}/api/stories/s-ooc/export-chat`,
		);
		expect(expRes.status).toBe(200);
		const exported = (await expRes.json()) as ExportChatResult;
		expect(exported.messageCount).toBe(2);

		const expNoOocRes = await fetch(
			`${running.origin}/api/stories/s-ooc/export-chat?excludeOoc=1`,
		);
		expect(expNoOocRes.status).toBe(200);
		const exportedNoOoc = (await expNoOocRes.json()) as ExportChatResult;
		expect(exportedNoOoc.messageCount).toBe(1);

		const impRes = await fetch(`${running.origin}/api/stories/from-chat`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ content: exported.content }),
		});
		expect(impRes.status).toBe(201);
		const imported = (await impRes.json()) as ImportChatResult;
		const restoredCueId = imported.mainPathNodeIds[1] as string;
		expect(running.store.getNodeMetadata(restoredCueId)).toMatchObject({
			turnKind: "director_cue",
			oocDirective: "请转场到次日清晨。",
		});
	});
});
