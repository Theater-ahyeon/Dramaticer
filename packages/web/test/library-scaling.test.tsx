import { readFileSync } from "node:fs";
import type { StoryView } from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import {
	CARD_FILE_ACCEPT,
	isCardFileName,
	readCardFile,
	toBase64,
} from "../src/v4/card-file";
import {
	type BatchImportClient,
	type BatchImportProgress,
	collectShelfTags,
	detectBatchFileKind,
	filterAndSortShelfStories,
	runSerialBatchImport,
	shouldShowHeroBanner,
} from "../src/v4/library-batch-import";

const readSrc = (rel: string): string =>
	readFileSync(new URL(rel, import.meta.url), "utf8");

describe("角色卡文件读取单一权威源与 ImportInto .charx 收敛", () => {
	it("readCardFile 统一支持 PNG / JSON / CharX 并拒绝不支持后缀", async () => {
		expect(CARD_FILE_ACCEPT).toContain(".charx");
		expect(isCardFileName("hero.charx")).toBe(true);
		expect(isCardFileName("hero.PNG")).toBe(true);
		expect(isCardFileName("hero.txt")).toBe(false);

		const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
		const pngFile = new File([pngBytes], "card.png", { type: "image/png" });
		const parsedPng = await readCardFile(pngFile);
		expect(parsedPng).toEqual({ format: "png", data: toBase64(pngBytes) });

		const charxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
		const charxFile = new File([charxBytes], "card.charx", {
			type: "application/zip",
		});
		const parsedCharx = await readCardFile(charxFile);
		expect(parsedCharx).toEqual({
			format: "charx",
			data: toBase64(charxBytes),
		});

		const jsonFile = new File(['{"name":"林雪"}'], "card.json", {
			type: "application/json",
		});
		expect(await readCardFile(jsonFile)).toEqual({
			format: "json",
			data: '{"name":"林雪"}',
		});

		const badFile = new File(["oops"], "readme.md", { type: "text/plain" });
		await expect(readCardFile(badFile)).rejects.toThrow(/CharX/);
	});

	it("ImportInto.tsx 与 NewStoryDialog.tsx 均收敛至 ./card-file 且无平行 toBase64", () => {
		const importIntoSrc = readSrc("../src/v4/ImportInto.tsx");
		const newStorySrc = readSrc("../src/v4/NewStoryDialog.tsx");
		expect(importIntoSrc).toContain('from "./card-file"');
		expect(importIntoSrc).toContain("CARD_FILE_ACCEPT");
		expect(importIntoSrc).not.toContain("function toBase64");
		expect(newStorySrc).toContain('from "./card-file"');
		expect(newStorySrc).not.toContain("function toBase64");
	});
});

describe("书架规模化：零 N+1 概览风暴、筛选排序与多卡串行批量导入队列", () => {
	const sampleStories: readonly StoryView[] = [
		{
			id: "s-1",
			title: "雾港旧案",
			createdAt: "2026-12-01T00:00:00.000Z",
			updatedAt: "2026-12-05T10:00:00.000Z",
			headNodeId: "n-1",
			floors: 24,
			chapter: 3,
			pinned: false,
			tags: ["悬疑", "长篇"],
			sourceKind: "card",
			hasCardFrontend: true,
			forkedFromTitle: null,
		},
		{
			id: "s-2",
			title: "青霜客栈",
			createdAt: "2026-12-04T00:00:00.000Z",
			updatedAt: "2026-12-04T05:00:00.000Z",
			headNodeId: "n-2",
			floors: 8,
			chapter: 1,
			pinned: true,
			tags: ["古风", "长篇"],
			sourceKind: "worldsmith",
			hasCardFrontend: false,
			forkedFromTitle: null,
		},
		{
			id: "s-3",
			title: "大明风华",
			createdAt: "2026-12-06T00:00:00.000Z",
			updatedAt: null,
			headNodeId: null,
			floors: 0,
			chapter: 1,
			pinned: false,
			tags: ["历史"],
			sourceKind: "canon",
			hasCardFrontend: false,
			forkedFromTitle: null,
		},
	];

	it("Library.tsx 消除 N+1 /overview 请求并保留无损 localStorage 置顶迁移逻辑", () => {
		const librarySrc = readSrc("../src/v4/Library.tsx");
		expect(librarySrc).not.toContain('"/overview"');
		expect(librarySrc).toContain("dramaticer.pinnedStories");
		expect(librarySrc).toContain("updateStoryMeta");
		expect(librarySrc).toContain("exportStoryPackFile");
		expect(librarySrc).toContain("书脊视图");
		expect(librarySrc).toContain("紧凑列表");
		expect(librarySrc).toContain("批量管理");
	});

	it("筛选与排序：置顶优先、支持来源/标签/搜索过滤及四种排序，非默认态自动隐藏 .hero", () => {
		const tags = collectShelfTags(sampleStories);
		expect(tags[0]).toEqual({ tag: "长篇", count: 2 });

		// 默认最近游玩：置顶优先，其余按 updatedAt/createdAt 降序
		expect(
			filterAndSortShelfStories(sampleStories, {
				query: "",
				sourceFilter: "all",
				selectedTag: null,
				sortBy: "recent",
			}).map((s) => s.id),
		).toEqual(["s-2", "s-3", "s-1"]);

		// 按楼层最多：置顶仍在前，其余按 floors 降序
		expect(
			filterAndSortShelfStories(sampleStories, {
				query: "",
				sourceFilter: "all",
				selectedTag: null,
				sortBy: "floors",
			}).map((s) => s.id),
		).toEqual(["s-2", "s-1", "s-3"]);

		// 按创建时间：置顶在前，其余 s-3 > s-1
		expect(
			filterAndSortShelfStories(sampleStories, {
				query: "",
				sourceFilter: "all",
				selectedTag: null,
				sortBy: "created",
			}).map((s) => s.id),
		).toEqual(["s-2", "s-3", "s-1"]);

		// 来源与标签组合筛选
		expect(
			filterAndSortShelfStories(sampleStories, {
				query: "",
				sourceFilter: "card",
				selectedTag: "长篇",
				sortBy: "recent",
			}).map((s) => s.id),
		).toEqual(["s-1"]);

		// 搜索可命中标签
		expect(
			filterAndSortShelfStories(sampleStories, {
				query: "悬疑",
				sourceFilter: "all",
				selectedTag: null,
				sortBy: "recent",
			}).map((s) => s.id),
		).toEqual(["s-1"]);

		// Hero 自动显隐规则
		expect(
			shouldShowHeroBanner({
				query: "",
				sourceFilter: "all",
				selectedTag: null,
				sortBy: "recent",
				viewMode: "grid",
				batchMode: false,
			}),
		).toBe(true);
		expect(
			shouldShowHeroBanner({
				query: "雾",
				sourceFilter: "all",
				selectedTag: null,
				sortBy: "recent",
				viewMode: "grid",
				batchMode: false,
			}),
		).toBe(false);
		expect(
			shouldShowHeroBanner({
				query: "",
				sourceFilter: "all",
				selectedTag: null,
				sortBy: "title",
				viewMode: "grid",
				batchMode: false,
			}),
		).toBe(false);
	});

	it("runSerialBatchImport 严格串行逐张入库并在单张失败或格式不支持时继续完成队列", async () => {
		expect(detectBatchFileKind(new File([], "a.charx"))).toBe("card");
		expect(detectBatchFileKind(new File([], "b.dramaticer.zip"))).toBe("pack");
		expect(detectBatchFileKind(new File([], "c.jsonl"))).toBe("chat");
		expect(detectBatchFileKind(new File([], "d.txt"))).toBeNull();

		let inFlight = 0;
		let maxInFlight = 0;
		const order: string[] = [];

		const mockClient: BatchImportClient = {
			async createStoryFromCard(req) {
				inFlight += 1;
				maxInFlight = Math.max(maxInFlight, inFlight);
				order.push(`card:${req.card.format}`);
				await new Promise((resolve) => setTimeout(resolve, 10));
				inFlight -= 1;
				if (req.card.format === "json") {
					throw new Error("坏卡片格式");
				}
				return {
					story: {
						id: `id-${req.card.format}`,
						title: `角色-${req.card.format}`,
						createdAt: "2026-12-06T00:00:00.000Z",
						headNodeId: null,
					},
					cardName: `角色-${req.card.format}`,
					settings: {} as never,
					imported: {} as never,
				};
			},
			async importStoryPack() {
				inFlight += 1;
				maxInFlight = Math.max(maxInFlight, inFlight);
				order.push("pack");
				await new Promise((resolve) => setTimeout(resolve, 10));
				inFlight -= 1;
				return {
					story: {
						id: "id-pack",
						title: "故事包副本",
						createdAt: "2026-12-06T00:00:00.000Z",
						headNodeId: null,
					},
					counts: {
						nodes: 2,
						entities: 1,
						axioms: 0,
						rules: 0,
						playerEdits: 0,
						mediaFiles: 0,
					},
				};
			},
			async importChat() {
				inFlight += 1;
				maxInFlight = Math.max(maxInFlight, inFlight);
				order.push("chat");
				inFlight -= 1;
				return {
					story: {
						id: "id-chat",
						title: "聊天导入",
						createdAt: "2026-12-06T00:00:00.000Z",
						headNodeId: null,
					},
					mainPathNodeIds: [],
					nodeCount: 0,
					stateDiffCount: 0,
					authorNoteImported: false,
				};
			},
		};

		const files = [
			new File([new Uint8Array([1, 2])], "one.charx"),
			new File(['{"bad":true}'], "two.json"),
			new File([new Uint8Array([3, 4])], "three.dramaticer.zip"),
			new File(["oops"], "four.txt"),
		];
		const updates: BatchImportProgress[] = [];
		const finalState = await runSerialBatchImport(
			files,
			(progress) => updates.push(progress),
			mockClient,
		);

		expect(maxInFlight).toBe(1);
		expect(order).toEqual(["card:charx", "card:json", "pack"]);
		expect(finalState.running).toBe(false);
		expect(finalState.total).toBe(4);
		expect(finalState.completed).toBe(4);
		expect(finalState.succeeded).toBe(2);
		expect(finalState.failed).toBe(2);
		expect(finalState.items[0]).toMatchObject({
			fileName: "one.charx",
			status: "done",
			storyId: "id-charx",
		});
		expect(finalState.items[1]).toMatchObject({
			fileName: "two.json",
			status: "error",
			error: "坏卡片格式",
		});
		expect(finalState.items[2]).toMatchObject({
			fileName: "three.dramaticer.zip",
			status: "done",
			storyId: "id-pack",
		});
		expect(finalState.items[3]).toMatchObject({
			fileName: "four.txt",
			status: "error",
		});
		expect(updates.length).toBeGreaterThanOrEqual(5);
	});
});
