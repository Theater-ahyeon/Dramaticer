import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { StoryStore } from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	type StDisplayRegex,
	applyStDisplayRegexes,
	createStCardFloorRenderer,
	importStCardUi,
	isPotentialBacktrackingRegex,
	parseCharacterCardJson,
	readStCardUiConfig,
	readStVendorAssets,
} from "../src/index.js";

function openStore(): StoryStore {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-st-deep-"));
	const store = StoryStore.open(join(dir, "story.db"));
	onTestFinished(() => {
		store.close();
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return store;
}

describe("单条显示正则故障隔离与结构化诊断", () => {
	it("畸形语法正则仅跳过自身并记录 compile_error，不阻断前后正常正则", () => {
		const entries: StDisplayRegex[] = [
			{
				id: "ok-before",
				name: "前序正常规则",
				findRegex: "/\\[HP:(\\d+)\\]/g",
				replaceString: '<span class="hp">$1</span>',
				trimStrings: [],
				substituteRegex: null,
			},
			{
				id: "bad-syntax",
				name: "畸形正则",
				findRegex: "/[unclosed/g",
				replaceString: "<b>$1</b>",
				trimStrings: [],
				substituteRegex: null,
			},
			{
				id: "ok-after",
				name: "后续正常规则",
				findRegex: "/\\[MP:(\\d+)\\]/g",
				replaceString: '<span class="mp">$1</span>',
				trimStrings: [],
				substituteRegex: null,
			},
		];

		const res = applyStDisplayRegexes("[HP:80] [MP:40]", entries, "艾拉");
		expect(res.applied).toBe(true);
		expect(res.text).toBe(
			'<span class="hp">80</span> <span class="mp">40</span>',
		);
		expect(res.diagnostics).toHaveLength(1);
		expect(res.diagnostics[0]).toMatchObject({
			id: "bad-syntax",
			name: "畸形正则",
			code: "compile_error",
		});
		expect(res.diagnostics[0]?.message).toContain("编译失败");
	});

	it("超长回溯（ReDoS）正则经 re2js 线性完结与 QuickJS 45ms 超时隔离，后续规则照常生效", () => {
		expect(isPotentialBacktrackingRegex("(a+)+$")).toBe(true);
		expect(isPotentialBacktrackingRegex("<stat>([\\s\\S]*?)</stat>")).toBe(
			false,
		);

		const entries: StDisplayRegex[] = [
			{
				id: "redos-linear",
				name: "嵌套量词规则（re2js 线性完结）",
				findRegex: "/(a+)+$/",
				replaceString: "BAD",
				trimStrings: [],
				substituteRegex: null,
			},
			{
				id: "redos",
				name: "恶意前瞻回溯规则",
				findRegex: "/(?=(a+)+b)a+$/",
				replaceString: "BAD",
				trimStrings: [],
				substituteRegex: null,
			},
			{
				id: "healthy",
				name: "正常高亮",
				findRegex: "/<tag>(.*?)<\\/tag>/g",
				replaceString: "<em>$1</em>",
				trimStrings: [],
				substituteRegex: null,
			},
		];

		const evilInput = `${"a".repeat(32)}! <tag>正常正文</tag>`;
		const res = applyStDisplayRegexes(evilInput, entries, "艾拉", {
			timeoutMs: 30,
		});
		expect(res.applied).toBe(true);
		expect(res.text).toBe(`${"a".repeat(32)}! <em>正常正文</em>`);
		expect(res.diagnostics).toHaveLength(1);
		expect(res.diagnostics[0]).toMatchObject({
			id: "redos",
			name: "恶意前瞻回溯规则",
			code: "timeout",
		});
	});

	it("超长源码、超长输入与输出膨胀均安全拦截并保留原文本", () => {
		const longPattern: StDisplayRegex = {
			id: "long-pat",
			name: "超长正则",
			findRegex: `/${"a".repeat(200)}/g`,
			replaceString: "x",
			trimStrings: [],
			substituteRegex: null,
		};
		const r1 = applyStDisplayRegexes("hello", [longPattern], "艾拉", {
			maxPatternChars: 100,
		});
		expect(r1.applied).toBe(false);
		expect(r1.diagnostics[0]?.code).toBe("pattern_too_long");

		const blowup: StDisplayRegex = {
			id: "blowup",
			name: "输出膨胀",
			findRegex: "/a/g",
			replaceString: "X".repeat(500),
			trimStrings: [],
			substituteRegex: null,
		};
		const r2 = applyStDisplayRegexes("aaaaa", [blowup], "艾拉", {
			maxOutputChars: 1000,
		});
		expect(r2.applied).toBe(false);
		expect(r2.text).toBe("aaaaa");
		expect(r2.diagnostics[0]?.code).toBe("output_too_long");

		const r3 = applyStDisplayRegexes(
			"x".repeat(500),
			[
				{
					id: "normal",
					name: "普通规则",
					findRegex: "/x/g",
					replaceString: "y",
					trimStrings: [],
					substituteRegex: null,
				},
			],
			"艾拉",
			{ maxInputChars: 100 },
		);
		expect(r3.applied).toBe(false);
		expect(r3.diagnostics[0]?.code).toBe("input_too_long");
	});

	it("createStCardFloorRenderer 隔离高回溯正则且将诊断注入 window.__stRegexDiagnostics", async () => {
		const store = openStore();
		store.createStory({ id: "s-redos", title: "正则隔离测试" });
		const card = parseCharacterCardJson(
			JSON.stringify({
				spec: "chara_card_v2",
				spec_version: "2.0",
				data: {
					name: "林岚",
					first_mes: "开场",
					extensions: {
						regex_scripts: [
							{
								id: "broken",
								scriptName: "坏语法",
								findRegex: "/(unclosed/g",
								replaceString: "",
								trimStrings: [],
								placement: [2],
								disabled: false,
								markdownOnly: false,
								promptOnly: false,
								runOnEdit: false,
							},
							{
								id: "good",
								scriptName: "正常卡片",
								findRegex: "/<card>(.*?)<\\/card>/g",
								replaceString: '<div class="card">$1</div>',
								trimStrings: [],
								placement: [2],
								disabled: false,
								markdownOnly: false,
								promptOnly: false,
								runOnEdit: false,
							},
						],
					},
				},
			}),
		);
		importStCardUi(store, "s-redos", card);
		const renderer = createStCardFloorRenderer(
			readStCardUiConfig(store, "s-redos"),
		);
		expect(renderer).not.toBeNull();
		const rendered = await renderer?.render({
			nodeId: "n1",
			raw: "<card>状态良好</card>",
			blocks: [],
			state: undefined,
		});
		expect(rendered?.html).toContain('<div class="card">状态良好</div>');
		expect(rendered?.script).toContain('"code":"compile_error"');
		expect(rendered?.script).toContain("window.__stRegexDiagnostics");
	});
});

describe("离线沙箱 window.z / window.Zod 轻量兼容层", () => {
	it("readStVendorAssets 提供 zodJs 垫片并正确校验 MVU/Vue 常见 schema", () => {
		const assets = readStVendorAssets();
		expect(assets.zodJs.byteLength).toBeGreaterThan(2_000);

		const ctx: Record<string, unknown> = {};
		ctx.window = ctx;
		ctx.globalThis = ctx;
		vm.runInNewContext(assets.zodJs.toString("utf8"), ctx);

		expect(ctx.z).toBeDefined();
		expect(ctx.Zod).toBe(ctx.z);

		const z = ctx.z as {
			object: (shape: Record<string, unknown>) => {
				passthrough: () => unknown;
				strict: () => unknown;
				partial: () => unknown;
				parse: (input: unknown) => Record<string, unknown>;
				safeParse: (input: unknown) => {
					success: boolean;
					data?: Record<string, unknown>;
					error?: {
						name: string;
						issues: readonly {
							path: readonly (string | number)[];
							message: string;
						}[];
						flatten: () => { fieldErrors: Record<string, string[]> };
					};
				};
			};
			string: () => { trim: () => { min: (n: number) => unknown } };
			coerce: {
				number: () => {
					min: (n: number) => {
						max: (n: number) => { default: (v: number) => unknown };
					};
				};
			};
			enum: (vals: readonly string[]) => { default: (v: string) => unknown };
			array: (el: unknown) => { default: (v: unknown[]) => unknown };
			boolean: () => { optional: () => unknown };
			ZodError: new (...args: unknown[]) => Error;
		};

		const schema = z.object({
			name: z.string().trim().min(1),
			hp: z.coerce.number().min(0).max(100).default(50),
			mood: z.enum(["平静", "紧张", "欢喜"]).default("平静"),
			tags: z.array(z.string().trim().min(1)).default([]),
			alive: z.boolean().optional(),
		});

		const parsed = schema.parse({
			name: "  林岚  ",
			hp: "85",
			extraIgnored: 123,
		});
		expect(parsed).toEqual({
			name: "林岚",
			hp: 85,
			mood: "平静",
			tags: [],
		});

		const failed = schema.safeParse({
			name: "   ",
			hp: 150,
			mood: "未知",
		});
		expect(failed.success).toBe(false);
		expect(failed.error?.name).toBe("ZodError");
		expect(failed.error?.issues.length).toBeGreaterThanOrEqual(3);
		expect(failed.error?.flatten().fieldErrors.hp?.length).toBe(1);

		// 不覆盖外部已预先加载的 window.z
		const existingZ = { custom: true };
		const ctx2: Record<string, unknown> = { z: existingZ };
		ctx2.window = ctx2;
		ctx2.globalThis = ctx2;
		vm.runInNewContext(assets.zodJs.toString("utf8"), ctx2);
		expect(ctx2.z).toBe(existingZ);
		expect(ctx2.Zod).toBe(existingZ);
	});
});
