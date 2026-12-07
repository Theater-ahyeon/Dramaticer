import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { type Page, expect, test } from "@playwright/test";
import {
	DB_PATH,
	createImportedStory,
	expectNoHorizontalOverflow,
	login,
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

async function installSpeechSynthesisStub(page: Page): Promise<void> {
	await page.addInitScript(() => {
		const spoken: { text: string; voiceURI: string; rate: number }[] = [];
		let cancelled = 0;
		const voices = [
			{
				name: "Voice-Narrator",
				lang: "zh-CN",
				voiceURI: "v-narrator",
				default: true,
				localService: true,
			},
			{
				name: "Voice-Lin",
				lang: "zh-CN",
				voiceURI: "v-lin",
				default: false,
				localService: true,
			},
		];
		class FakeUtterance {
			text: string;
			lang = "zh-CN";
			rate = 1;
			pitch = 1;
			voice: { voiceURI?: string; name?: string } | null = null;
			onend: (() => void) | null = null;
			onerror: (() => void) | null = null;
			constructor(text = "") {
				this.text = text;
			}
		}
		Object.defineProperty(window, "SpeechSynthesisUtterance", {
			configurable: true,
			writable: true,
			value: FakeUtterance,
		});
		Object.defineProperty(window, "speechSynthesis", {
			configurable: true,
			value: {
				getVoices: () => voices,
				speak: (utterance: FakeUtterance) => {
					spoken.push({
						text: utterance.text,
						voiceURI: utterance.voice?.voiceURI ?? "",
						rate: utterance.rate,
					});
				},
				cancel: () => {
					cancelled += 1;
				},
				addEventListener: () => {},
				removeEventListener: () => {},
			},
		});
		(window as unknown as Record<string, unknown>).__ttsSpoken = spoken;
		(window as unknown as Record<string, unknown>).__getTtsCancelled = () =>
			cancelled;
	});
}

test.describe("舞台模式与可选逐段多声线朗读 (Stage Mode & TTS)", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("默认关闭零开销：未启用视觉舞台时不请求 /stage 或 /tts，无舞台按钮与朗读按钮", async ({
		page,
	}) => {
		const storyId = await createImportedStory(
			page,
			`默认关闭零开销 ${Date.now()}`,
		);
		const stageOrTtsRequests: string[] = [];
		page.on("request", (req) => {
			const url = req.url();
			if (
				url.includes("/api/") &&
				(url.includes("/stage") || url.includes("/tts"))
			) {
				stageOrTtsRequests.push(url);
			}
		});

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.locator("#sheet .say textarea")).toBeVisible();
		await expect(page.getByRole("button", { name: "舞台模式" })).toHaveCount(0);
		await expect(page.locator(".tts-p-btn")).toHaveCount(0);
		expect(stageOrTtsRequests).toEqual([]);
		await expectNoHorizontalOverflow(page);
	});

	test("启用视觉舞台后支持舞台模式开关与中文投影，TTS 默认关闭", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, `舞台模式 ${Date.now()}`);
		await page.goto(`/stories/${storyId}/prefs?tab=feat`);
		await page.locator(".plugin-advanced > summary").click();
		const visualSwitch = page.getByRole("switch", { name: "视觉舞台" });
		await expect(visualSwitch).toHaveAttribute("aria-checked", "false");
		await visualSwitch.click();
		await expect(visualSwitch).toHaveAttribute("aria-checked", "true");

		const ttsSwitch = page.getByRole("switch", { name: "逐段点击朗读" });
		await expect(ttsSwitch).toBeVisible();
		await expect(ttsSwitch).toHaveAttribute("aria-checked", "false");

		const bindRes = await page.request.post(
			`/api/stories/${storyId}/stage/background`,
			{
				data: {
					mode: "bind",
					sceneKey: "hall-night",
					location: "门厅",
					moodTag: "夜雨",
					promptSummary: "rainy entrance hall",
				},
			},
		);
		expect(bindRes.ok()).toBeTruthy();

		await page.goto(`/stories/${storyId}/play`);
		// TTS 默认关闭时不显示段落朗读按钮
		await expect(page.locator(".tts-p-btn")).toHaveCount(0);

		const isCompact = (page.viewportSize()?.width ?? 1440) <= 520;
		if (!isCompact) {
			const stageBtn = page.getByRole("button", { name: "舞台模式" });
			await expect(stageBtn).toBeVisible();
			await stageBtn.click();
		} else {
			await page.getByRole("button", { name: "故事菜单" }).click();
			const stageItem = page.getByRole("menuitem", { name: "舞台模式" });
			await expect(stageItem).toBeVisible();
			await stageItem.click();
		}

		const stageView = page.getByTestId("stage-mode-view");
		await expect(stageView).toBeVisible();
		await expect(stageView).toHaveAttribute("aria-label", "舞台模式");
		if (isCompact) {
			await expect(page.getByTestId("stage-compact-bar")).toBeVisible();
			await stageView.getByRole("button", { name: "展开" }).click();
		}
		await expect(stageView).toContainText("舞台模式");
		await expect(stageView).toContainText("暂无舞台背景图");
		await expectNoHorizontalOverflow(page);

		await stageView.getByRole("button", { name: "收起舞台" }).click();
		await expect(page.getByTestId("stage-mode-view")).toHaveCount(0);
	});

	test("浏览器多声线归因、逐段点击朗读与选段局部重写兼容", async ({ page }) => {
		await installSpeechSynthesisStub(page);
		const storyId = await createImportedStory(page, `多声线朗读 ${Date.now()}`);

		await page.goto(`/stories/${storyId}/prefs?tab=feat`);
		await page.locator(".plugin-advanced > summary").click();
		await page.getByRole("switch", { name: "视觉舞台" }).click();

		const ttsSection = page.getByTestId("tts-settings-section");
		await expect(ttsSection).toBeVisible();
		await page.getByRole("switch", { name: "逐段点击朗读" }).click();
		await ttsSection.getByLabel("旁白（默认）音色").selectOption("v-narrator");
		await ttsSection.getByLabel("林雪音色").selectOption("v-lin");
		await ttsSection.getByRole("button", { name: "保存朗读设置" }).click();
		await expect(ttsSection.getByText("已保存", { exact: true })).toBeVisible();

		await page.reload();
		await expect(
			page.getByRole("switch", { name: "逐段点击朗读" }),
		).toHaveAttribute("aria-checked", "true");
		await expect(
			page.getByTestId("tts-settings-section").getByLabel("林雪音色"),
		).toHaveValue("v-lin");

		const { nodeId } = seedAssistantFloor(
			storyId,
			[
				"夜雨敲打着旧窗。",
				"林雪叹了口气：「还是来迟了一步。」",
				"「先把灯点上吧。」",
			].join("\n"),
		);

		await page.goto(`/stories/${storyId}/play`);
		const floor = page.locator(`#floor-${nodeId}`);
		await expect(floor).toBeVisible();
		const buttons = floor.locator(".tts-p-btn");
		await expect(buttons).toHaveCount(3);
		await expect(buttons.nth(0)).toHaveAttribute("data-speaker", "旁白");
		await expect(buttons.nth(1)).toHaveAttribute("data-speaker", "林雪");
		await expect(buttons.nth(2)).toHaveAttribute("data-speaker", "林雪");

		// 点击第 1 段（旁白）
		await buttons.nth(0).click();
		await expect(buttons.nth(0)).toHaveAttribute("data-tts-state", "playing");

		// 点击第 2 段（林雪）：自动取消上一段并切换为 v-lin
		await buttons.nth(1).click();
		await expect(buttons.nth(1)).toHaveAttribute("data-tts-state", "playing");
		await expect(buttons.nth(0)).toHaveAttribute("data-tts-state", "idle");

		const spoken = await page.evaluate(
			() => (window as unknown as { __ttsSpoken: unknown[] }).__ttsSpoken,
		);
		expect(spoken).toEqual([
			{ text: "夜雨敲打着旧窗。", voiceURI: "v-narrator", rate: 1 },
			{
				text: "林雪叹了口气：「还是来迟了一步。」",
				voiceURI: "v-lin",
				rate: 1,
			},
		]);

		// 再次点击第 2 段停止朗读
		await buttons.nth(1).click();
		await expect(buttons.nth(1)).toHaveAttribute("data-tts-state", "idle");
		const cancelled = await page.evaluate(() =>
			(
				window as unknown as { __getTtsCancelled: () => number }
			).__getTtsCancelled(),
		);
		expect(cancelled).toBeGreaterThanOrEqual(2);

		// 验证开启 TTS 按钮后 SelectionRewritePopover 偏移映射依然 100% 完整
		const targetPara = floor.locator(".prose-tts-row p").first();
		await targetPara.evaluate((el) => {
			const textNode = el.firstChild;
			if (!textNode) throw new Error("missing text node");
			const range = document.createRange();
			range.setStart(textNode, 0);
			range.setEnd(textNode, (textNode.textContent ?? "").length);
			const sel = window.getSelection();
			sel?.removeAllRanges();
			sel?.addRange(range);
			el.closest(".prose")?.dispatchEvent(
				new MouseEvent("mouseup", { bubbles: true }),
			);
		});
		const pop = page.locator(".sel-rewrite-pop");
		await expect(pop).toBeVisible();
		await expect(pop.getByRole("button", { name: "改这句" })).toBeEnabled();
		await expect(
			pop.getByRole("button", { name: "从此处截断续写" }),
		).toBeEnabled();
		await expect(pop.getByRole("button", { name: "复制" })).toBeEnabled();
		await expectNoHorizontalOverflow(page);
	});

	test("兼容语音接口 SSRF 校验拦截 400 与模拟 WAV 合成播放", async ({
		page,
	}) => {
		const pageErrors: string[] = [];
		page.on("pageerror", (err) => pageErrors.push(err.message));

		const storyId = await createImportedStory(page, `端点TTS ${Date.now()}`);
		const enableRes = await page.request.put(
			`/api/stories/${storyId}/plugins`,
			{
				data: { switches: { "native.visual-stage": true } },
			},
		);
		expect(enableRes.ok()).toBeTruthy();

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

		const { nodeId } = seedAssistantFloor(storyId, "远处的钟声响起。");

		// 构造合法最小 WAV 字节并用路由拦截返回，确保完全离线 (I10)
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
		const btn = page.locator(`#floor-${nodeId} .tts-p-btn`).first();
		await expect(btn).toBeVisible();
		await btn.click();
		await expect.poll(() => speakCalls).toBe(1);
		expect(pageErrors).toEqual([]);
	});
});
