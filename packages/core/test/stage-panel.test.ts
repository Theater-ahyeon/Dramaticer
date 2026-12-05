import { describe, expect, it } from "vitest";
import {
	DEFAULT_NATIVE_STAGE_PANEL,
	DEFAULT_NATIVE_STAGE_PANEL_PAYLOAD,
	assertStagePanelPayload,
	parseDeclarativePlugin,
	resolveStoryStagePanels,
} from "../src/index.js";
import { openTempStore } from "./temp-store.js";

const FORBIDDEN_PRIMARY_KEYS = [
	"token",
	"budget-dropped",
	"missing-slot",
	"condition-false",
	"mvu.",
	"note_prompt",
	"turnmode",
	"replay_generation",
	"branch_path_hash",
	"needs_replay",
	"exempt_replay",
	"staging",
	"committed",
	"failed",
	"deterministic",
	"llm",
	"nodeid",
];

function collectStrings(value: unknown, out: string[] = []): string[] {
	if (typeof value === "string") {
		out.push(value);
	} else if (Array.isArray(value)) {
		for (const item of value) collectStrings(item, out);
	} else if (typeof value === "object" && value !== null) {
		for (const v of Object.values(value)) collectStrings(v, out);
	}
	return out;
}

describe("原生声明式舞台面板（native.stage-panel）", () => {
	it("DEFAULT_NATIVE_STAGE_PANEL 通过声明式插件外壳解析且严格拒绝 HTML/脚本/函数", () => {
		const parsed = parseDeclarativePlugin(DEFAULT_NATIVE_STAGE_PANEL);
		expect(parsed.kind).toBe("stage-panel");
		expect(parsed.name).toBe("native.stage-panel.default");

		for (const dangerous of [
			"<script>alert(1)</script>",
			"<iframe src='http://127.0.0.1'></iframe>",
			"javascript:void(0)",
			'<div onclick="x()">hi</div>',
		]) {
			expect(() =>
				assertStagePanelPayload(
					{
						...DEFAULT_NATIVE_STAGE_PANEL_PAYLOAD,
						title: dangerous,
					},
					"test.panel",
				),
			).toThrow();
		}

		expect(() =>
			assertStagePanelPayload(
				{
					panelId: "fn-panel",
					title: "函数测试",
					placement: "dock",
					sections: [
						{
							id: "s1",
							title: "块",
							widgets: [
								{
									id: "w1",
									kind: "kv_grid",
									title: "字段",
									extra: () => 1,
								},
							],
						},
					],
				},
				"test.fn",
			),
		).toThrow();
	});

	it("从 world-codex 与台账（含 item/inventory 与 character/actors 别名）投影 5 类微件且无内部英文键泄漏", () => {
		const { store } = openTempStore();
		store.createStory({ id: "s-stage", title: "舞台面板测试" });
		const n1 = store.appendNode({
			id: "n-1",
			storyId: "s-stage",
			parentId: null,
			role: "assistant",
			raw: "林雪携青霜剑步入暮雨客栈。",
		});

		const entLin = store.upsertEntity({
			id: "ent-lin",
			storyId: "s-stage",
			kind: "character",
			name: "林雪",
			description: "守夜剑客",
			source: "manual",
		});
		const entSu = store.upsertEntity({
			id: "ent-su",
			storyId: "s-stage",
			kind: "character",
			name: "苏晚",
			description: "客栈掌柜",
			source: "manual",
		});
		store.upsertEntityProfile({
			entityId: entLin.id,
			storyId: "s-stage",
			roleInStory: "protagonist",
			summary: "负伤北行的前朝剑侍",
			publicProfile: "神色冷峻",
			deepProfile: "寻回失落的铜印",
			secrets: [],
			habits: [],
		});
		store.upsertEntityRelation({
			storyId: "s-stage",
			sourceEntityId: entLin.id,
			targetEntityId: entSu.id,
			relationType: "旧识",
			note: "三年前同避大雪",
			anchorNodeId: n1.id,
		});

		store.appendStateDiffs([
			{
				storyId: "s-stage",
				nodeId: n1.id,
				op: "set",
				path: ["scene", "location"],
				value: "暮雨客栈",
				source: "manual",
			},
			{
				storyId: "s-stage",
				nodeId: n1.id,
				op: "set",
				path: ["scene", "weather"],
				value: "细雨",
				source: "manual",
			},
			{
				storyId: "s-stage",
				nodeId: n1.id,
				op: "set",
				path: ["actors", "林雪", "hp"],
				value: { current: 75, max: 100 },
				source: "manual",
			},
			{
				storyId: "s-stage",
				nodeId: n1.id,
				op: "set",
				path: ["character", "苏晚", "trust"],
				value: 60,
				source: "manual",
			},
			{
				storyId: "s-stage",
				nodeId: n1.id,
				op: "set",
				path: ["inventory", "青霜剑"],
				value: { owner: "林雪", status: "入鞘" },
				source: "manual",
			},
			{
				storyId: "s-stage",
				nodeId: n1.id,
				op: "set",
				path: ["item", "旧铜印"],
				value: { holder: "苏晚", location: "柜台暗格" },
				source: "manual",
			},
			{
				storyId: "s-stage",
				nodeId: n1.id,
				op: "set",
				path: ["scene", "mvu.hp"],
				value: 10,
				source: "manual",
			},
			{
				storyId: "s-stage",
				nodeId: n1.id,
				op: "set",
				path: ["scene", "stats.token"],
				value: 99,
				source: "manual",
			},
		]);

		const panels = resolveStoryStagePanels(store, "s-stage", n1.id);
		expect(panels).toHaveLength(1);
		const panel = panels[0];
		expect(panel?.panelId).toBe(DEFAULT_NATIVE_STAGE_PANEL_PAYLOAD.panelId);
		const widgets = panel?.sections.flatMap((s) => s.widgets) ?? [];

		const statBars = widgets.find((w) => w.kind === "stat_bars");
		expect(statBars?.kind).toBe("stat_bars");
		if (statBars?.kind === "stat_bars") {
			expect(statBars.items.length).toBeGreaterThanOrEqual(2);
			expect(statBars.items.some((i) => i.label.includes("林雪"))).toBe(true);
			expect(statBars.items.some((i) => i.displayValue === "75 / 100")).toBe(
				true,
			);
		}

		const kvGrid = widgets.find((w) => w.kind === "kv_grid");
		expect(kvGrid?.kind).toBe("kv_grid");
		if (kvGrid?.kind === "kv_grid") {
			expect(kvGrid.items.some((i) => i.value === "暮雨客栈")).toBe(true);
			expect(kvGrid.items.some((i) => i.label === "地点")).toBe(true);
		}

		const entityCards = widgets.find((w) => w.kind === "entity_cards");
		expect(entityCards?.kind).toBe("entity_cards");
		if (entityCards?.kind === "entity_cards") {
			expect(entityCards.items.map((i) => i.name)).toEqual(
				expect.arrayContaining(["林雪", "苏晚"]),
			);
			const lin = entityCards.items.find((i) => i.name === "林雪");
			expect(lin?.role).toBe("主角");
		}

		const inventory = widgets.find((w) => w.kind === "inventory_list");
		expect(inventory?.kind).toBe("inventory_list");
		if (inventory?.kind === "inventory_list") {
			expect(inventory.items.map((i) => i.name)).toEqual(
				expect.arrayContaining(["青霜剑", "旧铜印"]),
			);
		}

		const relations = widgets.find((w) => w.kind === "relation_list");
		expect(relations?.kind).toBe("relation_list");
		if (relations?.kind === "relation_list") {
			expect(relations.items[0]).toMatchObject({
				fromName: "林雪",
				toName: "苏晚",
				label: "旧识",
			});
		}

		// 验证所有展示文案无内部英文 schema 键泄漏（G7）
		const strings = collectStrings(panels).join(" ").toLowerCase();
		for (const forbidden of FORBIDDEN_PRIMARY_KEYS) {
			expect(strings).not.toContain(forbidden);
		}
	});
});
