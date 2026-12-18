import { StoryStore, type WorldSchemaAndGuard } from "@dramaticer/core";
import { afterEach, describe, expect, it } from "vitest";
import {
	type StEjsSandbox,
	StEjsSandboxTimeoutError,
	createStEjsRuntime,
	createStEjsSandbox,
} from "../src/st-ejs/index.js";
import {
	MvuLedgerSession,
	applyMvuPatch,
	buildMvuInitState,
	parseMvuUpdate,
	resolveMvuMessageVariableMacros,
} from "../src/st-mvu/index.js";
import { createStMvuPluginFactory } from "../src/subplugins/mvu.js";

const sandboxes: StEjsSandbox[] = [];

afterEach(async () => {
	await Promise.all(sandboxes.splice(0).map((sb) => sb.dispose()));
});

describe("QuickJS-WASM 统一 EJS 沙箱（零子进程、完整 ES2023 + lodash/ejs）", () => {
	it("完整支持 addvar / get_message_variable / 箭头函数 / try-catch / Date / lodash 且零子进程", async () => {
		const runtime = createStEjsRuntime({
			variables: {
				initial: {
					hp: 80,
					maxHp: 100,
					name: "  林疏  ",
					tags: ["雨夜", "码头", "钟楼"],
					stat: { mood: "冷静" },
				},
			},
		});
		const sandbox = createStEjsSandbox({ runtime });
		sandboxes.push(sandbox);
		runtime.setExecutor(sandbox);

		const tpl = [
			"<%# 注释不应输出 -%>",
			"<% const clean = getvar('name').trim(); %>",
			"<% addvar('hp', 15); %>",
			"<% const pct = (cur, max) => Math.round((cur / max) * 100); %>",
			"<% const ratio = pct(getvar('hp'), getvar('maxHp')); %>",
			"<% const copied = _.cloneDeep(getvar('tags')); %>",
			"<% let ok = 'yes'; try { if (!copied.length) throw new Error('empty'); } catch (e) { ok = 'no'; } %>",
			"角色:<%= clean %>|状态:<%- get_message_variable('stat_data.stat.mood') %>|比例:<%= ratio %>%|校验:<%= ok %>|",
			"<% if (ratio >= 90) { %>满状态<% } else if (ratio >= 50) { %>良好<% } else { %>危急<% } %>|",
			"<% for (const tag of copied) { %>[<%= tag %>]<% } %>",
		].join("");

		const output = await runtime.render(tpl);
		expect(output).toBe(
			"角色:林疏|状态:冷静|比例:95%|校验:yes|满状态|[雨夜][码头][钟楼]",
		);
		expect(runtime.variables.read("hp")).toBe(95);
	});

	it("曾经被 AST 子集拒绝的复杂 JS 模板（箭头函数、函数声明、Date、try/catch）在 QuickJS-WASM 全部正常执行", async () => {
		const runtime = createStEjsRuntime({
			variables: { initial: { count: 2, items: ["a", "b", "c"] } },
		});
		const sandbox = createStEjsSandbox({ runtime });
		sandboxes.push(sandbox);
		runtime.setExecutor(sandbox);

		expect(
			await runtime.render("<% const fn = (x) => x + 1; %><%= fn(2) %>"),
		).toBe("3");
		expect(
			await runtime.render("<% function foo() { return 1; } %><%= foo() %>"),
		).toBe("1");
		expect(
			await runtime.render(
				"<% const d = new Date('2026-01-01T00:00:00Z'); %><%= d.getUTCFullYear() %>",
			),
		).toBe("2026");
		expect(
			await runtime.render(
				"<% try { setvar('a', 1); } catch (e) {} %><%= getvar('a') %>",
			),
		).toBe("1");
	});

	it("隔离环境中无宿主 process / parent.document，死循环在 ticks 预算内熔断", async () => {
		const runtime = createStEjsRuntime();
		const sandbox = createStEjsSandbox({ runtime, budgetMs: 300 });
		sandboxes.push(sandbox);
		runtime.setExecutor(sandbox);

		expect(
			await runtime.render("<%= typeof parent %>|<%= typeof process %>"),
		).toBe("undefined|undefined");
		await expect(
			runtime.render("<% let n = 0; while (true) { n++; } %><%= n %>"),
		).rejects.toThrow(StEjsSandboxTimeoutError);
	});
});

describe("旧版 MVU v1 兼容与受守台账写入（I12/I16）", () => {
	it("安全解析 _.set / _.add / _.assign / _.remove 并与 JSONPatch 共存，阻断原型链键", () => {
		const raw = [
			"正文照常叙述。",
			"<UpdateVariable>",
			"<Analysis>战斗后生命减少并获得钥匙</Analysis>",
			"// 旧版 MVU v1 写法",
			"_.set('player.mood', '紧张', '戒备');",
			"_.add('player.hp', -15);",
			"_.assign('inventory', { key: '铁钥匙', count: 1 });",
			"_.assign('flags', 'metGuard', true);",
			"_.remove('tempBuff');",
			"_.set('__proto__.polluted', true);",
			"<JSONPatch>",
			'[{"op":"replace","path":"/location","value":"钟楼底层"}]',
			"</JSONPatch>",
			"</UpdateVariable>",
		].join("\n");

		const parsed = parseMvuUpdate(raw);
		expect(parsed.analysis).toBe("战斗后生命减少并获得钥匙");
		expect(parsed.operations).toEqual([
			{ op: "replace", path: "/location", value: "钟楼底层" },
			{ op: "replace", path: "/player/mood", value: "戒备" },
			{ op: "delta", path: "/player/hp", value: -15 },
			{ op: "insert", path: "/inventory/key", value: "铁钥匙" },
			{ op: "insert", path: "/inventory/count", value: 1 },
			{ op: "insert", path: "/flags/metGuard", value: true },
			{ op: "remove", path: "/tempBuff" },
		]);
		expect(parsed.issues.some((i) => i.includes("__proto__"))).toBe(true);

		const state = buildMvuInitState({
			$meta: { extensible: true },
			location: "码头",
			player: { mood: "紧张", hp: 100 },
			inventory: { $meta: { extensible: true } },
			flags: { $meta: { extensible: true } },
			tempBuff: "加速",
		});
		const patched = applyMvuPatch(state, parsed.operations);
		expect(patched.rejected).toHaveLength(0);
		expect(patched.data).toMatchObject({
			location: "钟楼底层",
			player: { mood: "戒备", hp: 85 },
			inventory: { key: "铁钥匙", count: 1 },
			flags: { metGuard: true },
		});
		expect(patched.data.tempBuff).toBeUndefined();
	});

	it("{{get_message_variable::...}} 宏安全展开 stat_data 路径并解包 [值, 说明]", () => {
		const state = {
			player: {
				hp: [85, "当前生命"],
				title: "守夜人",
			},
		};
		const rendered = resolveMvuMessageVariableMacros(
			"称号={{get_message_variable::stat_data.player.title}}，HP={{get_message_variable::player.hp}}，禁={{get_message_variable::__proto__.polluted}}",
			state,
		);
		expect(rendered).toBe("称号=守夜人，HP=85，禁=");
	});

	it("格式化 stat_data 保留普通变量并递归隐藏作用域、元数据和原生投影", () => {
		const data = {
			stat_data: {
				hp: 7,
				nested: { title: "航海家", $secret: 1 },
				__scopes: { global: 42 },
				$native: { name: "隐藏" },
			},
			other: "副本外",
		};
		const text = resolveMvuMessageVariableMacros(
			"{{format_message_variable::stat_data}}",
			data,
		);
		expect(text).toContain("hp: 7");
		expect(text).toContain("title: 航海家");
		expect(text).not.toMatch(/scopes|secret|native|隐藏|副本外/);
		expect(
			resolveMvuMessageVariableMacros(
				"{{get_message_variable::stat_data.nested.$secret}}/{{format_message_variable::__scopes.global}}",
				data,
			),
		).toBe("/");
		expect(
			resolveMvuMessageVariableMacros(
				"{{get_message_variable::stat_data.nested}}",
				data,
			),
		).toBe('{"title":"航海家"}');
		expect(data.stat_data.nested.$secret).toBe(1);
	});

	it("MVU v1 写入严格经由 commitGuardedLedgerWrites 校验并尊重玩家锁，不修改楼层原文", () => {
		const store = StoryStore.open(":memory:");
		const story = store.createStory({ id: "s-mvu-v1", title: "MVU v1 测试" });
		const f1 = store.appendNode({
			id: "n-1",
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "开场白",
		});

		const session = MvuLedgerSession.open({
			store,
			nodeId: f1.id,
			state: buildMvuInitState({
				$meta: { extensible: true },
				hp: 100,
				gold: 50,
			}),
		});
		session.commit({ storyId: story.id });

		// 玩家锁定 mvu.hp
		store.savePlayerEdit({
			storyId: story.id,
			nodeId: f1.id,
			kind: "state",
			target: JSON.stringify(["mvu", "hp"]),
			value: 100,
			locked: true,
		});

		const rawReply = [
			"她收下银币。",
			"<UpdateVariable>",
			"_.add('hp', -30);",
			"_.add('gold', 20);",
			"_.set('character.hp', 999);",
			"</UpdateVariable>",
		].join("\n");
		const f2 = store.appendNode({
			id: "n-2",
			storyId: story.id,
			parentId: f1.id,
			role: "assistant",
			raw: rawReply,
		});

		const factory = createStMvuPluginFactory();
		const hooks: Array<
			(args: {
				storyId: string;
				nodeId: string;
				parentNodeId: string | null;
				raw: string;
				ports: typeof store.ports;
			}) => {
				appliedCount?: number;
				rejections?: readonly { path: string; reason: string }[];
			}
		> = [];
		factory.apply({
			store,
			storyId: story.id,
			registerWorldGuard: (guard: WorldSchemaAndGuard) => {
				if (guard.onAfterAssistantTurn !== undefined) {
					hooks.push(guard.onAfterAssistantTurn);
				}
			},
			registerContextSlot: () => {},
		} as never);

		const activeHook = hooks[0];
		if (activeHook === undefined) throw new Error("expected world guard hook");
		const turnOutcome = store.uow.run((ports) =>
			activeHook({
				storyId: story.id,
				nodeId: f2.id,
				parentNodeId: f1.id,
				raw: rawReply,
				ports,
			}),
		);

		// gold 成功写入，hp 因玩家锁被拒，character.hp 因写域越界被拒
		const snapshot = store.getStateSnapshot(f2.id).state as {
			mvu?: { hp?: number; gold?: number };
			character?: unknown;
		};
		expect(snapshot.mvu?.gold).toBe(70);
		expect(snapshot.mvu?.hp).toBe(100);
		expect(snapshot.character).toBeUndefined();
		expect((turnOutcome.rejections ?? []).length).toBeGreaterThanOrEqual(2);
		// 原文绝对不可变（I4）
		expect(store.getNode(f2.id)?.raw).toBe(rawReply);
		store.close();
	});
});
