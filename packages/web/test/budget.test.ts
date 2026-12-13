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
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 6,
			retryDelay: 50,
		});
});

const html = (extra = "") =>
	`<script type="module" src="/assets/main.js"></script>${extra}<link rel="stylesheet" href="/assets/main.css">`;

describe("前端单入口体积预算（W3-A 14/22/8/38 KB）", () => {
	it("DEFAULT_LIMITS 恢复严格单入口口径 14/22/8/38 + Play 55 KB", () => {
		expect(DEFAULT_LIMITS).toEqual({
			jsKb: 200,
			initialCssKb: 14,
			residentCssKb: 22,
			maxLazyCssKb: 8,
			totalCssKb: 38,
			playChunkKb: 55,
		});
		expect(NEXT_ENTRY_LIMITS).toEqual(DEFAULT_LIMITS);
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
		const result = checkBudget(dir, {
			...DEFAULT_LIMITS,
			jsKb: 2,
		});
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
		expect(
			checkBudget(dir, { ...DEFAULT_LIMITS, jsKb: 2 }).failures[0],
		).toContain("首屏 JS");
	});

	it("单个懒加载 CSS chunk 超出 8 KB 上限时失败", () => {
		const dir = fakeDist({
			"index.html": html(),
			"assets/main.js": "1",
			"assets/main.css": "body{}",
			"assets/lazy.css": noise(12 * 1024),
		});
		const result = checkBudget(dir);
		expect(result.totalCssKb).toBeLessThan(38);
		expect(result.maxLazyCssKb).toBeGreaterThan(8);
		expect(result.failures).toHaveLength(1);
		expect(result.failures[0]).toContain("懒加载 CSS 单文件");
	});

	it("首屏 CSS 不受懒加载单文件上限约束，但超 14 KB 即失败", () => {
		const dir = fakeDist({
			"index.html": html(),
			"assets/main.js": "1",
			"assets/main.css": noise(10 * 1024),
		});
		const ok = checkBudget(dir);
		expect(ok.maxLazyCssKb).toBe(0);
		expect(ok.failures).toEqual([]);

		writeFileSync(join(dir, "assets/main.css"), noise(22 * 1024));
		const over = checkBudget(dir);
		expect(over.failures.some((m) => m.startsWith("首屏 CSS"))).toBe(true);
	});

	it("CSS 超了或打包了字体都失败", () => {
		const dir = fakeDist({
			"index.html": html(),
			"assets/main.js": "1",
			"assets/main.css": noise(8 * 1024),
			"assets/serif.woff2": "x",
		});
		const failures = checkBudget(dir, {
			...DEFAULT_LIMITS,
			initialCssKb: 2,
			totalCssKb: 2,
		}).failures;
		expect(failures.some((item) => item.startsWith("CSS"))).toBe(true);
		expect(failures.some((item) => item.includes("字体"))).toBe(true);
	});

	it("checkEntryBudget 读取 Vite manifest 校验单入口 14/22/8/38、Play 分包与单列 sandbox-runtime", () => {
		const dir = fakeDist({
			"index.html": html(),
			"assets/index.js": "console.log('shell')",
			"assets/index.css": noise(9 * 1024),
			"assets/NextPlayView.js": noise(20 * 1024),
			"assets/NextPlayView.css": noise(5 * 1024),
			"assets/sandbox-runtime.js": noise(90 * 1024),
		});
		mkdirSync(join(dir, ".vite"), { recursive: true });
		writeFileSync(
			join(dir, ".vite", "manifest.json"),
			JSON.stringify({
				"index.html": {
					file: "assets/index.js",
					css: ["assets/index.css"],
					dynamicImports: [
						"src/shell/NextPlayView.tsx",
						"src/sandbox/sandbox-runtime.ts",
					],
					isEntry: true,
					name: "index",
				},
				"src/shell/NextPlayView.tsx": {
					file: "assets/NextPlayView.js",
					css: ["assets/NextPlayView.css"],
					isDynamicEntry: true,
				},
				"src/sandbox/sandbox-runtime.ts": {
					file: "assets/sandbox-runtime.js",
					isDynamicEntry: true,
				},
			}),
		);

		const res = checkEntryBudget(dir);
		expect(res.source).toBe("manifest");
		expect(res.initialCssKb).toBeLessThanOrEqual(14);
		expect(res.playChunkKb).toBeLessThanOrEqual(55);
		expect(res.sandboxRuntimeKb).toBeGreaterThan(40);
		expect(res.failures).toEqual([]);

		// 首屏 CSS > 14 KB 或 Play 分包 > 55 KB 时精准报错
		writeFileSync(join(dir, "assets/index.css"), noise(20 * 1024));
		writeFileSync(join(dir, "assets/NextPlayView.js"), noise(80 * 1024));
		const failRes = checkEntryBudget(dir);
		expect(failRes.failures.some((m) => m.startsWith("首屏 CSS"))).toBe(true);
		expect(failRes.failures.some((m) => m.startsWith("Play 分包"))).toBe(true);
	});
});
