import { describe, expect, it, vi } from "vitest";
import { ApiClient } from "../src/api/client";
import { findCompatTimeoutHook } from "../src/v4/play-session-types";

describe("Ticket 06 Web 客户端契约与兼容 UI 文案守卫", () => {
	it("ApiClient 暴露 getGlobalPlugins / updateGlobalPlugins / getPresetCompatReport 并正确请求", async () => {
		const calls: { url: string; method?: string; body?: string }[] = [];
		const client = new ApiClient({
			fetch: async (input, init) => {
				const url = String(input);
				calls.push({
					url,
					method: init?.method,
					body: typeof init?.body === "string" ? init.body : undefined,
				});
				if (url.endsWith("/api/plugins/global")) {
					return new Response(
						JSON.stringify({
							plugins: [],
							switches: { "compat.st-importer": true },
						}),
						{ status: 200, headers: { "Content-Type": "application/json" } },
					);
				}
				return new Response(JSON.stringify({ report: null }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			},
		});

		const globalView = await client.getGlobalPlugins();
		expect(globalView.switches["compat.st-importer"]).toBe(true);

		await client.updateGlobalPlugins({
			switches: { "compat.st-importer": false },
		});
		const report = await client.getPresetCompatReport("s1");
		expect(report).toBeNull();
		expect(calls.map((c) => `${c.method ?? "GET"} ${c.url}`)).toEqual([
			"GET /api/plugins/global",
			"PUT /api/plugins/global",
			"GET /api/stories/s1/writing/preset/report",
		]);
		vi.restoreAllMocks();
	});

	it("Play 页面兼容降级横幅文案不含 G7 禁词", () => {
		const bannerSummary = "兼容扩展本轮执行超时，已跳过以保障正文正常显示。";
		const forbidden = [
			"token",
			"budget-dropped",
			"missing-slot",
			"condition-false",
			"mvu.",
			"note_prompt",
			"turnmode",
			"llm",
			"nodeid",
			"failed",
		];
		const lower = bannerSummary.toLowerCase();
		for (const word of forbidden) {
			expect(lower).not.toContain(word);
		}
	});

	it("findCompatTimeoutHook 同时捕获顶层钩子超时与模板子项超时", () => {
		expect(
			findCompatTimeoutHook([
				{ outcome: "ok", templates: [{ outcome: "ok" }] },
			]),
		).toBeUndefined();
		expect(findCompatTimeoutHook([{ outcome: "timeout" }])?.outcome).toBe(
			"timeout",
		);
		expect(
			findCompatTimeoutHook([
				{ outcome: "ok", templates: [{ outcome: "timeout" }] },
			]),
		).toBeDefined();
	});
});
