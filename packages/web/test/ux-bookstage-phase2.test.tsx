import type {
	DirectionView,
	OpenThreadView,
	StoryCheckpointView,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dock, normalizeSideStageTab } from "../src/v4/Dock";
import { PlaySearchBar } from "../src/v4/PlaySearchBar";
import { SideStageBranchPanel } from "../src/v4/SideStageBranchPanel";
import { mergeUnifiedOpenThreads } from "../src/v4/SideStageDirectorStyle";
import {
	loadBookmarks,
	mergeNodeMarkers,
	migrateLegacyBookmarksToCheckpoints,
	toggleBookmark,
} from "../src/v4/play-bookmarks";

describe("Book-Stage Phase 2：SideStage 单右屉、统一伏笔与节点标记合流", () => {
	afterEach(() => {
		if (typeof localStorage !== "undefined") {
			localStorage.clear();
		}
	});

	it("1. normalizeSideStageTab 将历史 DockTab 收敛至世界/导演/分支三核心页签，Dock 渲染唯一右屉与全屏按钮", () => {
		expect(normalizeSideStageTab("stage")).toBe("world");
		expect(normalizeSideStageTab("mem")).toBe("world");
		expect(normalizeSideStageTab("ctx")).toBe("world");
		expect(normalizeSideStageTab("world")).toBe("world");
		expect(normalizeSideStageTab("dir")).toBe("dir");
		expect(normalizeSideStageTab("branch")).toBe("branch");

		const html = renderToStaticMarkup(
			<MemoryRouter>
				<Dock
					storyId="s1"
					tab="world"
					onTab={() => {}}
					tick={0}
					visible
					expanded={false}
					onToggleExpanded={() => {}}
					onChanged={() => {}}
					externalDock={{
						storyId: "s1",
						present: [
							{
								name: "沈砚",
								pageId: "p-shen",
								want: "找到铜钥匙",
								hides: ["烧毁了旧信"],
								now: [],
							},
						],
						secrets: [],
						soon: [],
						sceneGoal: null,
						recap: null,
					}}
				/>
			</MemoryRouter>,
		);

		expect(html).toContain('data-sidestage="true"');
		expect(html).toContain("世界");
		expect(html).toContain("导演");
		expect(html).toContain("分支");
		expect(html).toContain("助手");
		expect(html).toContain("全屏展开工作台");
		expect(html).toContain("此刻");
		expect(html).toContain("人物档案");
		expect(html).toContain("世界设定");
		expect(html).toContain("沈砚");
	});

	it("2. mergeUnifiedOpenThreads 去重 Direction 未收线与 Codex 开放伏笔并保留非重复项", () => {
		const opens: DirectionView["opens"][number][] = [
			{
				id: "o1",
				kind: "note",
				label: "线索",
				text: "谁偷走了钟楼铜钥匙？",
				detail: null,
				source: "ai",
				locked: false,
				muted: false,
				introducedDepth: 2,
				stagnantFloors: 3,
				remaining: null,
			},
			{
				id: "o2",
				kind: "line",
				label: "伏笔",
				text: "地下室的潮湿铁门",
				detail: null,
				source: "player",
				locked: true,
				muted: false,
				introducedDepth: 4,
				stagnantFloors: 1,
				remaining: null,
			},
		];
		const codexThreads: OpenThreadView[] = [
			{
				id: "t1",
				storyId: "s1",
				title: "谁偷走了钟楼铜钥匙",
				status: "open",
				entityIds: ["e1"],
				entityNames: ["沈砚"],
				locationEntityId: null,
				locationName: null,
				sourceNodeId: "n2",
				resolvedNodeId: null,
				updatedAt: "2026-12-09T00:00:00Z",
			},
			{
				id: "t2",
				storyId: "s1",
				title: "账本缺失的第三页",
				status: "advancing",
				entityIds: [],
				entityNames: [],
				locationEntityId: null,
				locationName: null,
				sourceNodeId: "n5",
				resolvedNodeId: null,
				updatedAt: "2026-12-09T00:00:00Z",
			},
			{
				id: "t3",
				storyId: "s1",
				title: "已兑现的旧线索",
				status: "resolved",
				entityIds: [],
				entityNames: [],
				locationEntityId: null,
				locationName: null,
				sourceNodeId: "n1",
				resolvedNodeId: "n3",
				updatedAt: "2026-12-09T00:00:00Z",
			},
		];

		const merged = mergeUnifiedOpenThreads(opens, codexThreads);
		expect(merged.closedCodexCount).toBe(1);
		expect(merged.items).toHaveLength(3);
		expect(merged.items[0]?.openItem?.id).toBe("o1");
		expect(merged.items[0]?.codexThread?.id).toBe("t1");
		expect(merged.items[1]?.openItem?.id).toBe("o2");
		expect(merged.items[1]?.codexThread).toBeNull();
		expect(merged.items[2]?.openItem).toBeNull();
		expect(merged.items[2]?.codexThread?.id).toBe("t2");
	});

	it("3. mergeNodeMarkers 合并去重服务端存档点与本地书签，PlaySearchBar 与 SideStageBranchPanel 统一展示节点标记", () => {
		const checkpoints: Readonly<Record<string, StoryCheckpointView>> = {
			n2: { label: "雨夜抉择", createdAt: "2026-12-09T10:00:00Z" },
		};
		const bookmarks = [
			{
				nodeId: "n2",
				floorNo: 2,
				excerpt: "她撑伞望向钟楼",
				note: "旧本地书签",
				createdAt: 1000,
			},
			{
				nodeId: "n5",
				floorNo: 5,
				excerpt: "信封里掉出一枚铜钥匙",
				note: "关键证据",
				createdAt: 2000,
			},
		];
		const merged = mergeNodeMarkers({ bookmarks, checkpoints });
		expect(merged).toHaveLength(2);
		expect(merged.find((m) => m.nodeId === "n2")?.label).toBe("雨夜抉择");
		expect(merged.find((m) => m.nodeId === "n2")?.source).toBe("checkpoint");
		expect(merged.find((m) => m.nodeId === "n5")?.label).toBe("关键证据");

		const searchHtml = renderToStaticMarkup(
			<PlaySearchBar
				open
				mode="bookmarks"
				onModeChange={() => {}}
				onClose={() => {}}
				nodes={[]}
				metaById={new Map()}
				hasMore={false}
				onLoadOlder={() => {}}
				bookmarks={bookmarks}
				checkpoints={checkpoints}
				onJumpNode={() => {}}
				onJumpFloorNo={() => true}
				onUpdateBookmarkNote={() => {}}
				onRemoveBookmark={() => {}}
			/>,
		);
		expect(searchHtml).toContain("节点标记 · 2");
		expect(searchHtml).toContain("雨夜抉择");
		expect(searchHtml).toContain("关键证据");

		const branchHtml = renderToStaticMarkup(
			<SideStageBranchPanel
				branches={[
					{ id: "n2", label: "主线 · 2 楼" },
					{ id: "n5", label: "支线 · 5 楼" },
				]}
				headNodeId="n2"
				markers={merged}
				checkpoints={checkpoints}
				onOpenFullTree={() => {}}
			/>,
		);
		expect(branchHtml).toContain("完整分支树与对比");
		expect(branchHtml).toContain("雨夜抉择");
		expect(branchHtml).toContain("关键证据");
	});

	it("4. migrateLegacyBookmarksToCheckpoints 无损迁移存量书签且幂等容错", async () => {
		const storage = new Map<string, string>();
		vi.stubGlobal("localStorage", {
			getItem: (k: string) => storage.get(k) ?? null,
			setItem: (k: string, v: string) => {
				storage.set(k, v);
			},
			removeItem: (k: string) => {
				storage.delete(k);
			},
			clear: () => storage.clear(),
		});
		try {
			toggleBookmark("story-mig", {
				nodeId: "n1",
				floorNo: 1,
				raw: "第一楼内容",
			});
			toggleBookmark("story-mig", {
				nodeId: "n2",
				floorNo: 2,
				raw: "第二楼内容",
			});
			expect(loadBookmarks("story-mig")).toHaveLength(2);

			const calls: Array<{ nodeId: string; label: string }> = [];
			const res = await migrateLegacyBookmarksToCheckpoints(
				"story-mig",
				{ n1: { label: "已有标记", createdAt: "2026-12-09T00:00:00Z" } },
				async (nodeId, label) => {
					calls.push({ nodeId, label });
					return true;
				},
			);
			expect(res.migrated).toBe(2);
			expect(res.remaining).toHaveLength(0);
			expect(calls).toEqual([{ nodeId: "n2", label: "第 2 楼" }]);
			expect(loadBookmarks("story-mig")).toHaveLength(0);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
