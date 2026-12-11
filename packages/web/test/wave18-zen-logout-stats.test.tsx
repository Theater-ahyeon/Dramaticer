import { readFileSync } from "node:fs";
import type {
	StoryCacheHistoryView,
	StoryCluesView,
	StoryEntitiesView,
	StoryLoreView,
	StoryTree,
	WorldCodexView,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { AuthApi } from "../src/api/auth-api";
import { GlobalSettings, isSessionAuthEnabled } from "../src/v4/GlobalSettings";
import { PlayHeader } from "../src/v4/PlayHeader";
import {
	ShortcutsModal,
	isShortcutInputTarget,
} from "../src/v4/ShortcutsModal";
import {
	StoryStatsDialog,
	type StoryStatsSummary,
	countStoryChars,
	summarizeStoryStats,
} from "../src/v4/StoryStatsDialog";

const readRepo = (rel: string): string =>
	readFileSync(new URL(`../../../${rel}`, import.meta.url), "utf8");

describe("Wave 18 Track A：自托管退出登录 + 沉浸阅读（Zen）+ 快捷键速查 + 故事统计概览", () => {
	it("1. auth-api 封装 POST /api/logout 与 GET /api/auth/methods（携带凭据、不触碰 client.ts）", async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		const mockFetch = vi.fn(async (url: string, init: RequestInit) => {
			calls.push({ url, init });
			if (url.endsWith("/api/auth/methods")) {
				return new Response(
					JSON.stringify({ password: true, pairing: false }),
					{
						status: 200,
						headers: { "Content-Type": "application/json" },
					},
				);
			}
			return new Response(null, { status: 204 });
		});

		const client = new AuthApi({ fetch: mockFetch });
		const methods = await client.getAuthMethods();
		expect(methods).toEqual({ password: true, pairing: false });
		await client.logoutSession();

		expect(calls).toHaveLength(2);
		expect(calls[0]?.url).toBe("/api/auth/methods");
		expect(calls[0]?.init.method).toBe("GET");
		expect(calls[0]?.init.credentials).toBe("include");
		expect(calls[1]?.url).toBe("/api/logout");
		expect(calls[1]?.init.method).toBe("POST");
		expect(calls[1]?.init.credentials).toBe("include");
	});

	it("2. GlobalSettings 仅在启用密码或局域网会话鉴权时展示「退出登录」，本地免密模式完全隐藏", () => {
		expect(isSessionAuthEnabled(null)).toBe(false);
		expect(isSessionAuthEnabled(undefined)).toBe(false);
		expect(isSessionAuthEnabled({ password: false, pairing: false })).toBe(
			false,
		);
		expect(isSessionAuthEnabled({ password: true, pairing: false })).toBe(true);
		expect(isSessionAuthEnabled({ password: false, pairing: true })).toBe(true);
		expect(isSessionAuthEnabled({ password: true, pairing: true })).toBe(true);

		const localHtml = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/settings"]}>
				<GlobalSettings
					initialAuthMethods={{ password: false, pairing: false }}
				/>
			</MemoryRouter>,
		);
		expect(localHtml).not.toContain("settings-logout-btn");
		expect(localHtml).not.toContain("退出登录");

		const pwdHtml = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/settings"]}>
				<GlobalSettings
					initialAuthMethods={{ password: true, pairing: false }}
				/>
			</MemoryRouter>,
		);
		expect(pwdHtml).toContain('data-testid="settings-logout-btn"');
		expect(pwdHtml).toContain("退出登录");

		const lanHtml = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/settings"]}>
				<GlobalSettings
					initialAuthMethods={{ password: false, pairing: true }}
				/>
			</MemoryRouter>,
		);
		expect(lanHtml).toContain('data-testid="settings-logout-btn"');
		expect(lanHtml).toContain("退出登录");

		const settingsSrc = readRepo("packages/web/src/v4/GlobalSettings.tsx");
		expect(settingsSrc).toContain("logoutSession()");
		expect(settingsSrc).toContain('"/login"');
	});

	it("3. ShortcutsModal 原生 <dialog> 列出全部高频快捷键，isShortcutInputTarget 防止输入焦点误触 ?", () => {
		expect(
			renderToStaticMarkup(<ShortcutsModal open={false} onClose={vi.fn()} />),
		).toBe("");

		const html = renderToStaticMarkup(
			<ShortcutsModal open={true} onClose={vi.fn()} />,
		);
		expect(html).toContain("<dialog");
		expect(html).toContain('closedby="any"');
		expect(html).toContain('data-testid="shortcuts-dialog"');
		expect(html).not.toContain('role="dialog"');
		expect(html).not.toContain('aria-modal="true"');
		expect(html).toContain("快捷键速查");
		expect(html).toContain("命令面板");
		expect(html).toContain(">Ctrl<");
		expect(html).toContain(">K<");
		expect(html).toContain(">F<");
		expect(html).toContain("搜楼 / 书签 / 目录");
		expect(html).toContain(">←<");
		expect(html).toContain(">→<");
		expect(html).toContain("切换同楼候选版本");
		expect(html).toContain(">Enter<");
		expect(html).toContain("发送当前输入");
		expect(html).toContain(">Escape<");
		expect(html).toContain(">?<");
		expect(html).toContain("/zen、/type");

		expect(isShortcutInputTarget({ tagName: "INPUT" })).toBe(true);
		expect(isShortcutInputTarget({ tagName: "textarea" })).toBe(true);
		expect(isShortcutInputTarget({ tagName: "SELECT" })).toBe(true);
		expect(
			isShortcutInputTarget({ tagName: "DIV", isContentEditable: true }),
		).toBe(true);
		expect(
			isShortcutInputTarget({
				tagName: "DIV",
				getAttribute: (n: string) => (n === "contenteditable" ? "true" : null),
			}),
		).toBe(true);
		expect(
			isShortcutInputTarget({
				tagName: "DIV",
				getAttribute: (n: string) => (n === "contenteditable" ? "" : null),
			}),
		).toBe(true);
		expect(
			isShortcutInputTarget({
				tagName: "SPAN",
				closest: (sel: string) =>
					sel.includes("contenteditable") ? { tagName: "DIV" } : null,
			}),
		).toBe(true);
		expect(
			isShortcutInputTarget({
				tagName: "DIV",
				getAttribute: (n: string) => (n === "contenteditable" ? "false" : null),
			}),
		).toBe(false);
		expect(isShortcutInputTarget({ tagName: "BUTTON" })).toBe(false);
		expect(isShortcutInputTarget(null)).toBe(false);
		expect(isShortcutInputTarget(undefined)).toBe(false);
	});

	it("4. StoryStatsDialog 0-LLM 聚合与原生 <dialog> 渲染楼层/分支/字数/实体/关系/伏笔/世界书/缓存节省", () => {
		expect(
			countStoryChars([
				{ raw: "夜雨 落满\n石阶。" },
				{ raw: "  她推开了门\t" },
			]),
		).toBe(12);

		const tree: StoryTree = {
			storyId: "s1",
			headNodeId: "n3",
			roots: ["n1"],
			nodes: [
				{
					id: "n1",
					parentId: null,
					role: "assistant",
					createdAt: "2026-12-07T00:00:00Z",
					preview: "开场",
					childIds: ["n2", "n2b"],
				},
				{
					id: "n2",
					parentId: "n1",
					role: "user",
					createdAt: "2026-12-07T00:01:00Z",
					preview: "分支一",
					childIds: ["n3"],
				},
				{
					id: "n2b",
					parentId: "n1",
					role: "user",
					createdAt: "2026-12-07T00:02:00Z",
					preview: "分支二",
					childIds: [],
				},
				{
					id: "n3",
					parentId: "n2",
					role: "assistant",
					createdAt: "2026-12-07T00:03:00Z",
					preview: "续写",
					childIds: [],
				},
			],
		};
		const treeOnly = summarizeStoryStats({
			tree,
			pathNodes: [],
			charsTruncated: false,
			entities: null,
			codex: null,
			clues: null,
			lore: null,
			cacheHistory: null,
		});
		expect({
			activeFloors: treeOnly.activeFloors,
			totalNodes: treeOnly.totalNodes,
			branchCount: treeOnly.branchCount,
		}).toEqual({
			activeFloors: 3,
			totalNodes: 4,
			branchCount: 2,
		});

		const entities: StoryEntitiesView = {
			storyId: "s1",
			entities: [
				{
					id: "e1",
					storyId: "s1",
					kind: "character",
					name: "林岚",
					description: "",
					source: "manual",
					aliases: ["林岚"],
					createdAt: "2026-12-07T00:00:00Z",
				},
			],
		};
		const codex: WorldCodexView = {
			storyId: "s1",
			codexRevision: 1,
			worldCodexEnabled: true,
			hasNativeProfiles: true,
			axioms: [],
			profiles: [
				{
					entityId: "e1",
					storyId: "s1",
					name: "林岚",
					kind: "character",
					aliases: [],
					roleInStory: "protagonist",
					summary: "",
					publicProfile: "",
					deepProfile: "",
					secrets: [],
					habits: [],
					isFallback: false,
					updatedAt: "2026-12-07T00:00:00Z",
				},
				{
					entityId: "e2",
					storyId: "s1",
					name: "沈青",
					kind: "character",
					aliases: [],
					roleInStory: "supporting",
					summary: "",
					publicProfile: "",
					deepProfile: "",
					secrets: [],
					habits: [],
					isFallback: false,
					updatedAt: "2026-12-07T00:00:00Z",
				},
			],
			relations: [
				{
					id: "r1",
					storyId: "s1",
					sourceEntityId: "e1",
					sourceName: "林岚",
					relationType: "旧识",
					targetEntityId: "e2",
					targetName: "沈青",
					note: "",
					anchorNodeId: null,
					updatedAt: "2026-12-07T00:00:00Z",
				},
			],
			threads: [],
			pendingLoreMigrationCount: 0,
		};
		const clues: StoryCluesView = {
			storyId: "s1",
			headNodeId: "n3",
			clues: [
				{
					id: "c1",
					text: "失窃的铜钥匙去向",
					status: "open",
				},
			],
		};
		const lore: StoryLoreView = {
			storyId: "s1",
			entries: [
				{
					id: "l1",
					storyId: "s1",
					entityId: null,
					name: "雾港潮汐",
					content: "子夜起雾",
					constant: false,
					keywords: ["雾港"],
					source: "manual:l1",
					createdAt: "2026-12-07T00:00:00Z",
				},
			],
		};
		const cacheHistory: StoryCacheHistoryView = {
			storyId: "s1",
			limit: 50,
			totalMeasuredCalls: 6,
			totalPromptTokens: 20_000,
			totalCachedTokens: 8_700,
			savedInputTokens: 8_700,
			avgCacheHitRate: 0.69,
			avgPrefixStabilityRate: 0.97,
			points: [],
			topBreakReasons: [],
		};

		const summary = summarizeStoryStats({
			tree,
			pathNodes: [{ raw: "第一段正文内容" }, { raw: "第二段对话" }],
			charsTruncated: false,
			entities,
			codex,
			clues,
			lore,
			cacheHistory,
		});
		expect(summary).toEqual<StoryStatsSummary>({
			activeFloors: 3,
			totalNodes: 4,
			branchCount: 2,
			totalChars: 12,
			charsTruncated: false,
			entityCount: 2,
			relationCount: 1,
			clueCount: 1,
			loreCount: 1,
			savedInputTokens: 8_700,
			avgCacheHitRate: 0.69,
			avgPrefixStabilityRate: 0.97,
			totalMeasuredCalls: 6,
		});

		const html = renderToStaticMarkup(
			<StoryStatsDialog
				open={true}
				storyId="s1"
				storyTitle="雾港旧案"
				initialStats={summary}
				onClose={vi.fn()}
			/>,
		);
		expect(html).toContain("<dialog");
		expect(html).toContain('closedby="any"');
		expect(html).toContain('data-testid="story-stats-dialog"');
		expect(html).not.toContain('role="dialog"');
		expect(html).toContain("故事统计概览");
		expect(html).toContain("雾港旧案");
		expect(html).toContain("全树 4 节点");
		expect(html).toContain("12 字");
		expect(html).toContain("1 条");
		expect(html).toContain("8.7K");
		expect(html).toContain("69%");
		expect(html).toContain("平均前缀稳定 97%");

		const emptyHtml = renderToStaticMarkup(
			<StoryStatsDialog
				open={true}
				storyId="s1"
				storyTitle="新故事"
				initialStats={{
					...summary,
					savedInputTokens: 0,
					avgCacheHitRate: null,
					avgPrefixStabilityRate: null,
					totalMeasuredCalls: 0,
				}}
				onClose={vi.fn()}
			/>,
		);
		expect(emptyHtml).toContain("暂无");
	});

	it("5. PlayHeader 菜单接入沉浸阅读/故事统计/快捷键速查，Zen CSS 与 Nginx 防伪造说明合规", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter>
				<PlayHeader
					storyId="s1"
					title="测试故事"
					branches={[]}
					headNodeId="n1"
					treeNodeCount={1}
					floorCount={2}
					busy={false}
					dockOpen={false}
					writerModelLabel="demo"
					mode="fast"
					recap={null}
					onSwitchBranch={vi.fn()}
					onOpenTree={vi.fn()}
					onOpenDock={vi.fn()}
					onReloadStory={vi.fn()}
				/>
			</MemoryRouter>,
		);
		expect(html).toContain("测试故事");
		expect(html).not.toContain("zen-exit-btn");

		const headerSrc = readRepo("packages/web/src/v4/PlayHeader.tsx");
		expect(headerSrc).toContain('data-testid="play-menu-zen"');
		expect(headerSrc).toContain("沉浸阅读");
		expect(headerSrc).toContain('data-testid="play-menu-stats"');
		expect(headerSrc).toContain("故事统计");
		expect(headerSrc).toContain('data-testid="play-menu-shortcuts"');
		expect(headerSrc).toContain("快捷键速查");
		expect(headerSrc).toContain('data-testid="zen-exit-btn"');
		expect(headerSrc).toContain("退出沉浸");
		expect(headerSrc).toContain('setAttribute("data-zen", "1")');
		expect(headerSrc).toContain('removeAttribute("data-zen")');
		expect(headerSrc).toContain("isShortcutInputTarget");
		expect(headerSrc).not.toMatch(/localStorage.*zen|zen.*localStorage/i);

		const v4Css = readRepo("packages/web/src/v4/v4.css");
		const zenIndex = v4Css.indexOf('html[data-zen="1"]');
		expect(zenIndex).toBeGreaterThan(0);
		const zenSlice = v4Css.slice(zenIndex);
		expect(zenSlice).toContain(".rail");
		expect(zenSlice).toContain(".sheet-head");
		expect(zenSlice).toContain(".dockwrap");
		expect(zenSlice).toContain(".zen-exit-btn");
		expect(zenSlice).not.toMatch(/backdrop-filter/i);
		expect(zenSlice).not.toMatch(/#[0-9a-f]{3,8}\b/i);

		const selfHostDoc = readRepo("docs/SELF_HOSTING.md");
		expect(selfHostDoc).toContain(
			"proxy_set_header X-Forwarded-For $remote_addr;",
		);
		expect(selfHostDoc).toContain("伪造 X-Forwarded-For");
	});
});
