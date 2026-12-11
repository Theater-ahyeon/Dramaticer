import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	DEFAULT_LIMITS,
	NEXT_ENTRY_LIMITS,
	checkBudget,
	checkEntryBudget,
} from "../scripts/budget.mjs";

const dirs: string[] = [];

function fakeDist(files: Record<string, string>): string {
	const dir = mkdtempSync(join(tmpdir(), "budget-"));
	dirs.push(dir);
	mkdirSync(join(dir, "assets"));
	for (const [path, content] of Object.entries(files)) {
		writeFileSync(join(dir, path), content);
	}
	return dir;
}

// 随机内容压不小，用来模拟超预算的产物。
function noise(bytes: number): string {
	let text = "";
	for (let i = 0; i < bytes; i++) {
		text += String.fromCharCode(33 + Math.floor(Math.random() * 90));
	}
	return text;
}

afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const html = (extra = "") =>
	`<script type="module" src="/assets/main.js"></script>${extra}<link rel="stylesheet" href="/assets/main.css">`;

describe("前端体积预算", () => {
	it("保留首屏红线并约束懒加载 CSS 总量与单文件体积", () => {
		expect(DEFAULT_LIMITS).toMatchObject({
			jsKb: 200,
			initialCssKb: 24,
			totalCssKb: 58,
			maxLazyCssKb: 12,
		});
	});

	it("小产物通过", () => {
		const dir = fakeDist({
			"index.html": html(),
			"assets/main.js": "console.log(1)",
			"assets/main.css": "body{}",
		});
		expect(checkBudget(dir).failures).toEqual([]);
	});

	it("首屏 JS 超了就失败，按需分包不算首屏", () => {
		const dir = fakeDist({
			"index.html": html(),
			"assets/main.js": noise(4 * 1024),
			"assets/lazy.js": noise(40 * 1024),
			"assets/main.css": "body{}",
		});
		const result = checkBudget(dir, { jsKb: 2, cssKb: 40 });
		expect(result.failures).toHaveLength(1);
		expect(result.failures[0]).toContain("首屏 JS");
		expect(result.jsKb).toBeLessThan(10);
	});

	it("预加载的脚本算进首屏", () => {
		const dir = fakeDist({
			"index.html": html('<link rel="modulepreload" href="/assets/vendor.js">'),
			"assets/main.js": "1",
			"assets/vendor.js": noise(8 * 1024),
			"assets/main.css": "body{}",
		});
		expect(checkBudget(dir, { jsKb: 2, cssKb: 40 }).failures[0]).toContain(
			"首屏 JS",
		);
	});

	it("单个懒加载 CSS chunk 超限时失败", () => {
		const dir = fakeDist({
			"index.html": html(),
			"assets/main.js": "1",
			"assets/main.css": "body{}",
			"assets/lazy.css": noise(20 * 1024),
		});
		const result = checkBudget(dir, { totalCssKb: 58, maxLazyCssKb: 12 });
		expect(result.totalCssKb).toBeLessThan(58);
		expect(result.maxLazyCssKb).toBeGreaterThan(12);
		expect(result.failures).toHaveLength(1);
		expect(result.failures[0]).toContain("懒加载 CSS 单文件");
	});

	it("首屏 CSS 不受懒加载单文件上限约束", () => {
		const dir = fakeDist({
			"index.html": html(),
			"assets/main.js": "1",
			"assets/main.css": noise(14 * 1024),
		});
		const result = checkBudget(dir, {
			initialCssKb: 24,
			totalCssKb: 58,
			maxLazyCssKb: 12,
		});
		expect(result.maxLazyCssKb).toBe(0);
		expect(result.failures).toEqual([]);
	});

	it("CSS 超了或打包了字体都失败", () => {
		const dir = fakeDist({
			"index.html": html(),
			"assets/main.js": "1",
			"assets/main.css": noise(8 * 1024),
			"assets/serif.woff2": "x",
		});
		const failures = checkBudget(dir, { jsKb: 200, cssKb: 2 }).failures;
		expect(failures.some((item) => item.startsWith("CSS"))).toBe(true);
		expect(failures.some((item) => item.includes("字体"))).toBe(true);
	});

	it("D5 checkEntryBudget 按 Vite manifest 独立记账 entry:v4 与 entry:next，并单列 sandbox-runtime", () => {
		expect(NEXT_ENTRY_LIMITS).toEqual({
			jsKb: 200,
			initialCssKb: 14,
			residentCssKb: 22,
			maxLazyCssKb: 8,
			totalCssKb: 38,
			playChunkKb: 55,
		});
		const dir = fakeDist({
			"index.html": html(),
			"assets/v4.js": "console.log('v4')",
			"assets/v4.css": noise(22 * 1024),
			"assets/next.js": "console.log('next')",
			"assets/next.css": noise(10 * 1024),
			"assets/Play.js": noise(20 * 1024),
			"assets/Play.css": noise(5 * 1024),
			"assets/sandbox-runtime.js": noise(90 * 1024),
		});
		mkdirSync(join(dir, ".vite"), { recursive: true });
		writeFileSync(
			join(dir, ".vite", "manifest.json"),
			JSON.stringify({
				"index.html": {
					file: "assets/v4.js",
					css: ["assets/v4.css"],
					isEntry: true,
				},
				"src/shell/next.tsx": {
					file: "assets/next.js",
					css: ["assets/next.css"],
					dynamicImports: [
						"src/shell/Play.tsx",
						"src/sandbox/sandbox-runtime.ts",
					],
					isEntry: true,
					name: "next",
				},
				"src/shell/Play.tsx": {
					file: "assets/Play.js",
					css: ["assets/Play.css"],
					isDynamicEntry: true,
				},
				"src/sandbox/sandbox-runtime.ts": {
					file: "assets/sandbox-runtime.js",
					isDynamicEntry: true,
				},
			}),
		);

		const v4 = checkEntryBudget(dir, { entry: "v4" });
		const next = checkEntryBudget(dir, { entry: "next" });
		expect(v4.entry).toBe("entry:v4");
		expect(v4.initialCssKb).toBeGreaterThan(14);
		expect(v4.initialCssKb).toBeLessThanOrEqual(24);
		expect(v4.failures).toEqual([]);

		expect(next.entry).toBe("entry:next");
		expect(next.initialCssKb).toBeLessThanOrEqual(14);
		expect(next.playChunkKb).toBeLessThanOrEqual(55);
		expect(next.sandboxRuntimeKb).toBeGreaterThan(40);
		expect(next.failures).toEqual([]);

		// next 入口首屏 CSS 超过 14 KB 或 Play 分包超过 55 KB 时精准报错
		writeFileSync(join(dir, "assets/next.css"), noise(20 * 1024));
		writeFileSync(join(dir, "assets/Play.js"), noise(80 * 1024));
		const nextFail = checkEntryBudget(dir, { entry: "next" });
		expect(nextFail.failures.some((m) => m.startsWith("首屏 CSS"))).toBe(true);
		expect(nextFail.failures.some((m) => m.startsWith("Play 分包"))).toBe(true);
	});
});
