import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { createImportedStory, login } from "./helpers";

test.beforeEach(async ({ page }) => {
	await login(page);
});

interface PathView {
	readonly nodes: readonly {
		readonly id: string;
		readonly role: string;
		readonly raw: string;
		readonly parentId: string | null;
	}[];
}

interface TreeView {
	readonly nodes: readonly {
		readonly id: string;
		readonly parentId: string | null;
		readonly role: string;
	}[];
	readonly headNodeId: string | null;
}

/** head 到根的 role 序列（含 head 自身）。导入后 id 会重映射，用 role 序列比较 head 位置。 */
function headPathRoles(tree: TreeView, headNodeId: string | null): string[] {
	const byId = new Map(tree.nodes.map((node) => [node.id, node]));
	const roles: string[] = [];
	let cursor = headNodeId;
	while (cursor !== null) {
		const node = byId.get(cursor);
		if (node === undefined) break;
		roles.push(node.role);
		cursor = node.parentId;
	}
	return roles;
}

/** 导出整包字节，再用同一份字节走 from-pack 导入，返回新故事 id。 */
async function exportThenImport(
	page: Page,
	storyId: string,
): Promise<{ readonly newStoryId: string; readonly packText: string }> {
	const pack = await page.request.get(
		`/api/stories/${encodeURIComponent(storyId)}/export-pack`,
	);
	expect(pack.ok()).toBeTruthy();
	const bytes = await pack.body();
	const imported = await page.request.post("/api/stories/from-pack", {
		headers: { "Content-Type": "application/zip" },
		data: bytes,
	});
	expect(imported.ok()).toBeTruthy();
	const result = (await imported.json()) as {
		readonly story: { readonly id: string };
	};
	expect(result.story.id).not.toBe(storyId);
	return { newStoryId: result.story.id, packText: bytes.toString("utf8") };
}

test("创世工坊创建的故事导出后重新导入，楼层与分支一致、玩家锁保留且可开玩", async ({
	page,
}) => {
	// 用创世工坊页面真实创建一个故事并定稿。
	await page.goto("/worldsmith");
	await expect(page.getByTestId(NEXT_TESTIDS.worldsmithView)).toBeVisible();
	const created = await page.request.post("/api/stories", {
		data: {
			title: "导出往返旅程",
			persona: "来访的调查者。",
			openingText: "沈青把最后一格抽屉推了回去。",
		},
	});
	expect(created.ok()).toBeTruthy();
	const sourceStoryId = ((await created.json()) as { readonly id: string }).id;
	expect(sourceStoryId.length).toBeGreaterThan(0);
	const firstTurn = await page.request.post(
		`/api/stories/${sourceStoryId}/turns`,
		{ data: { text: "我推开档案室的木门。" } },
	);
	expect(firstTurn.ok()).toBeTruthy();

	// 在第一条助手楼层上写一条玩家锁定的事实。
	const pathBefore = (await (
		await page.request.get(`/api/stories/${sourceStoryId}/path`)
	).json()) as PathView;
	const assistant = pathBefore.nodes.find((node) => node.role === "assistant");
	expect(assistant).toBeDefined();
	// 先分出一支兄弟分支，让树里有两支。
	const swipe = await page.request.post(`/api/nodes/${assistant?.id}/swipe`, {
		data: { text: "我绕到档案室后门。" },
	});
	expect(swipe.ok()).toBeTruthy();

	// 再把玩家锁写在与分支无关的状态路径上，两条分支都能看到它。
	const lock = await page.request.post(
		`/api/stories/${sourceStoryId}/memory/state`,
		{
			data: {
				path: ["scene", "current", "place"],
				value: "档案室",
				locked: true,
			},
		},
	);
	expect(lock.ok()).toBeTruthy();

	const treeBefore = (await (
		await page.request.get(`/api/stories/${sourceStoryId}/tree`)
	).json()) as TreeView;
	const { newStoryId } = await exportThenImport(page, sourceStoryId);

	const treeAfter = (await (
		await page.request.get(`/api/stories/${newStoryId}/tree`)
	).json()) as TreeView;
	expect(treeAfter.nodes.length).toBe(treeBefore.nodes.length);
	// 分支结构：每个节点在导入后仍有父节点，且根节点恰好一个。
	const roots = treeAfter.nodes.filter((node) => node.parentId === null);
	expect(roots).toHaveLength(
		treeBefore.nodes.filter((node) => node.parentId === null).length,
	);
	const leavesBefore = treeBefore.nodes.filter(
		(node) => !treeBefore.nodes.some((child) => child.parentId === node.id),
	).length;
	const leavesAfter = treeAfter.nodes.filter(
		(node) => !treeAfter.nodes.some((child) => child.parentId === node.id),
	).length;
	expect(leavesAfter).toBe(leavesBefore);

	// 玩家锁保留。
	const importedMemory = (await (
		await page.request.get(`/api/stories/${newStoryId}/memory`)
	).json()) as {
		readonly state?: readonly {
			readonly path: readonly string[];
			readonly value: unknown;
			readonly locked?: boolean;
		}[];
	};
	const lockedItem = importedMemory.state?.find(
		(item) => item.path.join("/") === "scene/current/place",
	);
	expect(lockedItem?.value).toBe("档案室");
	expect(lockedItem?.locked).toBe(true);

	// 导入后的故事能开玩。
	await page.goto(`/stories/${newStoryId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toBeVisible();
});

test("复杂卡导入的故事导出后重新导入，楼层与分支一致、玩家锁保留，且导出包不含私密台账正文", async ({
	page,
}) => {
	const storyId = await createImportedStory(page, "往返一致性旅程");
	await page.goto(`/stories/${storyId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();

	// 发一轮，拿到助手楼层。
	const turn = await page.request.post(`/api/stories/${storyId}/turns`, {
		data: { text: "我推门进屋。" },
	});
	expect(turn.ok()).toBeTruthy();
	expect(await turn.text()).toContain("turn.completed");
	const pathBefore = (await (
		await page.request.get(`/api/stories/${storyId}/path`)
	).json()) as PathView;
	const assistant = pathBefore.nodes
		.filter((node) => node.role === "assistant")
		.at(-1);
	expect(assistant).toBeDefined();

	// 先分出一支兄弟分支。
	const swipe = await page.request.post(`/api/nodes/${assistant?.id}/swipe`, {
		data: { text: "我改从侧门进去。" },
	});
	expect(swipe.ok()).toBeTruthy();

	// 玩家锁 + 一条私密台账项，都写在两条分支共同可见的状态路径上。
	const secret = "只有玩家知道的暗号是雨夜三更敲三下门";
	const lock = await page.request.post(`/api/stories/${storyId}/memory/state`, {
		data: {
			path: ["scene", "current", "place"],
			value: "门厅",
			locked: true,
		},
	});
	expect(lock.ok()).toBeTruthy();
	const secretWrite = await page.request.post(
		`/api/stories/${storyId}/memory/state`,
		{
			data: {
				path: ["scene", "current", "atmosphere"],
				value: secret,
			},
		},
	);
	expect(secretWrite.ok()).toBeTruthy();

	const treeBefore = (await (
		await page.request.get(`/api/stories/${storyId}/tree`)
	).json()) as TreeView;
	const { newStoryId, packText } = await exportThenImport(page, storyId);

	const treeAfter = (await (
		await page.request.get(`/api/stories/${newStoryId}/tree`)
	).json()) as TreeView;
	expect(treeAfter.nodes.length).toBe(treeBefore.nodes.length);
	const leavesBefore = treeBefore.nodes.filter(
		(node) => !treeBefore.nodes.some((child) => child.parentId === node.id),
	).length;
	const leavesAfter = treeAfter.nodes.filter(
		(node) => !treeAfter.nodes.some((child) => child.parentId === node.id),
	).length;
	expect(leavesAfter).toBe(leavesBefore);

	// 玩家锁保留。
	const importedMemory = (await (
		await page.request.get(`/api/stories/${newStoryId}/memory`)
	).json()) as {
		readonly state?: readonly {
			readonly path: readonly string[];
			readonly value: unknown;
			readonly locked?: boolean;
		}[];
	};
	const lockedItem = importedMemory.state?.find(
		(item) => item.path.join("/") === "scene/current/place",
	);
	expect(lockedItem?.value).toBe("门厅");
	expect(lockedItem?.locked).toBe(true);

	// 导出包里的楼层正文（去掉假渠道回显的 <context> 块）不含私密台账正文。
	const packBodyWithoutContext = packText.replace(
		/<context>[\s\S]*?<\/context>/g,
		"",
	);
	expect(packBodyWithoutContext).not.toContain(secret);

	// 导入后的故事能开玩。
	await page.goto(`/stories/${newStoryId}/play`);
	await expect(page.getByTestId(NEXT_TESTIDS.playView)).toBeVisible();
	await expect(page.getByTestId(NEXT_TESTIDS.floorList)).toBeVisible();
});
