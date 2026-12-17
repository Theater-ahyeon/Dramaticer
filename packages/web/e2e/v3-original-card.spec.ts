import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	expectNoHorizontalOverflow,
	login,
	openTopbarMore,
	pathNodeCount,
} from "./helpers";
import { openWorkbenchTab } from "./workbench-helpers";

const CARD_PATH = join(
	import.meta.dirname,
	"fixtures",
	"tide-post-edition2",
	"tide-post.v3.json",
);
const PRESET_PATH = join(
	import.meta.dirname,
	"fixtures",
	"tide-post-edition2",
	"tide-post.preset.json",
);

const PRESET_NAME = "回澜短笺";
const CARD_NAME = "岑秋｜回澜邮局";
const BOOKMARK_PATH = ["mvu", "回澜邮局", "书签"] as const;
const OPTION_AUDIO = "听潮钟";
const OPTION_WATERMARK = "验水印";
const MESSAGE_AUDIO =
	"“先别盖章。”我把手按在柜台上，听逆潮钟的第二声从哪儿传来。";
const MESSAGE_WATERMARK =
	"我没拆信，只把它举到灯下。“岑秋，帮我看看这枚鸥羽水印。”";

const PROMPT_MAIN = "从来客刚才的动作写起";
const PROMPT_DETAIL = "让手边的一件物品参与回应";
const PROMPT_DISABLED = "每轮末尾播报邮路积分和排行榜";
const DEPTH_PROMPT = "岑秋只回应玩家已做的动作";

const WORLDBOOK_PROBES = [
	{
		name: "纸坊的暗记",
		keys: ["鸥羽水印", "验纸"],
		snippet: "鸥羽有七道缺口",
	},
	{
		name: "水下的钟",
		keys: ["逆潮钟", "第二声"],
		snippet: "逆潮钟的第二声来自水下的旧钟楼",
	},
	{
		name: "退件规则",
		keys: ["退件簿", "退件章"],
		snippet: "退件簿第九页订着一张褪色的小票",
	},
	{
		name: "签收联",
		keys: ["拓印", "拓出", "拓下", "擦过纸背", "描出笔痕"],
		snippet: "用铅笔侧锋擦过纸背露出的笔迹",
	},
	{
		name: "迟到的船",
		keys: ["岑遥", "旧邮路", "打听你哥哥"],
		snippet: "岑遥最后一趟走的是从盐仓到旧钟楼的水路",
	},
	{
		name: "候船棚",
		keys: ["查看盆底", "捞起信", "把信捞", "端起盆"],
		snippet: "蓝盆底部的白斑是渡口旧漆",
	},
	{
		name: "告示背面",
		keys: ["翻看告示", "告示背面", "揭下告示", "翻过告示"],
		snippet: "告示背面留有旧局长的笔迹",
	},
] as const;

interface CapturedMessage {
	readonly role: string;
	readonly content: unknown;
}

interface CapturedLlmRequest {
	readonly seq: number;
	readonly channel: string;
	readonly path: string;
	readonly messages: readonly CapturedMessage[];
	readonly rawBody: unknown;
}

interface CaptureResponse {
	readonly latestSeq: number;
	readonly requests: readonly CapturedLlmRequest[];
}

interface StoryPathView {
	readonly headNodeId: string;
	readonly nodes: readonly {
		readonly id: string;
		readonly role: string;
		readonly raw: string;
	}[];
}

interface RequestSummary {
	readonly seq: number;
	readonly sampling: Readonly<Record<string, unknown>>;
	readonly messageRoles: readonly string[];
	readonly presetPromptOrder: {
		readonly mainIndex: number;
		readonly detailIndex: number;
		readonly disabledIndex: number;
		readonly orderCorrect: boolean;
	};
	readonly depthPrompt: {
		readonly present: boolean;
		readonly messageIndex: number;
		readonly role: string | null;
	};
	readonly worldbook: readonly {
		readonly name: string;
		readonly present: boolean;
		readonly messageIndex: number;
		readonly role: string | null;
		readonly keyInVisibleText: boolean;
		readonly matchedKeys: readonly string[];
	}[];
	readonly bookmarkInContext: boolean;
	readonly visibleText: string;
}

function flattenMessageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) =>
			typeof part === "object" && part !== null && "text" in part
				? String(part.text)
				: "",
		)
		.join("");
}

function messageTexts(request: CapturedLlmRequest): string[] {
	return request.messages.map((message) => flattenMessageText(message.content));
}

function fullText(request: CapturedLlmRequest): string {
	return messageTexts(request).join("\n");
}

function findMessageIndex(texts: readonly string[], needle: string): number {
	return texts.findIndex((text) => text.includes(needle));
}

function summarizeRequest(
	request: CapturedLlmRequest,
	visibleText: string,
): RequestSummary {
	const texts = messageTexts(request);
	const raw = request.rawBody as Record<string, unknown>;
	const mainIndex = findMessageIndex(texts, PROMPT_MAIN);
	const detailIndex = findMessageIndex(texts, PROMPT_DETAIL);
	const disabledIndex = findMessageIndex(texts, PROMPT_DISABLED);
	const depthIndex = findMessageIndex(texts, DEPTH_PROMPT);
	const depthRole =
		depthIndex >= 0 ? (request.messages[depthIndex]?.role ?? null) : null;
	return {
		seq: request.seq,
		sampling: {
			temperature: raw.temperature,
			top_p: raw.top_p,
			max_completion_tokens: raw.max_completion_tokens,
			max_tokens: raw.max_tokens,
			presence_penalty: raw.presence_penalty,
			frequency_penalty: raw.frequency_penalty,
			model: raw.model,
		},
		messageRoles: request.messages.map((message) => message.role),
		presetPromptOrder: {
			mainIndex,
			detailIndex,
			disabledIndex,
			orderCorrect:
				mainIndex >= 0 && detailIndex > mainIndex && disabledIndex === -1,
		},
		depthPrompt: {
			present: depthIndex >= 0,
			messageIndex: depthIndex,
			role: depthRole,
		},
		worldbook: WORLDBOOK_PROBES.map((probe) => {
			const idx = findMessageIndex(texts, probe.snippet);
			const matchedKeys = probe.keys.filter((key) => visibleText.includes(key));
			return {
				name: probe.name,
				present: idx >= 0,
				messageIndex: idx,
				role: idx >= 0 ? (request.messages[idx]?.role ?? null) : null,
				keyInVisibleText: matchedKeys.length > 0,
				matchedKeys,
			};
		}),
		bookmarkInContext: /"书签"\s*:\s*"听潮钟"|书签[^\n]{0,12}听潮钟/.test(
			texts.join("\n"),
		),
		visibleText,
	};
}

async function screenshot(
	page: Page,
	project: string,
	step: string,
	screensDir: string,
): Promise<void> {
	mkdirSync(screensDir, { recursive: true });
	await page.screenshot({
		path: join(screensDir, `${project}-${step}.png`),
		fullPage: true,
	});
}

async function fakeWriterOrigin(page: Page): Promise<string> {
	const res = await page.request.get("/api/channels");
	expect(res.ok()).toBeTruthy();
	const body = (await res.json()) as {
		readonly channels: readonly {
			readonly id: string;
			readonly baseUrl: string;
		}[];
	};
	const writer = body.channels.find((channel) => channel.id === "writer");
	if (writer === undefined) throw new Error("没有找到合成 writer 渠道");
	return new URL(writer.baseUrl).origin;
}

async function clearCapturedRequests(
	page: Page,
	fakeOrigin: string,
): Promise<number> {
	const res = await page.request.delete(`${fakeOrigin}/__capture/requests`);
	expect(res.ok()).toBeTruthy();
	const body = (await res.json()) as {
		readonly cleared: boolean;
		readonly latestSeq: number;
	};
	expect(body.cleared).toBe(true);
	return body.latestSeq;
}

async function capturedWriterRequests(
	page: Page,
	fakeOrigin: string,
	sinceSeq: number,
): Promise<readonly CapturedLlmRequest[]> {
	const res = await page.request.get(
		`${fakeOrigin}/__capture/requests?channel=writer&sinceSeq=${sinceSeq}`,
	);
	expect(res.ok()).toBeTruthy();
	const body = (await res.json()) as CaptureResponse;
	return body.requests;
}

async function storyPath(page: Page, storyId: string): Promise<StoryPathView> {
	const res = await page.request.get(`/api/stories/${storyId}/path`);
	expect(res.ok()).toBeTruthy();
	return (await res.json()) as StoryPathView;
}

async function readBookmarkValue(
	page: Page,
	storyId: string,
	nodeId: string,
): Promise<unknown> {
	const query = new URLSearchParams({
		nodeId,
		path: JSON.stringify(BOOKMARK_PATH),
	});
	const res = await page.request.get(
		`/api/stories/${storyId}/sandbox/state?${query.toString()}`,
	);
	expect(res.ok()).toBeTruthy();
	return ((await res.json()) as { readonly value: unknown }).value;
}

async function rejectionTargets(
	page: Page,
	storyId: string,
): Promise<readonly string[]> {
	const res = await page.request.get(
		`/api/stories/${storyId}/sandbox/rejections`,
	);
	expect(res.ok()).toBeTruthy();
	const body = (await res.json()) as {
		readonly rejections: readonly {
			readonly kind: string;
			readonly target: string;
		}[];
	};
	return body.rejections.map((item) => `${item.kind}:${item.target}`);
}

async function ensureCardPanelOpen(
	page: Page,
	isMobile: boolean,
): Promise<void> {
	const portal = page.getByTestId("story-sandbox-host");
	const className = (await portal.getAttribute("class")) ?? "";
	if (!className.includes("open")) {
		if (isMobile) {
			const popover = page.getByTestId(NEXT_TESTIDS.topbarMorePopover);
			if (!(await popover.isVisible().catch(() => false))) {
				await page.getByTestId(NEXT_TESTIDS.topbarMoreBtn).click();
			}
			await expect(popover).toBeVisible();
		}
		await page.getByTestId(NEXT_TESTIDS.heavyCardToggleBtn).click();
	}
	await expect(portal).toHaveClass(/open/);
	const frame = page.frameLocator('iframe[title="故事级原卡交互沙箱"]');
	await expect(frame.locator("#tide-post")).toBeVisible({ timeout: 15_000 });
}

async function closeCardPanel(page: Page): Promise<void> {
	const portal = page.getByTestId("story-sandbox-host");
	const className = (await portal.getAttribute("class")) ?? "";
	if (!className.includes("open")) return;
	await portal.getByRole("button", { name: "收起" }).click();
	await expect(portal).not.toHaveClass(/open/);
}

async function importPresetViaUi(page: Page): Promise<void> {
	await page.goto("/assets/presets");
	await expect(page.getByTestId("studio-presets")).toBeVisible();
	const list = page.getByRole("region", { name: "预设列表" });
	await expect(list).toBeVisible();
	const stale = list.getByRole("button", { name: /回澜短笺/ }).first();
	if ((await stale.count()) > 0) {
		await stale.click();
		await page.getByTestId(NEXT_TESTIDS.studioPresetsDeleteBtn).click();
		await page.getByTestId(NEXT_TESTIDS.studioPresetsDeleteConfirm).click();
		await expect(stale).toHaveCount(0);
	}
	const importResponsePromise = page.waitForResponse(
		(response) =>
			response.url().endsWith("/api/presets") &&
			response.request().method() === "POST",
	);
	await page.getByTestId(NEXT_TESTIDS.studioPresetsImportInput).setInputFiles({
		name: "tide-post.preset.json",
		mimeType: "application/json",
		buffer: readFileSync(PRESET_PATH),
	});
	const importResponse = await importResponsePromise;
	expect(importResponse.status()).toBe(201);
	const created = (await importResponse.json()) as {
		readonly name: string;
		readonly summary: {
			readonly promptCount: number;
			readonly temperature: number;
			readonly maxTokens: number;
		};
	};
	expect(created.name).toBe(PRESET_NAME);
	expect(created.summary.temperature).toBe(0.72);
	expect(created.summary.maxTokens).toBe(1200);
	const successNotice = page.locator(
		'[data-testid="studio-presets"] output.studio-notice:not(.studio-notice-err)',
	);
	await expect(successNotice).toBeVisible();
	await expect(successNotice).toContainText("已导入 1 个写作预设");
}

test.beforeEach(async ({ page }) => {
	await login(page);
});

test("回澜邮局第二版：书架导入、预设应用、原卡权限与常驻宿主完整联验", async ({
	page,
}, testInfo) => {
	const project = testInfo.project.name;
	const isMobile = project === "mobile";
	const outDir = testInfo.outputPath();
	const screensDir = join(outDir, "screens");
	mkdirSync(screensDir, { recursive: true });
	const pageErrors: string[] = [];
	page.on("pageerror", (error) => pageErrors.push(error.message));

	const fakeOrigin = await fakeWriterOrigin(page);

	// 1. 预设通过真实页面导入，随后从书架选择 JSON 卡导入。
	await importPresetViaUi(page);
	await screenshot(page, project, "01-preset-imported", screensDir);

	await page.goto("/");
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	const importCardPromise = page.waitForResponse(
		(response) =>
			response.url().endsWith("/api/stories/from-card") &&
			response.request().method() === "POST",
	);
	await page.getByTestId(NEXT_TESTIDS.shelfImportInput).setInputFiles({
		name: "tide-post.v3.json",
		mimeType: "application/json",
		buffer: readFileSync(CARD_PATH),
	});
	const importCardResponse = await importCardPromise;
	expect(importCardResponse.ok()).toBeTruthy();
	const imported = (await importCardResponse.json()) as {
		readonly story: { readonly id: string; readonly title: string };
		readonly cardName: string;
	};
	const storyId = imported.story.id;
	expect(storyId.length).toBeGreaterThan(0);
	expect(imported.cardName).toBe(CARD_NAME);
	await page.waitForURL(/\/stories\/[^/]+\/play/);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await expect(page.getByText(`已导入角色卡「${CARD_NAME}」`)).toBeVisible({
		timeout: 15_000,
	});
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
		"回澜夜邮",
	);
	await screenshot(page, project, "02-card-imported", screensDir);
	await expectNoHorizontalOverflow(page);

	// 2. 通过顶栏运行配置应用预设。
	if (isMobile) {
		const more = await openTopbarMore(page);
		const capsuleBtn = more.getByTestId(NEXT_TESTIDS.topbarCapsuleBtn);
		await expect(capsuleBtn).toContainText("模型与预设");
		await expect(capsuleBtn).toHaveAttribute("title", /温度 .*人设/);
		await capsuleBtn.click();
		await expect(page.getByTestId(NEXT_TESTIDS.topbarMorePopover)).toHaveCount(
			0,
		);
	} else {
		const capsuleBtn = page.getByTestId(NEXT_TESTIDS.topbarCapsuleBtn);
		await expect(capsuleBtn).toContainText("模型与预设");
		await expect(capsuleBtn).toHaveAttribute("title", /温度 .*人设/);
		await capsuleBtn.click();
	}
	await expect(
		page.getByTestId(NEXT_TESTIDS.topbarCapsulePopover),
	).toBeVisible();
	const presetSelect = page.getByTestId(NEXT_TESTIDS.capsulePresetSelect);
	await expect(presetSelect).toBeEnabled();
	await presetSelect.selectOption({ label: PRESET_NAME });
	const applyResponsePromise = page.waitForResponse(
		(response) =>
			response.url().endsWith(`/api/stories/${storyId}/writing/preset`) &&
			response.request().method() === "POST",
	);
	await page.getByTestId(NEXT_TESTIDS.capsulePresetApplyBtn).click();
	const applyResponse = await applyResponsePromise;
	expect(applyResponse.status()).toBe(200);
	await expect(
		page.getByText(`已套用写作预设「${PRESET_NAME}」`),
	).toBeVisible();
	await screenshot(page, project, "03-preset-applied", screensDir);
	await page
		.getByTestId(NEXT_TESTIDS.topbarCapsulePopover)
		.getByRole("button", { name: "关闭", exact: true })
		.click();

	// 3. 检视器切换酒馆全兼容，并定位原卡权限。
	await openWorkbenchTab(page, "inspector");
	const diagnostics = page.getByTestId(NEXT_TESTIDS.workbenchDiagnosticsCard);
	await expect(diagnostics).toBeVisible();
	const fullCompatBtn = page.getByTestId(
		`${NEXT_TESTIDS.diagnosticsProfileBtnPrefix}st-full-compat`,
	);
	await expect(fullCompatBtn).toBeVisible();
	await expect(fullCompatBtn).toContainText("酒馆全兼容");
	if ((await fullCompatBtn.getAttribute("aria-pressed")) !== "true") {
		const profileResponsePromise = page.waitForResponse(
			(response) =>
				response
					.url()
					.endsWith(`/api/stories/${storyId}/diagnostics/profile`) &&
				response.request().method() === "PUT",
		);
		await fullCompatBtn.click();
		const profileResponse = await profileResponsePromise;
		expect(profileResponse.ok()).toBeTruthy();
	}
	await expect(fullCompatBtn).toHaveAttribute("aria-pressed", "true");
	await expect(diagnostics).toContainText("当前档位：酒馆全兼容");
	const permissions = page.getByRole("region", { name: "原卡权限" });
	await expect(permissions).toBeVisible();
	const writeBox = permissions.getByLabel("修改角色状态与变量");
	const sendBox = permissions.getByLabel("代发对话消息");
	await expect(writeBox).toBeVisible();
	await expect(sendBox).toBeVisible();
	await expect(writeBox).not.toBeChecked();
	await expect(sendBox).not.toBeChecked();
	for (const label of [
		"修改或新增对话楼层",
		"修改世界书设定",
		"后台静默调用模型",
	]) {
		await expect(permissions.getByLabel(label)).not.toBeChecked();
	}
	await screenshot(
		page,
		project,
		"04-inspector-full-compat-permissions",
		screensDir,
	);
	await expectNoHorizontalOverflow(page);
	await page.getByTestId(NEXT_TESTIDS.workbenchCloseBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.workbench)).toHaveCount(0);

	// 4. 打开常驻原卡宿主：未授权写入/发送被拒，填入只写草稿。
	await ensureCardPanelOpen(page, isMobile);
	const frame = page.frameLocator('iframe[title="故事级原卡交互沙箱"]');
	const status = frame.locator("[role=status]");
	const mark = frame.locator("#tide-mark");
	await expect(mark).toHaveText("本页还没有书签");
	await screenshot(page, project, "05-panel-open", screensDir);
	await frame.getByRole("button", { name: OPTION_AUDIO, exact: true }).click();
	await expect(frame.locator(".quote")).toHaveText(MESSAGE_AUDIO);

	const seqBeforeDenied = await clearCapturedRequests(page, fakeOrigin);
	const nodesBeforeDenied = await pathNodeCount(page, storyId);
	await frame.getByRole("button", { name: "记下书签" }).click();
	await expect(status).toHaveText("未能更改书签。请检查本故事的变量写入权限。");
	await expect(mark).toHaveText("本页还没有书签");
	await expect
		.poll(() => rejectionTargets(page, storyId), { timeout: 15_000 })
		.toEqual(expect.arrayContaining(["bridge:writeState"]));
	const currentPath = await storyPath(page, storyId);
	expect(
		await readBookmarkValue(page, storyId, currentPath.headNodeId),
	).toBeNull();
	await screenshot(page, project, "06-write-state-denied", screensDir);

	await frame.getByRole("button", { name: "直接发送" }).click();
	await expect(status).toHaveText(
		"未能发送。可以改用填入草稿，或检查发送权限。",
	);
	await expect
		.poll(() => rejectionTargets(page, storyId), { timeout: 15_000 })
		.toEqual(expect.arrayContaining(["bridge:sendMessage"]));
	expect(await pathNodeCount(page, storyId)).toBe(nodesBeforeDenied);
	expect(
		await capturedWriterRequests(page, fakeOrigin, seqBeforeDenied),
	).toEqual([]);
	await screenshot(page, project, "07-send-denied", screensDir);

	await frame.getByRole("button", { name: "填入草稿" }).click();
	await expect(status).toHaveText("已填入草稿，可以收起面板后修改。");
	expect(await pathNodeCount(page, storyId)).toBe(nodesBeforeDenied);
	expect(
		await capturedWriterRequests(page, fakeOrigin, seqBeforeDenied),
	).toEqual([]);
	await screenshot(page, project, "08-fill-draft-inside-panel", screensDir);
	await closeCardPanel(page);
	await expect(page.getByTestId(NEXT_TESTIDS.composerTextarea)).toHaveValue(
		MESSAGE_AUDIO,
	);
	await screenshot(page, project, "09-draft-in-composer", screensDir);
	await expectNoHorizontalOverflow(page);

	// 5. 通过检视器权限复选框手动开启写变量与发送。
	await openWorkbenchTab(page, "inspector");
	await expect(permissions).toBeVisible();
	await expect(writeBox).not.toBeChecked();
	await expect(sendBox).not.toBeChecked();
	const grantWriteCapability = page.waitForResponse(
		(response) =>
			response.url().endsWith(`/api/stories/${storyId}/sandbox/capabilities`) &&
			response.request().method() === "POST",
	);
	const grantWriteHost = page.waitForResponse(
		(response) =>
			response.url().endsWith(`/api/stories/${storyId}/sandbox/host`) &&
			response.request().method() === "GET",
	);
	await writeBox.click();
	expect((await grantWriteCapability).ok()).toBeTruthy();
	expect((await grantWriteHost).ok()).toBeTruthy();
	await expect(writeBox).toBeChecked();
	const grantSendCapability = page.waitForResponse(
		(response) =>
			response.url().endsWith(`/api/stories/${storyId}/sandbox/capabilities`) &&
			response.request().method() === "POST",
	);
	const grantSendHost = page.waitForResponse(
		(response) =>
			response.url().endsWith(`/api/stories/${storyId}/sandbox/host`) &&
			response.request().method() === "GET",
	);
	await sendBox.click();
	expect((await grantSendCapability).ok()).toBeTruthy();
	expect((await grantSendHost).ok()).toBeTruthy();
	await expect(sendBox).toBeChecked();
	for (const label of [
		"修改或新增对话楼层",
		"修改世界书设定",
		"后台静默调用模型",
	]) {
		await expect(permissions.getByLabel(label)).not.toBeChecked();
	}
	await screenshot(page, project, "10-permissions-granted", screensDir);
	await page.getByTestId(NEXT_TESTIDS.workbenchCloseBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.workbench)).toHaveCount(0);

	// 6. 授权后写入书签并直接发送恰好一轮。
	await ensureCardPanelOpen(page, isMobile);
	await expect(mark).toHaveText("本页还没有书签");
	await frame.getByRole("button", { name: OPTION_AUDIO, exact: true }).click();
	await expect(frame.locator(".quote")).toHaveText(MESSAGE_AUDIO);
	const seqBeforeFirstSend = await clearCapturedRequests(page, fakeOrigin);
	const nodesBeforeFirstSend = await pathNodeCount(page, storyId);
	await frame.getByRole("button", { name: "记下书签" }).click();
	await expect(status).toHaveText("书签已记下，没有发送消息。");
	await expect(mark).toHaveText(`本页书签 · ${OPTION_AUDIO}`);
	const path = await storyPath(page, storyId);
	expect(await readBookmarkValue(page, storyId, path.headNodeId)).toBe(
		OPTION_AUDIO,
	);
	expect(
		await capturedWriterRequests(page, fakeOrigin, seqBeforeFirstSend),
	).toEqual([]);
	expect(await pathNodeCount(page, storyId)).toBe(nodesBeforeFirstSend);
	await screenshot(page, project, "11-bookmark-saved", screensDir);

	await frame.getByRole("button", { name: "直接发送" }).click();
	await expect
		.poll(() => pathNodeCount(page, storyId), { timeout: 60_000 })
		.toBe(nodesBeforeFirstSend + 2);
	await expect(page.getByTestId(NEXT_TESTIDS.composerSendBtn)).toBeEnabled({
		timeout: 60_000,
	});
	await expect
		.poll(
			async () => {
				const list = await capturedWriterRequests(
					page,
					fakeOrigin,
					seqBeforeFirstSend,
				);
				return list.length;
			},
			{ timeout: 30_000 },
		)
		.toBe(1);
	const firstRequests = await capturedWriterRequests(
		page,
		fakeOrigin,
		seqBeforeFirstSend,
	);
	expect(firstRequests).toHaveLength(1);
	const firstRequest = firstRequests[0] as CapturedLlmRequest;
	const firstRaw = firstRequest.rawBody as Record<string, unknown>;
	expect(firstRaw.temperature).toBe(0.72);
	expect(firstRaw.top_p).toBe(0.9);
	expect(firstRaw.max_completion_tokens ?? firstRaw.max_tokens).toBe(1200);
	const firstText = fullText(firstRequest);
	expect(firstText).toContain(MESSAGE_AUDIO);
	expect(firstText).toContain(PROMPT_MAIN);
	expect(firstText).toContain(PROMPT_DETAIL);
	expect(firstText.indexOf(PROMPT_MAIN)).toBeLessThan(
		firstText.indexOf(PROMPT_DETAIL),
	);
	expect(firstText).not.toContain(PROMPT_DISABLED);
	const pathAfterFirst = await storyPath(page, storyId);
	expect(pathAfterFirst.nodes.length).toBe(nodesBeforeFirstSend + 2);
	expect(
		pathAfterFirst.nodes.filter((node) => node.role === "user").length,
	).toBe(1);
	expect(
		await readBookmarkValue(page, storyId, pathAfterFirst.headNodeId),
	).toBe(OPTION_AUDIO);
	await screenshot(page, project, "12-first-turn-complete", screensDir);

	// 7. 离开书架，从书架重开并刷新；书签可读回，下一轮仍带原书签。
	await closeCardPanel(page);
	await page.getByTestId(NEXT_TESTIDS.navShelf).click();
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	const reopenStory = page.getByTestId(
		`${NEXT_TESTIDS.shelfStoryOpenPrefix}${storyId}`,
	);
	await expect(reopenStory).toBeVisible();
	await screenshot(page, project, "13-shelf-after-leave", screensDir);
	await reopenStory.click();
	await expect(page).toHaveURL(new RegExp(`/stories/${storyId}/play`));
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await page.reload();
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
		MESSAGE_AUDIO,
	);
	await screenshot(page, project, "14-story-reloaded", screensDir);

	await ensureCardPanelOpen(page, isMobile);
	await expect(frame.locator("#tide-mark")).toHaveText(
		`本页书签 · ${OPTION_AUDIO}`,
	);
	await screenshot(page, project, "15-panel-reopened-bookmark", screensDir);

	const seqBeforeSecondSend = await clearCapturedRequests(page, fakeOrigin);
	const nodesBeforeSecondSend = await pathNodeCount(page, storyId);
	await frame.getByRole("button", { name: /^\s*✓?\s*验水印$/ }).click();
	await expect(frame.locator(".quote")).toHaveText(MESSAGE_WATERMARK);
	await frame.getByRole("button", { name: "直接发送" }).click();
	await expect
		.poll(() => pathNodeCount(page, storyId), { timeout: 60_000 })
		.toBe(nodesBeforeSecondSend + 2);
	await expect(page.getByTestId(NEXT_TESTIDS.composerSendBtn)).toBeEnabled({
		timeout: 60_000,
	});
	await expect
		.poll(
			async () => {
				const list = await capturedWriterRequests(
					page,
					fakeOrigin,
					seqBeforeSecondSend,
				);
				return list.length;
			},
			{ timeout: 30_000 },
		)
		.toBe(1);
	const secondRequests = await capturedWriterRequests(
		page,
		fakeOrigin,
		seqBeforeSecondSend,
	);
	expect(secondRequests).toHaveLength(1);
	const secondRequest = secondRequests[0] as CapturedLlmRequest;
	const secondRaw = secondRequest.rawBody as Record<string, unknown>;
	expect(secondRaw.temperature).toBe(0.72);
	expect(secondRaw.top_p).toBe(0.9);
	expect(secondRaw.max_completion_tokens ?? secondRaw.max_tokens).toBe(1200);
	const secondText = fullText(secondRequest);
	expect(secondText).toContain(MESSAGE_WATERMARK);
	expect(secondText).toMatch(/"书签"\s*:\s*"听潮钟"|书签[^\n]{0,12}听潮钟/);
	expect(secondText).toContain(PROMPT_MAIN);
	expect(secondText).toContain(PROMPT_DETAIL);
	expect(secondText.indexOf(PROMPT_MAIN)).toBeLessThan(
		secondText.indexOf(PROMPT_DETAIL),
	);
	expect(secondText).not.toContain(PROMPT_DISABLED);
	const pathAfterSecond = await storyPath(page, storyId);
	expect(pathAfterSecond.nodes.length).toBe(nodesBeforeSecondSend + 2);
	expect(
		await readBookmarkValue(page, storyId, pathAfterSecond.headNodeId),
	).toBe(OPTION_AUDIO);
	await screenshot(page, project, "16-second-turn-complete", screensDir);

	// 记录本轮两次出站请求的顺序、采样、世界书与提示词细节。
	const visibleText = await page
		.getByTestId(NEXT_TESTIDS.floorList)
		.innerText();
	const captureSummary = {
		project,
		storyId,
		cardName: imported.cardName,
		presetName: PRESET_NAME,
		firstTurn: summarizeRequest(firstRequest, visibleText),
		secondTurn: summarizeRequest(secondRequest, visibleText),
	};
	writeFileSync(
		join(outDir, `capture-${project}.json`),
		JSON.stringify(captureSummary, null, 2),
		"utf8",
	);

	// 8. 只撤回写变量权限：发送权限仍保留，但再次写入被拒。
	await closeCardPanel(page);
	await openWorkbenchTab(page, "inspector");
	await expect(permissions).toBeVisible();
	await expect(writeBox).toBeChecked();
	await expect(sendBox).toBeChecked();
	const revokeWriteCapability = page.waitForResponse(
		(response) =>
			response.url().endsWith(`/api/stories/${storyId}/sandbox/capabilities`) &&
			response.request().method() === "POST",
	);
	const revokeWriteHost = page.waitForResponse(
		(response) =>
			response.url().endsWith(`/api/stories/${storyId}/sandbox/host`) &&
			response.request().method() === "GET",
	);
	await writeBox.click();
	expect((await revokeWriteCapability).ok()).toBeTruthy();
	expect((await revokeWriteHost).ok()).toBeTruthy();
	await expect(writeBox).not.toBeChecked();
	await expect(sendBox).toBeChecked();
	await screenshot(page, project, "17-write-permission-revoked", screensDir);
	await page.getByTestId(NEXT_TESTIDS.workbenchCloseBtn).click();
	await expect(page.getByTestId(NEXT_TESTIDS.workbench)).toHaveCount(0);

	await ensureCardPanelOpen(page, isMobile);
	await expect(frame.locator("#tide-mark")).toHaveText(
		`本页书签 · ${OPTION_AUDIO}`,
	);
	const seqBeforeRevokedWrite = await clearCapturedRequests(page, fakeOrigin);
	const nodesBeforeRevokedWrite = await pathNodeCount(page, storyId);
	await frame.getByRole("button", { name: /^\s*✓?\s*验水印$/ }).click();
	await frame.getByRole("button", { name: "记下书签" }).click();
	await expect(frame.locator("[role=status]")).toHaveText(
		"未能更改书签。请检查本故事的变量写入权限。",
	);
	await expect(frame.locator("#tide-mark")).toHaveText(
		`本页书签 · ${OPTION_AUDIO}`,
	);
	const pathAfterRevokedWrite = await storyPath(page, storyId);
	expect(
		await readBookmarkValue(page, storyId, pathAfterRevokedWrite.headNodeId),
	).toBe(OPTION_AUDIO);
	expect(await pathNodeCount(page, storyId)).toBe(nodesBeforeRevokedWrite);
	expect(
		await capturedWriterRequests(page, fakeOrigin, seqBeforeRevokedWrite),
	).toEqual([]);
	await screenshot(page, project, "18-write-after-revoke-denied", screensDir);
	await expectNoHorizontalOverflow(page);
	expect(pageErrors).toEqual([]);
});
