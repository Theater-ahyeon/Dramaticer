import type { UsageStatsView } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpTransport } from "../src/api/http";
import { GlobalSettings } from "../src/v4/GlobalSettings";
import { LanAccessSection } from "../src/v4/LanAccessSection";
import { UsageDiagnosticsCard } from "../src/v4/UsageDiagnosticsCard";
import { exportStoryFile } from "../src/v4/story-export";

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("故事多格式导出封装（story-export）", () => {
	it("按 format / nodeId / includeUser 拼接导出地址，优先采用响应头 UTF-8 文件名并触发下载", async () => {
		const requestedUrls: string[] = [];
		const transport = new HttpTransport({
			fetch: async (url) => {
				requestedUrls.push(url);
				return new Response(new Uint8Array([1, 2, 3]), {
					status: 200,
					headers: {
						"Content-Type": "application/epub+zip",
						"Content-Disposition":
							"attachment; filename=\"story.epub\"; filename*=UTF-8''%E9%9B%BE%E6%B8%AF%E6%89%8B%E8%AE%B0.epub",
					},
				});
			},
		});

		const clicked: { download: string; href: string }[] = [];
		const createdBlobs: Blob[] = [];
		vi.stubGlobal("URL", {
			createObjectURL: (blob: Blob) => {
				createdBlobs.push(blob);
				return "blob:test-export";
			},
			revokeObjectURL: () => {},
		});
		vi.stubGlobal("window", {
			setTimeout: () => 0,
		});
		vi.stubGlobal("document", {
			createElement: () => ({
				href: "",
				download: "",
				rel: "",
				click() {
					clicked.push({ download: this.download, href: this.href });
				},
				remove() {},
			}),
			body: { appendChild: () => {} },
		});

		await exportStoryFile(
			"story-1",
			"epub",
			{ nodeId: "node-9", includeUser: false, fallbackTitle: "备用名" },
			transport,
		);

		expect(requestedUrls).toEqual([
			"/api/stories/story-1/export-file?format=epub&nodeId=node-9&includeUser=false",
		]);
		expect(clicked).toEqual([
			{ download: "雾港手记.epub", href: "blob:test-export" },
		]);
		expect(createdBlobs[0]?.type).toBe("application/epub+zip");
	});
});

describe("用量统计与诊断卡片 / 局域网配对区块渲染", () => {
	it("UsageDiagnosticsCard 可无报错服务端渲染并使用标准中文文案", () => {
		const html = renderToStaticMarkup(<UsageDiagnosticsCard />);
		expect(html).toContain("用量统计与诊断");
		expect(html).toContain("近 7 天");
		expect(html).toContain("近 30 天");
		expect(html).toContain("近 90 天");
		expect(html).toContain("脱敏诊断包");
		expect(html).toContain("导出诊断包 (.json)");
	});

	it("UsageDiagnosticsCard 同时清晰展示全局与按角色的稳态缓存命中率", () => {
		const sampleStats: UsageStatsView = {
			days: 30,
			since: "2026-11-08T00:00:00.000Z",
			generatedAt: "2026-12-07T00:00:00.000Z",
			totalCalls: 12,
			totalInputTokens: 20000,
			totalOutputTokens: 3000,
			totalTokens: 23000,
			totals: {
				calls: 6,
				promptTokens: 12000,
				completionTokens: 2000,
				totalTokens: 14000,
				cachedTokens: 15000,
				cacheMeasuredPromptTokens: 20000,
				cacheHitRate: 0.75,
				steadyCacheHitRate: 0.85,
				avgFirstTokenMs: 420,
				avgTokensPerSec: 68.5,
				backgroundCalls: 6,
				backgroundTokens: 9000,
				assistantCalls: 0,
				assistantTokens: 0,
				allCalls: 12,
				allPromptTokens: 20000,
				allCompletionTokens: 3000,
				allTokens: 23000,
			},
			byRole: [
				{
					role: "writer",
					calls: 6,
					promptTokens: 12000,
					completionTokens: 2000,
					totalTokens: 14000,
					cachedTokens: 9600,
					cacheHitRate: 0.8,
					steadyCacheHitRate: 0.88,
					avgFirstTokenMs: 420,
					avgTokensPerSec: 68.5,
				},
				{
					role: "settler",
					calls: 6,
					promptTokens: 8000,
					completionTokens: 1000,
					totalTokens: 9000,
					cachedTokens: 5400,
					cacheHitRate: 0.675,
					steadyCacheHitRate: 0.81,
					avgFirstTokenMs: null,
					avgTokensPerSec: null,
				},
			],
			byModel: [],
			byMode: [],
			byDay: [],
		};
		const html = renderToStaticMarkup(
			<UsageDiagnosticsCard initialStats={sampleStats} />,
		);
		expect(html).toContain("缓存命中率");
		expect(html).toContain("75%");
		expect(html).toContain("稳态 85%");
		expect(html).toContain("缓存 80%");
		expect(html).toContain("（稳态 88%）");
		expect(html).toContain("缓存 67.5%");
		expect(html).toContain("（稳态 81%）");
	});

	it("LanAccessSection 可无报错服务端渲染", () => {
		const html = renderToStaticMarkup(<LanAccessSection />);
		expect(html).toContain("局域网访问");
	});

	it("GlobalSettings?section=diagnostics 展示用量与诊断分组入口", () => {
		const html = renderToStaticMarkup(
			<MemoryRouter initialEntries={["/settings?section=diagnostics"]}>
				<GlobalSettings />
			</MemoryRouter>,
		);
		expect(html).toContain("用量与诊断");
		expect(html).toContain('data-testid="diagnostics-section"');
	});
});
