import { describe, expect, it } from "vitest";
import { createStCompatHostExtensions } from "../src/host-extensions.js";
import {
	createStPersonaContentCodec,
	exportStPersonasJson,
	parseStPersonasJson,
} from "../src/st-content/persona.js";

describe("ST personas.json 双向编解码与 HostExtensions 接线", () => {
	it("解析标准 ST personas.json（含 persona_descriptions 对象与字符串、position/depth/role、title、default_persona）", () => {
		const raw = JSON.stringify({
			personas: {
				"1700000000-apothecary.png": "游方药师",
				"keeper.png": "灯塔守夜人",
				"empty.png": "无正文条目",
			},
			persona_descriptions: {
				"1700000000-apothecary.png": {
					description: "背着旧药箱穿行雾港的江湖客。",
					position: 4,
					depth: 3,
					role: 1,
					title: "旅人",
					lorebook: "药典",
				},
				"keeper.png": "常年守在礁石灯塔的沉默老人。",
				"empty.png": {
					description: "   ",
					position: 0,
					depth: 2,
				},
			},
			default_persona: "1700000000-apothecary.png",
		});

		const parsed = parseStPersonasJson(raw);
		expect(parsed.skipped).toBe(1);
		expect(parsed.defaultAvatar).toBe("1700000000-apothecary.png");
		expect(parsed.entries).toEqual([
			{
				avatar: "1700000000-apothecary.png",
				name: "游方药师",
				description: "背着旧药箱穿行雾港的江湖客。",
				isDefault: true,
				defaultRoleSlot: "旅人",
				position: 4,
				depth: 3,
				role: 1,
				lorebook: "药典",
			},
			{
				avatar: "keeper.png",
				name: "灯塔守夜人",
				description: "常年守在礁石灯塔的沉默老人。",
				isDefault: false,
				defaultRoleSlot: null,
				position: 0,
				depth: 2,
				role: 0,
				lorebook: null,
			},
		]);
	});

	it("兼容 power_user 包裹的 settings.json 以及平铺数组格式，并自动去重文件内完全重复条目", () => {
		const wrapped = JSON.stringify({
			user_avatar: "detective.png",
			power_user: {
				personas: { "detective.png": "雾港侦探" },
				persona_descriptions: {
					"detective.png": {
						description: "随身带着怀表与笔记本。",
						position: 0,
					},
					"1700000001-courier.png": { description: "跑夜班的信使。" },
				},
			},
		});
		const fromWrapped = parseStPersonasJson(wrapped);
		expect(fromWrapped.entries).toHaveLength(2);
		expect(fromWrapped.entries[0]?.name).toBe("雾港侦探");
		expect(fromWrapped.entries[0]?.isDefault).toBe(true);
		expect(fromWrapped.entries[1]?.name).toBe("courier");

		const flatArray = JSON.stringify([
			{
				name: "见习书记官",
				description: "负责抄录港务公文。",
				default: false,
				title: "文官",
			},
			{
				name: "见习书记官",
				description: "负责抄录港务公文。",
				isDefault: true,
			},
			{
				name: "见习书记官",
				description: "同一姓名但换了一套潜伏身份。",
			},
			{ name: "缺描述", description: "" },
			"invalid-item",
		]);
		const fromFlat = parseStPersonasJson(flatArray);
		expect(fromFlat.entries).toHaveLength(2);
		expect(fromFlat.skipped).toBe(3);
		expect(fromFlat.entries[0]?.isDefault).toBe(true);
		expect(fromFlat.entries[0]?.defaultRoleSlot).toBe("文官");
		expect(fromFlat.entries[1]?.description).toContain("潜伏身份");
	});

	it("非法 JSON 或缺少人设字段时给出清晰中文报错", () => {
		expect(() => parseStPersonasJson("")).toThrow(/不能为空/);
		expect(() => parseStPersonasJson("{bad json")).toThrow(/合法的 JSON/);
		expect(() => parseStPersonasJson("123")).toThrow(/对象或数组/);
		expect(() => parseStPersonasJson(JSON.stringify({ foo: 1 }))).toThrow(
			/personas/,
		);
	});

	it("导出标准 ST personas.json 并可无损往返解析，重名自动分配唯一头像键", () => {
		const exported = exportStPersonasJson([
			{
				id: "p-1",
				name: "游方药师",
				description: "随身背着旧木药箱。",
				isDefault: true,
				defaultRoleSlot: "主角",
			},
			{
				id: "p-2",
				name: "游方药师",
				description: "另一段设定下的同名药师。",
				isDefault: false,
				defaultRoleSlot: null,
			},
		]);
		const doc = JSON.parse(exported) as {
			personas: Record<string, string>;
			persona_descriptions: Record<
				string,
				{
					description: string;
					position: number;
					depth: number;
					role: number;
					title: string;
				}
			>;
			default_persona: string;
		};
		const keys = Object.keys(doc.personas);
		expect(keys).toEqual(["游方药师.png", "游方药师_2.png"]);
		expect(doc.default_persona).toBe("游方药师.png");
		expect(doc.persona_descriptions["游方药师.png"]?.title).toBe("主角");
		expect(doc.persona_descriptions["游方药师.png"]?.position).toBe(0);
		expect(doc.persona_descriptions["游方药师.png"]?.depth).toBe(2);

		const roundTrip = parseStPersonasJson(exported);
		expect(roundTrip.skipped).toBe(0);
		expect(
			roundTrip.entries.map((item) => ({
				name: item.name,
				description: item.description,
				isDefault: item.isDefault,
				defaultRoleSlot: item.defaultRoleSlot,
			})),
		).toEqual([
			{
				name: "游方药师",
				description: "随身背着旧木药箱。",
				isDefault: true,
				defaultRoleSlot: "主角",
			},
			{
				name: "游方药师",
				description: "另一段设定下的同名药师。",
				isDefault: false,
				defaultRoleSlot: null,
			},
		]);
	});

	it("createStCompatHostExtensions 挂载 content.persona 端口供 server 解耦调用", () => {
		const extensions = createStCompatHostExtensions();
		expect(extensions.content.persona).toBeDefined();
		const codec = extensions.content.persona ?? createStPersonaContentCodec();
		const json = codec.exportPersonaBundle([
			{
				id: "id-1",
				name: "夜巡者",
				description: "提着煤油灯巡视码头。",
				isDefault: true,
			},
		]);
		const parsed = codec.parsePersonaBundle(json);
		expect(parsed.entries).toHaveLength(1);
		expect(parsed.entries[0]).toEqual({
			name: "夜巡者",
			description: "提着煤油灯巡视码头。",
			isDefault: true,
			defaultRoleSlot: null,
		});
	});
});
