import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readEffectiveLore, readLoreRevision } from "@dramaticer/core";
import type {
	LoreBatchResponse,
	StoryLoreCopyView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-lore-batch-"));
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

async function request(
	origin: string,
	path: string,
	init: RequestInit = {},
): Promise<Response> {
	return fetch(`${origin}${path}`, {
		...init,
		headers: { "Content-Type": "application/json", ...init.headers },
	});
}

function post(origin: string, path: string, body: unknown): Promise<Response> {
	return request(origin, path, { method: "POST", body: JSON.stringify(body) });
}

const CARD_WITH_FIVE_ENTRIES = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "雾港守灯人",
		description: "旧灯塔看守者",
		first_mes: "雾笛在潮水涨起前响了一声。",
		character_book: {
			name: "雾港设定集",
			entries: [
				{
					id: 1,
					keys: ["灯塔"],
					comment: "北岬灯塔",
					content: "北岬灯塔每晚子时换油。",
					enabled: true,
					constant: false,
				},
				{
					id: 2,
					keys: ["潮汐"],
					comment: "暗礁潮汐表",
					content: "朔望日退潮会露出旧石阶。",
					enabled: true,
					constant: false,
				},
				{
					id: 3,
					keys: ["商船"],
					comment: "雾港航道",
					content: "所有入港货船须报灯号。",
					enabled: true,
					constant: false,
				},
				{
					id: 4,
					keys: ["钟楼"],
					comment: "旧港钟楼",
					content: "钟楼停摆于十年前的暴雨夜。",
					enabled: true,
					constant: false,
				},
				{
					id: 5,
					keys: [],
					comment: "海港常识",
					content: "雾季严禁无灯夜航。",
					enabled: true,
					constant: true,
				},
			],
		},
	},
};

async function seedStory(
	running: RunningServer,
	storyId: string,
): Promise<StoryLoreCopyView> {
	const created = await post(running.origin, "/api/stories", {
		id: storyId,
		title: storyId,
	});
	expect(created.status).toBe(201);
	const imported = await post(
		running.origin,
		`/api/stories/${storyId}/import`,
		{ card: { format: "json", data: JSON.stringify(CARD_WITH_FIVE_ENTRIES) } },
	);
	expect(imported.status).toBe(200);
	const copyRes = await request(
		running.origin,
		`/api/stories/${storyId}/lore-copy`,
	);
	expect(copyRes.status).toBe(200);
	return (await copyRes.json()) as StoryLoreCopyView;
}

describe("世界书条目原子批量管理 POST /api/stories/:id/lore/batch", () => {
	it("单事务完成批量停用/启用/设为常驻/取消常驻，且每批仅递增 1 次 lore_revision", async () => {
		const running = await startTestServer();
		const initial = await seedStory(running, "story-1");
		expect(initial.entries).toHaveLength(5);
		const ids = initial.entries.map((entry) => entry.id);
		const [e1, e2, e3, e4, e5] = ids as [
			string,
			string,
			string,
			string,
			string,
		];

		const rev0 = readLoreRevision(running.store, "story-1");

		// 1. 批量停用 4 条（故意附带重复 ID 验证去重），lore_revision 仅 +1
		const disableRes = await post(
			running.origin,
			"/api/stories/story-1/lore/batch",
			{ action: "disable", entryIds: [e1, e2, e3, e4, e1] },
		);
		expect(disableRes.status).toBe(200);
		const disableBody = (await disableRes.json()) as LoreBatchResponse;
		expect(disableBody).toEqual({
			storyId: "story-1",
			action: "disable",
			updatedCount: 4,
			loreRevision: rev0 + 1,
		});
		expect(readLoreRevision(running.store, "story-1")).toBe(rev0 + 1);

		const afterDisable = (await (
			await request(running.origin, "/api/stories/story-1/lore-copy")
		).json()) as StoryLoreCopyView;
		expect(
			afterDisable.entries.filter((e) => e.disabled).map((e) => e.id),
		).toEqual([e1, e2, e3, e4]);
		expect(
			readEffectiveLore(running.store, "story-1").map((e) => e.id),
		).toEqual([e5]);

		// 2. 幂等重复停用不触发无意义写入与 revision 递增
		const noopRes = await post(
			running.origin,
			"/api/stories/story-1/lore/batch",
			{ action: "disable", entryIds: [e1, e2] },
		);
		expect(noopRes.status).toBe(200);
		const noopBody = (await noopRes.json()) as LoreBatchResponse;
		expect(noopBody.updatedCount).toBe(0);
		expect(noopBody.loreRevision).toBe(rev0 + 1);
		expect(readLoreRevision(running.store, "story-1")).toBe(rev0 + 1);

		// 3. 批量启用 4 条，lore_revision 仅 +1
		const enableRes = await post(
			running.origin,
			"/api/stories/story-1/lore/batch",
			{ action: "enable", entryIds: [e1, e2, e3, e4] },
		);
		expect(enableRes.status).toBe(200);
		const enableBody = (await enableRes.json()) as LoreBatchResponse;
		expect(enableBody.updatedCount).toBe(4);
		expect(enableBody.loreRevision).toBe(rev0 + 2);
		expect(readLoreRevision(running.store, "story-1")).toBe(rev0 + 2);

		// 4. 批量设为常驻 3 条，lore_revision 仅 +1
		const setConstRes = await post(
			running.origin,
			"/api/stories/story-1/lore/batch",
			{ action: "set_constant", entryIds: [e1, e2, e3] },
		);
		expect(setConstRes.status).toBe(200);
		const setConstBody = (await setConstRes.json()) as LoreBatchResponse;
		expect(setConstBody.updatedCount).toBe(3);
		expect(setConstBody.loreRevision).toBe(rev0 + 3);
		expect(readLoreRevision(running.store, "story-1")).toBe(rev0 + 3);

		const afterSetConst = (await (
			await request(running.origin, "/api/stories/story-1/lore-copy")
		).json()) as StoryLoreCopyView;
		const constIds = afterSetConst.entries
			.filter((e) => e.constant)
			.map((e) => e.id);
		expect(constIds).toEqual([e1, e2, e3, e5]);

		// 5. 批量取消常驻 3 条（含原本常驻的 e5），lore_revision 仅 +1
		const unsetConstRes = await post(
			running.origin,
			"/api/stories/story-1/lore/batch",
			{ action: "unset_constant", entryIds: [e1, e2, e5] },
		);
		expect(unsetConstRes.status).toBe(200);
		const unsetConstBody = (await unsetConstRes.json()) as LoreBatchResponse;
		expect(unsetConstBody.updatedCount).toBe(3);
		expect(unsetConstBody.loreRevision).toBe(rev0 + 4);
		expect(readLoreRevision(running.store, "story-1")).toBe(rev0 + 4);

		const afterUnsetConst = (await (
			await request(running.origin, "/api/stories/story-1/lore-copy")
		).json()) as StoryLoreCopyView;
		expect(
			afterUnsetConst.entries.filter((e) => e.constant).map((e) => e.id),
		).toEqual([e3]);

		// 恢复原卡依然生效
		const restoreRes = await post(
			running.origin,
			"/api/stories/story-1/lore-copy/restore",
			{},
		);
		expect(restoreRes.status).toBe(200);
		const afterRestore = (await restoreRes.json()) as StoryLoreCopyView;
		expect(
			afterRestore.entries.filter((e) => e.constant).map((e) => e.id),
		).toEqual([e5]);
	});

	it("批量删除原子移除本故事条目与导入审计，且仅递增 1 次 lore_revision", async () => {
		const running = await startTestServer();
		const s1 = await seedStory(running, "story-1");
		const s2 = await seedStory(running, "story-2");
		const [e1, e2, e3, e4, e5] = s1.entries.map((entry) => entry.id) as [
			string,
			string,
			string,
			string,
			string,
		];
		const deletedSources = new Set(
			s1.entries.slice(0, 3).map((entry) => entry.source),
		);
		const revBefore = readLoreRevision(running.store, "story-1");

		const delRes = await post(
			running.origin,
			"/api/stories/story-1/lore/batch",
			{ action: "delete", entryIds: [e1, e2, e3] },
		);
		expect(delRes.status).toBe(200);
		const delBody = (await delRes.json()) as LoreBatchResponse;
		expect(delBody).toEqual({
			storyId: "story-1",
			action: "delete",
			updatedCount: 3,
			loreRevision: revBefore + 1,
		});
		expect(readLoreRevision(running.store, "story-1")).toBe(revBefore + 1);

		const remaining = running.store.listLoreEntries("story-1");
		expect(remaining.map((e) => e.id)).toEqual([e4, e5]);
		const remainingAudit = running.store.listImportAuditEntries("story-1");
		expect(
			remainingAudit.some((entry) => deletedSources.has(entry.source)),
		).toBe(false);
		// 另一故事完全不受影响
		expect(running.store.listLoreEntries("story-2")).toHaveLength(
			s2.entries.length,
		);
	});

	it("校验空数组、非法操作与跨故事隔离：任一条目不属于本故事时整体拒绝且不递增 revision", async () => {
		const running = await startTestServer();
		const s1 = await seedStory(running, "story-1");
		const s2 = await seedStory(running, "story-2");
		const s1Entry = s1.entries[0]?.id ?? "";
		const s2Entry = s2.entries[0]?.id ?? "";
		const revBefore = readLoreRevision(running.store, "story-1");

		// 跨故事混入条目 -> 404 且原子不修改 s1Entry
		const crossRes = await post(
			running.origin,
			"/api/stories/story-1/lore/batch",
			{ action: "disable", entryIds: [s1Entry, s2Entry] },
		);
		expect(crossRes.status).toBe(404);
		expect(readLoreRevision(running.store, "story-1")).toBe(revBefore);
		const afterCross = (await (
			await request(running.origin, "/api/stories/story-1/lore-copy")
		).json()) as StoryLoreCopyView;
		expect(afterCross.entries.find((e) => e.id === s1Entry)?.disabled).toBe(
			false,
		);

		// 空数组 -> 400
		const emptyRes = await post(
			running.origin,
			"/api/stories/story-1/lore/batch",
			{ action: "enable", entryIds: [] },
		);
		expect(emptyRes.status).toBe(400);

		// 空白 ID -> 400
		const blankRes = await post(
			running.origin,
			"/api/stories/story-1/lore/batch",
			{ action: "enable", entryIds: ["   "] },
		);
		expect(blankRes.status).toBe(400);

		// 非法 action -> 400
		const badActionRes = await post(
			running.origin,
			"/api/stories/story-1/lore/batch",
			{ action: "archive", entryIds: [s1Entry] },
		);
		expect(badActionRes.status).toBe(400);

		// 未知字段 -> 400
		const unknownKeyRes = await post(
			running.origin,
			"/api/stories/story-1/lore/batch",
			{ action: "enable", entryIds: [s1Entry], extra: true },
		);
		expect(unknownKeyRes.status).toBe(400);

		// 错误方法 -> 405
		const methodRes = await request(
			running.origin,
			"/api/stories/story-1/lore/batch",
			{ method: "GET" },
		);
		expect(methodRes.status).toBe(405);

		// 不存在的故事 -> 404
		const missingStoryRes = await post(
			running.origin,
			"/api/stories/no-such-story/lore/batch",
			{ action: "enable", entryIds: [s1Entry] },
		);
		expect(missingStoryRes.status).toBe(404);

		expect(readLoreRevision(running.store, "story-1")).toBe(revBefore);
	});

	it("适配重度世界书：120 条批量停用单事务只递增 1 次 lore_revision", async () => {
		const running = await startTestServer();
		const created = await post(running.origin, "/api/stories", {
			id: "heavy-lore",
			title: "重度世界书",
		});
		expect(created.status).toBe(201);
		const inserted = running.store.insertLoreEntries(
			Array.from({ length: 120 }, (_, index) => ({
				storyId: "heavy-lore",
				name: `条目 ${index + 1}`,
				content: `第 ${index + 1} 条重度世界书正文内容。`,
				constant: index % 4 === 0,
				keywords: [`词${index + 1}`],
				source: `heavy:${index + 1}`,
			})),
		);
		expect(inserted).toHaveLength(120);
		const targetIds = inserted.slice(0, 100).map((item) => item.id);
		const revBefore = readLoreRevision(running.store, "heavy-lore");

		const res = await post(
			running.origin,
			"/api/stories/heavy-lore/lore/batch",
			{ action: "disable", entryIds: targetIds },
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as LoreBatchResponse;
		expect(body.updatedCount).toBe(100);
		expect(body.loreRevision).toBe(revBefore + 1);
		expect(readLoreRevision(running.store, "heavy-lore")).toBe(revBefore + 1);
		expect(readEffectiveLore(running.store, "heavy-lore")).toHaveLength(20);
	});
});
