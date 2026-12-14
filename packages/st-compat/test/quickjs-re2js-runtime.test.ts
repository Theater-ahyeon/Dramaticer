import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { StoryStore, readLedger } from "@dramaticer/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCharacterCardJson } from "../src/character-card.js";
import type { StRegexScript } from "../src/preset.js";
import {
	QUICKJS_MAX_STACK_BYTES,
	QUICKJS_WASM_MAX_PAGES,
	getQuickJsModuleStats,
} from "../src/runtime/quickjs-sandbox.js";
import {
	DEFAULT_REGEX_GUARD_TIMEOUT_MS,
	executeGuardedRegexScript,
	tryCompileRe2Js,
} from "../src/st-content/regex-guard.js";
import {
	parseStRegexScript,
	stRegexForScript,
	stRegexFromString,
} from "../src/st-content/regex.js";
import {
	type StEjsSandbox,
	StEjsSandboxTimeoutError,
	createStEjsRuntime,
	createStEjsSandbox,
} from "../src/st-ejs/index.js";
import { discoverStHelperScripts } from "../src/st-renderer/helper-scripts.js";
import { createStEjsTurnSession } from "../src/subplugins/st-ejs-plugin.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const TOP30_DIR = join(HERE, "fixtures", "top30");

const activeSandboxes: StEjsSandbox[] = [];

afterEach(async () => {
	await Promise.all(activeSandboxes.splice(0).map((sb) => sb.dispose()));
	vi.unstubAllEnvs();
});

function makeScript(
	findRegex: string,
	replaceString = "[HIT:$1]",
	id = "rx-test",
): StRegexScript {
	return {
		id,
		scriptName: id,
		findRegex,
		replaceString,
		trimStrings: [],
		placement: [2],
		disabled: false,
		markdownOnly: false,
		promptOnly: false,
		runOnEdit: false,
		substituteRegex: 0,
		minDepth: null,
		maxDepth: null,
		raw: {},
	};
}

function v8ReferenceReplace(
	regex: RegExp,
	text: string,
	replaceString: string,
): string {
	const withMatch = replaceString.replace(/{{match}}/gi, "$0");
	return text.replace(regex, (match: string, ...args: unknown[]) => {
		const groups = args[args.length - 1];
		const captures = [match, ...args];
		return withMatch.replaceAll(
			/\$(\d+)|\$<([^>]+)>/g,
			(_token, num: string | undefined, groupName: string | undefined) => {
				if (num !== undefined) {
					const val = captures[Number(num)];
					return typeof val === "string" ? val : "";
				}
				if (
					groupName !== undefined &&
					typeof groups === "object" &&
					groups !== null
				) {
					const val = (groups as Record<string, unknown>)[groupName];
					return typeof val === "string" ? val : "";
				}
				return "";
			},
		);
	});
}

describe("QuickJS-WASM 沙箱底座：50 嵌套 EJS 模板与攻击熔断", () => {
	it("连续执行 50 层嵌套/链式 EJS 模板（箭头函数 + try/catch + lodash + 嵌套 ejs.render/evalTemplate）全部正确且零泄漏", async () => {
		const runtime = createStEjsRuntime({
			variables: {
				initial: {
					items: [
						{ kind: "weapon", name: "玄铁剑", power: 12 },
						{ kind: "potion", name: "回春丹", power: 5 },
						{ kind: "weapon", name: "青霜匕", power: 9 },
					],
				},
			},
		});
		const sandbox = createStEjsSandbox({ runtime, budgetMs: 2_000 });
		activeSandboxes.push(sandbox);
		runtime.setExecutor(sandbox);

		// 50 条独立嵌套模板（每条内部再用 ejs.render + _.cloneDeep + _.groupBy + 箭头函数 + try/catch）
		for (let i = 0; i < 50; i += 1) {
			const tpl = `<%
const cloned = _.cloneDeep(getvar("items"));
const grouped = _.groupBy(cloned, (it) => it.kind);
const sumPower = (arr) => arr.reduce((acc, x) => acc + x.power, 0);
let inner = "";
try {
	inner = ejs.render("<" + "%= label %" + ">:<" + "%= total %" + ">", { label: "W" + ${i}, total: sumPower(grouped.weapon || []) });
} catch (err) {
	inner = "ERR:" + err.message;
}
%><%- inner %>`;
			const out = await runtime.render(tpl, { source: `nested-${i}` });
			expect(out).toBe(`W${i}:21`);
		}

		// 单次执行内 50 层递归 evalTemplate 嵌套（验证 MAX_DEPTH >= 50 且独立 JSContext 稳定完结）
		const deepTemplate = `<%
const buildLayer = (n) => n === 0 ? "CORE" : "L" + n + "(" + "<" + "%- await evalTemplate(build(n - 1), { build, n: n - 1 }) %" + ">)";
%><%- await evalTemplate(buildLayer(50), { build: buildLayer, n: 50 }) %>`;
		const deepRes = await sandbox.run(
			{
				template: deepTemplate,
				source: "deep-50-evalTemplate",
				escape: "string",
			},
			{ budgetMs: 2_000, maxTicks: 2_000_000 },
		);
		expect(deepRes.trace.outcome).toBe("ok");
		expect(deepRes.output?.startsWith("L50(L49(L48(")).toBe(true);
		expect(deepRes.output).toContain("L1(CORE)");
	});

	it("死循环、100MB 单次/分片 OOM 攻击、栈溢出全部受硬护栏熔断且 OOM 后整模块重建恢复", async () => {
		const stats0 = getQuickJsModuleStats();
		expect(stats0.wasmMaxBytes).toBe(QUICKJS_WASM_MAX_PAGES * 64 * 1024);
		expect(stats0.wasmMaxBytes).toBe(32 * 1024 * 1024);
		expect(stats0.maxStackBytes).toBe(QUICKJS_MAX_STACK_BYTES);
		expect(stats0.maxStackBytes).toBe(256 * 1024);

		const runtime = createStEjsRuntime();
		const sandbox = createStEjsSandbox({ runtime, budgetMs: 500 });
		activeSandboxes.push(sandbox);
		runtime.setExecutor(sandbox);

		// 1. 死循环（200_000 ticks 快速熔断）
		const loopStart = performance.now();
		await expect(
			runtime.render("<% while (true) {} %>", { source: "loop-attack" }),
		).rejects.toThrow(StEjsSandboxTimeoutError);
		expect(performance.now() - loopStart).toBeLessThan(500);

		// 2. 100MB 单次分配炸弹
		const beforeSingleOom = getQuickJsModuleStats().rebuildCount;
		await expect(
			runtime.render(
				'<% const s = "A".repeat(100 * 1024 * 1024); %><%= s.length %>',
				{
					source: "oom-single",
				},
			),
		).rejects.toThrow(/内存|out of memory|memory/i);
		expect(getQuickJsModuleStats().rebuildCount).toBeGreaterThan(
			beforeSingleOom,
		);

		// 3. 100MB 分片分配炸弹（100 x 1MB，验证 V8 WebAssembly.Memory 512 页硬锁不可绕过）
		const beforeFragOom = getQuickJsModuleStats().rebuildCount;
		await expect(
			runtime.render(
				'<% const arr = []; for (let i = 0; i < 100; i++) arr.push("B".repeat(1024 * 1024)); %><%= arr.length %>',
				{ source: "oom-fragmented" },
			),
		).rejects.toThrow(/内存|out of memory|memory/i);
		expect(getQuickJsModuleStats().rebuildCount).toBeGreaterThan(beforeFragOom);

		// 4. 栈溢出（256 KiB 硬上限，不崩溃）
		await expect(
			runtime.render("<% function r(n) { return r(n + 1); } r(1); %>", {
				source: "stack-attack",
			}),
		).rejects.toThrow(/stack|recursion/i);

		// 5. 所有攻击结束后，宿主立即可正常执行新模板
		expect(
			await runtime.render("<% const fn = (x) => x * 3; %><%= fn(14) %>"),
		).toBe("42");
	});
});

describe("0.0.0.0 局域网 EJS 写变量经受守台账落盘（修复 preparation: true，守 I12/I4）", () => {
	it("监听 0.0.0.0 时允许 EJS 执行并写入合法 MVU 变量，同时尊重玩家锁、拒写 $native 且楼层原文零损", async () => {
		vi.stubEnv("DRAMATICER_SERVER_HOST", "0.0.0.0");
		const store = StoryStore.open(":memory:");
		try {
			store.createStory({ id: "s-lan-ejs", title: "局域网 EJS 写变量" });
			const openingRaw = "雨夜古巷，灯火微明。";
			const f1 = store.appendNode({
				id: "n-1",
				storyId: "s-lan-ejs",
				parentId: null,
				role: "assistant",
				raw: openingRaw,
			});
			store.appendStateDiffs([
				{
					storyId: "s-lan-ejs",
					nodeId: f1.id,
					path: ["mvu", "affection"],
					op: "set",
					value: 15,
					source: "settler",
				},
				{
					storyId: "s-lan-ejs",
					nodeId: f1.id,
					path: ["mvu", "gold"],
					op: "set",
					value: 100,
					source: "settler",
				},
				{
					storyId: "s-lan-ejs",
					nodeId: f1.id,
					path: ["scene", "place"],
					op: "set",
					value: "大理寺",
					source: "model",
				},
			]);
			// 玩家锁定 mvu.gold（守 I12）
			store.savePlayerEdit({
				storyId: "s-lan-ejs",
				nodeId: f1.id,
				kind: "state",
				target: JSON.stringify(["mvu", "gold"]),
				value: 100,
				locked: true,
			});

			const session = createStEjsTurnSession({
				store,
				storyId: "s-lan-ejs",
				nodeId: f1.id,
				messages: [{ role: "assistant", content: openingRaw }],
			});
			try {
				// 1. 合法变量更新（含箭头函数）成功经结算器落盘
				const out = await session.runtime.render(
					"<% const delta = (v) => v + 5; setvar('affection', delta(getvar('affection'))); setvar('quest_stage', 3); %>好感=<%= getvar('affection') %>,阶段=<%= getvar('quest_stage') %>,地点=<%= getvar('$native.scene.place') %>",
				);
				expect(out).toBe("好感=20,阶段=3,地点=大理寺");
				expect(readLedger(store, f1.id, ["mvu", "affection"])).toBe(20);
				expect(readLedger(store, f1.id, ["mvu", "quest_stage"])).toBe(3);

				// 2. 尝试覆写玩家锁定项 mvu.gold 被结算器拒绝
				await expect(
					session.runtime.render("<% setvar('gold', 9999); %>"),
				).rejects.toThrow(/拒绝|锁/);
				expect(readLedger(store, f1.id, ["mvu", "gold"])).toBe(100);

				// 3. 尝试覆写只读原生投影 $native 被拒绝
				await expect(
					session.runtime.render(
						"<% setvar('$native.scene.place', '篡改'); %>",
					),
				).rejects.toThrow(/\$native/);
				expect(readLedger(store, f1.id, ["scene", "place"])).toBe("大理寺");

				// 4. 楼层原文绝对不可变（守 I4）
				expect(store.getNode(f1.id)?.raw).toBe(openingRaw);
			} finally {
				await session.dispose();
			}
		} finally {
			store.close();
		}
	});
});

describe("re2js + QuickJS-WASM 45ms 正则引擎：全量等价性与 10 组 ReDoS 熔断", () => {
	it("全量 top30 角色卡正则与边界特性（命名组/CJK/s/m+LF/m+CRLF/y/v/前瞻/后顾）100% 与 V8 等价", () => {
		const corpusTexts = [
			"普通正文 <thinking>内心独白\n第二行</thinking> <stat>HP:80</stat> [HP:90]",
			"line1\r\nline2\r\nline3",
			"第一段\u2028第二段\u2029第三段",
			"<erii_draft>流式草稿未闭合",
			"prefix_foobar_bazbar_12345",
			"你好世界 <div>状态栏</div> <IMG>pic.png</IMG>",
		];

		// 收集 top30 全部合法正则 + 边界正则
		const scripts: StRegexScript[] = [];
		for (const file of readdirSync(TOP30_DIR).filter((f) =>
			f.endsWith(".json"),
		)) {
			const raw = JSON.parse(readFileSync(join(TOP30_DIR, file), "utf8")) as {
				data?: { extensions?: { regex_scripts?: unknown[] } };
			};
			for (const entry of raw.data?.extensions?.regex_scripts ?? []) {
				const parsed = parseStRegexScript(entry);
				if (parsed !== null && stRegexForScript(parsed) !== null) {
					scripts.push(parsed);
				}
			}
		}
		// 补充边界用例：命名组、dotAll、multiline LF/CRLF、sticky y、unicodeSets v、前瞻、后顾
		const edgeScripts: StRegexScript[] = [
			makeScript("/(?<tag>HP|MP):(?<val>\\d+)/g", "[$<tag>=$<val>]", "named"),
			makeScript("/<thinking>(.*?)<\\/thinking>/gs", "[THOUGHT:$1]", "dotall"),
			makeScript("/^line2$/gm", "[LINE2]", "multiline"),
			makeScript("/prefix_/y", "[STICKY]", "sticky"),
			makeScript("/[\\p{ASCII}&&[a-z]]+/gv", "[V:$0]", "unicode-v"),
			makeScript(
				"/<erii_draft>(?![\\s\\S]*?<\\/erii_draft>)[\\s\\S]*$/g",
				"[STREAM]",
				"neg-lookahead",
			),
			makeScript("/(?<=foo)bar/g", "[LB]", "pos-lookbehind"),
			makeScript("/(?<!foo)bar/g", "[NLB]", "neg-lookbehind"),
		];
		scripts.push(...edgeScripts);

		let re2Count = 0;
		let totalPairs = 0;
		for (const script of scripts) {
			const regex = stRegexForScript(script);
			if (regex === null) continue;
			for (const text of corpusTexts) {
				totalPairs += 1;
				const guarded = executeGuardedRegexScript(script, text, {
					compile: () => stRegexFromString(script.findRegex),
				});
				expect(guarded.error).toBeNull();
				if (guarded.engine === "re2js") re2Count += 1;

				const freshV8 = new RegExp(regex.source, regex.flags);
				const expected = v8ReferenceReplace(
					freshV8,
					text,
					script.replaceString,
				);
				expect(guarded.text).toBe(expected);
			}
		}
		expect(totalPairs).toBeGreaterThan(50);
		expect(re2Count).toBeGreaterThan(0);

		// 明确验证路由护栏：后顾、m+CRLF、y、v 必须路由至 QuickJS（tryCompileRe2Js 返回 null）
		expect(tryCompileRe2Js(/(?<=foo)bar/, "foobar")).toBeNull();
		expect(tryCompileRe2Js(/(?<!foo)bar/, "bazbar")).toBeNull();
		expect(tryCompileRe2Js(/^line2$/m, "line1\r\nline2\r\n")).toBeNull();
		expect(tryCompileRe2Js(/^line2$/m, "line1\nline2\n")).not.toBeNull();
		expect(tryCompileRe2Js(/foo/y, "foo")).toBeNull();
		const unicodeSetsFlag: string = "v";
		expect(
			tryCompileRe2Js(new RegExp("[a-z]", unicodeSetsFlag), "abc"),
		).toBeNull();
	});

	it("10 组指数回溯 ReDoS 攻击全部 <= 50ms 线性完结或中断熔断", () => {
		expect(DEFAULT_REGEX_GUARD_TIMEOUT_MS).toBe(45);
		const evilA = `${"a".repeat(32)}!`;
		const attacks: readonly {
			readonly label: string;
			readonly regex: RegExp;
			readonly input: string;
			readonly expectedEngine: "re2js" | "quickjs";
		}[] = [
			{
				label: "1. 嵌套量词",
				regex: /(a+)+$/,
				input: evilA,
				expectedEngine: "re2js",
			},
			{
				label: "2. 重叠分支",
				regex: /(a|aa)+$/,
				input: evilA,
				expectedEngine: "re2js",
			},
			{
				label: "3. 嵌套字符类",
				regex: /^([a-zA-Z]+)*$/,
				input: evilA,
				expectedEngine: "re2js",
			},
			{
				label: "4. 锚定嵌套",
				regex: /^(a+)+b$/,
				input: evilA,
				expectedEngine: "re2js",
			},
			{
				label: "5. 正后顾 ReDoS",
				regex: /(?<=^a+)(a+)+$/,
				input: evilA,
				expectedEngine: "quickjs",
			},
			{
				label: "6. 负后顾 ReDoS",
				regex: /(?<!x)(a+)+$/,
				input: evilA,
				expectedEngine: "quickjs",
			},
			{
				label: "7. 正前瞻 ReDoS",
				regex: /(?=(a+)+b)a+$/,
				input: evilA,
				expectedEngine: "quickjs",
			},
			{
				label: "8. 负前瞻流式 ReDoS",
				regex: /<draft>(?!<\/draft>)(a+)+$/,
				input: `<draft>${evilA}`,
				expectedEngine: "quickjs",
			},
			{
				label: "9. 前后顾组合 ReDoS",
				regex: /(?<=\[)(a|aa)+(?=\])/,
				input: `[${"a".repeat(30)}!`,
				expectedEngine: "quickjs",
			},
			{
				label: "10. 反向引用 ReDoS",
				regex: /^([a-z]+)+\1$/,
				input: `${"a".repeat(30)}!`,
				expectedEngine: "quickjs",
			},
		];

		for (const attack of attacks) {
			const script = makeScript(attack.regex.toString(), "PWN", attack.label);
			const res = executeGuardedRegexScript(script, attack.input, {
				compile: () => new RegExp(attack.regex.source, attack.regex.flags),
				guard: { timeoutMs: 35 },
			});
			expect(res.engine).toBe(attack.expectedEngine);
			expect(res.text).toBe(attack.input);
			expect(res.durationMs).toBeLessThanOrEqual(50);
			if (attack.expectedEngine === "re2js") {
				expect(res.error).toBeNull();
			} else {
				expect(res.error?.code).toBe("timeout");
			}
		}
	});
});

describe("st-renderer/helper-scripts 统一脚本发现", () => {
	it("支持对象形式与 v3 元组数组形式，拒绝重复 id 与畸形结构", () => {
		const cardObj = parseCharacterCardJson(
			JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "角色A",
					extensions: {
						tavern_helper: {
							scripts: [
								{
									id: "s1",
									name: "状态栏",
									content: "console.log(1)",
									enabled: true,
									type: "script",
								},
							],
						},
					},
				},
			}),
		);
		expect(discoverStHelperScripts(cardObj)).toHaveLength(1);

		const cardTuple = parseCharacterCardJson(
			JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "角色B",
					extensions: {
						tavern_helper: [
							[
								"scripts",
								[
									{
										id: "s2",
										name: "开场页",
										content: "console.log(2)",
										enabled: false,
										type: "script",
									},
								],
							],
						],
					},
				},
			}),
		);
		expect(discoverStHelperScripts(cardTuple)[0]).toMatchObject({
			id: "s2",
			enabled: false,
		});

		const dupCard = parseCharacterCardJson(
			JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "重复卡",
					extensions: {
						tavern_helper: {
							scripts: [
								{
									id: "dup",
									name: "A",
									content: "1",
									enabled: true,
									type: "script",
								},
								{
									id: "dup",
									name: "B",
									content: "2",
									enabled: true,
									type: "script",
								},
							],
						},
					},
				},
			}),
		);
		expect(() => discoverStHelperScripts(dupCard)).toThrow(/重复/);
	});
});
