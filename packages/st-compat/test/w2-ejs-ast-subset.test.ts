import { StoryStore } from "@dramaticer/core";
import { afterEach, describe, expect, it } from "vitest";
import {
	DEFAULT_AST_MAX_STEPS,
	StEjsAstBudgetError,
	StEjsAstSecurityError,
	StEjsPermissionUnavailableError,
	type StEjsSandbox,
	canRunInAstSubset,
	createStEjsRuntime,
	createStEjsSandbox,
	evaluateAstSubset,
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

describe("D12 st-ejs 纯 AST 安全子集", () => {
	it("当 permissionProbe 返回 false（Android / fail-closed）时，安全子集模板零子进程正常求值", async () => {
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
		const sandbox = createStEjsSandbox({
			runtime,
			permissionProbe: () => false,
		});
		sandboxes.push(sandbox);
		runtime.setExecutor(sandbox);

		const tpl = [
			"<%# 注释不应输出 -%>",
			"<% const clean = getvar('name').trim(); %>",
			"<% addvar('hp', 15); %>",
			"<% const ratio = Math.round((getvar('hp') / getvar('maxHp')) * 100); %>",
			"角色:<%= clean %>|状态:<%- get_message_variable('stat_data.stat.mood') %>|比例:<%= ratio %>%|",
			"<% if (ratio >= 90) { %>满状态<% } else if (ratio >= 50) { %>良好<% } else { %>危急<% } %>|",
			"<% for (const tag of getvar('tags')) { %>[<%= tag %>]<% } %>",
		].join("");

		expect(canRunInAstSubset(tpl)).toBe(true);
		const output = await runtime.render(tpl);
		expect(output).toBe(
			"角色:林疏|状态:冷静|比例:95%|满状态|[雨夜][码头][钟楼]",
		);
		expect(sandbox.activeChildPid).toBeNull();
		expect(runtime.variables.read("hp")).toBe(95);
	});

	it("preferAstSubset=true 时安全模板走纯 AST 子集，不拉起任何子进程", async () => {
		const runtime = createStEjsRuntime({
			variables: { initial: { count: 2, items: ["a", "b", "c"] } },
		});
		const sandbox = createStEjsSandbox({
			runtime,
			preferAstSubset: true,
		});
		sandboxes.push(sandbox);
		runtime.setExecutor(sandbox);

		const tpl =
			"<% let sum = 0; for (let i = 1; i <= getvar('count'); i++) { sum += i; } %><%= sum %>:<%= getvar('items').join('-') %>";
		expect(await runtime.render(tpl)).toBe("3:a-b-c");
		expect(sandbox.activeChildPid).toBeNull();
	});

	it("复杂任意 JS 模板不在 AST 子集内，permissionProbe=false 时严格 fail-closed 抛 StEjsPermissionUnavailableError", async () => {
		const complexTemplates = [
			"<% const fn = (x) => x + 1; %><%= fn(2) %>",
			"<% function foo() { return 1; } %><%= foo() %>",
			"<% const d = new Date(); %><%= d.getFullYear() %>",
			"<% try { setvar('a', 1); } catch (e) {} %>",
		];

		for (const tpl of complexTemplates) {
			expect(canRunInAstSubset(tpl)).toBe(false);
		}

		const runtime = createStEjsRuntime();
		const sandbox = createStEjsSandbox({
			runtime,
			permissionProbe: () => false,
		});
		sandboxes.push(sandbox);
		runtime.setExecutor(sandbox);

		for (const tpl of complexTemplates) {
			await expect(runtime.render(tpl)).rejects.toThrow(
				StEjsPermissionUnavailableError,
			);
		}
	});

	it("严格阻断 __proto__ / constructor / prototype / parent.document（含动态下标访问）", () => {
		const runtime = createStEjsRuntime({
			variables: { initial: { obj: { ok: 1 } } },
		});

		expect(() =>
			evaluateAstSubset({ template: "<%= variables.__proto__ %>", runtime }),
		).toThrow(StEjsAstSecurityError);

		expect(() =>
			evaluateAstSubset({
				template: "<%= variables.obj.constructor %>",
				runtime,
			}),
		).toThrow(StEjsAstSecurityError);

		expect(() =>
			evaluateAstSubset({
				template: "<% const k = 'proto' + 'type'; %><%= variables[k] %>",
				runtime,
			}),
		).toThrow(StEjsAstSecurityError);

		expect(() =>
			evaluateAstSubset({ template: "<%= parent.document %>", runtime }),
		).toThrow(StEjsAstSecurityError);
	});

	it("硬步数预算（DEFAULT_AST_MAX_STEPS）在死循环时立即熔断", () => {
		const runtime = createStEjsRuntime();
		expect(DEFAULT_AST_MAX_STEPS).toBe(10_000);
		expect(() =>
			evaluateAstSubset({
				template: "<% let n = 0; while (true) { n++; } %><%= n %>",
				runtime,
				maxSteps: 500,
			}),
		).toThrow(StEjsAstBudgetError);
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
		let hook:
			| ((args: {
					storyId: string;
					nodeId: string;
					parentNodeId: string | null;
					raw: string;
					ports: typeof store.ports;
			  }) => {
					appliedCount?: number;
					rejections?: readonly { path: string; reason: string }[];
			  })
			| null = null;
		factory.apply({
			store,
			storyId: story.id,
			registerWorldGuard: (guard) => {
				hook = guard.onAfterAssistantTurn as typeof hook;
			},
			registerContextSlot: () => {},
		} as never);

		if (hook === null) throw new Error("expected world guard hook");
		const activeHook = hook;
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
