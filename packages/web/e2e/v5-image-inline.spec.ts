import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { createImportedStory, login } from "./helpers";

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
	"10": { class_type: "Note", inputs: { text: "" } },
};

const SLOTS = {
	positive: { nodeId: "6", input: "text" },
	negative: { nodeId: "7", input: "text" },
	seed: { nodeId: "3", input: "seed" },
	width: { nodeId: "5", input: "width" },
	height: { nodeId: "5", input: "height" },
};

const THREE_PARAGRAPHS =
	"第一段，雨声贴着窗。\n\n第二段，灯影摇了一下。\n\n第三段，门后的脚步停了。";

interface ImageView {
	readonly id: string;
	readonly status: string;
	readonly seed: number | null;
	readonly width: number | null;
	readonly height: number | null;
	readonly url: string | null;
	readonly prompt: string | null;
	readonly negativePrompt: string | null;
	readonly workflowId: string;
	readonly insertAfterParagraph: number | null;
	readonly title: string | null;
}

async function importWorkflow(page: Page, marker: string): Promise<string> {
	const name = `插图模板 ${marker} ${randomUUID()}`;
	const response = await page.request.post("/api/images/workflows/import", {
		data: {
			name,
			workflow: {
				...WORKFLOW,
				"10": { class_type: "Note", inputs: { text: marker } },
			},
			slots: SLOTS,
		},
	});
	expect(response.ok()).toBeTruthy();
	const list = await page.request.get("/api/images/workflows");
	const body = (await list.json()) as {
		workflows: readonly { id: string; name: string }[];
	};
	const saved = body.workflows.find((item) => item.name === name);
	expect(saved).toBeDefined();
	return saved?.id as string;
}

async function enableVisualStage(page: Page, storyId: string): Promise<void> {
	const enabled = await page.request.put(`/api/stories/${storyId}/plugins`, {
		data: { switches: { "native.visual-stage": true } },
	});
	expect(enabled.ok()).toBeTruthy();
}

async function configureImages(
	page: Page,
	storyId: string,
	workflowId: string,
): Promise<void> {
	const settings = await page.request.put(`/api/stories/${storyId}/settings`, {
		data: {
			imageConfig: {
				mode: "manual",
				workflowId,
				maxPerFloor: 4,
				minFloorsBetween: 0,
				trigger: "manual",
				recentPromptHistory: 0,
				replacementRules: [],
			},
		},
	});
	expect(settings.ok()).toBeTruthy();
}

async function imagesOf(
	page: Page,
	nodeId: string,
): Promise<readonly ImageView[]> {
	const response = await page.request.get(`/api/nodes/${nodeId}/images`);
	expect(response.ok()).toBeTruthy();
	const body = (await response.json()) as { images: readonly ImageView[] };
	return body.images;
}

/** 等插图记录出现并离开 pending（e2e 生图链路只推进到 running）。 */
async function waitForImageQueued(
	page: Page,
	nodeId: string,
): Promise<ImageView> {
	let latest: ImageView | null = null;
	await expect
		.poll(
			async () => {
				const images = await imagesOf(page, nodeId);
				latest = images[0] ?? null;
				return latest !== null && latest.status !== "pending";
			},
			{ timeout: 60_000 },
		)
		.toBe(true);
	return latest as ImageView;
}

/**
 * 等一条插图记录进入终态 done/failed。重绘与删除都要求记录不是 running，
 * 但 pending 同样「不是 running」；只等「离开 running」会在记录刚登记时返回，
 * 紧接着的写请求撞上 scheduler 推进的 running 而 409。终态才是可写的前提。
 */
async function waitForImageTerminal(
	page: Page,
	nodeId: string,
	imageId: string,
): Promise<ImageView> {
	let settled: ImageView | null = null;
	await expect
		.poll(
			async () => {
				const images = await imagesOf(page, nodeId);
				settled = images.find((item) => item.id === imageId) ?? null;
				return settled?.status;
			},
			{ timeout: 90_000 },
		)
		.toMatch(/^(done|failed)$/);
	return settled as ImageView;
}

async function latestAssistant(page: Page, storyId: string): Promise<string> {
	const pathResponse = await page.request.get(`/api/stories/${storyId}/path`);
	const path = (await pathResponse.json()) as {
		nodes: readonly { id: string; role: string }[];
	};
	const base = [...path.nodes]
		.reverse()
		.find((node) => node.role === "assistant");
	expect(base).toBeDefined();
	return base?.id as string;
}

/**
 * 楼层菜单里的「画这一幕」、插图操作菜单（重绘 / 改提示词 / 换模板 / 删除）
 * 与放大查看在现行壳里都不存在：`packages/web/src` 搜不到「画这一幕」，
 * `api.redrawImage`/`deleteImage` 只被视觉工坊的生图签调用，楼层插图区
 * （`NextFloorRichContent` 的 `next-floor-images`）只渲染图片与标题，
 * 没有操作菜单。服务端接口全部保留，因此这里按接口层断言，UI 未接线记入缺口。
 */
test.describe("楼层插图", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("插图按段落插入，三种重绘与删除都只影响插图不动正文", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, `插图重绘 ${Date.now()}`);
		const workflowA = await importWorkflow(page, "template-a");
		const workflowB = await importWorkflow(page, "template-b");
		await enableVisualStage(page, storyId);
		await configureImages(page, storyId, workflowA);

		const base = await latestAssistant(page, storyId);
		const edited = await page.request.post(`/api/nodes/${base}/edit`, {
			data: { text: THREE_PARAGRAPHS },
		});
		expect(edited.ok()).toBeTruthy();
		const editedBody = (await edited.json()) as { node: { id: string } };
		const nodeId = editedBody.node.id;

		const created = await page.request.post(`/api/nodes/${nodeId}/images`, {
			data: { scene: "门厅的灯", characters: ["林雪"], shot: "medium" },
		});
		expect(created.status()).toBe(201);
		// 手动画插图只登记请求本身，段落位置由画面整理任务写入（organizer 里断言）。
		// 后面的重绘要求记录不处于 running，必须等它走完 pending→running 到终态。
		const createdView = (await created.json()) as ImageView;
		const first = await waitForImageTerminal(page, nodeId, createdView.id);
		expect(first.insertAfterParagraph).toBeNull();
		expect(first.workflowId).toBe(workflowA);

		// 服务端契约：记录处于 running 时重绘被 409 拒绝，
		// 所以每次重绘前先删掉上一条、重新登记，再对新的 pending 记录重绘。
		const freshImage = async (): Promise<ImageView> => {
			const created2 = await page.request.post(`/api/nodes/${nodeId}/images`, {
				data: { scene: "门厅的灯", characters: ["林雪"], shot: "medium" },
			});
			expect(created2.status()).toBe(201);
			const record = (await created2.json()) as ImageView;
			// 重绘与删除都要求记录不在 running，但「不是 running」并不等于「可以用」：
			// 记录刚登记时是 `pending`，调度器随后把它推进到 `running`，两者都不满足
			// 重绘的前置条件。这里必须等到终态 `done`/`failed`。
			return waitForImageTerminal(page, nodeId, record.id);
		};

		const reseeded = await page.request.post(`/api/images/${first.id}/redraw`, {
			data: { mode: "new_seed" },
		});
		expect(reseeded.ok()).toBeTruthy();
		const reseededView = (await reseeded.json()) as ImageView;
		expect(reseededView.seed).not.toBe(first.seed);
		expect(reseededView.prompt).toBe(first.prompt);

		const second = await freshImage();
		const reprompted = await page.request.post(
			`/api/images/${second.id}/redraw`,
			{
				data: {
					mode: "edit_prompt",
					prompt: "玩家改过的提示词，门厅新构图",
					negativePrompt: "玩家负面，模糊",
				},
			},
		);
		expect(reprompted.ok()).toBeTruthy();
		const repromptedView = (await reprompted.json()) as ImageView;
		expect(repromptedView.prompt).toBe("玩家改过的提示词，门厅新构图");
		expect(repromptedView.negativePrompt).toBe("玩家负面，模糊");

		await page.request.delete(`/api/images/${second.id}`);
		const third = await freshImage();
		const switched = await page.request.post(`/api/images/${third.id}/redraw`, {
			data: { mode: "switch_workflow", workflowId: workflowB },
		});
		expect(switched.ok()).toBeTruthy();
		const switchedView = (await switched.json()) as ImageView;
		expect(switchedView.workflowId).toBe(workflowB);
		// 切模板只改 workflow；提示词由出图任务异步写入，这里不断言它的取值。
		expect(switchedView.id).toBe(third.id);

		// 删除只对非 running 的记录成立，而 scheduler 会把新登记记录从 pending 推进到
		// running：`pending` 同样满足「不是 running」，所以这里必须等终态 done/failed，
		// 否则轮询会在 pending 返回、紧跟着的删除撞上 running 而拿到 409。
		const disposable = await page.request.post(`/api/nodes/${nodeId}/images`, {
			data: { scene: "门厅的灯", shot: "wide" },
		});
		expect(disposable.status()).toBe(201);
		const disposableView = (await disposable.json()) as ImageView;
		await waitForImageTerminal(page, nodeId, disposableView.id);
		const deleted = await page.request.delete(
			`/api/images/${disposableView.id}`,
		);
		expect(deleted.ok()).toBeTruthy();
		const afterDelete = await imagesOf(page, nodeId);
		expect(afterDelete.some((item) => item.id === disposableView.id)).toBe(
			false,
		);

		const pathResponse = await page.request.get(`/api/stories/${storyId}/path`);
		const path = (await pathResponse.json()) as {
			nodes: readonly { id: string; raw: string }[];
		};
		const target = path.nodes.find((node) => node.id === nodeId);
		expect(target?.raw).toContain("第一段，雨声贴着窗。");
		expect(target?.raw).toContain("第三段，门后的脚步停了。");
	});

	test("手动画这一幕登记到当前路径上的助手楼层，并拒绝非助手楼层", async ({
		page,
	}) => {
		const storyId = await createImportedStory(page, `手动画 ${Date.now()}`);
		const workflowId = await importWorkflow(page, "template-c");
		await enableVisualStage(page, storyId);
		await configureImages(page, storyId, workflowId);

		const pathResponse = await page.request.get(`/api/stories/${storyId}/path`);
		const path = (await pathResponse.json()) as {
			nodes: readonly { id: string; role: string }[];
		};
		const assistant = [...path.nodes]
			.reverse()
			.find((node) => node.role === "assistant");
		const user = path.nodes.find((node) => node.role === "user");

		const rejected = await page.request.post(`/api/nodes/${user?.id}/images`, {
			data: { scene: "门厅的灯", shot: "medium" },
		});
		expect(rejected.status()).toBe(404);

		const created = await page.request.post(
			`/api/nodes/${assistant?.id}/images`,
			{ data: { scene: "门厅的灯", shot: "medium" } },
		);
		expect(created.status()).toBe(201);
		const image = await waitForImageQueued(page, assistant?.id as string);
		expect(image.status).toBe("running");
		expect(image.workflowId).toBe(workflowId);

		await page.goto(`/stories/${storyId}/play`);
		await expect(
			page.getByTestId(`${NEXT_TESTIDS.floorImagesPrefix}${assistant?.id}`),
		).toBeVisible();
	});
});
