import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * 门禁脚本可加载性门禁（LOAD）：`scripts/**` 被 `biome.json` 显式排除在 lint 之外，
 * 所以「脚本一加载就崩」这类缺陷没有任何机器守卫。2026-12-13 实际发生过：块注释里写了
 * 通配路径（`packages/<通配>/src`），其中星号紧跟斜杠，注释被提前闭合、剩余文本变成裸标识符
 * 表达式语句，`node --check` 语法仍通过，运行期才抛 ReferenceError。
 * 本门禁在子进程里真实 import 每个门禁脚本；子进程不传 argv[1]，因此各脚本的 isMain 守卫
 * 保持关闭、零副作用，加载失败即判失败。
 */

const INCLUDE = /^(?:check-[^/]+\.mjs|sqlite-table-classification\.mjs)$/;

/** 无 isMain 守卫、import 即跑全量门禁的脚本；给它加守卫后即可移出本表。 */
export const IMPORT_UNSAFE = Object.freeze(["scripts/check-invariants.mjs"]);

export function collectLoadableScripts(root = process.cwd()) {
	const dir = join(root, "scripts");
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { withFileTypes: true })
		.filter((entry) => entry.isFile() && INCLUDE.test(entry.name))
		.map((entry) => `scripts/${entry.name}`)
		.filter((rel) => !IMPORT_UNSAFE.includes(rel))
		.sort();
}

function firstLines(text, max = 3) {
	return String(text ?? "")
		.split(/\r?\n/)
		.filter(Boolean)
		.slice(0, max)
		.join(" | ");
}

export function checkScriptsLoadable(root = process.cwd()) {
	const failures = [];
	const files = collectLoadableScripts(root);
	for (const rel of files) {
		const target = pathToFileURL(resolve(root, ...rel.split("/"))).href;
		try {
			execFileSync(
				process.execPath,
				["--input-type=module", "-e", "await import(process.env.DRAMATICER_LOAD_TARGET)"],
				{
					cwd: root,
					env: { ...process.env, DRAMATICER_LOAD_TARGET: target },
					stdio: "pipe",
					timeout: 120_000,
				},
			);
		} catch (error) {
			failures.push(`${rel}: ${firstLines(error.stderr ?? error.message)}`);
		}
	}
	return { ok: failures.length === 0, failures, checkedFiles: files.length };
}

const isMain =
	Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
	const result = checkScriptsLoadable();
	if (result.ok) {
		console.log(`check-scripts-loadable: ok (${result.checkedFiles} files)`);
	} else {
		for (const failure of result.failures) console.error(failure);
		console.error(
			`check-scripts-loadable: FAILED (${result.failures.length}/${result.checkedFiles} files)`,
		);
		process.exitCode = 1;
	}
}
