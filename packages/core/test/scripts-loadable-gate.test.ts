import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { checkScriptsLoadable } from "../../../scripts/check-scripts-loadable.mjs";

function createFixtureRoot(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-load-gate-"));
	onTestFinished(() =>
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 }),
	);
	return dir;
}

function writeScript(root: string, relPath: string, content: string) {
	const full = join(root, ...relPath.split("/"));
	mkdirSync(join(full, ".."), { recursive: true });
	writeFileSync(full, content, "utf8");
}

describe("LOAD 门禁脚本可加载性", () => {
	it("可正常 import 的门禁脚本通过", () => {
		const root = createFixtureRoot();
		writeScript(root, "scripts/check-ok.mjs", "export const a = 1;\n");
		const result = checkScriptsLoadable(root);
		expect(result.ok).toBe(true);
		expect(result.checkedFiles).toBe(1);
	});

	it("块注释含 */ 导致注释提前闭合、加载即 ReferenceError 时判失败", () => {
		const root = createFixtureRoot();
		writeScript(
			root,
			"scripts/check-broken.mjs",
			"/**\n * 改动 `packages/*/src/**` 的提交必须伴随测试\n */\nexport const a = 1;\n",
		);
		const result = checkScriptsLoadable(root);
		expect(result.ok).toBe(false);
		expect(result.failures.join("\n")).toContain("scripts/check-broken.mjs");
	});

	it("import 期抛错的脚本判失败", () => {
		const root = createFixtureRoot();
		writeScript(root, "scripts/check-throws.mjs", 'throw new Error("boom");\n');
		const result = checkScriptsLoadable(root);
		expect(result.ok).toBe(false);
		expect(result.failures.join("\n")).toContain("scripts/check-throws.mjs");
	});

	it("import 即执行 main 的脚本被排除表跳过", () => {
		const root = createFixtureRoot();
		writeScript(
			root,
			"scripts/check-invariants.mjs",
			'throw new Error("should not load");\n',
		);
		const result = checkScriptsLoadable(root);
		expect(result.ok).toBe(true);
		expect(result.checkedFiles).toBe(0);
	});

	it("非门禁脚本不在检查范围内", () => {
		const root = createFixtureRoot();
		writeScript(
			root,
			"scripts/bench-something.mjs",
			'throw new Error("not a gate");\n',
		);
		const result = checkScriptsLoadable(root);
		expect(result.ok).toBe(true);
		expect(result.checkedFiles).toBe(0);
	});

	it("本仓门禁脚本当前全部可加载", () => {
		const result = checkScriptsLoadable(process.cwd());
		expect(result.failures).toEqual([]);
		expect(result.checkedFiles).toBeGreaterThan(0);
	});
});
