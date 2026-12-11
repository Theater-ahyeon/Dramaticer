import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * X3 + X4 ST 词汇棘轮门禁（I1 / I15）：
 * 1. `packages/core/src/**` 对 ST 生态专有词执行硬零容忍（仅豁免 `migrations-v100.ts` 历史 v103/v104/v105 迁移 SQL）；
 * 2. 对 `mvu` 执行文件级 + 次数级冻结棘轮：禁止新增含 `mvu` 的文件，禁止任何已有文件增加 `mvu` 计数；
 * 3. `packages/core/src` 缺失或为空时 fail-closed。
 */

export const HARD_ZERO_ST_TERMS = Object.freeze([
	"updatevariable",
	"jsonpatch",
	"statusplaceholderimpl",
	"character_card",
	"lorebook",
	"regex_script",
]);

const HISTORICAL_MIGRATION_FILE = "packages/core/src/store/migrations-v100.ts";

/**
 * 历史 v103/v104/v105 表重命名迁移 SQL 中不可变更的遗留表名出现上限（只降不升）。
 * 任何新迁移或文件其他区域（非 v103/v104/v105 块内）一律 0 容忍。
 */
const HISTORICAL_MIGRATION_TERM_CAPS = Object.freeze({
	character_card: 4,
	lorebook: 18,
	regex_script: 4,
});

/**
 * 冻结的 `mvu` 词汇基线（X4 / D10）：记录当前允许出现 `mvu` 的精确文件清单与每文件最高出现次数（大小写不敏感）。
 * 只允许下降或清零，任何新增文件或计数上升立即判定 `[I15]` 失败。
 */
export const FROZEN_MVU_FILE_BASELINE = Object.freeze({
	"packages/core/src/assistant/proposals.ts": 3,
	"packages/core/src/chat/turn.ts": 1,
	"packages/core/src/domain/cordis-plugins.ts": 5,
	"packages/core/src/domain/edits.ts": 2,
	"packages/core/src/domain/ledger-bounds.ts": 2,
	"packages/core/src/domain/ledger-records.ts": 3,
	"packages/core/src/domain/ledger-schema.ts": 10,
	"packages/core/src/ledger/pending.ts": 1,
	"packages/core/src/ledger/schema.ts": 1,
	"packages/core/src/ledger/settle-prompt.ts": 1,
	"packages/core/src/memory/ledger-labels.ts": 1,
	"packages/core/src/memory/situation.ts": 8,
	"packages/core/src/memory/stage-panel.ts": 1,
	"packages/core/src/memory/world-codex.ts": 2,
});

const SOURCE_FILE_RE = /\.[cm]?[jt]sx?$/;

function walkCoreSourceFiles(coreSrcDir, failures) {
	if (!existsSync(coreSrcDir)) {
		failures.push("ST 词汇棘轮被检目录缺失：packages/core/src");
		return [];
	}
	const files = [];
	const visit = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.name === "node_modules" || entry.name === "dist") continue;
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				visit(full);
			} else if (SOURCE_FILE_RE.test(entry.name)) {
				files.push(full);
			}
		}
	};
	visit(coreSrcDir);
	files.sort();
	if (files.length === 0) {
		failures.push("ST 词汇棘轮被检目录不含任何源码文件：packages/core/src");
	}
	return files;
}

function countOccurrences(text, term) {
	const re = new RegExp(term, "gi");
	const matches = text.match(re);
	return matches ? matches.length : 0;
}

/**
 * 把 `migrations-v100.ts` 拆分为历史 v103/v104/v105 迁移块文本与其余文本，
 * 确保豁免仅作用于 v103–v105 历史迁移 SQL，不会放过新迁移或文件其他位置。
 */
function splitHistoricalMigrationText(text) {
	const startIdx = text.search(/version:\s*103\b/);
	if (startIdx === -1) {
		return { historical: "", outside: text };
	}
	const after105 = text.search(/version:\s*10[6-9]\b|version:\s*1[1-9]\d\b/);
	if (after105 === -1) {
		return {
			historical: text.slice(startIdx),
			outside: text.slice(0, startIdx),
		};
	}
	return {
		historical: text.slice(startIdx, after105),
		outside: `${text.slice(0, startIdx)}\n${text.slice(after105)}`,
	};
}

/**
 * 扫描 `packages/core/src/**` 执行 X3 + X4 ST 词汇棘轮检查。
 */
export function checkStVocabRatchet(root) {
	const failures = [];
	const coreSrcDir = join(root, "packages", "core", "src");
	const files = walkCoreSourceFiles(coreSrcDir, failures);
	const mvuCounts = {};

	for (const fullPath of files) {
		const relPath = relative(root, fullPath).split(sep).join("/");
		const text = readFileSync(fullPath, "utf8");

		if (relPath === HISTORICAL_MIGRATION_FILE) {
			const { historical, outside } = splitHistoricalMigrationText(text);
			for (const term of HARD_ZERO_ST_TERMS) {
				const outsideCount = countOccurrences(outside, term);
				if (outsideCount > 0) {
					failures.push(
						`${relPath} 在历史 v103–v105 迁移块之外出现禁止的 ST 词汇 "${term}"（${outsideCount} 处）`,
					);
				}
				const historicalCount = countOccurrences(historical, term);
				const cap = HISTORICAL_MIGRATION_TERM_CAPS[term] ?? 0;
				if (historicalCount > cap) {
					failures.push(
						`${relPath} 历史迁移块内 ST 词汇 "${term}" 超出冻结上限（实测 ${historicalCount} > 上限 ${cap}）`,
					);
				}
			}
		} else {
			for (const term of HARD_ZERO_ST_TERMS) {
				const count = countOccurrences(text, term);
				if (count > 0) {
					failures.push(
						`${relPath} 出现零容忍 ST 词汇 "${term}"（${count} 处）；core 必须保持领域中性，生态专有词只能留在 st-compat`,
					);
				}
			}
		}

		const mvuCount = countOccurrences(text, "mvu");
		if (mvuCount > 0) {
			mvuCounts[relPath] = mvuCount;
			const baseline = FROZEN_MVU_FILE_BASELINE[relPath];
			if (baseline === undefined) {
				failures.push(
					`${relPath} 新增冻结词汇 "mvu"（${mvuCount} 处）；该文件不在冻结基线内，core 禁止再扩散 mvu`,
				);
			} else if (mvuCount > baseline) {
				failures.push(
					`${relPath} 中 "mvu" 出现次数上涨（实测 ${mvuCount} > 冻结基线 ${baseline}）；只允许下降`,
				);
			}
		}
	}

	return {
		failures,
		checkedFiles: files.length,
		mvuCounts,
	};
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const result = checkStVocabRatchet(process.cwd());
	if (result.failures.length > 0) {
		console.error(
			`check-st-vocab-ratchet: ${result.failures.length} violation(s)`,
		);
		for (const item of result.failures) {
			console.error(`  [I15] ${item}`);
		}
		process.exit(1);
	}
	console.log(
		`check-st-vocab-ratchet: ok (${result.checkedFiles} files checked, ${Object.keys(result.mvuCounts).length} frozen mvu files)`,
	);
}
