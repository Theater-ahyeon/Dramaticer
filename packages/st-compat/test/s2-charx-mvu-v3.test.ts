import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import {
	type JsonObject,
	StoryStore,
	editState,
	readLedger,
} from "@dramaticer/core";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { z } from "zod";
import {
	Mvu,
	ST_HELPER_TAVERN_EVENTS,
	buildMvuInitState,
	buildStCardUiScript,
	extractCharxArchive,
	isRisumData,
	packCharxArchive,
	packRisumModule,
	parseCcv3Decorators,
	parseRisumModule,
	serializeCcv3Decorators,
} from "../src/index.js";

const MINI_PNG = Uint8Array.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
	0x48, 0x44, 0x52,
]);
const MINI_WEBP = Uint8Array.from([
	0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56,
	0x50, 0x38, 0x20,
]);
const MINI_JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

function createSandboxHarness(
	scriptCode: string,
	options: {
		readonly loreEntries?: {
			id: string;
			name: string;
			content: string;
			constant: boolean;
			keywords: string[];
			disabled?: boolean;
		}[];
	} = {},
) {
	const stateWrites: { path: string[]; op: string; value?: unknown }[] = [];
	const loreWrites: unknown[] = [];
	const generateCalls: unknown[] = [];
	const loreStore = [...(options.loreEntries ?? [])];

	const listeners = new Map<string, ((ev: unknown) => void)[]>();
	const win: Record<string, unknown> = {
		console,
		Promise,
		Object,
		Array,
		String,
		Number,
		Boolean,
		Math,
		Date,
		RegExp,
		JSON,
		Error,
		TypeError,
		Map,
		Set,
		WeakSet,
		setTimeout,
		clearTimeout,
		setInterval,
		clearInterval,
		addEventListener: (type: string, fn: (ev: unknown) => void) => {
			const list = listeners.get(type) ?? [];
			list.push(fn);
			listeners.set(type, list);
		},
		dramaticerBridge: {
			writeState: async (write: {
				path: string[];
				op: string;
				value?: unknown;
			}) => {
				stateWrites.push(write);
				return { ok: true };
			},
			readLore: async () => ({ entries: loreStore }),
			writeLore: async (req: { entries: Record<string, unknown>[] }) => {
				loreWrites.push(req);
				for (const item of req.entries) {
					const idx = loreStore.findIndex((e) => e.id === item.id);
					if (idx >= 0) {
						loreStore[idx] = {
							...loreStore[idx],
							...(typeof item.name === "string" ? { name: item.name } : {}),
							...(typeof item.content === "string"
								? { content: item.content }
								: {}),
							...(Array.isArray(item.keywords)
								? { keywords: item.keywords.map(String) }
								: {}),
							...(typeof item.disabled === "boolean"
								? { disabled: item.disabled }
								: {}),
							...(typeof item.constant === "boolean"
								? { constant: item.constant }
								: {}),
						} as (typeof loreStore)[number];
					} else {
						loreStore.push({
							id: `lore-${loreStore.length + 1}`,
							name: String(item.name ?? "unnamed"),
							content: String(item.content ?? ""),
							constant: Boolean(item.constant),
							keywords: Array.isArray(item.keywords)
								? item.keywords.map(String)
								: [],
						});
					}
				}
				return { entries: loreStore };
			},
			backgroundGenerate: async (req: Record<string, unknown>) => {
				generateCalls.push(req);
				return { text: `GEN:${String(req.mode)}:${String(req.prompt ?? "")}` };
			},
		},
	};
	win.window = win;
	win.globalThis = win;
	win.self = win;
	win.parent = {
		postMessage: () => {},
	};
	win.top = win.parent;

	const ctx = vm.createContext(win);
	vm.runInContext(scriptCode, ctx);
	return { win, stateWrites, loreWrites, generateCalls, loreStore };
}

describe("Stage 2 · Stream B：CharX v3 (fflate) + .risum 双向无损往返", () => {
	it("CCv3 多资产 + embedded:// + Decorators + 未知 extensions + 内嵌 .risum 完整无损往返", () => {
		const decoratedContent = [
			"@@activate",
			"@@depth 2",
			"@@role system",
			"@@additional_keys 雾港, 潮汐",
			"@@exclude_keys 梦境",
			"@@@fallback_hint preserve_me",
			"@@vendor_x_custom flag=alpha",
			"这是雾港档案的正文内容。",
		].join("\n");

		const parsedDec = parseCcv3Decorators(decoratedContent);
		expect(parsedDec.structured.activate).toBe(true);
		expect(parsedDec.structured.depth).toBe(2);
		expect(parsedDec.structured.role).toBe("system");
		expect(parsedDec.structured.additionalKeys).toEqual(["雾港", "潮汐"]);
		expect(parsedDec.structured.excludeKeys).toEqual(["梦境"]);
		expect(parsedDec.decorators.some((d) => d.fallback)).toBe(true);
		expect(
			parsedDec.decorators.some(
				(d) => d.name === "vendor_x_custom" && !d.known,
			),
		).toBe(true);
		expect(serializeCcv3Decorators(parsedDec)).toBe(decoratedContent);

		const risumBytes = packRisumModule({
			rawEnvelope: {
				type: "risuModule",
				module: {
					id: "mod-starport",
					name: "星港扩展模块",
					description: "携带自定义脚本与资产",
					namespace: "starport.v3",
					lorebook: [{ comment: "星港法典", content: "律条一" }],
					regex: [{ comment: "星港正则", in: "foo", out: "bar" }],
					trigger: [],
					assets: [["badge", "", "png"]],
					unknown_risu_flag: { keep: [1, 2, 3] },
				},
			},
			assets: [
				{
					path: "assets/risum/badge.png",
					type: "risum_asset",
					name: "badge",
					ext: "png",
					mediaType: "image/png",
					bytes: MINI_PNG,
				},
			],
		});
		expect(isRisumData(risumBytes)).toBe(true);
		const decodedRisum = parseRisumModule(risumBytes);
		expect(decodedRisum.name).toBe("星港扩展模块");
		expect(decodedRisum.namespace).toBe("starport.v3");
		expect(decodedRisum.lorebook).toHaveLength(1);
		expect(decodedRisum.assets).toHaveLength(1);
		expect(decodedRisum.assets[0]?.bytes).toEqual(MINI_PNG);
		expect(decodedRisum.rawModule.unknown_risu_flag).toEqual({
			keep: [1, 2, 3],
		});

		const originalCard: JsonObject = {
			spec: "chara_card_v3",
			spec_version: "3.0",
			custom_top_level_meta: { origin: "starport-studio", rev: 7 },
			data: {
				name: "雾港守灯人",
				description: "守望雾港灯塔的记录者",
				first_mes: "雾气正在退去。",
				assets: [
					{
						type: "icon",
						uri: "embedded://assets/icon/main.webp",
						name: "main",
						ext: "webp",
					},
					{
						type: "emotion",
						uri: "embeded://assets/emotion/calm.png",
						name: "平静",
						ext: "png",
					},
					{
						type: "background",
						uri: "embedded://assets/background/pier.jpg",
						name: "码头",
						ext: "jpg",
					},
				],
				character_book: {
					name: "雾港设定集",
					entries: [
						{
							id: 1,
							name: "雾港档案",
							keys: ["灯塔"],
							content: decoratedContent,
							enabled: true,
							insertion_order: 100,
						},
					],
				},
				extensions: {
					third_party_hud: { theme: "amber", nested: { enabled: true } },
					preserved_array: ["x", 42, false],
				},
			},
		};

		const packed1 = packCharxArchive({
			cardJson: originalCard,
			assets: [
				{
					path: "assets/icon/main.webp",
					type: "icon",
					name: "main",
					ext: "webp",
					mediaType: "image/webp",
					bytes: MINI_WEBP,
				},
				{
					path: "assets/emotion/calm.png",
					type: "emotion",
					name: "平静",
					ext: "png",
					mediaType: "image/png",
					bytes: MINI_PNG,
				},
				{
					path: "assets/background/pier.jpg",
					type: "background",
					name: "码头",
					ext: "jpg",
					mediaType: "image/jpeg",
					bytes: MINI_JPEG,
				},
			],
			risumModule: decodedRisum,
		});

		const extracted1 = extractCharxArchive(packed1);
		expect(extracted1.cover?.path).toBe("assets/icon/main.webp");
		expect(extracted1.assets).toHaveLength(3);
		expect(extracted1.decorators).toHaveLength(1);
		expect(extracted1.decorators?.[0]?.parsed.structured.depth).toBe(2);
		expect(extracted1.risumModule?.name).toBe("星港扩展模块");
		expect(extracted1.risumModule?.assets[0]?.bytes).toEqual(MINI_PNG);

		// 二次导出往返校验：所有未知 extensions、顶层字段、Decorators 与二进制资产严格零损耗。
		const packed2 = packCharxArchive({
			cardJson: extracted1.rawCardJson as JsonObject,
			assets: extracted1.assets,
			risumModule: extracted1.risumModule,
		});
		const extracted2 = extractCharxArchive(packed2);
		expect(extracted2.rawCardJson).toEqual(originalCard);
		expect(extracted2.assets.map((a) => a.path)).toEqual([
			"assets/icon/main.webp",
			"assets/emotion/calm.png",
			"assets/background/pier.jpg",
		]);
		expect(extracted2.assets[0]?.bytes).toEqual(MINI_WEBP);
		expect(extracted2.assets[1]?.bytes).toEqual(MINI_PNG);
		expect(extracted2.assets[2]?.bytes).toEqual(MINI_JPEG);
		expect(extracted2.risumModule?.rawEnvelope).toEqual(
			decodedRisum.rawEnvelope,
		);
	});
});

describe("Stage 2 · Stream B：Zod v4 + fast-json-patch (RFC 6902) MVU v2/v3 引擎", () => {
	afterEach(() => {
		Mvu.clearMvuSchemas();
	});

	it("支持 registerMvuSchema 数值范围夹紧、严格枚举校验、RFC 6902 全操作与受守台账落盘（守 I12/I4）", () => {
		const dir = mkdtempSync(join(tmpdir(), "dramaticer-s2-mvu-"));
		const store = StoryStore.open(join(dir, "story.sqlite"));
		onTestFinished(() => {
			store.close();
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 50,
			});
		});
		const story = store.createStory({ title: "MVU v3 校验故事" });
		const floor0 = store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "开场楼层。",
		});

		const mvuZodSchema = z.object({
			hp: z.number().min(0).max(100),
			mp: z.number().min(0).max(50),
			mood: z.enum(["calm", "alert", "angry"]),
			inventory: z.array(z.string()),
		});
		Mvu.registerMvuSchema(mvuZodSchema, { key: story.id, clampRanges: true });

		const initState = buildMvuInitState({
			hp: [80, "生命值"],
			mp: 20,
			mood: "calm",
			inventory: ["火把", "$__META_EXTENSIBLE__$"],
		});

		// 首楼落盘初始变量并由玩家编辑锁定 mvu.mp，验证 I12 玩家锁定项不可被 MVU 覆写
		Mvu.parseMessage({
			message:
				'<UpdateVariable><JSONPatch>[{"op":"test","path":"/mood","value":"calm"}]</JSONPatch></UpdateVariable>',
			state: initState,
			schemaKey: story.id,
			ledger: { store, storyId: story.id, nodeId: floor0.id },
		});
		editState(store, story.id, floor0.id, ["mvu", "mp"], 25);

		const floor = store.appendNode({
			storyId: story.id,
			parentId: floor0.id,
			role: "assistant",
			raw: "战斗结束，状态已更新。",
		});

		const replyText = [
			"剧情正文不受污染。",
			"<UpdateVariable>",
			"<Analysis>HP 溢出应夹紧到 100；MP 尝试改动应被玩家锁拦截；非法 mood 应被 Zod 拒收；RFC 6902 add/copy/test 应正常生效。</Analysis>",
			"<JSONPatch>",
			JSON.stringify([
				{ op: "delta", path: "/hp", value: 60 },
				{ op: "replace", path: "/mp", value: -10 },
				{ op: "replace", path: "/mood", value: "ecstatic_invalid" },
				{ op: "test", path: "/mood", value: "calm" },
				{ op: "add", path: "/inventory/-", value: "钥匙" },
				{ op: "copy", from: "/inventory/0", path: "/inventory/-" },
				{ op: "replace", path: "/__proto__/polluted", value: true },
			]),
			"</JSONPatch>",
			"</UpdateVariable>",
		].join("\n");

		const result = Mvu.parseMessage({
			message: replyText,
			state: initState,
			schemaKey: story.id,
			ledger: {
				store,
				storyId: story.id,
				nodeId: floor.id,
			},
		});

		expect(result.parseIssues).toEqual([]);
		// 7 条操作中：mood 非法枚举被 Zod 拒绝，__proto__ 被原型链护栏拒绝；其余 5 条通过
		expect(result.applied).toBe(5);
		expect(result.rejected).toHaveLength(2);
		expect(result.rejected[0]?.reason).toContain("Zod 校验失败");
		expect(result.rejected[1]?.reason).toContain("__proto__");

		// 范围夹紧记录：hp 80+60=140 -> 100，mp -10 -> 0（均产生结构化审计记录）
		expect(result.clamps).toEqual([
			{ path: "/hp", before: 140, after: 100, min: 0, max: 100 },
			{ path: "/mp", before: -10, after: 0, min: 0, max: 50 },
		]);

		// 台账最终提交状态：hp=[100,"生命值"]、inventory=["火把","钥匙","火把"]、mood="calm"、锁定项 mp 被结算器拒收并留 repair
		expect(result.ledgerCommit).toBeDefined();
		expect(
			result.ledgerCommit?.repairs.some((r) => r.path.join(".") === "mvu.mp"),
		).toBe(true);
		const mvuSnapshot = readLedger(store, floor.id, ["mvu"]) as JsonObject;
		expect(mvuSnapshot.hp).toEqual([100, "生命值"]);
		expect(mvuSnapshot.mp).toBe(25);
		expect(mvuSnapshot.mood).toBe("calm");
		expect(mvuSnapshot.inventory).toEqual(["火把", "钥匙", "火把"]);

		// 严守 I4：楼层原文逐字不可变
		expect(store.getNode(floor.id)?.raw).toBe("战斗结束，状态已更新。");
	});
});

describe("Stage 2 · Stream B：st-renderer 四层作用域变量 + 4 项 Bootstrap + STScript", () => {
	it("原卡解析变量更新只返回草稿，明确替换后才写入台账", async () => {
		const { win, stateWrites } = createSandboxHarness(
			buildStCardUiScript({
				nodeId: "n1",
				characterName: "星澜",
				raw: "正文",
				mvu: { hp: 7 },
				scripts: [],
				events: ST_HELPER_TAVERN_EVENTS,
			}),
		);
		const api = win.Mvu as {
			getMvuData(): { stat_data: JsonObject };
			parseMessage(
				message: string,
				old: unknown,
			): Promise<{ stat_data: JsonObject }>;
			replaceMvuData(data: unknown): Promise<void>;
		};
		const old = api.getMvuData();
		const next = await api.parseMessage(
			'<JSONPatch>[{"op":"delta","path":"/hp","value":2}]</JSONPatch>',
			old,
		);
		expect(next.stat_data.hp).toBe(9);
		expect(old.stat_data.hp).toBe(7);
		expect(stateWrites).toEqual([]);
		expect(api.getMvuData().stat_data.hp).toBe(7);
		await api.replaceMvuData(next);
		expect(stateWrites).toEqual([{ path: ["mvu", "hp"], op: "set", value: 9 }]);
	});

	it("原卡读取本楼变量兼容扁平和已有 stat_data 的台账，不能读到别的版本", () => {
		const states: JsonObject[] = [{ hp: 7 }, { stat_data: { hp: 7 } }];
		for (const mvu of states) {
			const { win, stateWrites } = createSandboxHarness(
				buildStCardUiScript({
					storyId: "book",
					nodeId: "n1",
					characterName: "星澜",
					raw: "正文",
					mvu,
					mvuActive: true,
					floorsWindow: [0, 1].map((message_id) => ({
						message_id,
						nodeId: `n${message_id}`,
						role: "assistant" as const,
						name: "星澜",
						message: "正文",
						is_hidden: false,
						swipe_id: 0,
					})),
					scripts: [],
					events: ST_HELPER_TAVERN_EVENTS,
				}),
			);
			const helper = win.TavernHelper as Record<
				string,
				(...args: unknown[]) => unknown
			>;
			const api = win.Mvu as {
				getMvuData: (options?: unknown) => {
					stat_data: Record<string, unknown>;
				};
			};
			const last = { type: "message", message_id: -1 };
			expect(api.getMvuData().stat_data).toEqual({ hp: 7 });
			expect(api.getMvuData(last).stat_data).toEqual({ hp: 7 });
			expect(helper.getVariables(last)).toEqual({ stat_data: { hp: 7 } });
			expect(helper.getVariable("stat_data.hp", last)).toBe(7);
			api.getMvuData(last).stat_data.hp = 99;
			expect(api.getMvuData(last).stat_data.hp).toBe(7);
			for (const other of [
				{ message_id: 0 },
				{ swipe_id: 1 },
				{ node_id: "n2" },
				{ message_id: 999 },
			]) {
				expect(api.getMvuData({ ...last, ...other }).stat_data).toEqual({});
			}
			expect(stateWrites).toEqual([]);
			helper.replaceVariables({ stat_data: { hp: 2 } }, last);
			expect(api.getMvuData(last).stat_data).toEqual({ hp: 2 });
			expect(api.getMvuData().stat_data).toEqual({ hp: 7 });
		}
	});

	it("完整注入 4 个核心 bootstrap 字段，且四层变量（global/character/chat/message+swipe/branch）严格隔离", () => {
		const script = buildStCardUiScript({
			storyId: "story-scope-1",
			nodeId: "node-1-a",
			characterName: "星澜",
			characterDescription: "来自星港的档案管理员",
			userName: "旅人",
			presetName: "夜色叙事预设",
			presetPrompts: [{ identifier: "main", content: "保持克制文风" }],
			presetExtensions: { custom_dial: 0.7 },
			raw: "楼层正文",
			mvu: { affinity: 10 },
			floorsWindow: [
				{
					message_id: 0,
					nodeId: "node-0",
					role: "assistant",
					name: "星澜",
					message: "开场白",
					is_hidden: false,
					swipe_id: 0,
				},
				{
					message_id: 1,
					nodeId: "node-1-a",
					role: "assistant",
					name: "星澜",
					message: "分支A正文",
					is_hidden: false,
					swipe_id: 0,
				},
			],
			scripts: [],
			events: ST_HELPER_TAVERN_EVENTS,
		});

		const { win, stateWrites } = createSandboxHarness(script);
		const th = win.TavernHelper as Record<
			string,
			(...args: unknown[]) => unknown
		>;
		const st = (
			win.SillyTavern as { getContext: () => Record<string, unknown> }
		).getContext();

		// 1. 4 个曾漏传的核心 bootstrap 字段全部可用
		expect(th.getLoadedPresetName()).toBe("夜色叙事预设");
		expect(th.getPreset()).toEqual({
			name: "夜色叙事预设",
			prompts: [{ identifier: "main", content: "保持克制文风" }],
			extensions: { custom_dial: 0.7 },
		});
		expect((th.getCharData() as { description: string }).description).toBe(
			"来自星港的档案管理员",
		);
		expect((st.characters as { description: string }[])[0]?.description).toBe(
			"来自星港的档案管理员",
		);
		expect(
			(st.getCharacterCardFields as () => { description: string })()
				.description,
		).toBe("来自星港的档案管理员");

		// 2. 四层作用域变量互不坍缩（global / character / chat / message + swipe/branch 隔离）
		th.insertOrAssignVariable("affinity", 999, { type: "global" });
		th.insertOrAssignVariable("affinity", 50, { type: "character" });
		th.insertOrAssignVariable("affinity", 20, { type: "chat" });
		th.insertOrAssignVariable("affinity", 1, {
			type: "message",
			message_id: 0,
		});
		th.insertOrAssignVariable("affinity", 2, {
			type: "message",
			message_id: 1,
			swipe_id: 0,
		});
		th.insertOrAssignVariable("affinity", 3, {
			type: "message",
			message_id: 1,
			swipe_id: 1,
		});
		th.insertOrAssignVariable("affinity", 4, {
			type: "message",
			message_id: 1,
			swipe_id: 0,
			node_id: "node-1-b",
		});

		expect(th.getVariable("affinity", { type: "global" })).toBe(999);
		expect(th.getVariable("affinity", { type: "character" })).toBe(50);
		expect(th.getVariable("affinity", { type: "chat" })).toBe(20);
		expect(th.getVariable("affinity", { type: "message", message_id: 0 })).toBe(
			1,
		);
		expect(
			th.getVariable("affinity", {
				type: "message",
				message_id: 1,
				swipe_id: 0,
			}),
		).toBe(2);
		expect(
			th.getVariable("affinity", {
				type: "message",
				message_id: 1,
				swipe_id: 1,
			}),
		).toBe(3);
		expect(
			th.getVariable("affinity", {
				type: "message",
				message_id: 1,
				swipe_id: 0,
				node_id: "node-1-b",
			}),
		).toBe(4);

		// 所有持久化写入严格落在 mvu.* 命名空间下（I15/I16）
		expect(stateWrites.length).toBeGreaterThanOrEqual(7);
		expect(stateWrites.every((w) => w.path[0] === "mvu")).toBe(true);
	});

	it("STScript 统一解析并执行 /let /var /if /while、{: :} 闭包、/getwi /setwi /genraw", async () => {
		const script = buildStCardUiScript({
			storyId: "story-stscript-1",
			nodeId: "node-0",
			characterName: "星澜",
			raw: "正文",
			mvu: { score: 0 },
			loreEntries: [
				{
					id: "wi-1",
					name: "星港规则",
					content: "旧规则内容",
					constant: true,
					keywords: ["星港"],
				},
			],
			scripts: [],
			events: ST_HELPER_TAVERN_EVENTS,
		});

		const { win, generateCalls, loreWrites } = createSandboxHarness(script, {
			loreEntries: [
				{
					id: "wi-1",
					name: "星港规则",
					content: "旧规则内容",
					constant: true,
					keywords: ["星港"],
				},
			],
		});
		const triggerSlash = win.triggerSlash as (cmd: string) => Promise<string>;
		const th = win.TavernHelper as Record<
			string,
			(...args: unknown[]) => unknown
		>;

		// /let 词法作用域 + /if + {: :} 闭包（内含 | 管道不被外层误切）
		const ifOut = await triggerSlash(
			'/let x 10 | /if left=x right=5 rule=gt else={: /echo low :} {: /let inner ok | /echo "high:{{var::inner}}" :}',
		);
		expect(ifOut).toBe("high:ok");
		// /let 不污染 chat 变量层
		expect(th.getVariable("x", { type: "chat" })).toBeUndefined();

		// /while + /var 累加循环（验证每轮动态重求值）
		const loopOut = await triggerSlash(
			"/var count 0 | /while left=count right=3 rule=lt {: /incvar count | /var count :} | /var count",
		);
		expect(loopOut).toBe("3");
		expect(th.getVariable("count", { type: "chat" })).toBe(3);

		// /while 死循环安全熔断
		await expect(
			triggerSlash("/while left=1 right=1 rule=eq max=5 {: /echo spin :}"),
		).rejects.toThrow(/安全上限/);

		// 闭包存变量 + /:name 调用
		const closureOut = await triggerSlash(
			'/let greet {: /echo "hello:{{pipe}}" :} | /echo world | /:greet',
		);
		expect(closureOut).toBe("hello:world");

		// /getwi 与 /setwi 读写世界书
		expect(await triggerSlash("/getwi wi-1")).toBe("旧规则内容");
		expect(
			await triggerSlash('/setwi uid=wi-1 field=content "新规则内容"'),
		).toBe("新规则内容");
		expect(loreWrites).toHaveLength(1);
		expect(await triggerSlash("/getwi wi-1")).toBe("新规则内容");

		// /genraw 走受控 backgroundGenerate 桥（mode: "raw"）
		const genRes = await triggerSlash(
			'/genraw system="你是旁白" length=64 "描绘雾港清晨"',
		);
		expect(genRes).toBe("GEN:raw:描绘雾港清晨");
		expect(generateCalls).toHaveLength(1);
		expect(generateCalls[0]).toMatchObject({
			mode: "raw",
			prompt: "描绘雾港清晨",
			systemPrompt: "你是旁白",
			maxTokens: 64,
		});
	});
});
