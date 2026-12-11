import { readFileSync } from "node:fs";
import type { BranchCompareView, StoryTree } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import {
	BranchCompareApi,
	buildBranchComparePath,
} from "../src/api/branch-compare-api";
import { BranchCompareModal } from "../src/v4/BranchCompareModal";
import { BranchTreeDrawer } from "../src/v4/BranchTreeDrawer";
import { buildBranchTreeRows } from "../src/v4/branch-tree";
import {
	BRANCH_TREE_WINDOW_LIMIT,
	buildBranchCompareStateRows,
	buildBranchRailMap,
	buildElbowPath,
	buildRailLines,
	computeBranchTreeWindow,
} from "../src/v4/branch-tree-layout";
import { ToastProvider } from "../src/v4/ui";

function makeForkedTree(headNodeId = "a2"): StoryTree {
	return {
		storyId: "s1",
		headNodeId,
		headRevision: 6,
		roots: ["r1"],
		nodes: [
			{
				id: "r1",
				parentId: null,
				role: "assistant",
				createdAt: "2026-01-01T00:00:00Z",
				preview: "开场白",
				childIds: ["u1"],
			},
			{
				id: "u1",
				parentId: "r1",
				role: "user",
				createdAt: "2026-01-01T00:00:01Z",
				preview: "推开门",
				childIds: ["a1", "a2"],
			},
			{
				id: "a1",
				parentId: "u1",
				role: "assistant",
				createdAt: "2026-01-01T00:00:02Z",
				preview: "左分支",
				childIds: ["u2"],
			},
			{
				id: "u2",
				parentId: "a1",
				role: "user",
				createdAt: "2026-01-01T00:00:03Z",
				preview: "继续深入",
				childIds: [],
			},
			{
				id: "a2",
				parentId: "u1",
				role: "assistant",
				createdAt: "2026-01-01T00:00:04Z",
				preview: "右分支",
				childIds: [],
			},
		],
	};
}

function makeLargeTree(totalNodes: number, headIndex: number): StoryTree {
	const nodes: StoryTree["nodes"][number][] = [];
	for (let i = 0; i < totalNodes; i += 1) {
		const id = `n-${i + 1}`;
		const parentId = i === 0 ? null : `n-${i}`;
		const nextId = i + 1 < totalNodes ? `n-${i + 2}` : null;
		nodes.push({
			id,
			parentId,
			role: i % 2 === 0 ? "assistant" : "user",
			createdAt: `2026-01-01T00:${String(Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}Z`,
			preview: `第 ${i + 1} 楼节点预览`,
			childIds: nextId ? [nextId] : [],
		});
	}
	return {
		storyId: "s-large",
		headNodeId: `n-${headIndex + 1}`,
		headRevision: totalNodes,
		roots: ["n-1"],
		nodes,
	};
}

const SAMPLE_COMPARE_VIEW: BranchCompareView = {
	storyId: "s1",
	leftNodeId: "u2",
	rightNodeId: "a2",
	lca: {
		nodeId: "u1",
		floorNo: 2,
		role: "user",
		excerpt: "推开门站在岔路口。",
		charCount: 9,
		createdAt: "2026-01-01T00:00:01Z",
		checkpointLabel: "岔路口",
	},
	leftBranch: {
		targetNodeId: "u2",
		targetFloorNo: 4,
		targetRole: "user",
		targetExcerpt: "继续深入钟楼。",
		checkpointLabel: "钟楼线",
		divergedSteps: 2,
		totalChars: 24,
		floors: [
			{
				nodeId: "a1",
				floorNo: 3,
				role: "assistant",
				excerpt: "你登上钟楼顶层。",
				charCount: 8,
				createdAt: "2026-01-01T00:00:02Z",
			},
			{
				nodeId: "u2",
				floorNo: 4,
				role: "user",
				excerpt: "继续深入钟楼。",
				charCount: 16,
				createdAt: "2026-01-01T00:00:03Z",
				checkpointLabel: "钟楼线",
			},
		],
	},
	rightBranch: {
		targetNodeId: "a2",
		targetFloorNo: 3,
		targetRole: "assistant",
		targetExcerpt: "你潜入潮湿地窖。",
		checkpointLabel: "地窖线",
		divergedSteps: 1,
		totalChars: 12,
		floors: [
			{
				nodeId: "a2",
				floorNo: 3,
				role: "assistant",
				excerpt: "你潜入潮湿地窖。",
				charCount: 12,
				createdAt: "2026-01-01T00:00:04Z",
				checkpointLabel: "地窖线",
			},
		],
	},
	stateDiffs: [
		{
			key: "character.林雪.location",
			path: ["character", "林雪", "location"],
			namespace: "character",
			kind: "changed",
			leftValue: "钟楼",
			rightValue: "地窖",
		},
		{
			key: "character.陈默.trust",
			path: ["character", "陈默", "trust"],
			namespace: "character",
			kind: "added",
			rightValue: 80,
		},
		{
			key: "item.青铜钥匙",
			path: ["item", "青铜钥匙"],
			namespace: "item",
			kind: "removed",
			leftValue: true,
		},
	],
	unchangedStates: [
		{
			key: "character.林雪.hp",
			path: ["character", "林雪", "hp"],
			namespace: "character",
			value: 100,
		},
	],
	stateSummary: {
		total: 3,
		added: 1,
		removed: 1,
		changed: 1,
		unchangedKeys: 1,
	},
};

describe("分支对比 API 与纯布局/窗口化/轨线", () => {
	it("BranchCompareApi 按协议路径请求并返回 BranchCompareView", async () => {
		expect(buildBranchComparePath("s/1", "n left", "n right")).toBe(
			"/api/stories/s%2F1/branches/compare?left=n+left&right=n+right",
		);
		const fakeFetch = vi.fn(
			async (_input: string, _init: RequestInit) =>
				new Response(JSON.stringify(SAMPLE_COMPARE_VIEW), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				}),
		);
		const client = new BranchCompareApi({ fetch: fakeFetch });
		const view = await client.compareBranches("s1", "u2", "a2");
		expect(view.lca?.nodeId).toBe("u1");
		expect(fakeFetch).toHaveBeenCalledTimes(1);
		expect(fakeFetch.mock.calls[0]?.[0]).toBe(
			"/api/stories/s1/branches/compare?left=u2&right=a2",
		);
	});

	it("buildBranchRailMap 精确计算多分支延续轨线、折线与第二分支活动路径高亮", () => {
		const layout = buildBranchTreeRows(makeForkedTree("a2"));
		const railMap = buildBranchRailMap(layout.rows);
		const a1Rail = railMap.get("a1");
		const u2Rail = railMap.get("u2");
		const a2Rail = railMap.get("a2");
		expect(a1Rail?.isElbow).toBe(true);
		expect(a1Rail?.continuationLanes).toEqual([{ lane: 0, active: true }]);
		expect(u2Rail?.hasBottomLine).toBe(false);
		expect(u2Rail?.continuationLanes).toEqual([{ lane: 0, active: true }]);
		// 最后一支分支结束父轨延续，且因 a2 是当前 head，折线进入高亮态
		expect(a2Rail?.isElbow).toBe(true);
		expect(a2Rail?.isActiveTop).toBe(true);
		expect(a2Rail?.continuationLanes).toEqual([]);
		expect(buildElbowPath(0, 1)).toContain("Q ");
		if (!a1Rail) throw new Error("missing a1Rail");
		expect(buildRailLines(a1Rail, false).length).toBeGreaterThan(0);
		expect(buildRailLines(a1Rail, true)).toEqual([]);
	});

	it("千节点树打开时仅渲染 ≤ 160 个 DOM 行，并展示展开上方/下方与显示全部控件", () => {
		const midTree = makeLargeTree(1050, 525);
		const htmlMid = renderToStaticMarkup(
			<MemoryRouter>
				<ToastProvider>
					<BranchTreeDrawer
						open
						storyId="s-large"
						tree={midTree}
						busy={false}
						onClose={() => {}}
						onSelectNode={() => {}}
					/>
				</ToastProvider>
			</MemoryRouter>,
		);
		const renderedItemsMid = htmlMid.match(/class="branchtree-item /g) ?? [];
		expect(renderedItemsMid.length).toBe(BRANCH_TREE_WINDOW_LIMIT);
		expect(renderedItemsMid.length).toBeLessThanOrEqual(160);
		expect(htmlMid).toContain('aria-current="location"');
		expect(htmlMid).toContain("展开上方 80 个节点");
		expect(htmlMid).toContain("展开下方 80 个节点");
		expect(htmlMid).toContain("显示全部");
		expect(htmlMid).toContain("branchtree-rail-svg");
		expect(htmlMid).toContain("对比分支");

		// head 位于最末楼层时同样严格 ≤ 160 行，且无下方折叠条
		const tailTree = makeLargeTree(1000, 999);
		const htmlTail = renderToStaticMarkup(
			<MemoryRouter>
				<ToastProvider>
					<BranchTreeDrawer
						open
						storyId="s-large"
						tree={tailTree}
						busy={false}
						onClose={() => {}}
						onSelectNode={() => {}}
					/>
				</ToastProvider>
			</MemoryRouter>,
		);
		const renderedItemsTail = htmlTail.match(/class="branchtree-item /g) ?? [];
		expect(renderedItemsTail.length).toBe(160);
		expect(htmlTail).toContain("上方已折叠 840 个节点");
		expect(htmlTail).not.toContain("下方已折叠");

		// 展开与显示全部窗口切片计算
		const expanded = computeBranchTreeWindow(1000, 500, {
			extraAbove: 80,
			extraBelow: 80,
		});
		expect(expanded.end - expanded.start).toBe(320);
		const full = computeBranchTreeWindow(1000, 500, { showAll: true });
		expect(full.start).toBe(0);
		expect(full.end).toBe(1000);
		expect(full.windowed).toBe(false);
	});

	it("BranchCompareModal 正确渲染原生 <dialog>、共同起点、双分支对照与响应式台账表", () => {
		const html = renderToStaticMarkup(
			<BranchCompareModal
				open
				storyId="s1"
				leftNodeId="u2"
				rightNodeId="a2"
				currentHeadNodeId="u2"
				initialData={SAMPLE_COMPARE_VIEW}
				onClose={() => {}}
				onSwap={() => {}}
				onSwitchBranch={() => {}}
			/>,
		);
		expect(html).toContain('<dialog class="brcmp-dialog"');
		expect(html).toContain('closedby="any"');
		expect(html).not.toContain('role="dialog"');
		expect(html).not.toContain("aria-modal");
		expect(html).toContain("共同起点：第 2 楼");
		expect(html).toContain("存档点 · 岔路口");
		expect(html).toContain("左分支 · 第 4 楼");
		expect(html).toContain("右分支 · 第 3 楼");
		expect(html).toContain("已在当前分支");
		expect(html).toContain("切换到此分支");
		expect(html).toContain("只看变化");
		expect(html).toContain("<table");
		expect(html).toContain("人物 / 林雪 / location");
		expect(html).toContain("新增");
		expect(html).toContain("变更");
		expect(html).toContain("移除");

		// 切换「只看变化」关闭时应合并未变化状态并保持确定性顺序
		const onlyDiff = buildBranchCompareStateRows(
			SAMPLE_COMPARE_VIEW,
			true,
			"all",
		);
		expect(onlyDiff).toHaveLength(3);
		const onlyAdded = buildBranchCompareStateRows(
			SAMPLE_COMPARE_VIEW,
			true,
			"added",
		);
		expect(onlyAdded.map((r) => r.key)).toEqual(["character.陈默.trust"]);
		const allRows = buildBranchCompareStateRows(
			SAMPLE_COMPARE_VIEW,
			false,
			"all",
		);
		expect(allRows).toHaveLength(4);
		expect(allRows.some((r) => r.kind === "unchanged")).toBe(true);
	});

	it("panels.css 遵守零 backdrop-filter、作用域化 dialog[open] 与移动端响应式容器查询", () => {
		const panelsCss = readFileSync(
			new URL("../src/v4/panels.css", import.meta.url),
			"utf8",
		);
		expect(panelsCss).not.toMatch(/backdrop-filter/);
		expect(panelsCss).toContain("dialog.brcmp-dialog[open]");
		expect(panelsCss).toContain("dialog.brcmp-dialog:modal");
		expect(panelsCss).toContain("overscroll-behavior: contain");
		expect(panelsCss).toContain("@container (width < 560px)");
		expect(panelsCss).toContain("@media (max-width: 640px)");
	});
});
