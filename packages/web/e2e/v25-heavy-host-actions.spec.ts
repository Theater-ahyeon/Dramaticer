import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { expectNoHorizontalOverflow, login } from "./helpers";

/**
 * 合成安全卡：没有外部资源；按钮由卡自己的酒馆助手脚本渲染进常驻宿主根节点，
 * 实际点击后才通过沙箱桥梁填入草稿、发送一轮或安排离开后的延迟写入。
 */
const HOST_ACTION_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "常驻重卡宿主安全合成卡",
		description: "仅用于验证常驻宿主按钮：填入草稿、发送一轮、离开后不写入。",
		first_mes: "常驻重卡宿主按钮合成开场。",
		extensions: {
			tavern_helper: {
				scripts: [
					{
						id: "host-action-buttons",
						name: "宿主按钮脚本",
						enabled: true,
						type: "script",
						info: "",
						button: {},
						data: {},
						content: [
							"(function () {",
							'  document.addEventListener("DOMContentLoaded", function () {',
							'  var root = document.getElementById("st-host-root");',
							'  if (!root || document.getElementById("host-action-panel")) return;',
							'  var panel = document.createElement("div");',
							'  panel.id = "host-action-panel";',
							"  panel.innerHTML = [",
							"    '<p id=\"host-action-title\">常驻宿主安全合成按钮</p>',",
							'    \'<button id="host-fill-btn" type="button">填入草稿</button>\',',
							'    \'<button id="host-send-btn" type="button">发送一轮</button>\',',
							'    \'<button id="host-delayed-btn" type="button">离开后延迟发送</button>\',',
							"    '<p id=\"host-loaded-var\">未载入变量</p>',",
							"    '<p id=\"host-action-status\">待命</p>'",
							"  ].join('');",
							"  root.appendChild(panel);",
							'  var status = panel.querySelector("#host-action-status");',
							"  var loaded = null;",
							'  try { loaded = localStorage.getItem("host-button-var"); } catch (error) {}',
							'  var loadedEl = panel.querySelector("#host-loaded-var");',
							'  if (loadedEl && loaded) loadedEl.textContent = "已载入变量：" + loaded;',
							"  var setStatus = function (text) {",
							"    if (status) status.textContent = text;",
							"  };",
							'  var fill = panel.querySelector("#host-fill-btn");',
							'  fill.addEventListener("click", function () {',
							'    setStatus("fill-clicked");',
							'    window.dramaticerBridge.fillInput("宿主按钮填写的草稿").then(',
							'      function () { setStatus("fill-ok"); },',
							'      function (error) { setStatus("fill-error:" + (error && error.message || error)); }',
							"    );",
							"  });",
							'  var send = panel.querySelector("#host-send-btn");',
							'  send.addEventListener("click", function () {',
							'    setStatus("send-clicked");',
							'    try { localStorage.setItem("host-button-var", "发送已点"); } catch (error) {}',
							'    try { insertOrAssignVariable("宿主按钮变量", "发送已点"); } catch (error) {}',
							'    window.dramaticerBridge.sendMessage("宿主按钮发送的一轮").then(',
							'      function () { setStatus("send-ok"); },',
							'      function (error) { setStatus("send-error:" + (error && error.message || error)); }',
							"    );",
							"  });",
							'  var delayed = panel.querySelector("#host-delayed-btn");',
							'  delayed.addEventListener("click", function () {',
							'    setStatus("delayed-armed");',
							"    setTimeout(function () {",
							'      window.dramaticerBridge.sendMessage("离开后不应写入").catch(function () {});',
							"    }, 1500);",
							"  });",
							"  }, { once: true });",
							"})();",
						].join("\n"),
					},
				],
			},
		},
	},
};

interface CapturedMessage {
	readonly role: string;
	readonly content: unknown;
}

interface CapturedLlmRequest {
	readonly seq: number;
	readonly channel: "writer" | "background";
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

function flattenMessageText(content: unknown): string {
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

function flattenMessages(request: CapturedLlmRequest): string {
	return request.messages
		.map(
			(message) => `[${message.role}] ${flattenMessageText(message.content)}`,
		)
		.join("\n");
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

async function readMvuValue(
	page: Page,
	storyId: string,
	nodeId: string,
	path: readonly string[],
): Promise<unknown> {
	const query = new URLSearchParams({
		nodeId,
		path: JSON.stringify(path),
	});
	const res = await page.request.get(
		`/api/stories/${storyId}/sandbox/state?${query.toString()}`,
	);
	expect(res.ok()).toBeTruthy();
	return ((await res.json()) as { readonly value: unknown }).value;
}

async function sandboxStorageValue(
	page: Page,
	storyId: string,
	key: string,
): Promise<string | undefined> {
	const res = await page.request.get(`/api/stories/${storyId}/sandbox/storage`);
	expect(res.ok()).toBeTruthy();
	const body = (await res.json()) as {
		readonly local: Readonly<Record<string, string>>;
	};
	return body.local[key];
}

async function importHostActionStory(page: Page): Promise<string> {
	const storyId = `e2e-host-actions-${randomUUID()}`;
	const created = await page.request.post("/api/stories", {
		data: { id: storyId, title: "常驻重卡宿主按钮验收" },
	});
	expect(created.ok()).toBeTruthy();
	const imported = await page.request.post(`/api/stories/${storyId}/import`, {
		data: { card: { format: "json", data: JSON.stringify(HOST_ACTION_CARD) } },
	});
	if (!imported.ok()) {
		throw new Error(`导入宿主按钮卡失败：${await imported.text()}`);
	}
	const enabled = await page.request.put(`/api/stories/${storyId}/plugins`, {
		data: { switches: { "compat.st-card-sandbox": true } },
	});
	expect(enabled.ok()).toBeTruthy();

	// 权限边界：高权限能力默认全部关闭；按用例需要逐个显式授予。
	const beforeGrant = (await (
		await page.request.get(`/api/stories/${storyId}/sandbox`)
	).json()) as { readonly grantedCapabilities: readonly string[] };
	expect(beforeGrant.grantedCapabilities).toEqual([]);
	for (const capability of ["sendMessage", "writeState"]) {
		const granted = await page.request.post(
			`/api/stories/${storyId}/sandbox/capabilities`,
			{ data: { capability, granted: true } },
		);
		expect(granted.ok()).toBeTruthy();
	}
	const afterGrant = (await (
		await page.request.get(`/api/stories/${storyId}/sandbox`)
	).json()) as { readonly grantedCapabilities: readonly string[] };
	expect(afterGrant.grantedCapabilities).toEqual(
		expect.arrayContaining(["sendMessage", "writeState"]),
	);
	return storyId;
}

async function openResidentHost(page: Page, isMobile: boolean): Promise<void> {
	const portal = page.getByTestId("story-sandbox-host");
	await expect(portal).toHaveClass(/hidden/);
	if (isMobile) {
		await page.getByTestId(NEXT_TESTIDS.topbarMoreBtn).click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.topbarMorePopover),
		).toBeVisible();
	}
	await page.getByTestId(NEXT_TESTIDS.heavyCardToggleBtn).click();
	await expect(portal).toHaveClass(/open/);
	const hostFrame = portal
		.locator('iframe[title="故事级原卡交互沙箱"]')
		.contentFrame();
	await expect(hostFrame.locator("#host-action-panel")).toBeVisible({
		timeout: 15_000,
	});
}

test.beforeEach(async ({ page }) => {
	await login(page);
});

test("含自带按钮的安全合成卡在常驻重卡宿主完成填入、发送、离开与重开", async ({
	page,
}, testInfo) => {
	const isMobile = testInfo.project.name === "mobile";
	const pageErrors: string[] = [];
	page.on("pageerror", (error) => pageErrors.push(error.message));

	const storyId = await importHostActionStory(page);
	const fakeOrigin = await fakeWriterOrigin(page);
	const baseSeq = await clearCapturedRequests(page, fakeOrigin);

	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	const initialPath = await storyPath(page, storyId);
	expect(initialPath.nodes.length).toBeGreaterThan(0);

	await openResidentHost(page, isMobile);
	const portal = page.getByTestId("story-sandbox-host");
	const hostFrame = portal
		.locator('iframe[title="故事级原卡交互沙箱"]')
		.contentFrame();

	// 实际点击卡内「填入草稿」按钮：只写草稿，不产生回合。
	await hostFrame.locator("#host-fill-btn").click();
	await expect(hostFrame.locator("#host-action-status")).toHaveText("fill-ok");
	const composer = page.getByTestId<HTMLTextAreaElement>(
		NEXT_TESTIDS.composerTextarea,
	);
	await expect(composer).toHaveValue("宿主按钮填写的草稿");
	await expect
		.poll(() =>
			page.evaluate((id) => {
				const raw = localStorage.getItem(`dramaticer.draft.${id}`);
				if (!raw) return "";
				try {
					return String(
						(JSON.parse(raw) as { readonly text?: unknown }).text ?? "",
					);
				} catch {
					return "";
				}
			}, storyId),
		)
		.toBe("宿主按钮填写的草稿");
	expect((await storyPath(page, storyId)).nodes).toHaveLength(
		initialPath.nodes.length,
	);
	expect(await capturedWriterRequests(page, fakeOrigin, baseSeq)).toHaveLength(
		0,
	);

	// 实际点击卡内「发送一轮」按钮：恰好一轮，写入沙箱变量与本地存储。
	const beforeSendNodes = (await storyPath(page, storyId)).nodes.length;
	await hostFrame.locator("#host-send-btn").click();
	await expect(hostFrame.locator("#host-action-status")).toHaveText("send-ok");
	await expect
		.poll(async () => (await storyPath(page, storyId)).nodes.length, {
			timeout: 40_000,
		})
		.toBe(beforeSendNodes + 2);
	await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(0, {
		timeout: 30_000,
	});
	const afterSendPath = await storyPath(page, storyId);
	const firstTurnAssistant =
		afterSendPath.nodes[afterSendPath.nodes.length - 1];
	expect(firstTurnAssistant?.role).toBe("assistant");
	const sentRequests = await capturedWriterRequests(page, fakeOrigin, baseSeq);
	const sendRequests = sentRequests.filter((request) =>
		flattenMessages(request).includes("宿主按钮发送的一轮"),
	);
	expect(sendRequests).toHaveLength(1);
	const firstHeadId = afterSendPath.headNodeId;
	await expect
		.poll(
			() => readMvuValue(page, storyId, firstHeadId, ["mvu", "宿主按钮变量"]),
			{ timeout: 10_000 },
		)
		.toBe("发送已点");
	await expect
		.poll(() => sandboxStorageValue(page, storyId, "host-button-var"), {
			timeout: 10_000,
		})
		.toBe("发送已点");

	// 实际点击卡内「离开后延迟发送」后立刻离开故事页：旧宿主不得再写入。
	const beforeLeavePath = await storyPath(page, storyId);
	await clearCapturedRequests(page, fakeOrigin);
	await hostFrame.locator("#host-delayed-btn").click();
	await expect(hostFrame.locator("#host-action-status")).toHaveText(
		"delayed-armed",
	);
	await portal.getByRole("button", { name: "收起" }).click();
	await expect(portal).toHaveClass(/hidden/);
	await page.getByTestId(NEXT_TESTIDS.navShelf).click();
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	await page.waitForTimeout(1_800);
	expect(
		(await capturedWriterRequests(page, fakeOrigin, baseSeq)).filter(
			(request) => flattenMessages(request).includes("离开后不应写入"),
		),
	).toHaveLength(0);
	const afterLeavePath = await storyPath(page, storyId);
	expect(afterLeavePath.headNodeId).toBe(beforeLeavePath.headNodeId);
	expect(afterLeavePath.nodes).toEqual(beforeLeavePath.nodes);

	// 从书架重开同一故事：路径、变量保留，卡内可读到持久变量。
	const reopen = page.getByTestId(
		`${NEXT_TESTIDS.shelfStoryOpenPrefix}${storyId}`,
	);
	await expect(reopen).toBeVisible();
	await reopen.click();
	await expect(page).toHaveURL(new RegExp(`/stories/${storyId}/play`));
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	const reopenedPath = await storyPath(page, storyId);
	expect(reopenedPath.headNodeId).toBe(beforeLeavePath.headNodeId);
	expect(reopenedPath.nodes).toEqual(beforeLeavePath.nodes);
	expect(
		await readMvuValue(page, storyId, reopenedPath.headNodeId, [
			"mvu",
			"宿主按钮变量",
		]),
	).toBe("发送已点");
	expect(await sandboxStorageValue(page, storyId, "host-button-var")).toBe(
		"发送已点",
	);

	await openResidentHost(page, isMobile);
	await expect(
		page
			.getByTestId("story-sandbox-host")
			.locator('iframe[title="故事级原卡交互沙箱"]')
			.contentFrame()
			.locator("#host-loaded-var"),
	).toHaveText("已载入变量：发送已点");
	await page
		.getByTestId("story-sandbox-host")
		.getByRole("button", { name: "收起" })
		.click();

	// 重开后的下一轮：捕获请求里保留重开前路径与变量上下文。
	const beforeNextSeq = await clearCapturedRequests(page, fakeOrigin);
	const beforeNextNodes = reopenedPath.nodes.length;
	await page.getByTestId(NEXT_TESTIDS.composerTextarea).fill("重开后的下一轮");
	await page.getByTestId(NEXT_TESTIDS.composerSendBtn).click();
	await expect
		.poll(async () => (await storyPath(page, storyId)).nodes.length, {
			timeout: 40_000,
		})
		.toBe(beforeNextNodes + 2);
	await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(0, {
		timeout: 30_000,
	});
	const nextRequests = await capturedWriterRequests(
		page,
		fakeOrigin,
		beforeNextSeq,
	);
	const nextTurnRequests = nextRequests.filter((request) =>
		flattenMessages(request).includes("重开后的下一轮"),
	);
	expect(nextTurnRequests).toHaveLength(1);
	const nextPrompt = flattenMessages(nextTurnRequests[0] as CapturedLlmRequest);
	expect(nextPrompt).toContain("重开后的下一轮");
	expect(nextPrompt).toContain("宿主按钮发送的一轮");
	expect(nextPrompt).toContain("风从门缝里灌进来，灯影摇了一下。");
	expect(nextPrompt).toContain('卡的变量：{"mvu":{"宿主按钮变量":"发送已点"}}');

	expect(pageErrors).toEqual([]);
	await expectNoHorizontalOverflow(page);
});
