import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * 提交纪律门禁（CMD）：把「每个改动都要跑测试」「提交里写明跑了什么、没试什么」
 * 「每个修复要有在旧代码上失败的测试」下沉为可机械判定的检查，而不是继续堆叠文字规则：
 * 1. CMD1 验证披露：提交信息必须含 `验证:` 段，且至少列出一条实际执行过的命令；
 * 2. CMD2 未验证披露：必须含 `未验证:` 段（没有未验证项就写 `无`）；
 * 3. CMD3 红相证明：`fix` 类提交必须含 `红相:` 段，写明在旧代码上失败的那条测试；
 * 4. CMD4 测试伴随：改动 `packages/<pkg>/src/` 或 `apps/` 的提交必须同时改动测试
 *    （含 src 内联单测，如 Rust `#[cfg(test)]`），或用 `无测试改动: <原因>` 显式豁免。
 * Merge / Revert 提交不含自身改动，跳过。
 */

const BULLET_PREFIX = String.raw`^\s*(?:[-*]\s+)?`;
const KEYWORD_VERIFY = new RegExp(`${BULLET_PREFIX}(?:验证|Verified)\\s*[:：]\\s*(.*)$`);
const KEYWORD_UNVERIFIED = new RegExp(
	`${BULLET_PREFIX}(?:未验证|Not verified)\\s*[:：]\\s*(.*)$`,
);
const KEYWORD_RED = new RegExp(`${BULLET_PREFIX}(?:红相|Red phase)\\s*[:：]\\s*(.*)$`);
const KEYWORD_NO_TEST = new RegExp(
	`${BULLET_PREFIX}(?:无测试改动|No test change)\\s*[:：]\\s*(.*)$`,
);
const ANY_KEYWORD = new RegExp(
	`${BULLET_PREFIX}(?:验证|未验证|红相|无测试改动|Verified|Not verified|Red phase|No test change)\\s*[:：]`,
);

const SRC_PATH = /^(?:packages\/[^/]+\/src\/|apps\/)/;
const TEST_PATH =
	/(?:^(?:packages\/[^/]+\/test\/|apps\/[^/]+\/test\/|scripts\/[^/]+\.test\.mjs)$)|(?:^|\/)[^/]*\.(?:test|spec)\.[cm]?[jt]sx?$/;
const INLINE_TEST_MARKER = /#\[cfg\(test\)\]|@Test\b|\bdescribe\(|\bit\(|\btest\(/;
const FIX_SUBJECT = /^fix(?:\([^)]*\))?\s*[:：]/i;
const SKIP_SUBJECT = /^(?:Merge|Revert)\b/;

const RULE_TEXT = Object.freeze({
	CMD1: "CMD1 缺少「验证:」披露（列出实际跑过的命令）",
	CMD2: "CMD2 缺少「未验证:」披露（没有未验证项就写「无」）",
	CMD3: "CMD3 fix 提交缺少「红相:」证明（写明在旧代码上失败的那条测试）",
	CMD4: "CMD4 改动 src/apps 却无测试改动，且无「无测试改动: <原因>」豁免",
});

function readBlock(lines, index) {
	const items = [];
	const inline = lines[index].replace(/^[^:：]*[:：]\s*/, "").trim();
	if (inline) items.push(inline);
	for (let i = index + 1; i < lines.length; i += 1) {
		const line = lines[i];
		if (ANY_KEYWORD.test(line)) break;
		const bullet = /^\s*(?:[-*]|\d+\.)\s+(.*)$/.exec(line);
		if (bullet) {
			if (bullet[1].trim()) items.push(bullet[1].trim());
			continue;
		}
		if (/^\s{2,}\S/.test(line)) {
			items.push(line.trim());
			continue;
		}
		break;
	}
	return items;
}

function findBlock(lines, keyword) {
	for (let i = 0; i < lines.length; i += 1) {
		if (keyword.test(lines[i])) return readBlock(lines, i);
	}
	return null;
}

/**
 * 判定单条提交信息（与改动文件清单）是否满足提交纪律。
 * `readFile(relPath)` 仅在 CMD4 需要识别 src 内联单测时调用，缺省视为读不到内容。
 */
export function parseCommitDiscipline(message, files = [], readFile = () => null) {
	const violations = [];
	const lines = message.split(/\r?\n/);
	const subject = lines[0].trim();
	if (SKIP_SUBJECT.test(subject)) return violations;

	if (!findBlock(lines, KEYWORD_VERIFY)?.length) violations.push(RULE_TEXT.CMD1);
	if (!findBlock(lines, KEYWORD_UNVERIFIED)?.length) violations.push(RULE_TEXT.CMD2);
	if (FIX_SUBJECT.test(subject) && !findBlock(lines, KEYWORD_RED)?.length) {
		violations.push(RULE_TEXT.CMD3);
	}

	const touchesSrc = files.some((f) => SRC_PATH.test(f));
	if (touchesSrc) {
		const touchesTestPath = files.some((f) => TEST_PATH.test(f));
		const hasInlineTest =
			touchesTestPath ||
			files.some((f) => {
				if (!SRC_PATH.test(f)) return false;
				const text = readFile(f);
				return typeof text === "string" && INLINE_TEST_MARKER.test(text);
			});
		if (!hasInlineTest && !findBlock(lines, KEYWORD_NO_TEST)?.length) {
			violations.push(RULE_TEXT.CMD4);
		}
	}

	return violations;
}

function git(root, args) {
	return execFileSync("git", args, {
		cwd: root,
		encoding: "utf8",
		maxBuffer: 64 * 1024 * 1024,
	});
}

function readCommits(root, since, maxCommits) {
	const format = "--format=%H%x1f%B%x1e";
	const base = ["log", "--no-merges", `--max-count=${maxCommits}`, format];
	let out;
	try {
		out = git(root, [...base, `${since}..HEAD`]);
	} catch {
		out = git(root, [...base, "HEAD"]);
	}
	const commits = [];
	for (const chunk of out.split("\x1e")) {
		const entry = chunk.replace(/^\s*\n/, "");
		if (!entry.trim()) continue;
		const [sha, ...rest] = entry.split("\x1f");
		const message = rest.join("\x1f");
		if (!sha.trim()) continue;
		let files = [];
		try {
			files = git(root, ["show", "--pretty=format:", "--name-only", sha.trim()])
				.split(/\r?\n/)
				.map((l) => l.trim())
				.filter(Boolean);
		} catch {
			files = [];
		}
		commits.push({
			sha: sha.trim(),
			short: sha.trim().slice(0, 8),
			subject: message.split(/\r?\n/, 1)[0].trim(),
			message,
			files,
		});
	}
	return commits;
}

/**
 * 校验 `since..HEAD` 范围内每条提交（不含 merge）的纪律合规性。
 */
export function checkCommitDiscipline({
	root = process.cwd(),
	since = "origin/main",
	maxCommits = 200,
} = {}) {
	const commits = readCommits(root, since, maxCommits);
	const failures = [];
	for (const commit of commits) {
		const readFile = (relPath) => {
			try {
				return readFileSync(join(root, ...relPath.split("/")), "utf8");
			} catch {
				return null;
			}
		};
		for (const violation of parseCommitDiscipline(
			commit.message,
			commit.files,
			readFile,
		)) {
			failures.push(`${commit.short} ${violation} — ${commit.subject}`);
		}
	}
	return { ok: failures.length === 0, failures, checkedCommits: commits.length };
}

function readArgValue(argv, flag) {
	const index = argv.indexOf(flag);
	return index >= 0 && index + 1 < argv.length ? argv[index + 1] : null;
}

const isMain =
	Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
	const argv = process.argv.slice(2);
	const since = readArgValue(argv, "--since") ?? "origin/main";
	const maxCommits = Number(readArgValue(argv, "--max") ?? 200);
	const result = checkCommitDiscipline({ since, maxCommits });
	if (result.ok) {
		console.log(`check-commit-discipline: ok (${result.checkedCommits} commits)`);
	} else {
		for (const failure of result.failures) console.error(failure);
		console.error(
			`check-commit-discipline: FAILED (${result.failures.length} violations in ${result.checkedCommits} commits)`,
		);
		process.exitCode = 1;
	}
}
