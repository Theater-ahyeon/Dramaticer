import { deflateSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/shell/testids";
import {
	expectNoHorizontalOverflow,
	login,
	openNewStoryPreview,
	openStoryCardManagement,
} from "./helpers";

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC_TABLE = (() => {
	const table = new Int32Array(256);
	for (let i = 0; i < 256; i += 1) {
		let v = i;
		for (let b = 0; b < 8; b += 1) {
			v = (v & 1) === 1 ? 0xedb88320 ^ (v >>> 1) : v >>> 1;
		}
		table[i] = v;
	}
	return table;
})();

function crc32(bytes: Buffer): number {
	let v = -1;
	for (const b of bytes) {
		v = CRC_TABLE[(v ^ b) & 0xff] ^ (v >>> 8);
	}
	return (v ^ -1) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length, 0);
	const payload = Buffer.concat([Buffer.from(type, "ascii"), data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(payload), 0);
	return Buffer.concat([len, payload, crc]);
}

function buildTinyPng(charaJson?: Record<string, unknown>): Buffer {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(1, 0);
	ihdr.writeUInt32BE(1, 4);
	ihdr[8] = 8;
	ihdr[9] = 2;
	const idat = deflateSync(Buffer.from([0, 255, 0, 0]));
	const chunks = [
		PNG_SIG,
		makePngChunk("IHDR", ihdr),
		...(charaJson
			? [
					makePngChunk(
						"tEXt",
						Buffer.concat([
							Buffer.from("chara\0", "latin1"),
							Buffer.from(
								Buffer.from(JSON.stringify(charaJson), "utf8").toString(
									"base64",
								),
								"latin1",
							),
						]),
					),
				]
			: []),
		makePngChunk("IDAT", idat),
		makePngChunk("IEND", Buffer.alloc(0)),
	];
	return Buffer.concat(chunks);
}

test.describe("Wave 0 产品化闭环验收", () => {
	test("W0-M1/M3: 渠道配置管理、首次向导、人设全字段持久化、零假UI与移动端顶栏≤4按钮", async ({
		page,
	}, testInfo) => {
		const isMobile = testInfo.project.name === "mobile";
		const consoleErrors: string[] = [];
		const pageErrors: string[] = [];
		page.on("console", (m) => {
			if (m.type() === "error") consoleErrors.push(m.text());
		});
		page.on("pageerror", (e) => pageErrors.push(e.message));

		await login(page);

		// 1. 设置页：无 AudioBgmStudio/PanelStudio 假入口，存在完整渠道 CRUD 编辑区
		await page.goto("/settings");
		await expect(page.getByTestId(NEXT_TESTIDS.settingsView)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.channelsSection)).toBeVisible();
		await expect(page.getByText("AudioBgmStudio")).toHaveCount(0);
		await expect(page.getByText("PanelStudio")).toHaveCount(0);
		await expect(page.getByText("音乐工坊")).toHaveCount(0);
		await expect(page.getByText("面板工坊")).toHaveCount(0);

		// 打开首次连接向导（即使已有默认渠道，也可从设置页打开向导并走完 3 步或关闭）
		await page.getByTestId(NEXT_TESTIDS.channelsOpenWizardBtn).click();
		await expect(page.getByTestId(NEXT_TESTIDS.wizardDialog)).toBeVisible();
		await expect(
			page.getByTestId(NEXT_TESTIDS.wizardStepIndicator),
		).toContainText("第 1 / 3 步");
		await page
			.getByTestId(`${NEXT_TESTIDS.wizardProviderPrefix}openai`)
			.click();
		await page.getByTestId(NEXT_TESTIDS.wizardNextBtn).click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.wizardStepIndicator),
		).toContainText("第 2 / 3 步");
		await page.getByTestId(NEXT_TESTIDS.wizardDismissBtn).click();
		await expect(page.getByTestId(NEXT_TESTIDS.wizardDialog)).toHaveCount(0);

		// 渠道表单验证：添加本地免密渠道、修改再删除（不污染真实服务 channels.yaml）
		await page
			.getByTestId(NEXT_TESTIDS.channelsTemplateSelect)
			.selectOption("ollama");
		await page.getByTestId(NEXT_TESTIDS.channelsAddBtn).click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.channelsItemPrefix}ollama`),
		).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.channelsIdInput)).toHaveValue(
			"ollama",
		);
		await expect(
			page.getByTestId(NEXT_TESTIDS.channelsBaseUrlInput),
		).toHaveValue("http://127.0.0.1:11434/v1");
		await page
			.getByTestId(`${NEXT_TESTIDS.channelsDeleteBtnPrefix}ollama`)
			.click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.channelsItemPrefix}ollama`),
		).toHaveCount(0);

		// 选择已有的 writer 渠道，拉取模型列表并运行连通性测试
		await page.getByTestId(`${NEXT_TESTIDS.channelsItemPrefix}writer`).click();
		await page.getByTestId(NEXT_TESTIDS.channelsFetchModelsBtn).click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.channelsModelPicker),
		).toBeVisible({
			timeout: 15_000,
		});
		await page.getByTestId(NEXT_TESTIDS.channelsProbeBtn).click();
		await expect(
			page.getByTestId(NEXT_TESTIDS.channelsProbeResult),
		).toBeVisible({
			timeout: 20_000,
		});
		await expect(
			page.getByTestId(NEXT_TESTIDS.channelsProbeResult),
		).toHaveAttribute("data-probe-kind", "ok");

		// 2. 资产库 & 主角人设：无 PanelStudio，avatarMediaId + injectPosition/Depth/Role 刷新不丢
		await page.goto("/assets/personas");
		await expect(page.getByTestId("assets-studio-page")).toBeVisible();
		await expect(page.getByText("面板工坊")).toHaveCount(0);
		await page.getByTestId("persona-new-btn").click();
		await page.getByTestId("persona-avatar-input").setInputFiles({
			name: "avatar.png",
			mimeType: "image/png",
			buffer: buildTinyPng(),
		});
		await expect(page.getByTestId("persona-avatar-preview")).toBeVisible();
		await page.getByTestId("persona-name-input").fill("W0旅人");
		await page
			.getByTestId("persona-description-input")
			.fill("随身携带黄铜怀表的调查员");
		await page
			.getByTestId("persona-inject-position-select")
			.selectOption("in_chat");
		await page.getByTestId("persona-inject-depth-input").fill("3");
		await page.getByTestId("persona-inject-role-select").selectOption("system");
		await page.getByTestId("persona-save-btn").click();
		await expect(page.getByText("已保存人设「W0旅人」")).toBeVisible();

		await page.reload();
		await page
			.locator('[data-testid^="persona-item-"]', { hasText: "W0旅人" })
			.first()
			.click();
		await expect(page.getByTestId("persona-avatar-preview")).toBeVisible();
		await expect(
			page.getByTestId("persona-inject-position-select"),
		).toHaveValue("in_chat");
		await expect(page.getByTestId("persona-inject-depth-input")).toHaveValue(
			"3",
		);
		await expect(page.getByTestId("persona-inject-role-select")).toHaveValue(
			"system",
		);

		// 3. 移动端顶栏 <= 4 按钮 & 禁用 visual-stage 时无 CompanionStage
		await page.goto("/");
		await page.getByTestId(NEXT_TESTIDS.shelfDemoBtn).click();
		await page.waitForURL(/\/stories\/[^/]+\/play/);
		await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
		await expect(page.getByTestId(NEXT_TESTIDS.companionToggleBtn)).toHaveCount(
			0,
		);
		await expect(page.getByTestId("companion-stage")).toHaveCount(0);
		if (isMobile) {
			const topbarButtons = page
				.getByTestId(NEXT_TESTIDS.playTopbar)
				.locator("button:visible");
			expect(await topbarButtons.count()).toBeLessThanOrEqual(4);
		}
		await expectNoHorizontalOverflow(page);

		expect(consoleErrors).toEqual([]);
		expect(pageErrors).toEqual([]);
	});

	test("W0-M2: floorZero 真实落库、.json/.png ST 卡导入、重命名/置顶/归档/恢复", async ({
		page,
	}) => {
		const consoleErrors: string[] = [];
		const pageErrors: string[] = [];
		page.on("console", (m) => {
			if (m.type() === "error") consoleErrors.push(m.text());
		});
		page.on("pageerror", (e) => pageErrors.push(e.message));

		await login(page);
		await page.goto("/");

		// 1. 选择第 0 楼预设并创建，刷新后仍显示该 floorZero
		await openNewStoryPreview(page);
		await page
			.getByTestId(`${NEXT_TESTIDS.onboardingPresetPrefix}starlit-archive`)
			.click();
		await page.getByTestId(NEXT_TESTIDS.onboardingStartBtn).click();
		await page.waitForURL(/\/stories\/[^/]+\/play/);
		const floorZeroText = "观星台地下三层的羊皮卷突然自己翻过两页";
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
			floorZeroText,
		);
		await page.reload();
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
			floorZeroText,
		);

		// 2. 书架导入 .json 与 .png ST 角色卡
		await page.getByTestId(NEXT_TESTIDS.navShelf).click();
		await expect(page.getByTestId(NEXT_TESTIDS.shelfDropzone)).toBeVisible();

		const jsonCard = {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "W0JSON卡角色",
				description: "测试 JSON 导入",
				first_mes: "**黑曜石**门扉缓缓开启，*寒风*扑面而来。",
			},
		};
		await page.getByTestId(NEXT_TESTIDS.shelfImportInput).setInputFiles({
			name: "w0-json-card.json",
			mimeType: "application/json",
			buffer: Buffer.from(JSON.stringify(jsonCard), "utf8"),
		});
		await page.waitForURL(/\/stories\/[^/]+\/play/);
		// 验证 Markdown 渲染（<strong>黑曜石</strong> 与 <em>寒风</em>）
		await expect(
			page.locator(
				`[data-testid^="${NEXT_TESTIDS.floorRichBodyPrefix}"] strong`,
			),
		).toContainText("黑曜石");
		await expect(
			page.locator(`[data-testid^="${NEXT_TESTIDS.floorRichBodyPrefix}"] em`),
		).toContainText("寒风");

		await page.getByTestId(NEXT_TESTIDS.navShelf).click();
		const pngCard = {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "W0PNG卡角色",
				description: "测试 PNG 导入",
				first_mes: "钟塔的指针指向午夜。",
			},
		};
		await page.getByTestId(NEXT_TESTIDS.shelfImportInput).setInputFiles({
			name: "w0-png-card.png",
			mimeType: "image/png",
			buffer: buildTinyPng(pngCard),
		});
		await page.waitForURL(/\/stories\/[^/]+\/play/);
		const pngStoryId = decodeURIComponent(
			page.url().match(/\/stories\/([^/]+)\/play/)?.[1] ?? "",
		);
		expect(pngStoryId).not.toBe("");
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toContainText(
			"钟塔的指针指向午夜。",
		);

		// 3. 故事卡片重命名 / 置顶 / 归档 / 已归档恢复
		await page.getByTestId(NEXT_TESTIDS.navShelf).click();
		await openStoryCardManagement(page, pngStoryId);
		await page
			.getByTestId(`${NEXT_TESTIDS.shelfStoryRenameBtnPrefix}${pngStoryId}`)
			.click();
		await page
			.getByTestId(`${NEXT_TESTIDS.shelfStoryRenameInputPrefix}${pngStoryId}`)
			.fill("W0PNG卡-已改名");
		await page
			.getByTestId(`${NEXT_TESTIDS.shelfStoryRenameSavePrefix}${pngStoryId}`)
			.click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${pngStoryId}`),
		).toContainText("W0PNG卡-已改名");

		await page
			.getByTestId(`${NEXT_TESTIDS.shelfStoryPinBtnPrefix}${pngStoryId}`)
			.click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${pngStoryId}`),
		).toContainText("置顶");

		await openStoryCardManagement(page, pngStoryId);
		await page
			.getByTestId(`${NEXT_TESTIDS.shelfStoryArchiveBtnPrefix}${pngStoryId}`)
			.click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${pngStoryId}`),
		).toHaveCount(0);

		await page.getByTestId(NEXT_TESTIDS.shelfFilterArchived).click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${pngStoryId}`),
		).toBeVisible();
		await page
			.getByTestId(`${NEXT_TESTIDS.shelfStoryRestoreBtnPrefix}${pngStoryId}`)
			.click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${pngStoryId}`),
		).toHaveCount(0);

		await page.getByTestId(NEXT_TESTIDS.shelfFilterActive).click();
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.shelfStoryCardPrefix}${pngStoryId}`),
		).toBeVisible();

		expect(consoleErrors).toEqual([]);
		expect(pageErrors).toEqual([]);
	});

	test("W0-M4: 思考折叠、多模态附件持久化、真流式候选切换、原卡沙箱非桩挂载", async ({
		page,
	}) => {
		const consoleErrors: string[] = [];
		const pageErrors: string[] = [];
		page.on("console", (m) => {
			if (m.type() === "error") consoleErrors.push(m.text());
		});
		page.on("pageerror", (e) => pageErrors.push(e.message));

		await login(page);

		// 1. 创建含 floorZero 与 ST 沙箱前后端渲染的故事
		const res = await page.request.post("/api/stories", {
			data: {
				title: "W0M4验证",
				openingText: "第一幕：**星光**落在台面上。",
			},
		});
		expect(res.ok()).toBeTruthy();
		const created = (await res.json()) as { id: string };
		const storyId = created.id;

		await page.goto(`/stories/${storyId}/play`);
		await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toBeVisible();
		// root floorZero 不允许新增候选 / 重新生成
		await expect(
			page.getByTestId(NEXT_TESTIDS.floorAddCandidateBtn),
		).toBeDisabled();

		// 2. 上传多模态图片附件 + 发送回合，验证思考折叠与附件持久化
		await page.getByTestId(NEXT_TESTIDS.composerAttachInput).setInputFiles({
			name: "clue.png",
			mimeType: "image/png",
			buffer: buildTinyPng(),
		});
		await expect(
			page.getByTestId(NEXT_TESTIDS.composerAttachList),
		).toContainText("clue.png");
		await page
			.getByTestId(NEXT_TESTIDS.composerTextarea)
			.fill("查看桌上的旧照片。");
		await page.getByTestId(NEXT_TESTIDS.composerSendBtn).click();

		// 等待思考折叠与助手正文落定
		await expect(page.locator("details.block-thinking").first()).toBeVisible({
			timeout: 30_000,
		});
		await expect(
			page.locator("details.block-thinking summary").first(),
		).toHaveText("思考");
		await expect(
			page.locator('[data-testid^="next-floor-attachments-"] img').first(),
		).toBeVisible();

		// 刷新后用户图片附件与思考折叠仍然存在
		await page.reload();
		await expect(
			page.locator('[data-testid^="next-floor-attachments-"] img').first(),
		).toBeVisible();
		await expect(page.locator("details.block-thinking").first()).toBeVisible();

		// 3. 点击「换个回答」生成真候选并内联 ‹ 2/2 › 切换
		await page.getByTestId(NEXT_TESTIDS.floorAddCandidateBtn).click();
		const swipeBadge = page
			.locator('[data-testid^="next-floor-swipe-"]')
			.filter({ hasText: "2/2" })
			.first();
		await expect(swipeBadge).toBeVisible({ timeout: 30_000 });
		await page
			.locator('[data-testid^="next-floor-swipe-prev-"]')
			.first()
			.click();
		await expect(
			page
				.locator('[data-testid^="next-floor-swipe-"]')
				.filter({ hasText: "1/2" })
				.first(),
		).toBeVisible();

		// 4. 导入含沙箱前端的重卡并开启 compat.st-card-sandbox，验证无 <p>${title}</p> 桩且挂载真实 StorySandboxHost
		const sandboxCard = {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "W0沙箱验证卡",
				description: "验证真实 StorySandboxHost 挂载",
				first_mes: "沙箱楼层文本",
				extensions: {
					tavern_helper: {
						scripts: [
							{
								id: "w0-ui",
								name: "W0界面",
								enabled: true,
								type: "script",
								info: "",
								button: {},
								data: {},
								content:
									'const el=document.createElement("div");el.id="w0-mounted";el.textContent="REAL_SANDBOX_OK";document.body.appendChild(el);',
							},
						],
					},
				},
			},
		};
		const cardRes = await page.request.post("/api/stories/from-card", {
			data: {
				card: { format: "json", data: JSON.stringify(sandboxCard) },
			},
		});
		expect(cardRes.ok()).toBeTruthy();
		const cardStory = (await cardRes.json()) as { story: { id: string } };
		await page.request.put(`/api/stories/${cardStory.story.id}/plugins`, {
			data: { switches: { "compat.st-card-sandbox": true } },
		});

		await page.goto(`/stories/${cardStory.story.id}/play`);
		await expect(page.getByTestId("story-sandbox-host")).toBeAttached({
			timeout: 15_000,
		});
		// 确认不存在旧桩 <iframe srcdoc="...<p>W0沙箱验证卡</p>...">
		const stubIframes = page.locator('iframe[srcdoc*="W0沙箱验证卡"]');
		await expect(stubIframes).toHaveCount(0);

		expect(consoleErrors).toEqual([]);
		expect(pageErrors).toEqual([]);
	});
});
