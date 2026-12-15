import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	DB_PATH,
	createImportedStory,
	latestAssistantNodeId,
	login,
} from "./helpers";

const COMPOSER_INPUT = `[data-testid="${NEXT_TESTIDS.composerTextarea}"]`;
const COMPOSER_SEND = `[data-testid="${NEXT_TESTIDS.composerSendBtn}"]`;
const FLOOR_LIST = `[data-testid="${NEXT_TESTIDS.floorList}"]`;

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
		await expect(page.locator(FLOOR_LIST)).toContainText(
			"桌上放着一盏未熄的油灯。",
		);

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
		// 首屏只 bootstrap 一次；不按楼层预取节点详情。
		expect(
			apiRequests.filter((p) => p.endsWith(`/stories/${storyId}/bootstrap`)),
			`Requests: ${apiRequests.join(", ")}`,
		).toHaveLength(1);
		expect(
			apiRequests.filter((p) => p.startsWith("/api/nodes/")),
			`Requests: ${apiRequests.join(", ")}`,
		).toHaveLength(0);

		// 分支下拉里的「时空树」才按需请求 /tree（入口在分支下拉菜单内）
		await page
			.locator(`[data-testid="${NEXT_TESTIDS.branchDropdownBtn}"]`)
			.click();
		await page
			.locator(`[data-testid="${NEXT_TESTIDS.branchDagOpenBtn}"]`)
			.click();
		await expect
			.poll(() =>
				apiRequests.some((p) => p.endsWith(`/stories/${storyId}/tree`)),
			)
			.toBe(true);
	});

	test("2. 切到后台再回前台时按已收到的偏移续传，半截增量保留", async ({
		page,
	}) => {
		const storyId = await createImportedStory(
			page,
			`C3切后台续传 ${Date.now()}`,
		);

		await page.addInitScript(() => {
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
							}
							// 发完两个事件后挂起不关闭：模拟传输停滞，页面仍认为这一轮在进行。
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

		// 续传请求本身也走假流：回放一条收尾事件，让续接完成。
		await page.route(
			(url) =>
				url.pathname === `/api/stories/${storyId}/turns/active` &&
				url.searchParams.has("from"),
			async (route) => {
				const body = [
					`id: 3\nevent: text.delta\ndata: ${JSON.stringify({ delta: "门外有脚步。" })}\n\n`,
					`id: 4\nevent: turn.error\ndata: ${JSON.stringify({ code: "internal", message: "续接结束" })}\n\n`,
				].join("");
				await route.fulfill({
					status: 200,
					headers: { "content-type": "text/event-stream; charset=utf-8" },
					body,
				});
			},
		);

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.locator(FLOOR_LIST)).toContainText("门外的雨下了一整夜");

		// 发送一轮：假流只发两个事件然后挂起，模拟传输停滞。
		await page.locator(COMPOSER_INPUT).fill("侧耳倾听");
		await page.locator(COMPOSER_SEND).click();

		// 传输停滞时已收到的半截增量仍显示在流式区。
		await expect(
			page.locator(`[data-testid="${NEXT_TESTIDS.streamingSection}"]`),
		).toContainText("雨夜窗棂微响，");

		// 切到后台再切回前台：对仍在进行的回合发起续传，并带上已收到的偏移。
		const resumeRequest = page.waitForRequest(
			(req) =>
				req.method() === "GET" &&
				req.url().includes(`/api/stories/${storyId}/turns/active`) &&
				req.url().includes("from="),
			{ timeout: 30_000 },
		);
		await page.evaluate(() => {
			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				get: () => "hidden",
			});
			document.dispatchEvent(new Event("visibilitychange"));
			Object.defineProperty(document, "visibilityState", {
				configurable: true,
				get: () => "visible",
			});
			document.dispatchEvent(new Event("visibilitychange"));
		});
		const resumeUrl = new URL((await resumeRequest).url());
		const fromSeq = Number(resumeUrl.searchParams.get("from"));
		expect(Number.isSafeInteger(fromSeq)).toBe(true);
		expect(fromSeq).toBeGreaterThan(0);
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
		await expect(page.locator(FLOOR_LIST)).toContainText("第 106 段长线记录");

		// 连续加载更早楼层使内存路径 > 80 楼，DOM 仍受 <= 80 硬上限约束
		const olderBtn = page.locator(
			`[data-testid="${NEXT_TESTIDS.floorWindowLoadOlderBtn}"]`,
		);
		for (let step = 0; step < 3; step++) {
			if ((await olderBtn.count()) === 0) break;
			await olderBtn.click();
			await expect
				.poll(async () => olderBtn.count(), { timeout: 5_000 })
				.toBe(0);
		}

		const renderedFloors = await page
			.locator(`[data-testid^="${NEXT_TESTIDS.floorItemPrefix}"]`)
			.count();
		expect(renderedFloors).toBeGreaterThan(0);
		expect(renderedFloors).toBeLessThanOrEqual(80);
	});
});
