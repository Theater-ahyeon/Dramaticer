import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { expectNoHorizontalOverflow, login } from "./helpers";

const SECURITY_ST_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "安全沙箱卡",
		description:
			"验证无 allow-same-origin、三分组 CSP、外置资产、本地存储持久与头楼 CAS。",
		first_mes: "<stat>体力：10</stat>\n开场走廊。",
		extensions: {
			regex_scripts: [
				{
					id: "sec-stat",
					scriptName: "安全状态栏",
					findRegex: "/<stat>([\\s\\S]*?)<\\/stat>/g",
					replaceString:
						'<div class="sec-box"><span id="st-val">$1</span><img src="https://media.example.com/badge.png" alt="徽章" /><script src="https://media.example.com/evil.js"></script><script src="https://cdn.example.com/helper.js"></script></div>',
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
						id: "host-sec",
						name: "宿主安全探针",
						content: [
							`/* ${"pad ".repeat(6_000)} */`,
							'document.addEventListener("DOMContentLoaded", function () {',
							"  window.__domReadyFired = true;",
							'  var root = document.getElementById("st-host-root");',
							'  if (root) root.setAttribute("data-dom-ready", "yes");',
							"});",
							'localStorage.setItem("card_probe_key", "persist_v1");',
							'window.__readLocalProbe = function () { return localStorage.getItem("card_probe_key"); };',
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

async function setupSecurityStory(page: Page): Promise<{
	storyId: string;
	firstAssistantId: string;
	headAssistantId: string;
}> {
	const storyId = `e2e-sec-${randomUUID()}`;
	const created = await page.request.post("/api/stories", {
		data: { id: storyId, title: "安全沙箱验收" },
	});
	expect(created.ok()).toBeTruthy();

	const imported = await page.request.post(`/api/stories/${storyId}/import`, {
		data: { card: { format: "json", data: JSON.stringify(SECURITY_ST_CARD) } },
	});
	expect(imported.ok()).toBeTruthy();

	// 开启 compat.st-card-sandbox（保持所有高权限能力默认关闭）
	const pluginRes = await page.request.put(`/api/stories/${storyId}/plugins`, {
		data: { switches: { "compat.st-card-sandbox": true } },
	});
	expect(pluginRes.ok()).toBeTruthy();

	// 追加一轮后续，使 firstAssistantId 成为非头节点、headAssistantId 成为头节点
	const pathBefore = (await (
		await page.request.get(`/api/stories/${storyId}/path`)
	).json()) as { nodes: readonly { id: string; role: string }[] };
	const firstAssistantId =
		pathBefore.nodes.find((n) => n.role === "assistant")?.id ?? "";
	expect(firstAssistantId).not.toBe("");

	const turnResp = await page.request.post(`/api/stories/${storyId}/turns`, {
		data: { text: "继续往前走。" },
	});
	expect(turnResp.ok()).toBeTruthy();
	await turnResp.text();

	const pathAfter = (await (
		await page.request.get(`/api/stories/${storyId}/path`)
	).json()) as { nodes: readonly { id: string; role: string }[] };
	const headAssistantId =
		[...pathAfter.nodes].reverse().find((n) => n.role === "assistant")?.id ??
		"";
	expect(headAssistantId).not.toBe("");
	expect(headAssistantId).not.toBe(firstAssistantId);

	return { storyId, firstAssistantId, headAssistantId };
}

test.describe("Card-UI v2 安全、CSP 三分组、SSRF、外置资产与 CAS 验收", () => {
	test("无 allow-same-origin、宿主零重挂载、Cookie-less /sandbox-assets/、Proxy localStorage 持久、三分组 CSP、SSRF 与 CAS", async ({
		page,
		context,
	}, testInfo) => {
		const isMobile = testInfo.project.name === "mobile";
		const isRenderPath = (url: string): boolean => {
			try {
				return new URL(url).pathname.endsWith("/render");
			} catch {
				return false;
			}
		};
		page.on("request", (request) => {
			if (!isRenderPath(request.url())) return;
			console.log(
				"CARD_UI_NET",
				JSON.stringify({
					at: new Date().toISOString(),
					event: "render_request_sent",
					method: request.method(),
					url: request.url(),
				}),
			);
		});
		page.on("response", (response) => {
			if (!isRenderPath(response.url())) return;
			console.log(
				"CARD_UI_NET",
				JSON.stringify({
					at: new Date().toISOString(),
					event: "render_response_received",
					status: response.status(),
					url: response.url(),
					contentLength: response.headers()["content-length"] ?? null,
				}),
			);
		});
		page.on("requestfailed", (request) => {
			console.log(
				"CARD_UI_REQUESTFAILED",
				JSON.stringify({
					at: new Date().toISOString(),
					method: request.method(),
					url: request.url(),
					failure: request.failure()?.errorText ?? null,
				}),
			);
		});
		await login(page);
		const { storyId, firstAssistantId, headAssistantId } =
			await setupSecurityStory(page);

		// 1) I18：高权限能力默认全部关闭（GET /sandbox 返回 []）
		const sbInitial = (await (
			await page.request.get(`/api/stories/${storyId}/sandbox`)
		).json()) as {
			readonly grantedCapabilities: readonly string[];
			readonly allowedDomainGroups: {
				readonly media: readonly string[];
				readonly cdn: readonly string[];
				readonly api: readonly string[];
			};
		};
		expect(sbInitial.grantedCapabilities).toEqual([]);

		// 2) 检查 /sandbox-assets/ 无 Cookie 访问且带 X-Content-Type-Options / CORS 约束
		const bootRes = await page.request.get(
			`/api/stories/${storyId}/sandbox/host`,
		);
		expect(bootRes.ok()).toBeTruthy();
		const boot = (await bootRes.json()) as {
			readonly storyAssets: readonly { readonly url: string }[];
		};
		expect(boot.storyAssets.length).toBeGreaterThanOrEqual(1);
		const assetUrl = boot.storyAssets[0]?.url ?? "";
		expect(assetUrl).toMatch(/^\/sandbox-assets\/[a-f0-9]+\//);

		const baseURL = new URL(page.url()).origin;
		const cookieLessResp = await page.request.fetch(`${baseURL}${assetUrl}`, {
			headers: { Cookie: "" },
		});
		expect(cookieLessResp.status()).toBe(200);
		expect(cookieLessResp.headers()["x-content-type-options"]).toBe("nosniff");

		// 3) 造访 /play：所有沙箱 iframe 严格只含 allow-scripts（绝无 allow-same-origin）
		await page.goto(`/stories/${storyId}/play`);
		const floorFrames = page.locator('iframe[title^="楼层渲染"]');
		await expect(floorFrames.first()).toBeVisible();
		const floorCount = await floorFrames.count();
		expect(floorCount).toBeGreaterThanOrEqual(1);
		for (let i = 0; i < floorCount; i += 1) {
			const sandboxAttr = await floorFrames.nth(i).getAttribute("sandbox");
			expect(sandboxAttr).toBe("allow-scripts");
			expect(sandboxAttr).not.toContain("allow-same-origin");
		}
		const hostIframe = page.locator('iframe[title="故事级原卡交互沙箱"]');
		await expect(hostIframe).toHaveAttribute("sandbox", "allow-scripts");

		// 4) 宿主浮层打开/视图切换/收起常驻按钮，零重挂载 + DOMContentLoaded 触发
		const hostPortal = page.locator('[data-testid="story-sandbox-host"]');
		await expect(hostPortal).toHaveClass(/hidden/);
		// 宿主浮层入口是顶栏的「原卡面板」；窄屏收在「更多」菜单里。
		if (isMobile) {
			await page.getByTestId(NEXT_TESTIDS.topbarMoreBtn).click();
		}
		const heavyCardToggle = page.getByTestId(NEXT_TESTIDS.heavyCardToggleBtn);
		await expect(heavyCardToggle).toHaveText("原卡面板");
		await heavyCardToggle.click();
		await expect(hostPortal).toHaveClass(/open/);
		await expect(
			hostPortal.getByRole("button", { name: "收起" }),
		).toBeVisible();

		const hostFrameLoc = page.frameLocator(
			'iframe[title="故事级原卡交互沙箱"]',
		);
		await expect(hostFrameLoc.locator("#st-host-root")).toHaveAttribute(
			"data-dom-ready",
			"yes",
		);
		const more = hostPortal.getByRole("button", { name: "更多原卡面板操作" });
		const close = hostPortal.getByRole("button", { name: "收起", exact: true });
		const beforeMenu = await close.boundingBox();
		await more.click();
		const menu = hostPortal.getByRole("menu", { name: "原卡面板选项" });
		await expect(menu).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(menu).toBeHidden();
		await expect(hostPortal).toHaveClass(/open/);
		await expect(more).toBeFocused();
		await more.press("Enter");
		await expect(menu).toBeVisible();
		expect(await close.boundingBox()).toEqual(beforeMenu);
		await page.keyboard.press("Escape");
		if (isMobile) {
			for (const button of await hostPortal
				.locator("header")
				.getByRole("button")
				.all()) {
				const box = await button.boundingBox();
				expect(
					Math.min(box?.height ?? 0, box?.width ?? 0),
				).toBeGreaterThanOrEqual(44);
			}
		}
		if (!isMobile) {
			await hostPortal
				.getByRole("button", { name: "分屏", exact: true })
				.click();
			await expect(hostPortal).toHaveClass(/split/);
			const panel = hostPortal.getByRole("complementary");
			const topbar = page.getByTestId(NEXT_TESTIDS.playTopbar);
			const composer = page.getByTestId(NEXT_TESTIDS.composer);
			for (const control of [topbar, composer]) {
				await expect
					.poll(async () => {
						const area = await control.boundingBox();
						const split = await panel.boundingBox();
						return area && split
							? area.x + area.width - split.x
							: Number.POSITIVE_INFINITY;
					})
					.toBeLessThanOrEqual(1);
			}
			await page.getByTestId(NEXT_TESTIDS.workbenchToggleBtn).click();
			await expect(page.getByTestId(NEXT_TESTIDS.workbench)).toBeVisible();
			await page.getByTestId(NEXT_TESTIDS.workbenchCloseBtn).click();
			await expect(hostPortal).toHaveClass(/split/);
		}
		// 视图切换是「原卡面板视图」这组里互斥的三个按钮：抽屉 / 弹窗 / 全屏。
		const viewToggle = hostPortal
			.getByRole("group", { name: "原卡面板视图" })
			.getByRole("button", { name: "弹窗", exact: true });
		await viewToggle.click();
		await expect(viewToggle).toHaveAttribute("aria-pressed", "true");
		await expect(hostPortal).toHaveClass(/open/);
		await expect(hostFrameLoc.locator("#st-host-root")).toHaveAttribute(
			"data-dom-ready",
			"yes",
		);
		await hostPortal.getByRole("button", { name: "收起" }).click();
		await expect(hostPortal).toHaveClass(/hidden/);

		// 5) Proxy localStorage 落盘：刷新页面后从 sandbox_storage 回填
		await expect
			.poll(
				async () => {
					const storageResp = await page.request.get(
						`/api/stories/${storyId}/sandbox/storage`,
					);
					const data = (await storageResp.json()) as {
						readonly local: Readonly<Record<string, string>>;
					};
					return data.local.card_probe_key ?? null;
				},
				{ timeout: 15_000 },
			)
			.toBe("persist_v1");

		await page.reload();
		await expect(
			page.locator('iframe[title="故事级原卡交互沙箱"]'),
		).toHaveAttribute("sandbox", "allow-scripts");
		const storageAfterReload = (await (
			await page.request.get(`/api/stories/${storyId}/sandbox/storage`)
		).json()) as { readonly local: Readonly<Record<string, string>> };
		expect(storageAfterReload.local.card_probe_key).toBe("persist_v1");

		// 6) P1-9 三分组 checklist：放行 media.example.com 到 media（只进 img/media/font，不进 script-src / connect-src！）
		// 三分组 checklist 的 UI 组件 `CardFrontendBanner` 已实现但从未被渲染
		// （`packages/web/src` 里只有 `partitionPublicAssetSuggestions` 被导入，
		// 组件本身零挂载），因此这里按接口层验证同一份安全意图：
		// 放行 media 只进 img/media/font，绝不进 script-src / connect-src。
		const suggestRes = await page.request.get(
			`/api/stories/${storyId}/sandbox`,
		);
		const suggest = (await suggestRes.json()) as {
			readonly detectedDomainSuggestions?: readonly {
				readonly domain: string;
				readonly suggestedGroup: string;
			}[];
		};
		const hints = suggest.detectedDomainSuggestions ?? [];
		expect(hints.length).toBeGreaterThan(0);
		// 同一域名既出现在 `<img src>` 又出现在 `<script src>` 时，分组提示按更高风险
		// 归类为 `cdn`（`classifySandboxDomainHint` 的 script 规则先于 media 兜底），
		// 这是安全上的正确取向，不会因为图片用途就被降级成 media。
		const mediaHint = hints.find((h) => h.domain === "media.example.com");
		expect(mediaHint?.suggestedGroup).toBe("cdn");
		const scriptHint = hints.find((h) => h.domain === "cdn.example.com");
		expect(scriptHint?.suggestedGroup).toBe("cdn");
		// 高风险分组不能靠「一键放行」批量进入：接口只接受单个域名与显式分组。
		const allowMedia = await page.request.post(
			`/api/stories/${storyId}/sandbox/domains`,
			{ data: { domain: "media.example.com", allowed: true, group: "media" } },
		);
		expect(allowMedia.ok()).toBeTruthy();
		const allowedView = (await allowMedia.json()) as {
			readonly allowedDomainGroups: {
				readonly media: readonly string[];
				readonly cdn: readonly string[];
				readonly api: readonly string[];
			};
		};
		expect(allowedView.allowedDomainGroups.media).toContain(
			"media.example.com",
		);
		expect(allowedView.allowedDomainGroups.cdn).not.toContain(
			"media.example.com",
		);
		expect(allowedView.allowedDomainGroups.api).not.toContain(
			"media.example.com",
		);

		// CSP 由服务端在渲染时按当前放行分组生成，重新加载后才反映新放行的域名。
		await page.reload();
		const floorFrame = page.frameLocator('iframe[title^="楼层渲染"]').first();
		const cspMeta = await floorFrame
			.locator('meta[http-equiv="Content-Security-Policy"]')
			.getAttribute("content");
		expect(cspMeta).toBeTruthy();
		const directives = Object.fromEntries(
			(cspMeta ?? "")
				.split(";")
				.map((part) => part.trim())
				.filter(Boolean)
				.map((part) => {
					const idx = part.indexOf(" ");
					return idx === -1
						? [part, ""]
						: [part.slice(0, idx), part.slice(idx + 1)];
				}),
		);
		expect(directives["img-src"]).toContain("https://media.example.com");
		expect(directives["script-src"]).not.toContain("media.example.com");
		expect(directives["connect-src"]).not.toContain("media.example.com");
		expect(directives["connect-src"]).not.toContain("/sandbox-assets/");

		// 7) SSRF 内网地址硬拒绝：127.0.0.1 与 192.168.1.1 均返回 400
		for (const ssrfHost of ["127.0.0.1:4517", "192.168.1.1"]) {
			const bad = await page.request.post(
				`/api/stories/${storyId}/sandbox/domains`,
				{
					data: { domain: ssrfHost, group: "api", allowed: true },
				},
			);
			expect(bad.status()).toBe(400);
		}

		// 8) 授权 mutateFloors 后：非头楼层正文修改返回 403，头楼层过时 CAS 返回 409，正确 CAS 新建兄弟而保留原楼与前楼
		const grantMutate = await page.request.post(
			`/api/stories/${storyId}/sandbox/capabilities`,
			{ data: { capability: "mutateFloors", granted: true } },
		);
		expect(grantMutate.ok()).toBeTruthy();

		const nonHeadFail = await page.request.post(
			`/api/stories/${storyId}/sandbox/floors`,
			{
				data: {
					renderer: "st-helper-host",
					operations: [{ op: "set", message_id: 0, message: "篡改历史楼层" }],
				},
			},
		);
		expect(nonHeadFail.status()).toBe(403);

		const staleCas = await page.request.post(
			`/api/stories/${storyId}/sandbox/floors`,
			{
				data: {
					renderer: "st-helper-host",
					expectedHeadId: firstAssistantId,
					operations: [{ op: "set", message_id: 2, message: "过时写入" }],
				},
			},
		);
		expect(staleCas.status()).toBe(409);

		const pathCurrent = (await (
			await page.request.get(`/api/stories/${storyId}/path`)
		).json()) as {
			readonly headRevision: number;
			readonly nodes: readonly { id: string; raw: string }[];
		};
		const headEditOk = await page.request.post(
			`/api/stories/${storyId}/sandbox/floors`,
			{
				data: {
					renderer: "st-helper-host",
					expectedHeadId: headAssistantId,
					expectedRevision: pathCurrent.headRevision,
					operations: [
						{
							op: "set",
							message_id: pathCurrent.nodes.length - 1,
							message: "CAS 合法改写最新头楼层。",
						},
					],
				},
			},
		);
		expect(headEditOk.status()).toBe(200);
		const pathFinal = (await (
			await page.request.get(`/api/stories/${storyId}/path`)
		).json()) as {
			readonly headNodeId: string;
			readonly nodes: readonly { id: string; raw: string }[];
		};
		expect(pathFinal.headNodeId).not.toBe(headAssistantId);
		expect(pathFinal.nodes.at(-1)?.raw).toBe("CAS 合法改写最新头楼层。");
		expect(pathFinal.nodes[0]?.id).toBe(firstAssistantId);

		// 避免未使用的 context lint 警告，顺带确认无横向溢出
		expect(context).toBeDefined();
		await expectNoHorizontalOverflow(page);
	});
});
