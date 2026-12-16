import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import {
	createImportedStory,
	latestAssistantNodeId,
	login,
	sendTurn,
} from "./helpers";

const WORKFLOW = {
	"3": {
		class_type: "KSampler",
		inputs: {
			seed: 1,
			positive: ["6", 0],
			negative: ["7", 0],
			latent_image: ["5", 0],
		},
	},
	"5": {
		class_type: "EmptyLatentImage",
		inputs: { width: 512, height: 768 },
	},
	"6": { class_type: "CLIPTextEncode", inputs: { text: "prompt" } },
	"7": { class_type: "CLIPTextEncode", inputs: { text: "negative" } },
};

const SLOTS = {
	positive: { nodeId: "6", input: "text" },
	negative: { nodeId: "7", input: "text" },
	seed: { nodeId: "3", input: "seed" },
	width: { nodeId: "5", input: "width" },
	height: { nodeId: "5", input: "height" },
};

function slots() {
	const cell = (prefix: string) => ({
		clothed: [`${prefix} clothed`],
		bare: [`${prefix} bare`],
	});
	return {
		face: { front: cell("face front"), back: cell("face back") },
		upper: { front: cell("upper front"), back: cell("upper back") },
		full: { front: cell("full front"), back: cell("full back") },
	};
}

async function importWorkflow(page: Page): Promise<string> {
	const name = `整理模板 ${randomUUID()}`;
	const response = await page.request.post("/api/images/workflows/import", {
		data: { name, workflow: WORKFLOW, slots: SLOTS },
	});
	expect(response.ok()).toBeTruthy();
	const list = await page.request.get("/api/images/workflows");
	const body = (await list.json()) as {
		workflows: readonly { id: string; name: string }[];
	};
	const saved = body.workflows.find((workflow) => workflow.name === name);
	expect(saved).toBeDefined();
	return saved?.id as string;
}

async function seedVisuals(page: Page, storyId: string): Promise<void> {
	const profiles = await page.request.put(
		`/api/stories/${storyId}/visual-profiles`,
		{
			data: {
				profiles: [
					{
						character: "林雪",
						base: ["black long hair"],
						defaultOutfit: "深蓝校服",
						negative: ["bad hands"],
						locked: true,
						slots: slots(),
					},
				],
			},
		},
	);
	expect(profiles.ok()).toBeTruthy();
	const outfits = await page.request.put(`/api/stories/${storyId}/outfits`, {
		data: {
			outfits: [
				{
					character: "林雪",
					name: "深蓝校服",
					upperVisible: ["navy blazer"],
					upperHidden: ["navy collar"],
					fullVisible: ["pleated skirt"],
					fullHidden: ["skirt hem"],
					isDefault: true,
					locked: true,
				},
			],
		},
	});
	expect(outfits.ok()).toBeTruthy();
}

async function waitForImages(
	page: Page,
	nodeId: string,
	count: number,
): Promise<
	readonly {
		id: string;
		status: string;
		title: string | null;
		insertAfterParagraph: number | null;
		prompt: string | null;
		negativePrompt: string | null;
		url: string | null;
	}[]
> {
	let images: readonly {
		id: string;
		status: string;
		title: string | null;
		insertAfterParagraph: number | null;
		prompt: string | null;
		negativePrompt: string | null;
		url: string | null;
	}[] = [];
	await expect
		.poll(
			async () => {
				const response = await page.request.get(`/api/nodes/${nodeId}/images`);
				const body = (await response.json()) as {
					images: typeof images;
				};
				images = body.images;
				return `${body.images.length}:${body.images.every((image) => image.status === "done")}`;
			},
			{ timeout: 40_000 },
		)
		.toBe(`${count}:true`);
	return images;
}

/**
 * 「生图设置」面板（触发频率、每楼上限、替换规则、整理预览）在现行壳里
 * 不存在：`packages/web/src` 搜不到 `role="region"` 名为「生图」的区块，
 * 触发频率与替换规则只经 `PUT /api/stories/:id/settings` 的 imageConfig 落库。
 * 服务端与整理任务链路完整，因此按接口层断言，UI 未接线记入缺口。
 */
test.describe("画面整理", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("触发频率与替换规则落定，整理结果带段落与展开提示词", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, `画面整理 ${Date.now()}`);
		const workflowId = await importWorkflow(page);
		const enabled = await page.request.put(`/api/stories/${storyId}/plugins`, {
			data: { switches: { "native.visual-stage": true } },
		});
		expect(enabled.ok()).toBeTruthy();
		await seedVisuals(page, storyId);

		for (const trigger of ["manual", "scene_end"] as const) {
			const saved = await page.request.put(`/api/stories/${storyId}/settings`, {
				data: {
					imageConfig: {
						mode: "auto",
						workflowId,
						maxPerFloor: 2,
						minFloorsBetween: 0,
						trigger,
						recentPromptHistory: 0,
						replacementRules: [],
					},
				},
			});
			expect(saved.ok()).toBeTruthy();
			const read = await page.request.get(`/api/stories/${storyId}/settings`);
			const settings = (await read.json()) as {
				imageConfig?: { trigger: string };
			};
			expect(settings.imageConfig?.trigger).toBe(trigger);
		}

		const withRule = await page.request.put(
			`/api/stories/${storyId}/settings`,
			{
				data: {
					imageConfig: {
						mode: "auto",
						workflowId,
						maxPerFloor: 2,
						minFloorsBetween: 0,
						trigger: "floor",
						recentPromptHistory: 0,
						replacementRules: [
							{
								pattern: "门厅",
								replacement: "大厅",
								isRegex: false,
								enabled: true,
							},
						],
					},
				},
			},
		);
		expect(withRule.ok()).toBeTruthy();
		const reloaded = await page.request.get(`/api/stories/${storyId}/settings`);
		const reloadedView = (await reloaded.json()) as {
			imageConfig?: {
				trigger: string;
				replacementRules: readonly {
					pattern: string;
					replacement: string;
					enabled: boolean;
				}[];
			};
		};
		expect(reloadedView.imageConfig?.trigger).toBe("floor");
		expect(reloadedView.imageConfig?.replacementRules).toEqual([
			{ pattern: "门厅", replacement: "大厅", isRegex: false, enabled: true },
		]);

		await page.goto(`/stories/${storyId}/play`);
		await sendTurn(page, storyId, "我推门走进门厅。");
		const nodeId = await latestAssistantNodeId(page, storyId);
		const first = await waitForImages(page, nodeId, 1);
		expect(first[0]).toMatchObject({
			insertAfterParagraph: 1,
			status: "done",
		});
		expect(first[0]?.prompt).toContain("林雪站在大厅");
		expect(first[0]?.prompt).not.toContain("门厅");
		expect(first[0]?.prompt).toContain("upper front clothed");
		expect(first[0]?.prompt).toContain("navy blazer");
		expect(first[0]?.prompt).toContain("skirt hem");
		expect(first[0]?.negativePrompt).toContain("blurry");
		expect(
			first[0]?.negativePrompt
				?.split(", ")
				.filter((item) => item === "bad hands"),
		).toHaveLength(1);
		const file = await page.request.get(first[0]?.url as string);
		expect(file.ok()).toBeTruthy();
		expect(file.headers()["content-type"]).toBe("image/png");

		const manual = await page.request.post(
			`/api/stories/${storyId}/nodes/${nodeId}/organize-images`,
		);
		expect(manual.status()).toBe(202);
		const second = await waitForImages(page, nodeId, 2);
		expect(second.map((image) => image.status)).toEqual(["done", "done"]);
		expect(second[1]?.insertAfterParagraph).toBe(1);
	});

	test("画面整理失败时故事页正文照常显示", async ({ page }) => {
		const storyId = await createImportedStory(page, `整理失败 ${Date.now()}`);
		const workflowId = await importWorkflow(page);
		const pluginEnable = await page.request.put(
			`/api/stories/${storyId}/plugins`,
			{ data: { switches: { "native.visual-stage": true } } },
		);
		expect(pluginEnable.ok()).toBeTruthy();
		const settings = await page.request.put(
			`/api/stories/${storyId}/settings`,
			{
				data: {
					imageConfig: {
						mode: "auto",
						workflowId,
						maxPerFloor: 1,
						minFloorsBetween: 0,
						trigger: "floor",
						recentPromptHistory: 0,
						replacementRules: [],
					},
				},
			},
		);
		expect(settings.ok()).toBeTruthy();
		await page.goto(`/stories/${storyId}/play`);
		await sendTurn(page, storyId, "整理失败");
		const nodeId = await latestAssistantNodeId(page, storyId);
		await expect
			.poll(
				async () => {
					const response = await page.request.get(
						`/api/stories/${storyId}/jobs`,
					);
					const body = (await response.json()) as {
						recentErrors: readonly { kind: string; error: string }[];
					};
					return body.recentErrors.some((job) => job.kind === "image_organize");
				},
				{ timeout: 30_000 },
			)
			.toBe(true);
		const images = await page.request.get(`/api/nodes/${nodeId}/images`);
		const imageView = (await images.json()) as { images: readonly unknown[] };
		expect(imageView.images).toHaveLength(0);
		await page.reload();
		await expect(
			page.getByTestId("next-play-view").getByText("整理失败").first(),
		).toBeVisible();
	});
});
