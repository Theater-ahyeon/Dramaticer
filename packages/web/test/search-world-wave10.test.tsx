import { readFileSync } from "node:fs";
import type { GlobalSearchHitView, StoryView } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../src/api/client";
import {
	resolveGlobalSearchHitPath,
	splitSearchHighlight,
} from "../src/api/search";
import { LibraryManageDialog } from "../src/v4/LibraryManageDialog";
import { NewStoryDialog } from "../src/v4/NewStoryDialog";

const readSrc = (rel: string): string =>
	readFileSync(new URL(rel, import.meta.url), "utf8");

describe("Wave 10B 前端：跨故事全局检索、同世界开新局与书架 UX 收边", () => {
	it("ApiClient.globalSearch 与 cloneStoryWorld 发送正确请求路径与参数", async () => {
		const calls: { url: string; method?: string; body?: string }[] = [];
		const client = new ApiClient({
			fetch: async (url, init) => {
				calls.push({
					url,
					method: init.method,
					body: typeof init.body === "string" ? init.body : undefined,
				});
				return new Response(
					JSON.stringify({ query: "灯塔", total: 0, groups: [] }),
					{
						status: 200,
						headers: { "content-type": "application/json" },
					},
				);
			},
		});

		await client.globalSearch("灯塔", { limit: 30 });
		await client.cloneStoryWorld("story/1", {
			title: "雾港新局",
			includeLore: false,
		});

		expect(calls[0]?.method).toBe("GET");
		expect(calls[0]?.url).toBe(
			`/api/search?q=${encodeURIComponent("灯塔")}&limit=30`,
		);
		expect(calls[1]?.method).toBe("POST");
		expect(calls[1]?.url).toBe("/api/stories/story%2F1/clone-world");
		expect(JSON.parse(calls[1]?.body ?? "{}")).toEqual({
			title: "雾港新局",
			includeLore: false,
		});
	});

	it("resolveGlobalSearchHitPath 为 4 类命中生成准确站内直跳链接，splitSearchHighlight 正确切分高亮片段", () => {
		const baseHit: Omit<
			GlobalSearchHitView,
			"id" | "kind" | "nodeId" | "floorNo" | "entityId" | "entryId"
		> = {
			storyId: "s/fog",
			storyTitle: "雾港旧案",
			title: "标题",
			snippet: "林雪站在灯塔下",
		};

		expect(
			resolveGlobalSearchHitPath({
				...baseHit,
				id: "prose:n1",
				kind: "prose",
				nodeId: "n-1",
				floorNo: 3,
				entityId: null,
				entryId: null,
			}),
		).toBe("/stories/s%2Ffog/play?node=n-1");

		expect(
			resolveGlobalSearchHitPath({
				...baseHit,
				id: "entity:e1",
				kind: "entity",
				nodeId: null,
				floorNo: null,
				entityId: "e-1",
				entryId: null,
			}),
		).toBe("/stories/s%2Ffog/memory?tab=wiki&page=e-1");

		expect(
			resolveGlobalSearchHitPath({
				...baseHit,
				id: "axiom:a1",
				kind: "world_axiom",
				nodeId: null,
				floorNo: null,
				entityId: null,
				entryId: "a-1",
			}),
		).toBe("/stories/s%2Ffog/lore?codex=axioms&focus=a-1");

		expect(
			resolveGlobalSearchHitPath({
				...baseHit,
				id: "lore:l1",
				kind: "lore",
				nodeId: null,
				floorNo: null,
				entityId: null,
				entryId: "l-1",
			}),
		).toBe("/stories/s%2Ffog/lore?entry=l-1");

		expect(splitSearchHighlight("林雪在雾港灯塔守夜", "林雪 灯塔")).toEqual([
			["林雪", true],
			["在雾港", false],
			["灯塔", true],
			["守夜", false],
		]);
	});

	it("NewStoryDialog 新增「同世界开新局」入口并保留全部既有模式", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<NewStoryDialog
					initialMode="world"
					initialWorldStoryId="s-1"
					onClose={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("同世界开新局");
		expect(html).toContain("导入角色卡");
		expect(html).toContain("空白开局");
		expect(html).toContain("从原著开局");
		expect(html).toContain("导入聊天记录");
		expect(html).toContain("导入故事包");
	});

	it("LibraryManageDialog 标签回车补齐 isImeComposing 守卫防中文输入法误提交", () => {
		const story: StoryView = {
			id: "s-1",
			title: "雾港旧案",
			createdAt: "2026-12-06T00:00:00.000Z",
			headNodeId: null,
			tags: ["悬疑"],
		};
		const html = renderToStaticMarkup(
			<LibraryManageDialog
				story={story}
				initialFocus="tags"
				onClose={vi.fn()}
				onSaved={vi.fn()}
			/>,
		);
		expect(html).toContain("管理标签");
		expect(html).toContain("悬疑");

		const src = readSrc("../src/v4/LibraryManageDialog.tsx");
		expect(src).toContain("isImeComposing");
		expect(src).toMatch(
			/onKeyDown=\{\(event\)\s*=>\s*\{\s*if\s*\(isImeComposing\(event\)\)\s*return;/,
		);
	});

	it("Shell 命令面板与 Library 书架接入 200ms 防抖分组检索、卡片收拢为 ★+⋯ 菜单及批量移出确认撤销", () => {
		const shellSrc = readSrc("../src/v4/Shell.tsx");
		const paletteSrc = readSrc("../src/v4/CommandPalette.tsx");
		expect(shellSrc).toContain("CommandPalette");
		expect(paletteSrc).toContain("api");
		expect(paletteSrc).toContain("globalSearch");
		expect(paletteSrc).toContain("200");
		expect(paletteSrc).toContain("resolveGlobalSearchHitPath");
		expect(paletteSrc).toContain("data-pal-idx");

		const libSrc = readSrc("../src/v4/Library.tsx");
		expect(libSrc).toContain("globalSearch");
		expect(libSrc).toContain("跨故事全文检索");
		expect(libSrc).toContain("同世界开新局");
		expect(libSrc).toContain("flr-more-menu");
		expect(libSrc).toContain("确认移出");
		expect(libSrc).toContain("撤销");
		// 卡片顶部 hover-ops 收拢为 ★ 与 ⋯ 两枚触发按钮，不堆叠 4 个裸按钮
		const hoverBlock = libSrc.slice(
			libSrc.indexOf('className="book-hover-ops"'),
		);
		expect(hoverBlock).toContain("book-pin-btn");
		expect(hoverBlock).toContain("⋯");
		expect(hoverBlock).toContain("管理标签");
		expect(hoverBlock).toContain("同世界开新局");
		expect(hoverBlock).toContain("导出故事包");
		expect(hoverBlock).toContain("移出书架");
	});
});
