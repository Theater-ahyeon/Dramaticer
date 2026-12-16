import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { login } from "./helpers";

interface SavedWorkflow {
	readonly id: string;
	readonly name: string;
	readonly kind: string;
	readonly payload: Record<string, unknown>;
}

/**
 * NovelAI 模板编辑器只活在视觉工坊的「NAI / ComfyUI 生图」签里，
 * 只暴露模板名与模型名两个输入，其余参数沿用 DEFAULT_NOVELAI_PARAMETERS。
 * 保存走 POST /api/images/workflows/novelai，payload 原样落库。
 */
test.describe("NovelAI 模板扩展参数", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("模板名与模型名从生图签保存到 workflow 列表", async ({ page }) => {
		const storyId = `e2e-nai-${randomUUID()}`;
		const created = await page.request.post("/api/stories", {
			data: { id: storyId, title: `NAI 模板 ${storyId}` },
		});
		expect(created.ok()).toBeTruthy();
		// 视觉工坊槽位只认 settings.pluginOverrides.switches（`PUT /plugins`
		// 写的是另一张 plugin_scope 表，不进这里）。
		const enabled = await page.request.put(`/api/stories/${storyId}/settings`, {
			data: {
				pluginOverrides: { switches: { "native.visual-stage": true } },
			},
		});
		expect(enabled.ok()).toBeTruthy();

		await page.goto(`/stories/${storyId}/play`);
		await page.getByTestId("next-workbench-toggle").click();
		await page.getByTestId("next-workbench-tab-lore").click();
		await page.getByTestId("next-workbench-visual-stage-toggle").click();
		await page.getByTestId("visual-stage-tab-imagegen").click();
		await page.getByTestId("visual-workflow-new-nai-btn").click();

		const name = `V5 模板 ${randomUUID()}`;
		await page.getByLabel("NAI 模板名").fill(name);
		await page.getByLabel("NAI 模型名").fill("nai-diffusion-5-full");
		await page.getByRole("button", { name: "保存模板" }).click();
		await expect(
			page.getByText(`已保存 NovelAI 模板「${name}」`),
		).toBeVisible();

		const response = await page.request.get("/api/images/workflows");
		expect(response.ok()).toBeTruthy();
		const body = (await response.json()) as {
			workflows: readonly SavedWorkflow[];
		};
		const saved = body.workflows.find((workflow) => workflow.name === name);
		expect(saved?.kind).toBe("novelai");
		expect(saved?.payload).toMatchObject({ model: "nai-diffusion-5-full" });
	});

	test("扩展参数按 DTO 保存并原样读回", async ({ page }) => {
		const name = `V5 直存 ${randomUUID()}`;
		const saved = await page.request.post("/api/images/workflows/novelai", {
			data: {
				name,
				parameters: {
					model: "nai-diffusion-5-full",
					width: 832,
					height: 1216,
					steps: 28,
					scale: 5,
					sampler: "k_euler_ancestral",
					noiseSchedule: "karras",
					sm: false,
					smDyn: false,
					varietyBoost: true,
					qualityTags: "",
					negativeTags: "",
					mediumTier: true,
					negativePreset: "human_focus",
					fixedSeed: 20261127,
					useCoords: true,
					straightAlpha: true,
					tagHintQt: true,
					tagHintUcPreset: true,
				},
			},
		});
		expect(saved.status()).toBe(201);
		const view = (await saved.json()) as SavedWorkflow;
		expect(view.kind).toBe("novelai");
		expect(view.payload).toMatchObject({
			model: "nai-diffusion-5-full",
			mediumTier: true,
			negativePreset: "human_focus",
			fixedSeed: 20261127,
			varietyBoost: true,
			useCoords: true,
			straightAlpha: true,
			tagHintQt: true,
			tagHintUcPreset: true,
		});

		const list = await page.request.get("/api/images/workflows");
		const body = (await list.json()) as {
			workflows: readonly SavedWorkflow[];
		};
		const found = body.workflows.find((item) => item.name === name);
		expect(found?.payload).toMatchObject({ fixedSeed: 20261127 });
	});
});
