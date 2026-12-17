import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	expectNoHorizontalOverflow,
	login,
	openNewStoryPreview,
} from "./helpers";
import { createWorldsmithDiagProbe } from "./worldsmith-diag";

let diagDump: ((testName: string) => Promise<string | null>) | null = null;

test.afterEach(async ({ page: _page }, testInfo) => {
	if (testInfo.status === "passed" || diagDump === null) return;
	const file = await diagDump(testInfo.title);
	if (file !== null) console.log(`worldsmith 失败现场：${file}`);
	diagDump = null;
});

const SKILL_WRITER = [
	"---",
	"name: e2e-writer-skill",
	"description: E2E 导入文风",
	"audience: writer",
	"---",
	"保持克制冷静的短句节奏。",
].join("\n");

const SKILL_CUSTOM = [
	"---",
	"id: custom-client-id",
	"name: _my_skill",
	"description: |",
	"  多行描述内容",
	"audience: auditor",
	'bannedWords: ["甲,乙", "丙"]',
	"enabled: false",
	"---",
	"保留完整元信息的审计正文。",
].join("\n");

test("从书架进入创世工坊共创、导入 SKILL.md、导出故事包并定稿游玩", async ({
	page,
}) => {
	diagDump = createWorldsmithDiagProbe(page).dump;
	await login(page);
	await page.goto("/");
	const studioLink = page.getByTestId(NEXT_TESTIDS.shelfWorldsmithLink);
	await expect(studioLink).toBeVisible();
	await studioLink.click();

	await expect(page).toHaveURL(/\/worldsmith\/.+/);
	await expect(page.getByTestId(NEXT_TESTIDS.worldsmithView)).toBeVisible();
	// 若复用前序用例残留会话（已定稿），新建独立构思会话。
	// `createSession` 先建会话再 `navigate`，路由参数变化会重挂载视图并清空输入；
	// 必须等 URL 切到新会话再填，否则填进去的内容会被这次重挂载丢掉。
	const urlBeforeNew = page.url();
	await page.getByTestId(NEXT_TESTIDS.worldsmithNewBtn).click();
	await expect.poll(() => page.url()).not.toBe(urlBeforeNew);
	await expectNoHorizontalOverflow(page);

	const input = page.getByTestId(NEXT_TESTIDS.worldsmithComposerInput);
	await expect(input).toBeVisible();
	await input.fill("帮我构思一个雾港档案社世界并配置防出戏审计技能。");
	await page.getByTestId(NEXT_TESTIDS.worldsmithSendBtn).click();

	await expect(
		page.getByText("已根据你的想法建立《雾港档案社》世界法则"),
	).toBeVisible({ timeout: 25_000 });
	await expect(page.getByTestId(NEXT_TESTIDS.worldsmithSendBtn)).toBeVisible({
		timeout: 25_000,
	});

	// 右侧世界草案同步更新（移动端先切到世界草案分页）
	const mobDraftTab = page.getByRole("tab", { name: /^世界草案/ });
	if (await mobDraftTab.isVisible().catch(() => false)) {
		await mobDraftTab.click();
	}
	const storyTitleInput = page
		.getByRole("tabpanel")
		.or(page.locator(".ws-draft-body"))
		.locator("input")
		.first();
	await expect(storyTitleInput).toHaveValue("雾港档案社");

	await page.getByRole("tab", { name: "世界法则" }).click();
	await expect(
		page.locator('.ws-draft-body input[value="十点海雾宵禁"]'),
	).toBeVisible();

	await page.getByRole("tab", { name: "角色与关系" }).click();
	await expect(
		page.locator('.ws-draft-body input[value="林默"]'),
	).toBeVisible();

	await page.getByRole("tab", { name: "技能" }).click();
	const draftPane = page.locator(".ws-draft-body");
	await expect(
		draftPane.getByText("雾港防出戏审计", { exact: true }),
	).toBeVisible();
	await expect(draftPane.getByText("后台审计用").first()).toBeVisible();
	await expect(
		draftPane.locator('input[value="系统面板, 打卡下班"]'),
	).toBeVisible();

	// 通过 UI 导入 SKILL.md 文件
	const skillInput = page.getByTestId(NEXT_TESTIDS.worldsmithSkillFileInput);
	await skillInput.setInputFiles({
		name: "e2e-writer-skill.md",
		mimeType: "text/markdown",
		buffer: Buffer.from(SKILL_WRITER),
	});
	await expect(
		draftPane.getByText("e2e-writer-skill", { exact: true }),
	).toBeVisible();

	// 导入带 id、enabled: false、多行 description 与引号逗号 bannedWords 的 SKILL.md
	await skillInput.setInputFiles({
		name: "custom-client-skill.md",
		mimeType: "text/markdown",
		buffer: Buffer.from(SKILL_CUSTOM),
	});
	await expect(draftPane.getByText("_my_skill", { exact: true })).toBeVisible();
	await expect(draftPane.locator('input[value="多行描述内容"]')).toBeVisible();
	await expect(draftPane.locator('input[value="甲,乙, 丙"]')).toBeVisible();

	const saveBtn = page.getByTestId(NEXT_TESTIDS.worldsmithSaveBtn);
	await expect(saveBtn).toBeVisible();
	await saveBtn.click();
	await expect(saveBtn).toHaveText("已保存");

	// 定稿前导出故事包 (.dramaticer.zip)；窄屏（≤960px）收拢在「更多构思操作」溢出菜单内
	const downloadPromise = page.waitForEvent("download");
	const exportBtn = page.getByTestId(NEXT_TESTIDS.worldsmithExportPackBtn);
	if (await exportBtn.isVisible()) {
		await exportBtn.click();
	} else {
		await page.getByTestId(NEXT_TESTIDS.worldsmithMoreBtn).click();
		await page.getByRole("menuitem", { name: "导出故事包" }).click();
	}
	const download = await downloadPromise;
	expect(download.suggestedFilename()).toMatch(/\.dramaticer\.zip$/);
	const downloadedPath = await download.path();
	if (downloadedPath !== null) {
		expect(readFileSync(downloadedPath).byteLength).toBeGreaterThan(100);
	}

	// 定稿生成正式故事并进入游玩页面
	const finalizeBtn = page.getByTestId(NEXT_TESTIDS.worldsmithFinalizeBtn);
	if (await finalizeBtn.isVisible()) {
		await finalizeBtn.click();
	} else {
		await page.getByTestId(NEXT_TESTIDS.worldsmithMoreBtn).click();
		await page.getByRole("menuitem", { name: "生成故事并开始游玩" }).click();
	}
	await expect(page).toHaveURL(/\/stories\/[^/]+\/play/);
	await expect(
		page.getByText("雾气漫过石堤时，林默推开了档案室的木门。").first(),
	).toBeVisible({ timeout: 20_000 });

	const match = /\/stories\/([^/]+)\/play/.exec(page.url());
	expect(match).not.toBeNull();
	const storyId = decodeURIComponent(match?.[1] ?? "");

	// 校验服务端技能与世界法典均已落盘
	const skillsRes = await page.request.get(
		`/api/stories/${encodeURIComponent(storyId)}/plugins/skills`,
	);
	expect(skillsRes.ok()).toBeTruthy();
	const skillsBody = (await skillsRes.json()) as {
		skills: readonly {
			id: string;
			audience: string;
			description: string;
			bannedWords: string[];
			enabled: boolean;
		}[];
	};
	expect(skillsBody.skills.map((s) => s.id)).toEqual(
		expect.arrayContaining([
			"e2e-auditor-skill",
			"skill.e2e-writer-skill",
			"custom-client-id",
		]),
	);
	const customSkill = skillsBody.skills.find(
		(s) => s.id === "custom-client-id",
	);
	expect(customSkill?.enabled).toBe(false);
	expect(customSkill?.description).toBe("多行描述内容");
	expect(customSkill?.bannedWords).toEqual(["甲,乙", "丙"]);

	const codexRes = await page.request.get(
		`/api/stories/${encodeURIComponent(storyId)}/codex`,
	);
	expect(codexRes.ok()).toBeTruthy();
	const codexBody = (await codexRes.json()) as {
		axioms: readonly { title: string }[];
		profiles: readonly { name: string }[];
	};
	expect(codexBody.axioms.map((a) => a.title)).toContain("十点海雾宵禁");
	expect(codexBody.profiles.map((p) => p.name)).toContain("林默");

	// 定稿后可直接开玩：发出第一回合不报错
	const beforePath = (await (
		await page.request.get(`/api/stories/${encodeURIComponent(storyId)}/path`)
	).json()) as { nodes: readonly { id: string }[] };
	await page.getByTestId(NEXT_TESTIDS.composerTextarea).fill("我走进档案室。");
	await page.getByTestId(NEXT_TESTIDS.composerSendBtn).click();
	await expect
		.poll(
			async () => {
				const res = await page.request.get(
					`/api/stories/${encodeURIComponent(storyId)}/path`,
				);
				const body = (await res.json()) as {
					nodes: readonly { id: string }[];
				};
				return body.nodes.length;
			},
			{ timeout: 40_000 },
		)
		.toBeGreaterThan(beforePath.nodes.length + 1);
	await expect(page.getByTestId(NEXT_TESTIDS.composerStopBtn)).toHaveCount(0, {
		timeout: 40_000,
	});
});

test("创世工坊保存失败不显示成功提示，也不留下半成品故事", async ({ page }) => {
	await login(page);
	await page.goto("/worldsmith");
	await expect(page.getByTestId(NEXT_TESTIDS.worldsmithView)).toBeVisible();
	await page.getByTestId(NEXT_TESTIDS.worldsmithNewBtn).click();
	await expect(page).toHaveURL(/\/worldsmith\/.+/);

	const sessionId = /\/worldsmith\/([^/?#]+)/.exec(page.url())?.[1] ?? "";
	expect(sessionId.length).toBeGreaterThan(0);
	const storiesBefore = (await (
		await page.request.get("/api/stories")
	).json()) as readonly { id: string }[];

	await page.route("**/api/worldsmith/sessions/*/finalize", (route) =>
		route.fulfill({
			status: 500,
			contentType: "application/json",
			body: JSON.stringify({
				error: { code: "internal", message: "定稿写入失败" },
			}),
		}),
	);

	// 让草案满足定稿条件（标题 + 开场白）
	await page.getByRole("tab", { name: "故事" }).click();
	const titleInput = page.locator(".ws-draft-body input").first();
	await titleInput.fill("保存失败样本");
	await page
		.locator(".ws-draft-body textarea")
		.first()
		.fill("测试用简介，确保草案可定稿。");
	await page.locator(".ws-draft-body textarea").last().fill("雾里有人推门。");

	const finalizeBtn = page.getByTestId(NEXT_TESTIDS.worldsmithFinalizeBtn);
	if (await finalizeBtn.isVisible()) {
		await finalizeBtn.click();
	} else {
		await page.getByTestId(NEXT_TESTIDS.worldsmithMoreBtn).click();
		await page.getByRole("menuitem", { name: "生成故事并开始游玩" }).click();
	}
	await expect(page.getByRole("alert").first()).toContainText("定稿写入失败");
	await expect(page).not.toHaveURL(/\/stories\/[^/]+\/play/);
	await expect(page.getByText("已生成故事", { exact: false })).toHaveCount(0);

	const storiesAfter = (await (
		await page.request.get("/api/stories")
	).json()) as readonly { id: string }[];
	expect(storiesAfter.length).toBe(storiesBefore.length);
});

test("创世工坊入口可达，返回书架后仍能看到已生成的故事", async ({ page }) => {
	await login(page);
	await page.goto("/");
	const link = page.getByTestId(NEXT_TESTIDS.shelfWorldsmithLink);
	await expect(link).toBeVisible();
	await link.click();
	await expect(page.getByTestId(NEXT_TESTIDS.worldsmithView)).toBeVisible();
	await page.getByRole("link", { name: "返回书架" }).click();
	await expect(page.getByTestId(NEXT_TESTIDS.shelfView)).toBeVisible();
	await openNewStoryPreview(page);
	await expect(page.getByTestId(NEXT_TESTIDS.shelfNewStoryTitle)).toBeVisible();
	await expectNoHorizontalOverflow(page);
});
