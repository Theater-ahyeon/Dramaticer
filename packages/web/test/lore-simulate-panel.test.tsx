import type { StoryLoreSimulateResponse } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../src/api/client";
import { LoreSimulatePanel } from "../src/v4/LoreSimulatePanel";

const SAMPLE_RESULT: StoryLoreSimulateResponse = {
	storyId: "s1",
	importMode: "upgrade",
	totalEntries: 5,
	activeEntries: 4,
	disabledEntries: 1,
	excludedEntries: 0,
	scannedRecentFloors: 0,
	tokenLimit: 800,
	totalTokens: 120,
	keptTokens: 85,
	droppedCount: 1,
	hits: [
		{
			id: "e-const",
			name: "旧宅常识",
			kind: "common",
			constant: true,
			matchKind: "constant",
			matchedKeywords: [],
			matchedAliases: [],
			score: 0,
			tokens: 45,
			budgetDropped: false,
			reason: "常识类常驻条目（每轮固定带入）",
		},
		{
			id: "e-kw",
			name: "门厅机关",
			kind: "rule",
			constant: false,
			matchKind: "keyword",
			matchedKeywords: ["门厅", "暗门"],
			matchedAliases: [],
			score: 2,
			tokens: 40,
			budgetDropped: false,
			reason: "命中关键词「门厅、暗门」",
		},
		{
			id: "e-drop",
			name: "长篇设定",
			kind: "unknown",
			constant: false,
			matchKind: "entity",
			matchedKeywords: [],
			matchedAliases: ["守夜人"],
			score: 2,
			tokens: 35,
			budgetDropped: true,
			reason: "命中关联实体「守夜人」（超出 800 token 槽位预算，可能被裁切）",
		},
	],
};

describe("LoreSimulatePanel 与 ApiClient.simulateStoryLore", () => {
	it("默认折叠，展开后展示测试输入、命中条目、关键词、token 统计与预算裁切标签", () => {
		const collapsed = renderToStaticMarkup(<LoreSimulatePanel storyId="s1" />);
		expect(collapsed).toContain("测试触发");
		expect(collapsed).not.toContain("运行测试");

		const expanded = renderToStaticMarkup(
			<LoreSimulatePanel
				storyId="s1"
				initialOpen
				initialResult={SAMPLE_RESULT}
				onLocateEntry={vi.fn()}
			/>,
		);
		expect(expanded).toContain("收起测试触发");
		expect(expanded).toContain("运行测试");
		expect(expanded).toContain("命中 3 条");
		expect(expanded).toContain("超出预算裁切 1 条");
		expect(expanded).toContain("旧宅常识");
		expect(expanded).toContain("常驻");
		expect(expanded).toContain("门厅机关");
		expect(expanded).toContain("关键词命中");
		expect(expanded).toContain("暗门");
		expect(expanded).toContain("守夜人");
		expect(expanded).toContain("预算裁切");
		expect(expanded).toContain("定位条目");
	});

	it("ApiClient.simulateStoryLore 向 POST /api/stories/:id/lore/simulate 发送测试请求", async () => {
		const fetchMock = vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => SAMPLE_RESULT,
		}));
		const client = new ApiClient({
			baseUrl: "",
			fetch: fetchMock as unknown as typeof fetch,
		});
		const response = await client.simulateStoryLore("story-1", {
			text: "走进门厅",
			includeRecentFloors: true,
		});
		expect(response.hits).toHaveLength(3);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as unknown as [
			string,
			RequestInit,
		];
		expect(url).toBe("/api/stories/story-1/lore/simulate");
		expect(init.method).toBe("POST");
		expect(JSON.parse(String(init.body))).toEqual({
			text: "走进门厅",
			includeRecentFloors: true,
		});
	});
});
