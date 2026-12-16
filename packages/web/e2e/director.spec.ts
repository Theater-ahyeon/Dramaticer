import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import {
	createImportedStory,
	expectNoHorizontalOverflow,
	latestAssistantNodeId,
	latestUserNodeId,
	login,
	sendTurn,
} from "./helpers";

test.beforeEach(async ({ page }) => {
	await login(page);
});

// 旧「导演」面板拆除后（ui-v2/05），候选行动在故事页输入台上，Trace 在检视器；
// 方案、计划与线索兑现只剩接口，这里按接口核对。
test("候选行动、Trace、计划编辑与线索兑现（不再每拍写决策）", async ({
	page,
}) => {
	const storyId = await createImportedStory(page, "导演端到端");
	await expect
		.poll(
			async () => {
				const response = await page.request.get(
					`/api/stories/${storyId}/openings?status=pending`,
				);
				return JSON.stringify(await response.json()).includes("批候选") ? 1 : 0;
			},
			{ timeout: 30_000 },
		)
		.toBe(1);

	await page.goto(`/stories/${storyId}/play`);
	await sendTurn(page, storyId, "读取状态");
	const assistantId = await latestAssistantNodeId(page, storyId);

	await expect
		.poll(
			async () => {
				const response = await page.request.get(
					`/api/nodes/${assistantId}/actions`,
				);
				return JSON.stringify(await response.json()).includes("候选行动一")
					? 1
					: 0;
			},
			{ timeout: 30_000 },
		)
		.toBe(1);
	// 候选行动接口仍然返回「候选行动一」，但 web 端没有它的调用者（`getNodeActions`
	// 在 packages/web/src 零调用），v4 的 `.opts .chip` 面板在现行壳没有等价物。
	// 现行壳的等价入口是「推进方向」条：单击直接带着这个方向发送，不经过输入框。
	await page.reload();
	await expect
		.poll(
			async () => {
				const res = await page.request.get(`/api/stories/${storyId}/direction`);
				const body = (await res.json()) as {
					pushDirections: readonly { text: string }[];
				};
				return body.pushDirections.length;
			},
			{ timeout: 30_000 },
		)
		.toBeGreaterThan(0);
	const tail = page.getByTestId(NEXT_TESTIDS.pushDirectionsTail);
	await expect(tail).toBeVisible();
	await expect(tail).toContainText("推进方向");
	const userBeforeDirection = await latestUserNodeId(page, storyId);
	await page.getByTestId(`${NEXT_TESTIDS.pushDirectionItemPrefix}0`).click();
	await expect
		.poll(() => latestUserNodeId(page, storyId), { timeout: 30_000 })
		.not.toBe(userBeforeDirection);

	// 每拍没有程序选择的动作，新楼层不写导演决策。
	const decision = await page.request.get(
		`/api/nodes/${await latestUserNodeId(page, storyId)}/director`,
	);
	expect(JSON.stringify(await decision.json())).toContain('"decision":null');

	const trace = JSON.stringify(
		await (await page.request.get(`/api/nodes/${assistantId}/trace`)).json(),
	);
	expect(trace).toContain("fake-model");
	expect(trace).toContain("state_get");

	// 计划只有接口：写入一条弧再读回，确认 PUT 生效。
	const planView = (await (
		await page.request.get(`/api/stories/${storyId}/director/plan`)
	).json()) as { plan: { arcs: { title: string }[] } };
	const seedArc = {
		id: "e2e-arc",
		title: "旧宅之夜",
		throughLine: "门外的脚步是谁",
		difficulty: 0.4,
		redLines: [],
		sequences: [],
	};
	const edited = {
		...planView.plan,
		arcs: [seedArc, ...planView.plan.arcs],
	};
	const saved = await page.request.put(
		`/api/stories/${storyId}/director/plan`,
		{ data: { plan: edited } },
	);
	expect(saved.ok()).toBeTruthy();
	const reread = (await (
		await page.request.get(`/api/stories/${storyId}/director/plan`)
	).json()) as { plan: { arcs: { title: string }[] } };
	expect(reread.plan.arcs[0]?.title).toBe("旧宅之夜");

	const clues = (await (
		await page.request.get(`/api/stories/${storyId}/clues`)
	).json()) as { clues: { id: string; status?: string }[] };
	const open = clues.clues.filter((clue) => clue.status !== "fulfilled");
	expect(open.length).toBeGreaterThan(0);
	for (const clue of open) {
		const fulfilled = await page.request.post(
			`/api/clues/${encodeURIComponent(clue.id)}/fulfill`,
			{ data: { storyId } },
		);
		expect(fulfilled.ok()).toBeTruthy();
	}
	const after = (await (
		await page.request.get(`/api/stories/${storyId}/clues`)
	).json()) as { clues: { status?: string }[] };
	expect(after.clues.filter((clue) => clue.status !== "fulfilled")).toEqual([]);
	await expectNoHorizontalOverflow(page);
});
