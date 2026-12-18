import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { login, pathNodeCount } from "./helpers";
import { openWorkbenchTab } from "./workbench-helpers";

const CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "卡片前端",
		description: "状态栏、按钮与外部脚本都在卡里。",
		first_mes: "<状态栏>气力：3</状态栏>\n门外的雨停了。",
		extensions: {
			dramaticer: {
				plugins: [
					{
						format: "dramaticer.plugin",
						formatVersion: 1,
						name: "e2e.card-ui",
						version: "1.0.0",
						kind: "floor-renderer",
						payload: {
							id: "e2e-status",
							name: "测试状态栏",
							blockTypes: ["状态栏"],
							permissions: ["sendMessage", "fillInput"],
							template:
								'<div class="probe"><p id="value">气力：3</p><button id="send" type="button">继续</button></div>',
							script: [
								'document.getElementById("send").addEventListener("click", function () {',
								'  window.dramaticerBridge.sendMessage("我按下按钮").catch(function () {});',
								"});",
								'try { window.dramaticerBridge.writeState({ path: ["mvu", "probe"], op: "set", value: 1 }).catch(function () {}); } catch (error) {}',
								'try { fetch("https://cdn.example.com/probe.json"); } catch (error) {}',
							].join("\n"),
						},
					},
				],
			},
		},
	},
};

const ST_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "星轨",
		description: "状态栏、按钮与酒馆助手脚本。",
		first_mes: "<stat>气力：3</stat>\n门外的雨停了。",
		extensions: {
			regex_scripts: [
				{
					id: "status",
					scriptName: "状态栏",
					findRegex: "/<stat>([\\s\\S]*?)<\\/stat>/g",
					replaceString:
						'<div class="statusbar" id="status"><span id="energy">$1</span><button id="rest" type="button" onclick="rest()">休息</button></div>',
					trimStrings: [],
					placement: [2],
					disabled: false,
					markdownOnly: false,
					promptOnly: false,
					runOnEdit: false,
				},
			],
			tavern_helper: {
				scripts: [
					{
						id: "s1",
						name: "状态脚本",
						content: [
							'eventOn("status:rest", function () {',
							'  var node = document.getElementById("energy");',
							'  var current = Number(String(node.textContent).replace(/[^0-9]/g, ""));',
							"  var next = current + 1;",
							'  node.textContent = "气力：" + next;',
							'  insertOrAssignVariable("energy", next);',
							'  triggerSlash("/send 我休息了一会儿");',
							"});",
							"window.rest = function () { eventEmit('status:rest'); };",
							'var saved = getVariable("energy");',
							'var bar = document.getElementById("energy");',
							'if (bar && typeof saved === "number") bar.textContent = "气力：" + saved;',
						].join("\n"),
						enabled: true,
						type: "script",
						info: "",
						button: {},
						data: {},
					},
				],
			},
		},
	},
};

test.beforeEach(async ({ page }) => {
	await login(page);
});

test("检视器合并重复拦截，同一长网址会换行且不遮住工作台", async ({ page }) => {
	const id = await importCardStory(page);
	const target = `https://assets.example.org/${"a".repeat(380)}`;
	const row = {
		kind: "network",
		renderer: "st-helper-host",
		nodeId: null,
		reason: "connect-src",
		target,
		createdAt: "2026-12-17T00:00:00Z",
	};
	await page.route(`**/api/stories/${id}/sandbox/rejections`, async (route) => {
		if (route.request().method() !== "GET") return route.continue();
		await route.fulfill({
			json: {
				storyId: id,
				rejections: [
					{ ...row, id: 4 },
					{ ...row, id: 3 },
					{ ...row, id: 2 },
					{ ...row, id: 1, reason: "img-src" },
				],
			},
		});
	});
	await page.goto(`/stories/${id}/play`);
	await openWorkbenchTab(page, "inspector");
	const panel = page.getByTestId(NEXT_TESTIDS.workbench);
	const rejected = page.getByTestId(NEXT_TESTIDS.wbSandboxRejections);
	await expect(rejected).toContainText(target);
	expect(
		await panel.evaluate((el) => el.scrollWidth - el.clientWidth),
	).toBeLessThanOrEqual(1);
	expect(
		await rejected.evaluate((el) => el.scrollWidth - el.clientWidth),
	).toBeLessThanOrEqual(1);
	await expect(rejected.getByText(target, { exact: true })).toHaveCount(2);
	await expect(rejected).toContainText("3 次");
	await expect(rejected).toContainText("img-src");
});

async function enableCardSandbox(page: Page, storyId: string): Promise<void> {
	// 原卡前端沙箱在故事级由 `compat.st-card-sandbox` 开关控制；未开启时
	// `resolveHasCardFrontend`（`usePlaySession.ts:49`）为 false，楼层不挂 iframe。
	const enabled = await page.request.put(`/api/stories/${storyId}/plugins`, {
		data: { switches: { "compat.st-card-sandbox": true } },
	});
	expect(enabled.ok()).toBeTruthy();
}

async function importCardStory(page: Page): Promise<string> {
	const id = `e2e-card-ui-${randomUUID()}`;
	const created = await page.request.post("/api/stories", {
		data: { id, title: "卡片前端" },
	});
	expect(created.ok()).toBeTruthy();
	const imported = await page.request.post(`/api/stories/${id}/import`, {
		data: { card: { format: "json", data: JSON.stringify(CARD) } },
	});
	expect(imported.ok()).toBeTruthy();
	await enableCardSandbox(page, id);
	return id;
}

async function importStCardStory(
	page: Page,
): Promise<{ storyId: string; nodeId: string }> {
	const id = `e2e-st-card-${randomUUID()}`;
	const created = await page.request.post("/api/stories", {
		data: { id, title: "酒馆前端" },
	});
	expect(created.ok()).toBeTruthy();
	const imported = await page.request.post(`/api/stories/${id}/import`, {
		headers: { "Content-Type": "application/json" },
		data: JSON.stringify({
			card: { format: "json", data: JSON.stringify(ST_CARD) },
		}),
	});
	if (!imported.ok()) {
		throw new Error(`导入酒馆卡失败：${await imported.text()}`);
	}
	const path = await page.request.get(`/api/stories/${id}/path`);
	const body = (await path.json()) as {
		nodes: readonly { id: string; role: string }[];
	};
	const node = body.nodes.find((item) => item.role === "assistant");
	if (node === undefined) throw new Error("导入后没有开场楼层");
	await enableCardSandbox(page, id);
	return { storyId: id, nodeId: node.id };
}

async function rejectionKinds(page: Page, storyId: string): Promise<string[]> {
	const response = await page.request.get(
		`/api/stories/${storyId}/sandbox/rejections`,
	);
	expect(response.ok()).toBeTruthy();
	const body = (await response.json()) as {
		rejections: readonly { kind: string; target: string }[];
	};
	return body.rejections.map((item) => `${item.kind}:${item.target}`);
}

test("沙箱楼层按钮能发消息；未声明调用与被拦的联网都进检视器；域名可逐个允许", async ({
	page,
}) => {
	const storyId = await importCardStory(page);
	await page.goto(`/stories/${storyId}/play`);
	const frame = page.frameLocator('iframe[title^="楼层渲染"]').first();
	await expect(frame.locator("#value")).toHaveText("气力：3");

	// 默认禁止联网且无 allow-same-origin：CSP 里没有卡脚本的域名。
	await expect(
		page.locator('iframe[title^="楼层渲染"]').first(),
	).toHaveAttribute("sandbox", "allow-scripts");
	const cspBefore = await frame
		.locator('meta[http-equiv="Content-Security-Policy"]')
		.getAttribute("content");
	expect(cspBefore).toContain("default-src 'none'");
	expect(cspBefore).toContain("connect-src 'none'");
	expect(cspBefore).not.toContain("cdn.example.com");

	// I18：高权限 sendMessage 默认关闭；未授权前点击按钮被拒绝并写入拒收日志。
	const before = await pathNodeCount(page, storyId);
	await frame.getByRole("button", { name: "继续" }).click();
	await expect
		.poll(() => rejectionKinds(page, storyId), { timeout: 15_000 })
		.toEqual(
			expect.arrayContaining([
				expect.stringContaining("bridge:sendMessage"),
				expect.stringContaining("bridge:writeState"),
				expect.stringContaining("network:https://cdn.example.com"),
			]),
		);
	expect(await pathNodeCount(page, storyId)).toBe(before);

	// 授权走接口：高权限能力显式授予，域名逐个允许（按分组）。
	const granted = await page.request.post(
		`/api/stories/${storyId}/sandbox/capabilities`,
		{ data: { capability: "sendMessage", granted: true } },
	);
	expect(granted.ok()).toBeTruthy();
	const allowDomain = await page.request.post(
		`/api/stories/${storyId}/sandbox/domains`,
		{ data: { domain: "cdn.example.com", allowed: true, group: "cdn" } },
	);
	expect(allowDomain.ok()).toBeTruthy();
	const sandboxAfter = (await (
		await page.request.get(`/api/stories/${storyId}/sandbox`)
	).json()) as {
		grantedCapabilities: readonly string[];
		allowedDomainGroups: { media: readonly string[]; cdn: readonly string[] };
		allowedDomains: readonly string[];
	};
	expect(sandboxAfter.grantedCapabilities).toContain("sendMessage");
	expect(sandboxAfter.allowedDomainGroups.cdn).toContain("cdn.example.com");
	expect(sandboxAfter.allowedDomains).toContain("cdn.example.com");

	// 允许后回到游戏页：CSP 带上 cdn.example.com（仅 script/style/font，不进 connect-src），且授权后按钮可以发消息。
	await page.goto(`/stories/${storyId}/play`);
	const allowedFrame = page.frameLocator('iframe[title^="楼层渲染"]').first();
	const cspAfter = await allowedFrame
		.locator('meta[http-equiv="Content-Security-Policy"]')
		.getAttribute("content");
	expect(cspAfter).toContain("https://cdn.example.com");
	const connectDirective = cspAfter
		?.split(";")
		.map((s) => s.trim())
		.find((s) => s.startsWith("connect-src "));
	expect(connectDirective).not.toContain("cdn.example.com");
	await expect(allowedFrame.locator("#value")).toHaveText("气力：3");

	await allowedFrame.getByRole("button", { name: "继续" }).click();
	await expect
		.poll(() => pathNodeCount(page, storyId), { timeout: 30_000 })
		.toBeGreaterThan(before + 1);

	// 检视器签里可见桥拒绝与联网拦截记录。
	await openWorkbenchTab(page, "inspector");
	const rejections = page.getByTestId(NEXT_TESTIDS.wbSandboxRejections);
	await expect(rejections).toBeVisible();
	// 桥拒绝记 `bridge`，联网拦截记 `network`；理由文案由服务端给出。
	await expect(rejections).toContainText("bridge");
	await expect(rejections).toContainText("writeState");
	await expect(rejections).toContainText("sendMessage");
	await expect(rejections).toContainText("network");
	await expect(rejections).toContainText("cdn.example.com");
});

test("酒馆卡的状态栏与按钮在沙箱里可点；一键可停用；关掉渲染插件后回到原文", async ({
	page,
}) => {
	const { storyId, nodeId } = await importStCardStory(page);
	// 显式授予 writeState 与 sendMessage 权限（I18 默认关闭）
	for (const capability of ["writeState", "sendMessage"]) {
		const res = await page.request.post(
			`/api/stories/${storyId}/sandbox/capabilities`,
			{ data: { capability, granted: true } },
		);
		expect(res.ok()).toBeTruthy();
	}

	await page.goto(`/stories/${storyId}/play`);
	const frame = page.frameLocator('iframe[title^="楼层渲染"]').first();
	await expect(frame.locator("#energy")).toHaveText("气力：3");
	await expect(frame.getByRole("button", { name: "休息" })).toBeVisible();

	// 按钮经助手脚本 → 事件总线 → 写 mvu.*（结算器校验）→ 发消息。
	const stateWriteResponse = page.waitForResponse(
		(response) =>
			response.url().includes(`/api/stories/${storyId}/sandbox/state`) &&
			response.request().method() === "POST",
	);
	await frame.getByRole("button", { name: "休息" }).click();
	await expect(frame.locator("#energy")).toHaveText("气力：4");
	expect((await stateWriteResponse).status()).toBe(200);
	const mvu = await page.request.get(
		`/api/stories/${storyId}/sandbox/state?${new URLSearchParams({
			nodeId,
			path: JSON.stringify(["mvu", "energy"]),
		}).toString()}`,
	);
	expect(mvu.ok()).toBeTruthy();
	expect(((await mvu.json()) as { value: unknown }).value).toBe(4);

	// 一键停用原卡沙箱（真实入口 `DELETE` 语义走 `PUT /plugins` 的开关）。
	const disabled = await page.request.put(`/api/stories/${storyId}/plugins`, {
		data: { switches: { "compat.st-card-sandbox": false } },
	});
	expect(disabled.ok()).toBeTruthy();
	await page.reload();
	await expect(page.locator('iframe[title^="楼层渲染"]')).toHaveCount(0);
	await expect(
		page.getByTestId(`${NEXT_TESTIDS.floorRichBodyPrefix}${nodeId}`),
	).toContainText("气力：3");
});
