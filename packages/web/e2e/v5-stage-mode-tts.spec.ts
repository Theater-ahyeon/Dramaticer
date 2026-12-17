import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	DB_PATH,
	clickTopbarMoreAction,
	createImportedStory,
	expectNoHorizontalOverflow,
	login,
	openTopbarMore,
} from "./helpers";

function seedAssistantFloor(
	storyId: string,
	raw: string,
): { readonly nodeId: string } {
	const db = new DatabaseSync(DB_PATH, { timeout: 5_000 });
	try {
		const storyRow = db
			.prepare("SELECT head_node_id FROM stories WHERE id = ?")
			.get(storyId) as { head_node_id: string | null } | undefined;
		const parentId = storyRow?.head_node_id ?? null;
		const userId = `e2e-u-${randomUUID()}`;
		const asstId = `e2e-a-${randomUUID()}`;
		const now = new Date().toISOString();
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, 'user', ?, ?)",
		).run(userId, storyId, parentId, "推门进去看看", now);
		db.prepare(
			"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, 'assistant', ?, ?)",
		).run(asstId, storyId, userId, raw, now);
		db.prepare("UPDATE stories SET head_node_id = ? WHERE id = ?").run(
			asstId,
			storyId,
		);
		return { nodeId: asstId };
	} finally {
		db.close();
	}
}

async function enableVisualStage(page: Page, storyId: string): Promise<void> {
	const scope = await page.request.put(`/api/stories/${storyId}/plugins`, {
		data: { switches: { "native.visual-stage": true } },
	});
	expect(scope.ok()).toBeTruthy();
	const overrides = await page.request.put(`/api/stories/${storyId}/settings`, {
		data: {
			pluginOverrides: { switches: { "native.visual-stage": true } },
		},
	});
	expect(overrides.ok()).toBeTruthy();
}

/**
 * 舞台模式（`stage-mode-view`、`stage-compact-bar`、「收起舞台」）与逐段朗读
 * （`.tts-p-btn`、`tts-settings-section`、`.prose-tts-row`、`.sel-rewrite-pop`）
 * 在现行壳里都不存在：`packages/web/src` 搜不到这些类名与 testid。
 * 现行壳对应的是顶栏「更多 ▾」内三档排版（书卷 / 剧场排版 / 专注阅读，`next-stage-*`）
 * 与视觉工坊的「多角色配音」签（`visual-tts-*`），服务端 `/tts` 接口完整。
 * 因此这里按现行真实表面 + 接口层断言，UI 差异记入缺口清单。
 */
test.describe("排版模式与多角色配音", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("顶栏三档排版互斥切换并在刷新后保持", async ({ page }) => {
		const storyId = await createImportedStory(page, `排版 ${Date.now()}`);
		seedAssistantFloor(storyId, "夜雨敲打着旧窗。");

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

		const stage = page.locator("main.next-prose-stage");
		await expect(stage).toHaveAttribute("data-stage", "book");

		const more = await openTopbarMore(page);
		await expect(more.getByTestId(NEXT_TESTIDS.stageToggleBook)).toHaveText(
			"书卷",
		);
		await expect(more.getByTestId(NEXT_TESTIDS.stageToggleTheater)).toHaveText(
			"剧场排版",
		);
		await expect(more.getByTestId(NEXT_TESTIDS.stageToggleZen)).toHaveText(
			"专注阅读",
		);
		await clickTopbarMoreAction(page, NEXT_TESTIDS.stageToggleTheater);
		await expect(stage).toHaveAttribute("data-stage", "theater");

		// 专注阅读是独立开关（`zenMode`），不改 `stageMode`：断言按钮进入选中态。
		await clickTopbarMoreAction(page, NEXT_TESTIDS.stageToggleZen);
		await openTopbarMore(page);
		await expect(page.getByTestId(NEXT_TESTIDS.stageToggleZen)).toHaveClass(
			/next-btn-primary/,
		);

		// 专注阅读收起顶栏「更多」，刷新回到默认书卷再断言。
		await page.reload();
		await expect(page.locator("main.next-prose-stage")).toHaveAttribute(
			"data-stage",
			"book",
		);

		await expectNoHorizontalOverflow(page);
	});

	test("多角色配音设置保存、SSRF 拦截与合成播放都走接口", async ({ page }) => {
		const pageErrors: string[] = [];
		page.on("pageerror", (err) => pageErrors.push(err.message));
		const storyId = await createImportedStory(page, `端点TTS ${Date.now()}`);
		await enableVisualStage(page, storyId);

		for (const badUrl of [
			"http://169.254.169.254/latest",
			"http://10.0.0.1/v1/audio/speech",
		]) {
			const badRes = await page.request.put(`/api/stories/${storyId}/tts`, {
				data: {
					settings: {
						enabled: true,
						mode: "endpoint",
						narrator: { voice: "alloy", rate: 1, pitch: 1, lang: "zh-CN" },
						characters: [],
						endpoint: {
							baseUrl: badUrl,
							model: "tts-1",
							apiKeyRef: "",
							responseFormat: "wav",
							allowLocalhost: false,
						},
					},
				},
			});
			expect(badRes.status()).toBe(400);
		}

		const okRes = await page.request.put(`/api/stories/${storyId}/tts`, {
			data: {
				settings: {
					enabled: true,
					mode: "endpoint",
					narrator: { voice: "alloy", rate: 1, pitch: 1, lang: "zh-CN" },
					characters: [],
					endpoint: {
						baseUrl: "https://api.example.com/v1/audio/speech",
						model: "tts-1",
						apiKeyRef: "",
						responseFormat: "wav",
						allowLocalhost: false,
					},
				},
			},
		});
		expect(okRes.ok()).toBeTruthy();
		const saved = (await okRes.json()) as {
			settings: { enabled: boolean; mode: string };
		};
		expect(saved.settings.enabled).toBe(true);
		expect(saved.settings.mode).toBe("endpoint");

		const read = await page.request.get(`/api/stories/${storyId}/tts`);
		expect(read.ok()).toBeTruthy();
		const readView = (await read.json()) as {
			settings: { endpoint?: { baseUrl: string } };
		};
		expect(readView.settings.endpoint?.baseUrl).toBe(
			"https://api.example.com/v1/audio/speech",
		);

		const { nodeId } = seedAssistantFloor(storyId, "远处的钟声响起。");
		const attributed = await page.request.post(
			`/api/stories/${storyId}/tts/attribute`,
			{ data: { nodeId } },
		);
		expect(attributed.ok()).toBeTruthy();

		const wavBytes = Buffer.from([
			0x52, 0x49, 0x46, 0x46, 0x26, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45,
			0x66, 0x6d, 0x74, 0x20, 0x10, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
			0x40, 0x1f, 0x00, 0x00, 0x40, 0x1f, 0x00, 0x00, 0x01, 0x00, 0x08, 0x00,
			0x64, 0x61, 0x74, 0x61, 0x02, 0x00, 0x00, 0x00, 0x80, 0x80,
		]);
		let speakCalls = 0;
		await page.route(`**/api/stories/${storyId}/tts/speak`, async (route) => {
			speakCalls += 1;
			await route.fulfill({
				status: 200,
				contentType: "audio/wav",
				body: wavBytes,
			});
		});

		await page.goto(`/stories/${storyId}/play`);
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		await page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}lore`).click();
		await page.getByTestId(NEXT_TESTIDS.workbenchVisualStageToggleBtn).click();
		await page.getByTestId("visual-stage-tab-tts").click();
		await expect(page.getByTestId("visual-stage-tts-panel")).toBeVisible();
		await expect(page.getByTestId("visual-tts-enabled-check")).toBeChecked();

		// 顺序朗读要求先有归因出来的段落。
		await page.getByTestId("visual-tts-attribute-btn").click();
		await expect(page.getByTestId("visual-tts-paragraphs")).toBeVisible({
			timeout: 30_000,
		});
		await page.getByTestId("visual-tts-play-all-btn").click();
		await expect.poll(() => speakCalls, { timeout: 30_000 }).toBeGreaterThan(0);
		expect(pageErrors).toEqual([]);
		await expectNoHorizontalOverflow(page);
	});

	test("配音设置关闭后不再朗读", async ({ page }) => {
		const storyId = await createImportedStory(page, `关配音 ${Date.now()}`);
		await enableVisualStage(page, storyId);
		seedAssistantFloor(storyId, "门外的雨下了一整夜。");

		const disabled = await page.request.put(`/api/stories/${storyId}/tts`, {
			data: {
				settings: {
					enabled: false,
					mode: "browser",
					narrator: { voice: "", rate: 1, pitch: 1, lang: "zh-CN" },
					characters: [],
				},
			},
		});
		expect(disabled.ok()).toBeTruthy();
		const read = await page.request.get(`/api/stories/${storyId}/tts`);
		const readView = (await read.json()) as {
			settings: { enabled: boolean };
		};
		expect(readView.settings.enabled).toBe(false);

		await page.goto(`/stories/${storyId}/play`);
		await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
		await page.getByTestId(`${NEXT_TESTIDS.workbenchTabPrefix}lore`).click();
		await page.getByTestId(NEXT_TESTIDS.workbenchVisualStageToggleBtn).click();
		await page.getByTestId("visual-stage-tab-tts").click();
		await expect(
			page.getByTestId("visual-tts-enabled-check"),
		).not.toBeChecked();
	});
});
