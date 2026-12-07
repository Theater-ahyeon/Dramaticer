import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login } from "./helpers";

test("从书架进入创世工坊共创、导入 SKILL.md、导出故事包并定稿游玩", async ({
	page,
}) => {
	await login(page);
	await page.goto("/");
	const studioLink = page.getByRole("link", { name: "创世工坊" }).first();
	await expect(studioLink).toBeVisible();
	await studioLink.click();

	await expect(page).toHaveURL(/\/worldsmith\/.+/);
	// 若复用前序用例残留会话（已定稿），新建独立构思会话
	const newBtn = page.getByRole("button", { name: "＋ 新建构思" });
	await newBtn.click();
	await expectNoHorizontalOverflow(page);

	const input = page.getByLabel("向创世向导发送消息");
	await expect(input).toBeVisible();
	await input.fill("帮我构思一个雾港档案社世界并配置防出戏审计技能。");
	await page.getByRole("button", { name: "发送" }).click();

	await expect(
		page.getByText("已根据你的想法建立《雾港档案社》世界法则"),
	).toBeVisible({ timeout: 25_000 });
	await expect(page.getByRole("button", { name: "发送" })).toBeVisible({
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
	const skillInput = page.locator('.ws-skill-file-label input[type="file"]');
	await skillInput.setInputFiles({
		name: "e2e-writer-skill.md",
		mimeType: "text/markdown",
		buffer: Buffer.from(
			[
				"---",
				"name: e2e-writer-skill",
				"description: E2E 导入文风",
				"audience: writer",
				"---",
				"保持克制冷静的短句节奏。",
			].join("\n"),
		),
	});
	await expect(
		draftPane.getByText("e2e-writer-skill", { exact: true }),
	).toBeVisible();

	// 导入带 id、enabled: false、多行 description 与引号逗号 bannedWords 的 SKILL.md
	await skillInput.setInputFiles({
		name: "custom-client-skill.md",
		mimeType: "text/markdown",
		buffer: Buffer.from(
			[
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
			].join("\n"),
		),
	});
	await expect(draftPane.getByText("_my_skill", { exact: true })).toBeVisible();
	await expect(draftPane.locator('input[value="多行描述内容"]')).toBeVisible();
	await expect(draftPane.locator('input[value="甲,乙, 丙"]')).toBeVisible();

	const saveBtn = page.getByRole("button", { name: "保存草案 *" });
	await expect(saveBtn).toBeVisible();
	await saveBtn.click();
	await expect(page.getByRole("button", { name: "已保存" })).toBeVisible();

	// 定稿前导出故事包 (.dramaticer.zip)；窄屏（≤960px）收拢在「更多构思操作」溢出菜单内
	const downloadPromise = page.waitForEvent("download");
	const exportBtn = page.getByRole("button", { name: "导出故事包" });
	if (await exportBtn.isVisible()) {
		await exportBtn.click();
	} else {
		await page.getByRole("button", { name: "更多构思操作" }).click();
		await page.getByRole("menuitem", { name: "导出故事包" }).click();
	}
	const download = await downloadPromise;
	expect(download.suggestedFilename()).toMatch(/\.dramaticer\.zip$/);
	const downloadedPath = await download.path();
	if (downloadedPath) {
		expect(readFileSync(downloadedPath).byteLength).toBeGreaterThan(100);
	}

	// 定稿生成正式故事并进入游玩页面
	await page.getByRole("button", { name: "生成故事并开始游玩" }).click();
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
});
