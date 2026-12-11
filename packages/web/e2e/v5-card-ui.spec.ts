import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { login, pathNodeCount } from "./helpers";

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
	const pluginEnable = await page.request.put(`/api/stories/${id}/plugins`, {
		data: { switches: { "compat.st-card-sandbox": true } },
	});
	expect(pluginEnable.ok()).toBeTruthy();
	return { storyId: id, nodeId: node.id };
}

async function mvuValue(
	page: Page,
	storyId: string,
	nodeId: string,
	key: string,
): Promise<unknown> {
	const query = new URLSearchParams({
		nodeId,
		path: JSON.stringify(["mvu", key]),
	});
	const response = await page.request.get(
		`/api/stories/${storyId}/sandbox/state?${query.toString()}`,
	);
	expect(response.ok()).toBeTruthy();
	const body = (await response.json()) as { value: unknown };
	return body.value;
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
}, testInfo) => {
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
	// 不再提供危险的"放行全部"按钮
	await expect(page.getByRole("button", { name: "放行全部" })).toHaveCount(0);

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

	// 设定页：切换到「脚本与权限」后显式授予 sendMessage 高权限能力，并在 cdn 分组允许 cdn.example.com。
	await page.goto(`/stories/${storyId}/lore`);
	const sandboxTab = page.getByRole("tab", { name: "脚本与权限" });
	const perms = page.getByRole("region", { name: "卡片脚本与联网" });
	await expect(sandboxTab.or(perms)).toBeVisible();
	if (await sandboxTab.isVisible()) {
		await sandboxTab.click();
	}
	await expect(perms).toBeVisible();
	await expect(perms).toContainText("测试状态栏");
	await expect(perms).toContainText("代发消息");
	const sendCapSwitch = perms.getByRole("switch", {
		name: "授予 代发消息",
	});
	await expect(sendCapSwitch).toHaveAttribute("aria-checked", "false");
	await sendCapSwitch.click();
	await expect(sendCapSwitch).toHaveAttribute("aria-checked", "true");

	const toggle = perms.getByRole("switch", {
		name: "在「脚本与样式」允许 cdn.example.com",
	});
	await expect(toggle).toHaveAttribute("aria-checked", "false");
	await toggle.click();
	await expect(toggle).toHaveAttribute("aria-checked", "true");
	await page.reload();
	const afterReload = page
		.getByRole("region", { name: "卡片脚本与联网" })
		.getByRole("switch", { name: "在「脚本与样式」允许 cdn.example.com" });
	await expect(afterReload).toHaveAttribute("aria-checked", "true");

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
	await expect(
		page.locator(".said").filter({ hasText: "我按下按钮" }).first(),
	).toBeVisible();

	// 检视器里可见桥拒绝与联网拦截记录（从唯一主入口打开，避免焦点仍在沙箱 iframe 内）。
	if (testInfo.project.name === "desktop") {
		await page.getByRole("button", { name: "打开检视器" }).click();
	} else {
		await page.getByRole("button", { name: "工具", exact: true }).click();
		await page.getByRole("menuitem", { name: "检视器" }).click();
	}
	const inspector = page.getByRole("dialog", { name: "检视器" });
	await expect(inspector).toBeVisible();
	const sandboxSection = inspector.getByRole("region", { name: "沙箱拒绝" });
	await expect(sandboxSection).toContainText("交互桥");
	await expect(sandboxSection).toContainText("writeState");
	await expect(sandboxSection).toContainText("联网");
	await expect(sandboxSection).toContainText("cdn.example.com");
	await page.keyboard.press("Escape");
});

test("酒馆卡的状态栏与按钮在沙箱里可点；宿主浮层无卸载切换且一键可停用；关掉渲染插件后回到原文", async ({
	page,
}, testInfo) => {
	const isMobile = testInfo.project.name === "mobile";
	const openSandboxHost = async () => {
		if (isMobile) {
			await page.getByRole("button", { name: "故事菜单" }).click();
			await page.getByRole("menuitem", { name: /^原卡(界面|面板)$/ }).click();
		} else {
			await page.getByRole("button", { name: /^原卡(界面|面板)$/ }).click();
		}
	};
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

	// 顶栏原卡界面/原卡面板按钮可以打开 Portal 常驻宿主抽屉并切换关闭，且不重挂载。
	const hostPortal = page.locator('[data-testid="story-sandbox-host"]');
	await expect(hostPortal).toHaveClass(/hidden/);
	await openSandboxHost();
	await expect(hostPortal).toHaveClass(/open drawer/);
	await hostPortal.getByRole("button", { name: "收起" }).click();
	await expect(hostPortal).toHaveClass(/hidden/);

	// P2-13：原卡交互面板（.story-sandbox-portal.open）打开时按 Escape 只收起面板，不中断生成；再按 Escape 才中断
	let releaseStream!: () => void;
	const streamHeld = new Promise<void>((resolve) => {
		releaseStream = resolve;
	});
	await page.route(`**/api/stories/${storyId}/turns`, async (route) => {
		await streamHeld;
		await route.abort().catch(() => {});
	});
	try {
		await page.getByRole("button", { name: /^继续生成/ }).click();
		const stopBtn = page.getByRole("button", { name: "停下" });
		await expect(stopBtn).toBeVisible();
		await openSandboxHost();
		await expect(hostPortal).toHaveClass(/open drawer/);
		await page.keyboard.press("Escape");
		await expect(hostPortal).toHaveClass(/hidden/);
		await expect(stopBtn).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(stopBtn).toHaveCount(0, { timeout: 15_000 });
	} finally {
		releaseStream();
		await page.unroute(`**/api/stories/${storyId}/turns`);
	}

	// 按钮经助手脚本 → 事件总线 → 写 mvu.*（结算器校验）→ 发消息。
	await frame.getByRole("button", { name: "休息" }).click();
	await expect(frame.locator("#energy")).toHaveText("气力：4");
	await expect(
		page.locator(".said").filter({ hasText: "我休息了一会儿" }).first(),
	).toBeVisible();
	await expect
		.poll(() => mvuValue(page, storyId, nodeId, "energy"), {
			timeout: 15_000,
		})
		.toBe(4);
	// 重新渲染后从台账读回变量，状态栏仍然显示 4。
	await expect(frame.locator("#energy")).toHaveText("气力：4");

	// 设定页逐个关掉渲染插件。
	await page.goto(`/stories/${storyId}/lore`);
	const sandboxTab2 = page.getByRole("tab", { name: "脚本与权限" });
	const perms = page.getByRole("region", { name: "卡片脚本与联网" });
	await expect(sandboxTab2.or(perms)).toBeVisible();
	if (await sandboxTab2.isVisible()) {
		await sandboxTab2.click();
	}
	const regexSwitch = perms.getByRole("switch", { name: "启用 酒馆美化正则" });
	await expect(regexSwitch).toHaveAttribute("aria-checked", "true");
	await regexSwitch.click();
	await expect(regexSwitch).toHaveAttribute("aria-checked", "false");
	const helperSwitch = perms.getByRole("switch", { name: "启用 酒馆助手脚本" });
	await expect(helperSwitch).toHaveAttribute("aria-checked", "true");
	await helperSwitch.click();
	await expect(helperSwitch).toHaveAttribute("aria-checked", "false");

	// 回到故事页：没有 iframe，楼层按原文显示。
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.locator('iframe[title^="楼层渲染"]')).toHaveCount(0);
	await expect(page.locator(".prose").first()).toContainText("气力：3");
});
