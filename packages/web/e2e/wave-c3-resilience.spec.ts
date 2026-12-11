import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import {
	DB_PATH,
	createImportedStory,
	latestAssistantNodeId,
	login,
} from "./helpers";

test.describe("Wave C3：首屏请求预算、切后台流式自愈与超 80 楼有界窗口", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("1. 首屏打开 /play 发起 <= 4 次 /api/* 请求且不预加载 /tree 与 /checkpoints", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, `C3首屏预算 ${Date.now()}`);
		const r1 = await latestAssistantNodeId(page, storyId);
		const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
		try {
			const u1 = `n-u-${randomUUID().slice(0, 8)}`;
			const a1 = `n-a-${randomUUID().slice(0, 8)}`;
			const insert = db.prepare(
				"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, ?, ?, ?)",
			);
			const now = Date.now();
			insert.run(
				u1,
				storyId,
				r1,
				"user",
				"推门进屋。",
				new Date(now + 100).toISOString(),
			);
			insert.run(
				a1,
				storyId,
				u1,
				"assistant",
				"桌上放着一盏未熄的油灯。",
				new Date(now + 200).toISOString(),
			);
			db.prepare(
				"UPDATE stories SET head_node_id = ?, head_revision = head_revision + 2 WHERE id = ?",
			).run(a1, storyId);
		} finally {
			db.close();
		}

		const apiRequests: string[] = [];
		page.on("request", (req) => {
			if (req.resourceType() === "image") return;
			const pathname = new URL(req.url()).pathname;
			if (pathname.startsWith("/api/")) {
				apiRequests.push(pathname);
			}
		});

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.locator("#script")).toContainText(
			"桌上放着一盏未熄的油灯。",
		);
		await page.waitForTimeout(450);

		expect(
			apiRequests.some((p) => p.endsWith(`/stories/${storyId}/bootstrap`)),
		).toBe(true);
		expect(
			apiRequests.some((p) => p.endsWith(`/stories/${storyId}/tree`)),
		).toBe(false);
		expect(
			apiRequests.some((p) => p.endsWith(`/stories/${storyId}/checkpoints`)),
		).toBe(false);
		expect(
			apiRequests.some((p) => p.endsWith(`/stories/${storyId}/sandbox`)),
		).toBe(false);
		expect(
			apiRequests.length,
			`Requests: ${apiRequests.join(", ")}`,
		).toBeLessThanOrEqual(4);

		// 点开「分支树」才按需请求 /tree（窄屏在「故事菜单」里）
		const isCompact = (page.viewportSize()?.width ?? 1440) <= 520;
		if (isCompact) {
			await page.getByRole("button", { name: "故事菜单" }).click();
			await page.getByRole("menuitem", { name: "打开分支树" }).click();
		} else {
			await page.getByRole("button", { name: "打开分支树" }).click();
		}
		await expect
			.poll(() =>
				apiRequests.some((p) => p.endsWith(`/stories/${storyId}/tree`)),
			)
			.toBe(true);
	});

	test("2. 写作中切后台（hidden -> visible）+ 瞬时断网后自动无损续传", async ({
		page,
	}) => {
		const storyId = await createImportedStory(
			page,
			`C3切后台续传 ${Date.now()}`,
		);
		const firstId = await latestAssistantNodeId(page, storyId);

		let isHidden = false;
		await page.addInitScript(() => {
			let visState: DocumentVisibilityState = "visible";
			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				get: () => visState,
			});
			Object.defineProperty(document, "hidden", {
				configurable: true,
				get: () => visState === "hidden",
			});
			(
				window as unknown as {
					__setC3Hidden: (hidden: boolean) => void;
				}
			).__setC3Hidden = (hidden: boolean) => {
				visState = hidden ? "hidden" : "visible";
				document.dispatchEvent(new Event("visibilitychange"));
			};

			// 对 POST /api/stories/:id/turns 注入半途断流 ReadableStream，模拟真实传输中断
			const origFetch = window.fetch.bind(window);
			window.fetch = async (input, init) => {
				const url =
					typeof input === "string"
						? input
						: input instanceof Request
							? input.url
							: String(input);
				const method = (
					init?.method ?? (input instanceof Request ? input.method : "GET")
				).toUpperCase();
				if (
					method === "POST" &&
					/\/api\/stories\/[^/]+\/turns$/.test(
						new URL(url, window.location.origin).pathname,
					)
				) {
					const encoder = new TextEncoder();
					const chunk = [
						`id: 1\nevent: turn.started\ndata: ${JSON.stringify({
							storyId: new URL(url, window.location.origin).pathname.split(
								"/",
							)[3],
							userNodeId: "u-c3-1",
							runId: "run-c3-wake",
							streamId: "stream-c3-wake",
							mode: "fast",
						})}\n\n`,
						`id: 2\nevent: text.delta\ndata: ${JSON.stringify({
							delta: "雨夜窗棂微响，",
						})}\n\n`,
					].join("");
					let sent = false;
					const stream = new ReadableStream<Uint8Array>({
						pull(controller) {
							if (!sent) {
								sent = true;
								controller.enqueue(encoder.encode(chunk));
								return;
							}
							setTimeout(() => {
								controller.error(new TypeError("network drop mid-stream"));
							}, 40);
						},
					});
					return new Response(stream, {
						status: 200,
						headers: { "content-type": "text/event-stream; charset=utf-8" },
					});
				}
				return origFetch(input, init);
			};
		});

		let activeProbeCount = 0;
		const streamFromSeqs: number[] = [];

		await page.route(
			`**/api/stories/${storyId}/turns/active*`,
			async (route) => {
				const url = new URL(route.request().url());
				if (!url.searchParams.has("from")) {
					activeProbeCount += 1;
					// 仍在后台期间模拟短暂断网失败，切回前台后立刻恢复 active: true
					if (isHidden) {
						await route.abort("failed");
						return;
					}
					await route.fulfill({
						status: 200,
						contentType: "application/json",
						body: JSON.stringify({
							storyId,
							active: true,
							status: "running",
							runId: "stream-c3-wake",
							deepRunId: null,
							userNodeId: "u-c3-1",
							mode: "fast",
							lastSeq: 4,
							firstSeq: 1,
							startedAt: Date.now() - 500,
							firstTokenMs: 25,
							finishedAt: null,
						}),
					});
					return;
				}
				const from = Number(url.searchParams.get("from") ?? "0");
				streamFromSeqs.push(from);
				if (isHidden) {
					await route.abort("failed");
					return;
				}
				const body = [
					`id: 3\nevent: text.delta\ndata: ${JSON.stringify({
						delta: "灯影晃动，",
					})}\n\n`,
					`id: 4\nevent: text.delta\ndata: ${JSON.stringify({
						delta: "门外脚步停住了。",
					})}\n\n`,
					`id: 5\nevent: turn.completed\ndata: ${JSON.stringify({
						storyId,
						userNode: {
							id: "u-c3-1",
							storyId,
							parentId: firstId,
							role: "user",
							raw: "侧耳倾听",
							createdAt: new Date().toISOString(),
						},
						node: {
							id: "a-c3-1",
							storyId,
							parentId: "u-c3-1",
							role: "assistant",
							raw: "雨夜窗棂微响，灯影晃动，门外脚步停住了。",
							createdAt: new Date().toISOString(),
						},
						blocks: [
							{
								kind: "text",
								text: "雨夜窗棂微响，灯影晃动，门外脚步停住了。",
							},
						],
						stateDiffs: [],
						plotNotes: [],
						usage: {
							promptTokens: 10,
							completionTokens: 12,
							totalTokens: 22,
							reasoningTokens: 0,
							cachedTokens: 0,
						},
						trace: { hooks: [] },
						firstTokenMs: 25,
					})}\n\n`,
				].join("");
				await route.fulfill({
					status: 200,
					headers: {
						"content-type": "text/event-stream; charset=utf-8",
						"cache-control": "no-cache",
					},
					body,
				});
			},
		);

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.locator("#script")).toContainText("门外的雨下了一整夜");

		// 切入后台后发送一轮，使首段断开并在后台短暂失联
		isHidden = true;
		await page.evaluate(() => {
			(
				window as unknown as { __setC3Hidden: (h: boolean) => void }
			).__setC3Hidden(true);
		});
		await page.locator(".say textarea").fill("侧耳倾听");
		await page.getByRole("button", { name: "发送" }).click();
		await expect(page.locator("#script")).toContainText("雨夜窗棂微响，");
		await page.waitForTimeout(700);

		// 切回前台触发 visibilitychange -> visible，自动探测并按 ?from=2 无损续传
		isHidden = false;
		await page.evaluate(() => {
			(
				window as unknown as { __setC3Hidden: (h: boolean) => void }
			).__setC3Hidden(false);
		});

		await expect(page.locator("#script")).toContainText(
			"雨夜窗棂微响，灯影晃动，门外脚步停住了。",
			{ timeout: 10_000 },
		);
		expect(activeProbeCount).toBeGreaterThan(0);
		expect(streamFromSeqs.some((f) => f === 2)).toBe(true);
	});

	test("3. 超过 80 楼加载与跳楼时 DOM 实际挂载楼层数保持 <= 80 个", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, `C3百楼窗口 ${Date.now()}`);
		const r1 = await latestAssistantNodeId(page, storyId);

		const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
		try {
			const insert = db.prepare(
				"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, ?, ?, ?)",
			);
			const base = Date.now() + 1_000;
			let parentId = r1;
			for (let i = 1; i <= 105; i++) {
				const id = `n-c3-${i}-${randomUUID().slice(0, 6)}`;
				const role = i % 2 === 1 ? "user" : "assistant";
				insert.run(
					id,
					storyId,
					parentId,
					role,
					`第 ${i + 1} 段长线记录：夜风穿过长廊。`,
					new Date(base + i * 100).toISOString(),
				);
				parentId = id;
			}
			db.prepare(
				"UPDATE stories SET head_node_id = ?, head_revision = head_revision + 105 WHERE id = ?",
			).run(parentId, storyId);
		} finally {
			db.close();
		}

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.locator("#script")).toContainText("第 106 段长线记录");

		// 连续加载更早楼层使内存路径 > 80 楼，DOM 仍受 <= 80 硬上限约束
		for (let step = 0; step < 3; step++) {
			const olderBtn = page.getByRole("button", { name: "更早的楼层" });
			if ((await olderBtn.count()) > 0 && (await olderBtn.isVisible())) {
				await olderBtn.click();
				await page.waitForTimeout(250);
			}
		}

		const renderedFloors = await page
			.locator('#script > [id^="floor-"]')
			.count();
		expect(renderedFloors).toBeGreaterThan(0);
		expect(renderedFloors).toBeLessThanOrEqual(80);
	});
});
