import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { login } from "./helpers";

/**
 * 合成重前端角色卡 1：覆盖短触发词正则开场（```text HTML 围栏 + position:fixed 全屏封面）、
 * Floor 0 多开场白 swipe_id 路由、离线 Pinia/VueRouter/showdown/marked、压缩 ESM、
 * SlashCommandParser.addCommand、#qr--bar 快捷按钮与非阻塞悬浮件入口。
 */
const HEAVY_REGEX_AND_SWIPE_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "合成重前端测试卡",
		description: "覆盖正则开场、多开场白切换、离线运行时与悬浮件的合成夹具。",
		first_mes: "<捏人233>",
		alternate_greetings: [
			"<div class='lifepath-stage' id='lp-stage'><h2>身份认证 // LIFEPATH</h2><p id='lp-ok'>已切换至开场白 #1</p></div>",
		],
		extensions: {
			regex_scripts: [
				{
					id: "r-cover",
					scriptName: "双开门封面",
					findRegex: "/<捏人233>/g",
					replaceString: [
						"```text",
						"<style>.cover-fixed{position:fixed;inset:0;min-height:62vh;background:#111827;color:#f9fafb;padding:24px}</style>",
						'<div class="cover-fixed" id="cover-root">',
						'<h1 id="cover-title">合成双开门开场</h1>',
						'<div id="offline-check">checking</div>',
						'<button id="start-btn" type="button" onclick="window.__goNextGreeting()">→ 点击开始</button>',
						"</div>",
						"<script>",
						"(function(){",
						"  var p = Pinia.createPinia();",
						'  var useS = Pinia.defineStore("t",{state:function(){return{ok:true};}});',
						"  var s = useS(p);",
						'  var r = VueRouter.createRouter({history:VueRouter.createMemoryHistory(),routes:[{path:"/",component:{template:"<div/>"}}]});',
						'  var sd = new showdown.Converter().makeHtml("**ok**");',
						'  var mk = marked("**ok**");',
						'  document.getElementById("offline-check").textContent = [s.ok, typeof r.push, sd.indexOf("strong")>0, mk.indexOf("strong")>0].join("|");',
						"  window.__goNextGreeting = async function(){ await setChatMessages([{ message_id: 0, swipe_id: 1 }]); };",
						"})();",
						"</script>",
						"```",
					].join("\n"),
					trimStrings: [],
					placement: [2],
					disabled: false,
					markdownOnly: true,
					promptOnly: false,
					runOnEdit: false,
				},
			],
			tavern_helper: {
				scripts: [
					{
						id: "s-esm-and-bar",
						name: "后台工坊脚本",
						enabled: true,
						type: "script",
						info: "",
						button: {},
						data: {},
						content: [
							"const dummy = 1; export { dummy };",
							'SillyTavern.getContext().SlashCommandParser.addCommand("ping", () => "pong");',
							"window.__barClicks = 0;",
							'eventOnButton("工坊面板", () => { window.__barClicks += 1; toastr.info("工坊已响应:" + window.__barClicks, "系统"); });',
							'appendInexistentScriptButtons([{ name: "工坊面板", visible: true }]);',
							'const orb = document.createElement("button");',
							'orb.id = "zsd-forum-orb";',
							'orb.textContent = "论坛";',
							'orb.style.cssText = "position:fixed;right:12px;bottom:12px;width:48px;height:48px";',
							'orb.addEventListener("click", () => { orb.dataset.clicked = "1"; });',
							"document.body.appendChild(orb);",
						].join("\n"),
					},
				],
			},
		},
	},
};

/**
 * 合成重前端角色卡 2（《银麒赎世》范式）：无楼层正则，后台脚本直接向 `#chat .mes[mesid="0"] .mes_text`
 * 注入交互式绑定向导，应直接停靠进第 1 楼槽位，不弹不透明白弹窗。
 */
const DIRECT_CHAT_MOUNT_CARD = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "合成首楼直挂卡",
		description:
			"测试后台脚本向 #chat .mes[mesid='0'] .mes_text 直接注入界面。",
		first_mes: "YINQI_BOOT\n如果你看到的是这段文字说明酒馆助手脚本还没有启用",
		extensions: {
			tavern_helper: {
				scripts: [
					{
						id: "s-boot-mount",
						name: "首楼直挂脚本",
						enabled: true,
						type: "script",
						info: "",
						button: {},
						data: {},
						content: [
							"(function mountWizard(){",
							'  const host = document.querySelector("#chat .mes[mesid=\\"0\\"] .mes_text");',
							"  if (!host) { setTimeout(mountWizard, 30); return; }",
							'  const box = document.createElement("div");',
							'  box.id = "neon-wizard";',
							'  box.style.cssText = "min-height:360px;padding:24px;background:#0f172a;color:#e2e8f0;";',
							'  box.innerHTML = "<h2 id=\\"wiz-title\\">霓虹绑定系统</h2><p id=\\"wiz-state\\">步骤 1</p><button id=\\"wiz-next\\" type=\\"button\\">开始绑定</button>";',
							"  host.appendChild(box);",
							'  box.querySelector("#wiz-next").addEventListener("click", function(){',
							'    box.querySelector("#wiz-state").textContent = "已进入步骤 2";',
							"  });",
							"})();",
						].join("\n"),
					},
				],
			},
		},
	},
};

test.beforeEach(async ({ page }) => {
	await login(page);
});

async function importAndOpenStory(
	page: Page,
	card: Record<string, unknown>,
	title: string,
	enableCompat = true,
): Promise<string> {
	const id = `e2e-heavy-${randomUUID()}`;
	const created = await page.request.post("/api/stories", {
		data: { id, title },
	});
	expect(created.ok()).toBeTruthy();
	const imported = await page.request.post(`/api/stories/${id}/import`, {
		data: { card: { format: "json", data: JSON.stringify(card) } },
	});
	expect(imported.ok()).toBeTruthy();
	if (enableCompat) {
		const enabled = await page.request.put(`/api/stories/${id}/plugins`, {
			data: {
				switches: {
					"native.world-codex": false,
					"compat.st-card-sandbox": true,
					"compat.st-mvu": true,
					"compat.st-worldbook": true,
					"compat.st-preset": true,
				},
			},
		});
		expect(enabled.ok()).toBeTruthy();
		const grantMutate = await page.request.post(
			`/api/stories/${id}/sandbox/capabilities`,
			{ data: { capability: "mutateFloors", granted: true } },
		);
		expect(grantMutate.ok()).toBeTruthy();
	}
	await page.goto(`/stories/${id}/play`);
	return id;
}

test("离线加载原卡变量模块，命名导入和动态导入共用校验器，保留消息与网络权限", async ({
	page,
}) => {
	const requests: string[] = [];
	page.on("request", (r) => {
		if (new URL(r.url()).hostname.endsWith("jsdelivr.net"))
			requests.push(r.url());
	});
	const script = [
		'import "https://gcore.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate@master/artifact/bundle.js";',
		'import {registerMvuSchema as register} from "https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js";',
		'const next = await import("https://cdn.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js");',
		'const schema = z.object({power:z.coerce.number().min(0).prefault(8), title:z.string().trim().prefault(" 夜航 ")});',
		"register(()=>schema);",
		'const values = Mvu.getMvuData({type:"message",message_id:-1});',
		'const proof = [values.stat_data.power,values.stat_data.title,next.registerMvuSchema===register].join("/");',
		"document.documentElement.dataset.schemaProof=proof;",
	].join("\n");
	const base = HEAVY_REGEX_AND_SWIPE_CARD.data;
	const helper = {
		...base.extensions.tavern_helper.scripts[0],
		content: script,
	};
	const card = {
		...HEAVY_REGEX_AND_SWIPE_CARD,
		data: {
			...base,
			extensions: { ...base.extensions, tavern_helper: { scripts: [helper] } },
		},
	};
	const id = await importAndOpenStory(page, card, "离线变量读回");
	const host = page.frameLocator('iframe[title="故事级原卡交互沙箱"]');
	await expect(host.locator("html")).toHaveAttribute(
		"data-schema-proof",
		"8/夜航/true",
	);
	const policy = await host
		.locator('meta[http-equiv="Content-Security-Policy"]')
		.getAttribute("content");
	expect(policy).not.toContain("jsdelivr.net");
	expect(policy).toContain("connect-src 'none'");
	expect(requests).toEqual([]);
	const before = await (
		await page.request.get(`/api/stories/${id}/sandbox`)
	).json();
	expect(before.grantedCapabilities).not.toContain("writeState");
	await page.reload();
	await expect(host.locator("html")).toHaveAttribute(
		"data-schema-proof",
		"8/夜航/true",
	);
});

test("重前端正则开场、离线 Pinia/VueRouter/Markdown、Floor 0 swipe_id 切换、#qr--bar 与悬浮入口全链路通过", async ({
	page,
}) => {
	const pageErrors: string[] = [];
	page.on("pageerror", (err) => pageErrors.push(err.message));

	await importAndOpenStory(page, HEAVY_REGEX_AND_SWIPE_CARD, "重前端回归1");

	// 1. 第 1 楼短触发词 <捏人233> 不被 isCardBootStubFloor 吞掉，且 ```text 围栏 + position:fixed 封面高度 > 300px
	const floorIframe = page.locator('iframe[title^="楼层渲染"]').first();
	await expect(floorIframe).toBeVisible({ timeout: 15_000 });
	const box = await floorIframe.boundingBox();
	expect(box?.height ?? 0).toBeGreaterThan(300);

	// 2. 离线内置 Pinia / VueRouter / showdown / marked 在零外网 CDN 放行下全部就绪
	const floorFrame = floorIframe.contentFrame();
	await expect(floorFrame.locator("#cover-title")).toHaveText("合成双开门开场");
	await expect(floorFrame.locator("#offline-check")).toHaveText(
		"true|function|true|true",
	);

	// 3. 输入框上方 #qr--bar 脚本快捷按钮出现，点击可触发宿主轻提示
	const scriptBar = page.getByTestId("sandbox-script-buttons-bar");
	await expect(scriptBar).toBeVisible({ timeout: 10_000 });
	await scriptBar.getByRole("button", { name: "工坊面板" }).click();
	await expect(page.getByText("工坊已响应:1")).toBeVisible({ timeout: 5_000 });

	// 4. 后台脚本挂载的 #zsd-forum-orb 自动浮现为非阻塞边缘胶囊
	const widgetPill = page.getByTestId("sandbox-floating-widget").first();
	await expect(widgetPill).toBeVisible({ timeout: 10_000 });
	await expect(widgetPill).toContainText("论坛");

	// 5. 点击「→ 点击开始」触发 Floor 0 setChatMessages({ message_id: 0, swipe_id: 1 }) 返回 200 并切换到第 2 个开场白
	const [mutateRes] = await Promise.all([
		page.waitForResponse(
			(r) =>
				r.url().includes("/sandbox/floors") && r.request().method() === "POST",
		),
		floorFrame.locator("#start-btn").click(),
	]);
	expect(mutateRes.status()).toBe(200);
	await expect(
		page
			.locator('iframe[title^="楼层渲染"]')
			.first()
			.contentFrame()
			.locator("#lp-ok"),
	).toHaveText("已切换至开场白 #1", { timeout: 10_000 });

	expect(pageErrors).toEqual([]);
});

test("直接挂载 #chat .mes[mesid='0'] 的超重卡自动内嵌停靠进第 1 楼槽位，不弹白弹窗且交互可用", async ({
	page,
}) => {
	const pageErrors: string[] = [];
	page.on("pageerror", (err) => pageErrors.push(err.message));

	await importAndOpenStory(page, DIRECT_CHAT_MOUNT_CARD, "重前端回归2");

	// 1. 第 1 楼自动呈现受控楼层挂点，且常驻宿主处于 inline-docked 态而非 modal 白弹窗
	const slot = page.getByTestId("sandbox-floor-slot");
	await expect(slot).toBeVisible({ timeout: 15_000 });
	const hostPortal = page.getByTestId("story-sandbox-host");
	await expect(hostPortal).toHaveAttribute("data-inline-docked", "true");
	await expect(hostPortal).not.toHaveClass(/\bmodal\b/);

	// 2. 停靠在首楼槽位里的活体 UI 可直接点击交互
	const hostFrame = hostPortal.locator("iframe").contentFrame();
	await expect(hostFrame.locator("#wiz-title")).toHaveText("霓虹绑定系统");
	await hostFrame.locator("#wiz-next").click();
	await expect(hostFrame.locator("#wiz-state")).toHaveText("已进入步骤 2");

	// 3. 点击「查看原文」按 I4/I8 随时回退原文展示
	await slot.getByRole("button", { name: "查看原文" }).click();
	await expect(page.getByText("YINQI_BOOT")).toBeVisible();

	expect(pageErrors).toEqual([]);
});
