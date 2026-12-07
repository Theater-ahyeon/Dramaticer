import { readFileSync } from "node:fs";
import type {
	StoryCacheHistoryView,
	UsageStatsView,
} from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApiClient } from "../src/api/client";
import { CacheSparkline } from "../src/v4/CacheSparkline";
import {
	InspectorContextSection,
	InspectorStoryCacheTrend,
} from "../src/v4/Inspector";
import { UsageDiagnosticsCard } from "../src/v4/UsageDiagnosticsCard";

const readSrc = (rel: string): string =>
	readFileSync(new URL(rel, import.meta.url), "utf8");

describe("提示词缓存观测台前端组件：CacheSparkline / UsageDiagnosticsCard / Inspector", () => {
	it("CacheSparkline 正确渲染纯 SVG 折线、面积、断缓存标点及空态回退", () => {
		const html = renderToStaticMarkup(
			<CacheSparkline
				ariaLabel="测试折线"
				testId="spark-test"
				points={[
					{
						id: "p1",
						label: "12-05",
						value: 0,
						detail: "首次冷启动",
						highlightBreak: true,
					},
					{ id: "p2", label: "12-06", value: 0.78, detail: "稳态命中" },
					{ id: "p3", label: "12-07", value: 0.91, detail: "稳态命中" },
				]}
			/>,
		);
		expect(html).toContain("<svg");
		expect(html).toContain("<polyline");
		expect(html).toContain("<circle");
		expect(html).toContain("12-05：0% · 首次冷启动");
		expect(html).toContain("12-07：91% · 稳态命中");
		expect(html).toContain("var(--bad, #b42318)");
		expect(html).not.toContain("NaN");

		// 单点与全空态不产生 NaN
		const singleHtml = renderToStaticMarkup(
			<CacheSparkline
				ariaLabel="单点测试"
				points={[{ id: "only", label: "第 2 楼", value: 0.85 }]}
			/>,
		);
		expect(singleHtml).toContain("<circle");
		expect(singleHtml).not.toContain("NaN");

		const emptyHtml = renderToStaticMarkup(
			<CacheSparkline
				ariaLabel="空态测试"
				emptyText="暂无采样"
				points={[{ id: "n1", label: "12-07", value: null }]}
			/>,
		);
		expect(emptyHtml).toContain("暂无采样");
		expect(emptyHtml).not.toContain("<svg");
	});

	it("UsageDiagnosticsCard 展示按日缓存命中率 Sparkline 与累计缓存节省输入 Token 指标", () => {
		const stats: UsageStatsView = {
			days: 30,
			since: "2026-11-08T00:00:00.000Z",
			generatedAt: "2026-12-07T00:00:00.000Z",
			totalCalls: 10,
			totalInputTokens: 20000,
			totalOutputTokens: 2500,
			totalTokens: 22500,
			totals: {
				calls: 6,
				promptTokens: 14000,
				completionTokens: 1800,
				totalTokens: 15800,
				cachedTokens: 16400,
				cacheMeasuredPromptTokens: 20000,
				cacheHitRate: 0.82,
				steadyCacheHitRate: 0.89,
				avgFirstTokenMs: 390,
				avgTokensPerSec: 72.4,
				backgroundCalls: 4,
				backgroundTokens: 6700,
				assistantCalls: 0,
				assistantTokens: 0,
				allCalls: 10,
				allPromptTokens: 20000,
				allCompletionTokens: 2500,
				allTokens: 22500,
			},
			byRole: [],
			byModel: [],
			byMode: [],
			byDay: [
				{
					date: "2026-12-05",
					calls: 2,
					promptTokens: 4000,
					completionTokens: 500,
					cachedTokens: 2800,
					measuredPromptTokens: 4000,
					cacheHitRate: 0.7,
					avgFirstTokenMs: 410,
					avgTokensPerSec: 70,
					backgroundCalls: 1,
					backgroundTokens: 1500,
					assistantCalls: 0,
					assistantTokens: 0,
				},
				{
					date: "2026-12-06",
					calls: 2,
					promptTokens: 5000,
					completionTokens: 600,
					cachedTokens: 6600,
					measuredPromptTokens: 8000,
					cacheHitRate: 0.825,
					avgFirstTokenMs: 390,
					avgTokensPerSec: 72,
					backgroundCalls: 2,
					backgroundTokens: 2800,
					assistantCalls: 0,
					assistantTokens: 0,
				},
				{
					date: "2026-12-07",
					calls: 2,
					promptTokens: 5000,
					completionTokens: 700,
					cachedTokens: 7000,
					measuredPromptTokens: 8000,
					cacheHitRate: 0.875,
					avgFirstTokenMs: 370,
					avgTokensPerSec: 74,
					backgroundCalls: 1,
					backgroundTokens: 2400,
					assistantCalls: 0,
					assistantTokens: 0,
				},
			],
		};

		const html = renderToStaticMarkup(
			<UsageDiagnosticsCard initialStats={stats} />,
		);
		expect(html).toContain('data-testid="usage-saved-tokens-card"');
		expect(html).toContain("累计缓存节省输入 Token");
		expect(html).toContain('data-testid="usage-cache-trend"');
		expect(html).toContain("按日缓存命中率趋势");
		expect(html).toContain("<polyline");
		expect(html).toContain("缓存 87.5%");
	});

	it("InspectorContextSection 与 InspectorStoryCacheTrend 展示近 15 轮稳定率折线与断缓存归因提示", () => {
		const history: StoryCacheHistoryView = {
			storyId: "s-1",
			limit: 20,
			totalMeasuredCalls: 4,
			totalPromptTokens: 12000,
			totalCachedTokens: 8400,
			savedInputTokens: 8400,
			avgCacheHitRate: 0.7,
			avgPrefixStabilityRate: 0.84,
			points: [
				{
					id: "t1",
					nodeId: "n2",
					floorNo: 2,
					createdAt: "2026-12-07T01:00:00.000Z",
					role: "writer",
					promptTokens: 2400,
					cachedTokens: 0,
					cacheHitRate: 0,
					prefixStabilityRate: null,
					rebuildReason: "initial",
					degradationReason: null,
					degraded: false,
				},
				{
					id: "t2",
					nodeId: "n4",
					floorNo: 4,
					createdAt: "2026-12-07T01:05:00.000Z",
					role: "writer",
					promptTokens: 3000,
					cachedTokens: 2640,
					cacheHitRate: 0.88,
					prefixStabilityRate: 0.96,
					rebuildReason: null,
					degradationReason: null,
					degraded: false,
				},
				{
					id: "t3",
					nodeId: "n6",
					floorNo: 6,
					createdAt: "2026-12-07T01:10:00.000Z",
					role: "writer",
					promptTokens: 3400,
					cachedTokens: 1700,
					cacheHitRate: 0.5,
					prefixStabilityRate: 0.62,
					rebuildReason: "cold_prefix_changed",
					degradationReason: null,
					degraded: false,
				},
			],
			topBreakReasons: [
				{ code: "cold_prefix_changed", label: "冷前缀变更", count: 2 },
				{
					code: "worldbook_depth_degraded",
					label: "世界书深度注入降级",
					count: 1,
				},
				{ code: "initial", label: "首次冷启动", count: 1 },
			],
		};

		const html = renderToStaticMarkup(
			<InspectorContextSection
				data={null}
				cacheHistory={history}
				error={null}
				onRetry={() => {}}
			/>,
		);
		expect(html).toContain('data-testid="inspector-cache-history"');
		expect(html).toContain("本故事近 3 轮缓存趋势");
		expect(html).toContain("<polyline");
		expect(html).toContain("冷前缀变更 ×2");
		expect(html).toContain("世界书深度注入降级 ×1");
		expect(html).toContain("首次冷启动 ×1");

		const trendHtml = renderToStaticMarkup(
			<InspectorStoryCacheTrend history={history} />,
		);
		expect(trendHtml).toContain("均命中 70%");
		expect(trendHtml).toContain("均稳定 84%");
	});
});

describe("ApiClient 与 Library 入口契约", () => {
	it("ApiClient 暴露 createDemoStory 与 getStoryCacheHistory 并按规范路径请求", async () => {
		const calls: { method?: string; url: string }[] = [];
		const client = new ApiClient({
			fetch: async (input, init) => {
				const url = String(input);
				calls.push({ method: init?.method, url });
				if (url.endsWith("/api/stories/demo")) {
					return new Response(
						JSON.stringify({
							story: {
								id: "demo-1",
								title: "雾钟戏院 · 失窃的铜钥匙",
								createdAt: "2026-12-07T00:00:00.000Z",
								headNodeId: "n6a",
							},
							counts: {
								floors: 6,
								candidates: 2,
								entities: 3,
								relations: 3,
								axioms: 3,
								openThreads: 3,
								directorLines: 3,
								traces: 4,
							},
						}),
						{ status: 201, headers: { "Content-Type": "application/json" } },
					);
				}
				return new Response(
					JSON.stringify({
						storyId: "s-1",
						limit: 15,
						totalMeasuredCalls: 0,
						totalPromptTokens: 0,
						totalCachedTokens: 0,
						savedInputTokens: 0,
						avgCacheHitRate: null,
						avgPrefixStabilityRate: null,
						points: [],
						topBreakReasons: [],
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			},
		});

		const demo = await client.createDemoStory();
		expect(demo.story.id).toBe("demo-1");
		const hist = await client.getStoryCacheHistory("s-1", { limit: 15 });
		expect(hist.limit).toBe(15);
		expect(calls).toEqual([
			{ method: "POST", url: "/api/stories/demo" },
			{ method: "GET", url: "/api/stories/s-1/cache-history?limit=15" },
		]);
	});

	it("Library.tsx 缩短搜索占位符并提供空/非空双态「体验示例故事」入口", () => {
		const librarySrc = readSrc("../src/v4/Library.tsx");
		expect(librarySrc).toContain('placeholder="搜索故事、正文或设定…"');
		expect(librarySrc).toContain('data-testid="try-demo-story-primary"');
		expect(librarySrc).toContain('data-testid="try-demo-story-action"');
		expect(librarySrc).toContain("体验示例故事");
		expect(librarySrc).toContain("api.createDemoStory()");
	});
});
