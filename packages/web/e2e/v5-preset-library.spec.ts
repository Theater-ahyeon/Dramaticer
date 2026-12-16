import type {
	PresetCompatReportView,
	StoryPluginsView,
	StorySandboxView,
	StorySettings,
	WritingPresetDto,
	WritingPresetListResponse,
	WritingView,
} from "@dramaticer/protocol";
import { type Page, expect, test } from "@playwright/test";
import { login, sendTurn } from "./helpers";

const SAMPLE_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "沈青",
		description: "旧港口的守夜灯塔员。",
		first_mes: "雾笛响过三声，灯室里只剩煤油灯轻轻晃动。",
	},
};

const FRONTEND_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "白露前端卡",
		description: "自带状态栏与外链资源的角色卡。",
		first_mes: "窗外下着细雨。",
		extensions: {
			regex_scripts: [
				{
					id: "rx-frontend-demo",
					scriptName: "状态栏装饰",
					findRegex: "/细雨/g",
					replaceString:
						'<div class="card-ui"><img src="https://img.example.com/rain.png"><script src="https://cdn.example.com/ui.js"></script><a href="https://api.example.com/sync">sync</a></div>',
					trimStrings: [],
					placement: [2],
					disabled: false,
					markdownOnly: true,
					promptOnly: false,
					runOnEdit: false,
				},
			],
		},
	},
};

function makePresetJson(options: {
	readonly name: string;
	readonly temperature: number;
	readonly maxTokens: number;
	readonly instruction: string;
}): string {
	return JSON.stringify({
		name: options.name,
		temperature: options.temperature,
		openai_max_tokens: options.maxTokens,
		prompts: [
			{
				identifier: "main",
				name: "主提示",
				role: "system",
				content: options.instruction,
				enabled: true,
			},
			{
				identifier: "spare",
				name: "备用提示",
				role: "system",
				content: "备用内容。",
				enabled: false,
			},
		],
	});
}

function makeOrderedPresetJson(): string {
	return JSON.stringify({
		name: "顺序校验预设",
		temperature: 0.66,
		openai_max_tokens: 1800,
		prompts: [
			{
				identifier: "first",
				name: "第一顺位",
				role: "system",
				content: "【顺序甲】先发送的启用提示。",
				enabled: true,
			},
			{
				identifier: "second",
				name: "第二顺位",
				role: "system",
				content: "【顺序乙】后发送的启用提示。",
				enabled: true,
			},
			{
				identifier: "disabled",
				name: "禁用顺位",
				role: "system",
				content: "【禁用丙】不得发送的提示。",
				enabled: false,
			},
		],
	});
}

interface CapturedMessage {
	readonly role: string;
	readonly content: unknown;
}

interface CapturedLlmRequest {
	readonly seq: number;
	readonly channel: "writer" | "background";
	readonly path: string;
	readonly capturedAt: string;
	readonly model: string | null;
	readonly temperature: number | null;
	readonly maxTokens: number | null;
	readonly messages: readonly CapturedMessage[];
	readonly rawBody?: Record<string, unknown>;
}

interface CaptureResponse {
	readonly total: number;
	readonly latestSeq: number;
	readonly requests: readonly CapturedLlmRequest[];
}

function flattenMessageContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) =>
			typeof part === "object" && part !== null && "text" in part
				? String((part as { readonly text: unknown }).text)
				: "",
		)
		.join("");
}

function capturedRequestText(request: CapturedLlmRequest): string {
	return request.messages
		.map(
			(message) => `${message.role}: ${flattenMessageContent(message.content)}`,
		)
		.join("\n");
}

async function discoverFakeWriterOrigin(page: Page): Promise<string> {
	const res = await page.request.get("/api/channels");
	expect(res.ok()).toBe(true);
	const body = (await res.json()) as {
		readonly channels: readonly {
			readonly id: string;
			readonly baseUrl: string;
		}[];
	};
	const writer = body.channels.find((channel) => channel.id === "writer");
	expect(writer).toBeDefined();
	return new URL((writer as { readonly baseUrl: string }).baseUrl).origin;
}

async function clearCapturedRequests(
	page: Page,
	fakeOrigin: string,
): Promise<number> {
	const res = await page.request.delete(`${fakeOrigin}/__capture/requests`);
	expect(res.ok()).toBe(true);
	const body = (await res.json()) as {
		readonly cleared: boolean;
		readonly latestSeq: number;
	};
	expect(body.cleared).toBe(true);
	return body.latestSeq;
}

async function fetchCapturedWriterRequests(
	page: Page,
	fakeOrigin: string,
	sinceSeq = 0,
): Promise<readonly CapturedLlmRequest[]> {
	const res = await page.request.get(
		`${fakeOrigin}/__capture/requests?channel=writer&sinceSeq=${sinceSeq}`,
	);
	expect(res.ok()).toBe(true);
	const body = (await res.json()) as CaptureResponse;
	return body.requests;
}

async function clearPresets(page: Page) {
	const listRes = await page.request.get("/api/presets");
	if (!listRes.ok()) return;
	const body = (await listRes.json()) as WritingPresetListResponse;
	for (const preset of body.presets) {
		await page.request.delete(`/api/presets/${encodeURIComponent(preset.id)}`);
	}
}

async function createStoryWithCard(
	page: Page,
	card: unknown,
	extra: Record<string, unknown>,
): Promise<string> {
	const id = `e2e-preset-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	const created = await page.request.post("/api/stories", {
		data: { id, title: `预设故事 ${id}`, ...extra },
	});
	expect(created.ok()).toBeTruthy();
	const imported = await page.request.post(`/api/stories/${id}/import`, {
		data: { card: { format: "json", data: JSON.stringify(card) } },
	});
	expect(imported.ok()).toBeTruthy();
	return id;
}

// 旧「预设库」面板（`preset-library-section`）与「新建故事」弹窗（`new-story-modes`、
// 「选择提示词预设」「角色卡文件」「前往创世工坊 →」）在现行壳里都不存在：
// `packages/web/src` 对 `preset-library-section`、`new-story-modes`、`选择提示词预设`
// 三个字符串零命中。预设库的真实 UI 是 `/assets/presets` 的 `PromptPresetStudio`
// （`data-testid="studio-presets"`，导入、设为默认、删除都在），新建故事的入口是
// 书架的开局预览（`shelfNewStoryTitle` / `shelfNewStorySubmit` / `onboardingStartBtn`），
// 没有角色卡文件选择、没有提示词预设下拉、没有创世工坊链接。
// 本批按接口层覆盖同一份契约：全局预设库 CRUD、设为默认后新建故事自动套用、
// 显式 `applyDefaultPreset: false` 跳过、随卡直传预设、自动放行仅限 media/cdn。
test.describe("全局预设库与新建故事随卡导预设（接口契约）", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
		// 预设是全局资源，跨用例与跨视口共享同一份数据库。上一个用例崩溃时
		// `afterEach` 可能没跑到，残留的同名预设会让「按名字找 id」取到旧记录，
		// 因此进入每个用例前先清空，保证 `presetId` 一定是本用例刚导入的那一条。
		await clearPresets(page);
		// 自动套用默认预设的前置条件：全局插件「经典卡与预设导入」必须启用
		// （`routes-presets.ts:253` 的 `isGlobalPluginEnabled(store, "compat.st-importer")`）。
		const enabled = await page.request.put("/api/plugins/global", {
			data: { switches: { "compat.st-importer": true } },
		});
		expect(enabled.ok()).toBeTruthy();
	});

	test.afterEach(async ({ page }) => {
		await clearPresets(page);
	});

	test("全局预设库 CRUD、设为默认后新建故事自动套用，且可显式切为不使用预设", async ({
		page,
	}) => {
		await page.goto("/assets/presets");
		await expect(page.getByTestId("studio-presets")).toBeVisible();
		await expect(page.getByRole("region", { name: "预设列表" })).toBeVisible();

		// 1. 导入预设 JSON：先注册成功响应等待，再触发文件输入，避免抢在导入完成前读列表。
		const importResponsePromise = page.waitForResponse(
			(response) =>
				response.url().endsWith("/api/presets") &&
				response.request().method() === "POST",
		);
		await page.getByTestId("next-studio-presets-import-input").setInputFiles({
			name: "night-ferry.json",
			mimeType: "application/json",
			buffer: Buffer.from(
				makePresetJson({
					name: "夜航初版",
					temperature: 0.77,
					maxTokens: 2100,
					instruction: "来自全局预设库的专用提示指令。",
				}),
			),
		});
		const importResponse = await importResponsePromise;
		expect(importResponse.status()).toBe(201);
		const created = (await importResponse.json()) as WritingPresetDto;
		expect(created.name).toBe("夜航初版");
		expect(created.summary.promptCount).toBe(2);
		expect(created.summary.temperature).toBe(0.77);
		expect(created.summary.maxTokens).toBe(2100);

		// 导入成功后才允许出现成功提示。
		const successNotice = page.locator(
			'[data-testid="studio-presets"] output.studio-notice:not(.studio-notice-err)',
		);
		await expect(successNotice).toBeVisible();
		await expect(successNotice).toContainText("已导入 1 个写作预设");

		const listRes = await page.request.get("/api/presets");
		expect(listRes.ok()).toBeTruthy();
		const imported = (await listRes.json()) as WritingPresetListResponse;
		const preset = imported.presets.find((item) => item.name === "夜航初版");
		expect(preset).toBeDefined();
		expect(preset?.summary.promptCount).toBe(2);
		expect(preset?.summary.temperature).toBe(0.77);
		expect(preset?.summary.maxTokens).toBe(2100);
		const presetId = preset?.id ?? "";

		// 刷新重开后仍能读回同一预设与摘要。
		await page.reload();
		await expect(page.getByTestId("studio-presets")).toBeVisible();
		await expect(page.getByRole("region", { name: "预设列表" })).toBeVisible();
		const reloadedList = (await (
			await page.request.get("/api/presets")
		).json()) as WritingPresetListResponse;
		const reloadedPreset = reloadedList.presets.find(
			(item) => item.id === presetId,
		);
		expect(reloadedPreset?.name).toBe("夜航初版");
		expect(reloadedPreset?.summary.promptCount).toBe(2);
		expect(reloadedPreset?.summary.temperature).toBe(0.77);
		expect(reloadedPreset?.summary.maxTokens).toBe(2100);

		// 列表里能看到它，且两条提示词（一条启用）。
		const item = page
			.getByRole("region", { name: "预设列表" })
			.getByRole("button", { name: /夜航初版/ })
			.first();
		await expect(item).toContainText("夜航初版");
		await expect(item).toContainText("2 条提示词");

		// 2. 选中后可编辑名称与采样参数：UI 的「保存预设」走 PATCH /api/presets/:id。
		await item.click();
		await expect(page.getByLabel("预设名称")).toHaveValue("夜航初版");
		await page.getByLabel("预设名称").fill("夜航默认预设");
		await page.getByRole("button", { name: "保存预设" }).click();
		await expect
			.poll(async () => {
				const res = await page.request.get("/api/presets");
				const body = (await res.json()) as WritingPresetListResponse;
				return body.presets.find((p) => p.id === presetId)?.name;
			})
			.toBe("夜航默认预设");

		// 3. 设为新建故事默认预设。
		await page.getByRole("button", { name: "设为默认" }).click();
		await expect
			.poll(async () => {
				const res = await page.request.get("/api/presets");
				const body = (await res.json()) as WritingPresetListResponse;
				return body.presets.find((p) => p.id === presetId)?.isDefault;
			})
			.toBe(true);

		// 4. 不传预设参数新建故事：自动套用默认预设。
		const autoStoryId = await createStoryWithCard(page, SAMPLE_CARD, {});
		const autoSettings = (await (
			await page.request.get(`/api/stories/${autoStoryId}/settings`)
		).json()) as StorySettings;
		expect(autoSettings.temperature).toBe(0.77);
		expect(autoSettings.maxTokens).toBe(2100);
		const autoWriting = (await (
			await page.request.get(`/api/stories/${autoStoryId}/writing`)
		).json()) as WritingView;
		expect(autoWriting.preset?.name).toBe("夜航默认预设");
		expect(
			autoWriting.entries.some((entry) =>
				entry.content.includes("来自全局预设库的专用提示指令"),
			),
		).toBe(true);
		const autoReport = (await (
			await page.request.get(
				`/api/stories/${autoStoryId}/writing/preset/report`,
			)
		).json()) as PresetCompatReportView;
		expect(autoReport.report?.presetName).toBe("夜航默认预设");

		// 实际发给本地假渠道的请求必须带启用提示与采样参数，禁用条目不得出现。
		const fakeOrigin = await discoverFakeWriterOrigin(page);
		const autoSeq = await clearCapturedRequests(page, fakeOrigin);
		const autoTurnText = "自动套用预设后的推进输入：核对灯塔年表。";
		await page.goto(`/stories/${autoStoryId}/play`);
		await expect(page.getByTestId("next-play-view")).toBeVisible();
		await sendTurn(page, autoStoryId, autoTurnText);
		const autoCaptured = await fetchCapturedWriterRequests(
			page,
			fakeOrigin,
			autoSeq,
		);
		const autoRequest = autoCaptured.find((request) =>
			capturedRequestText(request).includes(autoTurnText),
		);
		expect(autoRequest).toBeDefined();
		const captured = autoRequest as CapturedLlmRequest;
		expect(captured.temperature).toBe(0.77);
		const rawBody = captured.rawBody as Record<string, unknown>;
		expect(rawBody.temperature).toBe(0.77);
		expect(rawBody.max_completion_tokens).toBe(2100);
		const capturedText = capturedRequestText(captured);
		expect(capturedText).toContain("来自全局预设库的专用提示指令。");
		expect(capturedText).not.toContain("备用内容。");
		expect(JSON.stringify(rawBody)).not.toContain("备用内容。");
		const presetMessageIndex = captured.messages.findIndex((message) =>
			flattenMessageContent(message.content).includes(
				"来自全局预设库的专用提示指令。",
			),
		);
		const userMessageIndex = captured.messages.findIndex(
			(message) =>
				message.role === "user" &&
				flattenMessageContent(message.content).includes(autoTurnText),
		);
		expect(presetMessageIndex).toBeGreaterThanOrEqual(0);
		expect(userMessageIndex).toBeGreaterThan(presetMessageIndex);
		const openingMessageIndex = captured.messages.findIndex((message) =>
			flattenMessageContent(message.content).includes("雾笛响过三声"),
		);
		if (openingMessageIndex >= 0) {
			expect(openingMessageIndex).toBeGreaterThan(presetMessageIndex);
		}

		// 5. 显式 applyDefaultPreset: false：不套用默认预设。
		const skippedStoryId = await createStoryWithCard(page, SAMPLE_CARD, {
			applyDefaultPreset: false,
		});
		const skippedReport = (await (
			await page.request.get(
				`/api/stories/${skippedStoryId}/writing/preset/report`,
			)
		).json()) as PresetCompatReportView;
		expect(skippedReport.report).toBeNull();

		// 隔离：另一个未套用预设的故事，其发往假渠道的请求不包含本预设提示。
		const skippedSeq = await clearCapturedRequests(page, fakeOrigin);
		const isolatedTurnText = "未套用预设的隔离故事推进输入：检查门闩。";
		await page.goto(`/stories/${skippedStoryId}/play`);
		await expect(page.getByTestId("next-play-view")).toBeVisible();
		await sendTurn(page, skippedStoryId, isolatedTurnText);
		const skippedCaptured = await fetchCapturedWriterRequests(
			page,
			fakeOrigin,
			skippedSeq,
		);
		const skippedRequest = skippedCaptured.find((request) =>
			capturedRequestText(request).includes(isolatedTurnText),
		);
		expect(skippedRequest).toBeDefined();
		const skippedText = capturedRequestText(
			skippedRequest as CapturedLlmRequest,
		);
		expect(skippedText).not.toContain("来自全局预设库的专用提示指令。");
		expect(skippedText).not.toContain("备用内容。");

		// 6. 显式指定 presetLibraryId：套用该预设。
		const pinnedStoryId = await createStoryWithCard(page, SAMPLE_CARD, {
			presetLibraryId: presetId,
		});
		const pinnedReport = (await (
			await page.request.get(
				`/api/stories/${pinnedStoryId}/writing/preset/report`,
			)
		).json()) as PresetCompatReportView;
		expect(pinnedReport.report?.presetName).toBe("夜航默认预设");

		// 7. 删除预设：回到空态。
		await page.goto("/assets/presets");
		const deleteItem = page
			.getByRole("region", { name: "预设列表" })
			.getByRole("button", { name: /夜航默认预设/ })
			.first();
		await deleteItem.click();
		await page.getByTestId("next-studio-presets-delete-btn").click();
		await page.getByTestId("next-studio-presets-delete-confirm").click();
		await expect
			.poll(async () => {
				const res = await page.request.get("/api/presets");
				const body = (await res.json()) as WritingPresetListResponse;
				return body.presets.length;
			})
			.toBe(0);
	});

	test("新建故事随卡直传本地预设、勾选自动放行仅限 media/cdn", async ({
		page,
	}) => {
		// 随卡直传预设：presetJson + 卡内前端资源自动放行。
		const presetJson = makePresetJson({
			name: "随卡直传文风",
			temperature: 0.85,
			maxTokens: 2600,
			instruction: "随卡上传的一次性写作指令。",
		});
		const storyId = await createStoryWithCard(page, FRONTEND_CARD, {
			presetJson,
		});
		// 勾选「自动放行」时弹窗调用的就是这个接口：开启原卡沙箱并只放行公共资源域名。
		const trusted = await page.request.post(
			`/api/stories/${storyId}/sandbox/trust-public-assets`,
			{ data: { enableSandbox: true } },
		);
		expect(trusted.ok()).toBeTruthy();

		const writing = (await (
			await page.request.get(`/api/stories/${storyId}/writing`)
		).json()) as WritingView;
		expect(
			writing.entries.some((entry) =>
				entry.content.includes("随卡上传的一次性写作指令"),
			),
		).toBe(true);

		// compat.st-card-sandbox 已启用，且仅放行 media/cdn，不放行 api（I18）。
		const plugins = (await (
			await page.request.get(`/api/stories/${storyId}/plugins`)
		).json()) as StoryPluginsView;
		expect(
			plugins.plugins.find((p) => p.id === "compat.st-card-sandbox")?.enabled,
		).toBe(true);

		const sandbox = (await (
			await page.request.get(`/api/stories/${storyId}/sandbox`)
		).json()) as StorySandboxView;
		expect(sandbox.allowedDomainGroups.media).toContain("img.example.com");
		expect(sandbox.allowedDomainGroups.cdn).toContain("cdn.example.com");
		expect(sandbox.allowedDomainGroups.api).not.toContain("api.example.com");
		expect(sandbox.allowedDomains).not.toContain("api.example.com");

		// 默认不勾选时不自动启用原卡前端：另建一故事确认 I18 默认关闭。
		const plainStoryId = await createStoryWithCard(page, FRONTEND_CARD, {
			presetJson,
		});
		const plainPlugins = (await (
			await page.request.get(`/api/stories/${plainStoryId}/plugins`)
		).json()) as StoryPluginsView;
		expect(
			plainPlugins.plugins.find((p) => p.id === "compat.st-card-sandbox")
				?.enabled,
		).toBeFalsy();

		// 书架的开局预览是新建故事的 UI 入口，创世工坊链接是独立入口。
		await page.goto("/");
		await expect(
			page.getByTestId("next-onboarding-preview-card"),
		).toBeVisible();
		await page.getByTestId("next-shelf-worldsmith-link").click();
		await expect(page).toHaveURL(/\/worldsmith/);
	});

	test("预设提示顺序、禁用条目与采样参数在实际发给假渠道的请求中生效", async ({
		page,
	}) => {
		await page.goto("/assets/presets");
		await expect(page.getByTestId("studio-presets")).toBeVisible();
		const importPromise = page.waitForResponse(
			(response) =>
				response.url().endsWith("/api/presets") &&
				response.request().method() === "POST",
		);
		await page.getByTestId("next-studio-presets-import-input").setInputFiles({
			name: "ordered-preset.json",
			mimeType: "application/json",
			buffer: Buffer.from(makeOrderedPresetJson(), "utf8"),
		});
		const importResponse = await importPromise;
		expect(importResponse.status()).toBe(201);
		const created = (await importResponse.json()) as WritingPresetDto;
		expect(created.summary.promptCount).toBe(3);
		expect(created.summary.enabledPromptCount).toBe(2);
		expect(created.summary.temperature).toBe(0.66);
		expect(created.summary.maxTokens).toBe(1800);
		const setDefault = await page.request.post(
			`/api/presets/${encodeURIComponent(created.id)}/default`,
			{ data: { isDefault: true } },
		);
		expect(setDefault.ok()).toBeTruthy();

		const storyId = await createStoryWithCard(page, SAMPLE_CARD, {});
		const fakeOrigin = await discoverFakeWriterOrigin(page);
		const seq = await clearCapturedRequests(page, fakeOrigin);
		const turnText = "顺序校验推进输入：核对灯塔钟声。";
		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId("next-play-view")).toBeVisible();
		await sendTurn(page, storyId, turnText);
		const captured = await fetchCapturedWriterRequests(page, fakeOrigin, seq);
		const request = captured.find((entry) =>
			capturedRequestText(entry).includes(turnText),
		);
		expect(request).toBeDefined();
		const rawBody = (request as CapturedLlmRequest).rawBody as Record<
			string,
			unknown
		>;
		expect(rawBody.temperature).toBe(0.66);
		expect(rawBody.max_completion_tokens).toBe(1800);
		const text = capturedRequestText(request as CapturedLlmRequest);
		const firstIndex = text.indexOf("【顺序甲】先发送的启用提示。");
		const secondIndex = text.indexOf("【顺序乙】后发送的启用提示。");
		expect(firstIndex).toBeGreaterThanOrEqual(0);
		expect(secondIndex).toBeGreaterThan(firstIndex);
		expect(text).not.toContain("【禁用丙】不得发送的提示。");
		expect(JSON.stringify(rawBody)).not.toContain("【禁用丙】不得发送的提示。");
	});

	test("导入非法预设 JSON 时显示失败提示且不写入预设库", async ({ page }) => {
		await page.goto("/assets/presets");
		await expect(page.getByTestId("studio-presets")).toBeVisible();
		const postRequests: string[] = [];
		page.on("request", (request) => {
			if (
				request.method() === "POST" &&
				request.url().endsWith("/api/presets")
			) {
				postRequests.push(request.url());
			}
		});
		await page.getByTestId("next-studio-presets-import-input").setInputFiles({
			name: "broken-preset.json",
			mimeType: "application/json",
			buffer: Buffer.from("{ not valid json", "utf8"),
		});
		const errorNotice = page.locator(
			'[data-testid="studio-presets"] output.studio-notice-err',
		);
		await expect(errorNotice).toBeVisible();
		await expect(errorNotice).toContainText("导入失败");
		await expect(
			page.locator(
				'[data-testid="studio-presets"] output.studio-notice:not(.studio-notice-err)',
			),
		).toHaveCount(0);
		await expect(page.getByText(/已导入\s*\d+\s*个写作预设/)).toHaveCount(0);
		expect(postRequests).toEqual([]);
		const listRes = await page.request.get("/api/presets");
		expect(listRes.ok()).toBeTruthy();
		const list = (await listRes.json()) as WritingPresetListResponse;
		expect(list.presets).toEqual([]);
	});
});
