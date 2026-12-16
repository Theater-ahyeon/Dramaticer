import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { NEXT_TESTIDS } from "../src/lib/testids";
import { expectNoHorizontalOverflow, login, sendTurn } from "./helpers";
import { openWorkbenchTab } from "./workbench-helpers";

const CARD_WITH_LORE = {
	spec: "chara_card_v2",
	spec_version: "2.0",
	data: {
		name: "星灯守望者",
		description: "旧港灯塔的守望者。",
		first_mes: "<stat>气力：5</stat>\n海雾漫过石阶。",
		character_book: {
			name: "旧港设定",
			entries: [
				{
					id: 1,
					keys: ["灯塔"],
					comment: "旧港灯塔规则",
					content: "子夜之后灯塔顶部铜钟禁止敲响。",
					constant: true,
					enabled: true,
				},
			],
		},
		extensions: {
			regex_scripts: [
				{
					id: "stat-ui",
					scriptName: "简易状态",
					findRegex: "/<stat>([\\s\\S]*?)<\\/stat>/g",
					replaceString: '<div class="stat-pill">$1</div>',
					trimStrings: [],
					placement: [2],
					disabled: false,
					markdownOnly: false,
					promptOnly: false,
					runOnEdit: false,
				},
			],
			tavern_helper: {
				scripts: [
					{
						id: "host-plugin-states",
						name: "三态测试脚本",
						content: 'console.log("ok");',
						enabled: true,
						type: "script",
						info: "",
						button: {},
						data: {},
					},
				],
			},
		},
	},
};

// v4 的「能力组合与扩展」是 prefs?tab=feat 里的独立 region，带 data-profile-id 按钮、
// .plugin-advanced 折叠、按名字取 switch、plugin-conflict-banner 与 lore-migration-banner 横幅。
// 现行壳只有工作台检视器签里的「运行档位热切换」三档按钮（diagnosticsProfileBtnPrefix），
// 没有逐开关的 switch、冲突横幅与迁移横幅。这里按真实存在的表面核对档位热切换与
// 服务端 409 互斥、retain 与 migrate-lore 三条接口契约，UI 缺口记入报告。
test.describe("档位热切换、互斥冲突、mid-story retain 与 lore 迁移", () => {
	test("next-gen-native -> native-brain-st-ui -> 409 互斥 -> st-full-compat -> retain -> migrate-lore", async ({
		page,
	}) => {
		await login(page);
		const storyId = `e2e-plugins-${randomUUID()}`;
		const created = await page.request.post("/api/stories", {
			data: { id: storyId, title: "插件三态热切换" },
		});
		expect(created.ok()).toBeTruthy();
		const imported = await page.request.post(`/api/stories/${storyId}/import`, {
			data: { card: { format: "json", data: JSON.stringify(CARD_WITH_LORE) } },
		});
		expect(imported.ok()).toBeTruthy();

		// 1) 默认状态：next-gen-native。
		const initial = await page.request.get(`/api/stories/${storyId}/plugins`);
		expect(initial.ok()).toBeTruthy();
		const initialView = (await initial.json()) as {
			profileId: string | null;
		};
		expect(initialView.profileId).toBe("next-gen-native");

		await page.goto(`/stories/${storyId}/play`);
		await openWorkbenchTab(page, "inspector");
		const card = page.getByTestId(NEXT_TESTIDS.workbenchDiagnosticsCard);
		await expect(card).toBeVisible();
		await expect(card).toContainText("运行档位热切换");
		const nativeBtn = page.getByTestId(
			`${NEXT_TESTIDS.diagnosticsProfileBtnPrefix}next-gen-native`,
		);
		await expect(nativeBtn).toHaveAttribute("aria-pressed", "true");

		// 2) 热切换到 native-brain-st-ui：按钮 aria-pressed 与诊断视图读回都跟着变。
		// 前端用 StoryCompatProfileId（native-brain-st-ui），底层 Cordis 档位是
		// native-brain-card-ui；两边各自命名，读回看诊断视图的 currentProfileId。
		await page
			.getByTestId(
				`${NEXT_TESTIDS.diagnosticsProfileBtnPrefix}native-brain-st-ui`,
			)
			.click();
		await expect(
			page.getByTestId(
				`${NEXT_TESTIDS.diagnosticsProfileBtnPrefix}native-brain-st-ui`,
			),
		).toHaveAttribute("aria-pressed", "true");
		await expect
			.poll(
				async () => {
					const res = await page.request.get(
						`/api/stories/${storyId}/diagnostics`,
					);
					return ((await res.json()) as { currentProfileId: string })
						.currentProfileId;
				},
				{ timeout: 20_000 },
			)
			.toBe("native-brain-st-ui");

		// 3) 互斥：开启 native.world-codex 的同时打开 compat.st-worldbook 触发 409。
		const first = await page.request.put(`/api/stories/${storyId}/plugins`, {
			data: { switches: { "native.world-codex": true } },
		});
		expect(first.ok()).toBe(true);
		const conflict = await page.request.put(`/api/stories/${storyId}/plugins`, {
			data: { switches: { "compat.st-worldbook": true } },
		});
		expect(conflict.status()).toBe(409);
		const conflictBody = (await conflict.json()) as {
			error: { details?: { conflicts?: readonly { message: string }[] } };
		};
		expect(
			JSON.stringify(conflictBody.error.details?.conflicts ?? []).length,
		).toBeGreaterThan(2);

		// 4) 切到兼容档位（底层 id 是 minimalist-pure-write）后中途继续发一轮，楼层保留。
		const compat = await page.request.put(`/api/stories/${storyId}/plugins`, {
			data: { profileId: "minimalist-pure-write" },
		});
		expect(compat.ok()).toBe(true);
		await page.goto(`/stories/${storyId}/play`);
		await sendTurn(page, storyId, "我查看塔顶的铜钟。");
		const countAtCompat = (await (
			await page.request.get(`/api/stories/${storyId}/path`)
		).json()) as { nodes: readonly unknown[] };
		expect(countAtCompat.nodes.length).toBeGreaterThanOrEqual(3);

		// 兼容态下沙箱设定可以读；写入需要先声明渲染器与授权，
		// 那条链路由 sandbox bridge 用例覆盖，这里只核对读与迁移两条契约。
		const sandboxLore = await page.request.get(
			`/api/stories/${storyId}/sandbox/lore`,
		);
		expect(sandboxLore.ok()).toBeTruthy();

		// 5) 中途切回 next-gen-native：楼层按 retain 策略保留。
		// 先关掉第 3 步打开的原生世界图谱开关，避免与兼容档位残留冲突。
		await page.request.put(`/api/stories/${storyId}/plugins`, {
			data: { switches: { "native.world-codex": false } },
		});
		const back = await page.request.put(`/api/stories/${storyId}/plugins`, {
			data: { profileId: "next-gen-native" },
		});
		expect(back.status(), await back.text()).toBe(200);
		const pathAfterRetain = (await (
			await page.request.get(`/api/stories/${storyId}/path`)
		).json()) as { nodes: readonly unknown[] };
		expect(pathAfterRetain.nodes.length).toBe(countAtCompat.nodes.length);

		// 一键把既有设定迁入原生世界库。
		const migrated = await page.request.post(
			`/api/stories/${storyId}/plugins/migrate-lore`,
		);
		expect(migrated.ok()).toBe(true);

		// 刷新后检视器签仍可见，页面无横向溢出。
		await page.reload();
		await openWorkbenchTab(page, "inspector");
		await expect(
			page.getByTestId(NEXT_TESTIDS.workbenchDiagnosticsCard),
		).toBeVisible();
		await expectNoHorizontalOverflow(page);
	});
});
