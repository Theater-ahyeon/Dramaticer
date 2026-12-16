import { randomUUID } from "node:crypto";
import { type Page, expect, test } from "@playwright/test";
import { expectNoHorizontalOverflow, login } from "./helpers";

/** 档案只收 PROFILE_FIELDS；服装走独立的 outfits 接口，不能塞进档案。 */
const CHARACTERS = {
	profiles: [
		{
			character: "凛",
			base: ["black long hair", "red eyes"],
			defaultOutfit: "深蓝校服",
			negative: ["bad hands"],
			locked: false,
			slots: {
				face: {
					front: { clothed: ["face front"], bare: ["face front bare"] },
					back: { clothed: ["face back"], bare: ["face back bare"] },
				},
				upper: {
					front: { clothed: ["upper front"], bare: ["upper front bare"] },
					back: { clothed: ["upper back"], bare: ["upper back bare"] },
				},
				full: {
					front: { clothed: ["full front"], bare: ["full front bare"] },
					back: { clothed: ["full back"], bare: ["full back bare"] },
				},
			},
		},
		{
			character: "阿岚",
			base: ["short silver hair"],
			defaultOutfit: "灰色夹克",
		},
	],
};

async function createStory(page: Page, title: string): Promise<string> {
	const id = `e2e-image-${randomUUID()}`;
	const created = await page.request.post("/api/stories", {
		data: { id, title },
	});
	expect(created.ok()).toBeTruthy();
	return id;
}

/**
 * 视觉舞台的启用要同时写两处：服务端 `requireVisualStageEnabled` 读
 * `plugin_scope`（`PUT /plugins`），前端槽位读 `settings.pluginOverrides.switches`。
 */
async function enableVisualStage(page: Page, storyId: string): Promise<void> {
	const scope = await page.request.put(`/api/stories/${storyId}/plugins`, {
		data: { switches: { "native.visual-stage": true } },
	});
	expect(scope.ok()).toBeTruthy();
	const overrides = await page.request.put(`/api/stories/${storyId}/settings`, {
		data: {
			pluginOverrides: { switches: { "native.visual-stage": true } },
		},
	});
	expect(overrides.ok()).toBeTruthy();
}

/**
 * 视觉档案、独立服装、标签库与画面整理条目在现行壳里没有设置页面板
 * （`packages/web/src` 里搜不到「导入兼容文件」「分格视觉档案」「独立服装」
 * 「标签库」「画面整理条目」「智绘姬」），服务端接口全部保留，
 * 所以这里按接口层断言，UI 未接线记入缺口清单。
 */
test.describe("视觉档案与标签库", () => {
	test.beforeEach(async ({ page }) => {
		await login(page);
	});

	test("视觉档案、服装、标签与整理条目按接口保存并读回", async ({ page }) => {
		const storyId = await createStory(page, `插图设定 ${Date.now()}`);
		await enableVisualStage(page, storyId);

		const profiles = await page.request.put(
			`/api/stories/${storyId}/visual-profiles`,
			{ data: { profiles: CHARACTERS.profiles } },
		);
		expect(profiles.ok()).toBeTruthy();
		const profilesView = (await profiles.json()) as {
			profiles: readonly {
				character: string;
				profile: { locked: boolean };
			}[];
		};
		expect(
			profilesView.profiles.find((item) => item.character === "凛")?.profile
				.locked,
		).toBe(false);

		const relock = await page.request.put(
			`/api/stories/${storyId}/visual-profiles`,
			{
				data: {
					profiles: CHARACTERS.profiles.map((item) =>
						item.character === "凛" ? { ...item, locked: true } : item,
					),
				},
			},
		);
		expect(relock.ok()).toBeTruthy();
		const relockView = (await relock.json()) as {
			profiles: readonly {
				character: string;
				profile: { locked: boolean };
			}[];
		};
		expect(
			relockView.profiles.find((item) => item.character === "凛")?.profile
				.locked,
		).toBe(true);

		const outfits = await page.request.put(`/api/stories/${storyId}/outfits`, {
			data: {
				outfits: [
					{
						character: "凛",
						name: "深蓝校服",
						upperVisible: ["navy blazer"],
						upperHidden: ["navy collar"],
						fullVisible: ["pleated skirt"],
						fullHidden: ["skirt hem"],
						isDefault: true,
						locked: true,
					},
					{
						character: "凛",
						name: "夜行衣",
						upperVisible: ["black cloak"],
						upperHidden: [],
						fullVisible: [],
						fullHidden: ["cloak hem"],
						isDefault: false,
						locked: false,
					},
				],
			},
		});
		expect(outfits.ok()).toBeTruthy();
		const outfitsView = (await outfits.json()) as {
			outfits: readonly { name: string }[];
		};
		expect(outfitsView.outfits.map((item) => item.name).sort()).toEqual([
			"夜行衣",
			"深蓝校服",
		]);

		const tags = await page.request.put(`/api/stories/${storyId}/image-tags`, {
			data: {
				entries: [
					{
						name: "动作·拔剑",
						category: "action",
						keywords: ["拔剑", "sword"],
						content: "dynamic pose, sword raised",
						enabled: true,
					},
					{
						name: "表情·微笑",
						category: "expression",
						keywords: ["微笑", "smile"],
						content: "soft smile",
						enabled: true,
					},
				],
			},
		});
		expect(tags.ok()).toBeTruthy();
		const tagsView = (await tags.json()) as {
			entries: readonly { name: string; category: string }[];
		};
		expect(
			tagsView.entries.find((entry) => entry.name === "动作·拔剑")?.category,
		).toBe("action");

		const rules = await page.request.put(
			`/api/stories/${storyId}/image-organizer/rules`,
			{
				data: {
					trigger: "floor",
					recentPromptHistory: 0,
					replacementRules: [
						{
							pattern: "门厅",
							replacement: "大厅",
							isRegex: false,
							enabled: true,
						},
						{
							pattern: "旧窗",
							replacement: "落地窗",
							isRegex: false,
							enabled: false,
						},
					],
				},
			},
		);
		expect(rules.ok()).toBeTruthy();
		const rulesView = (await rules.json()) as {
			trigger: string;
			replacementRules: readonly {
				pattern: string;
				replacement: string;
				enabled: boolean;
			}[];
		};
		expect(rulesView.trigger).toBe("floor");
		expect(rulesView.replacementRules.map((item) => item.pattern)).toEqual([
			"门厅",
			"旧窗",
		]);
		expect(rulesView.replacementRules[1]?.enabled).toBe(false);

		const reloadedProfiles = await page.request.get(
			`/api/stories/${storyId}/visual-profiles`,
		);
		const reloaded = (await reloadedProfiles.json()) as {
			profiles: readonly {
				character: string;
				profile: {
					locked: boolean;
					slots: { face: { front: { clothed: readonly string[] } } };
				};
			}[];
		};
		const rin = reloaded.profiles.find((item) => item.character === "凛");
		expect(rin?.profile.locked).toBe(true);
		expect(rin?.profile.slots.face.front.clothed).toEqual(["face front"]);
	});

	test("标签内容改后原样读回，画面整理条目与写入条目隔离", async ({ page }) => {
		const storyId = await createStory(page, `标签改 ${Date.now()}`);
		await enableVisualStage(page, storyId);

		await page.request.put(`/api/stories/${storyId}/image-tags`, {
			data: {
				entries: [
					{
						name: "动作·拔剑",
						category: "action",
						keywords: ["拔剑"],
						content: "dynamic pose, sword swing",
						enabled: true,
					},
				],
			},
		});
		const edited = await page.request.put(
			`/api/stories/${storyId}/image-tags`,
			{
				data: {
					entries: [
						{
							name: "动作·拔剑",
							category: "action",
							keywords: ["拔剑", "sword"],
							content: "dynamic pose, sword raised",
							enabled: true,
						},
					],
				},
			},
		);
		expect(edited.ok()).toBeTruthy();

		const tags = await page.request.get(`/api/stories/${storyId}/image-tags`);
		const tagsView = (await tags.json()) as {
			entries: readonly {
				name: string;
				content: string;
				keywords: readonly string[];
			}[];
		};
		const sword = tagsView.entries.find((entry) => entry.name === "动作·拔剑");
		expect(sword?.content).toBe("dynamic pose, sword raised");
		expect(sword?.keywords).toEqual(["拔剑", "sword"]);

		const writing = await page.request.get(`/api/stories/${storyId}/writing`);
		expect(writing.ok()).toBeTruthy();
		const writingView = (await writing.json()) as {
			entries: readonly { scope: string }[];
		};
		expect(
			writingView.entries.filter((entry) => entry.scope === "turn"),
		).toHaveLength(0);

		await page.goto(`/stories/${storyId}/play`);
		await expectNoHorizontalOverflow(page);
	});
});
