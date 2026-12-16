import { type Page, expect, test } from "@playwright/test";
import { createImportedStory, login } from "./helpers";

// v4 的「故事记事」是记忆页里按实体分页、按 base/now/past 分节的 contenteditable 区块，
// 带自动锁定、版本列表与「回到这一版」。
// 现行壳的记忆签只有台账与认知矩阵，`notebook` 在 packages/web/src 零命中（UI 未接线），
// 但服务端接口完整：GET /memory 返回 notebook，POST /memory/notebook 改一节，
// GET /memory/notebook/history 列版本，POST /memory/notebook/rollback 回滚。
// 本用例按真实存在的接口核对这三件事，UI 接线记入缺口。

interface NotebookPage {
	readonly entityId: string;
	readonly name: string;
	readonly base: string;
	readonly now: string;
	readonly past: readonly unknown[];
	/** 已锁定的节名，`"base" | "now" | "past"`。 */
	readonly locked: readonly string[];
	readonly versionId: number;
}

interface NotebookView {
	readonly notebook: readonly NotebookPage[];
}

/** 导入卡后故事里的第一个实体；记事页按实体版本生成。 */
async function firstEntityId(page: Page, storyId: string): Promise<string> {
	const res = await page.request.get(`/api/stories/${storyId}/entities`);
	expect(res.ok()).toBeTruthy();
	const body = (await res.json()) as {
		entities: readonly { id: string }[];
	};
	const id = body.entities[0]?.id;
	if (id === undefined) throw new Error("导入卡后没有实体");
	return id;
}

async function readNotebook(
	page: Page,
	storyId: string,
): Promise<NotebookView> {
	const res = await page.request.get(`/api/stories/${storyId}/memory`);
	expect(res.ok()).toBeTruthy();
	return (await res.json()) as NotebookView;
}

test.describe("故事记事", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("就地编辑：改「现在」后保存，重新读回仍在", async ({ page }) => {
		const storyId = await createImportedStory(page, `记事编辑 ${Date.now()}`);
		// 记事页按实体版本生成；先给导入卡里的角色写一节，页面才会出现。
		const entityId = await firstEntityId(page, storyId);
		const saved = await page.request.post(
			`/api/stories/${storyId}/memory/notebook`,
			{ data: { entityId, section: "now", text: "林雪决定今晚守在门厅。" } },
		);
		expect(saved.ok()).toBeTruthy();

		const after = await readNotebook(page, storyId);
		const page2 = after.notebook.find((p) => p.entityId === entityId);
		expect(page2?.now).toBe("林雪决定今晚守在门厅。");
	});

	test("自动锁定：改过的节显示已锁定，可以解锁", async ({ page }) => {
		const storyId = await createImportedStory(page, `记事锁定 ${Date.now()}`);
		const entityId = await firstEntityId(page, storyId);
		const saved = await page.request.post(
			`/api/stories/${storyId}/memory/notebook`,
			{ data: { entityId, section: "now", text: "林雪在等人。" } },
		);
		expect(saved.ok()).toBeTruthy();
		let after = await readNotebook(page, storyId);
		expect(
			after.notebook.find((p) => p.entityId === entityId)?.locked,
		).toContain("now");

		const unlocked = await page.request.post(
			`/api/stories/${storyId}/memory/notebook`,
			{ data: { entityId, section: "now", locked: false } },
		);
		expect(unlocked.ok()).toBeTruthy();
		after = await readNotebook(page, storyId);
		expect(
			after.notebook.find((p) => p.entityId === entityId)?.locked,
		).not.toContain("now");
	});

	test("撤销：回到上一版，旧版本仍在版本列表里", async ({ page }) => {
		const storyId = await createImportedStory(page, `记事撤销 ${Date.now()}`);
		const entityId = await firstEntityId(page, storyId);
		const seeded = await page.request.post(
			`/api/stories/${storyId}/memory/notebook`,
			{ data: { entityId, section: "now", text: "最初的一句。" } },
		);
		expect(seeded.ok()).toBeTruthy();
		const originalText = "最初的一句。";

		await page.request.post(`/api/stories/${storyId}/memory/notebook`, {
			data: { entityId, section: "now", text: "改过的一句。" },
		});
		const historyRes = await page.request.get(
			`/api/stories/${storyId}/memory/notebook/history?entity=${encodeURIComponent(entityId)}`,
		);
		expect(historyRes.ok()).toBeTruthy();
		const history = (await historyRes.json()) as {
			versions: readonly { id: number; now: string }[];
		};
		expect(history.versions.length).toBeGreaterThanOrEqual(2);

		// 回滚到写着最初那句的那一版（init 版的 now 是空的）。
		const original = history.versions.find((v) => v.now === originalText);
		expect(original).toBeTruthy();
		const rolledBack = await page.request.post(
			`/api/stories/${storyId}/memory/notebook/rollback`,
			{ data: { versionId: original?.id } },
		);
		expect(rolledBack.ok()).toBeTruthy();
		const after = await readNotebook(page, storyId);
		expect(after.notebook.find((p) => p.entityId === entityId)?.now).toBe(
			originalText,
		);

		const historyAgain = (await (
			await page.request.get(
				`/api/stories/${storyId}/memory/notebook/history?entity=${encodeURIComponent(entityId)}`,
			)
		).json()) as { versions: readonly { id: number }[] };
		expect(historyAgain.versions.length).toBeGreaterThanOrEqual(
			history.versions.length,
		);
	});
});
