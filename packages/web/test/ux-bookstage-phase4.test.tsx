import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { PlayNeedsModelNotice } from "../src/v4/DemoTourBanner";
import { NewStoryDialog, resolveNewStoryCard } from "../src/v4/NewStoryDialog";
import { QuickConnectModelModal } from "../src/v4/QuickConnectModelModal";
import { detectUniversalDropKind } from "../src/v4/library-batch-import";

function readV4(name: string): string {
	return readFileSync(resolve(import.meta.dirname, "../src/v4", name), "utf8");
}

describe("Book-Stage Phase 4：万能导入、3 卡片新建、原地连模型、0 楼序幕态与移动端 Sheet", () => {
	it("1. detectUniversalDropKind 统一识别角色卡、聊天记录、故事包与原著文本", () => {
		expect(detectUniversalDropKind(new File([], "hero.png"))).toBe("card");
		expect(detectUniversalDropKind(new File([], "card.charx"))).toBe("card");
		expect(detectUniversalDropKind(new File([], "chat.jsonl"))).toBe("chat");
		expect(detectUniversalDropKind(new File([], "save.dramaticer.zip"))).toBe(
			"pack",
		);
		expect(detectUniversalDropKind(new File([], "novel.txt"))).toBe("canon");
		expect(detectUniversalDropKind(new File([], "draft.md"))).toBe("canon");
		expect(detectUniversalDropKind(new File([], "book.epub"))).toBe("canon");
		expect(detectUniversalDropKind(new File([], "video.mp4"))).toBeNull();
	});

	it("2. NewStoryDialog 收口为 3 张意图卡片，人设与预设折叠为单行摘要", () => {
		expect(resolveNewStoryCard("card")).toBe("import");
		expect(resolveNewStoryCard("chat")).toBe("import");
		expect(resolveNewStoryCard("pack")).toBe("import");
		expect(resolveNewStoryCard("blank")).toBe("original");
		expect(resolveNewStoryCard("world")).toBe("original");
		expect(resolveNewStoryCard("canon")).toBe("canon");

		const html = renderToStaticMarkup(
			<MemoryRouter>
				<NewStoryDialog initialMode="blank" onClose={vi.fn()} />
			</MemoryRouter>,
		);
		expect(html).toContain("导入文件");
		expect(html).toContain("原创故事");
		expect(html).toContain("从原著开局");
		expect(html).toContain('data-testid="new-story-optional-fold"');
		expect(html).toContain("默认预设");
		expect(html).toContain("默认人设");
	});

	it("3. QuickConnectModelModal 原地原生 dialog 弹窗与 PlayNeedsModelNotice 原地触发入口", () => {
		const modalHtml = renderToStaticMarkup(
			<MemoryRouter>
				<QuickConnectModelModal
					open
					storyId="s1"
					initialChannels={{
						channels: [],
						models: [],
						roles: { writer: null, settler: null, planner: null, judge: null },
						embeddings: [],
						configuredRoles: {},
						warnings: [],
						reranker: null,
					}}
					onClose={vi.fn()}
					onConnected={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(modalHtml).toContain('data-testid="quick-connect-model-modal"');
		expect(modalHtml).toContain("快速连接写作模型");
		expect(modalHtml).toContain("前往完整模型设置");

		const noticeHtml = renderToStaticMarkup(
			<MemoryRouter>
				<PlayNeedsModelNotice
					storyId="s1"
					story={{ title: "自建故事", tags: [] }}
					onQuickConnectModel={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(noticeHtml).toContain("原地连接模型");
	});

	it("4. 0 楼空故事自动隐去空右屉呈现书页序幕态，移动端 Sheet 具备半屏/全屏切换与 44px 关闭栏", () => {
		const playSrc = readV4("Play.tsx");
		expect(playSrc).toContain("effectiveDesktopCollapsed");
		expect(playSrc).toContain("data-sheet-tall");
		expect(playSrc).toContain("QuickConnectModelModal");

		const floorListSrc = readV4("PlayFloorList.tsx");
		expect(floorListSrc).toContain('data-testid="play-prologue-card"');
		expect(floorListSrc).toContain("由模型写出开场");
		expect(floorListSrc).toContain("原地连接模型");

		const css = readV4("v4.css");
		expect(css).toContain('data-sheet-tall="true"');
		expect(css).toContain(".dockclose::before");
		expect(css).toContain("min-height: 44px;");
	});
});
