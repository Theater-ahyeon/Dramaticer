import { describe, expect, it } from "vitest";
import { parseCommitDiscipline } from "../../../scripts/check-commit-discipline.mjs";

const compliantFix = [
	"fix(core): close I12 player-lock bypass in scene archive job",
	"",
	"红相: packages/core/test/scene-archive-job.test.ts 在旧代码上失败（locked 字段被后台结算覆盖）",
	"验证: pnpm exec vitest run packages/core/test/scene-archive-job.test.ts",
	"未验证: 未跑全量 e2e",
].join("\n");

describe("CMD 提交纪律门禁", () => {
	it("合规的 fix 提交零违规", () => {
		const violations = parseCommitDiscipline(compliantFix, [
			"packages/core/src/chat/scene-archive-job.ts",
			"packages/core/test/scene-archive-job.test.ts",
		]);
		expect(violations).toEqual([]);
	});

	it("缺「验证:」披露判 CMD1", () => {
		const message = compliantFix
			.split("\n")
			.filter((l) => !l.startsWith("验证:"))
			.join("\n");
		expect(parseCommitDiscipline(message, [])).toContain(
			"CMD1 缺少「验证:」披露（列出实际跑过的命令）",
		);
	});

	it("「验证:」段为空同样判 CMD1", () => {
		const message = ["chore: tidy", "", "验证:", "未验证: 无"].join("\n");
		expect(parseCommitDiscipline(message, [])).toContain(
			"CMD1 缺少「验证:」披露（列出实际跑过的命令）",
		);
	});

	it("缺「未验证:」披露判 CMD2", () => {
		const message = compliantFix
			.split("\n")
			.filter((l) => !l.startsWith("未验证:"))
			.join("\n");
		expect(parseCommitDiscipline(message, [])).toContain(
			"CMD2 缺少「未验证:」披露（没有未验证项就写「无」）",
		);
	});

	it("「未验证: 无」是合法披露", () => {
		const message = [
			"chore: tidy",
			"",
			"验证: pnpm run invariants",
			"未验证: 无",
		].join("\n");
		expect(parseCommitDiscipline(message, [])).toEqual([]);
	});

	it("fix 提交缺「红相:」判 CMD3", () => {
		const message = compliantFix
			.split("\n")
			.filter((l) => !l.startsWith("红相:"))
			.join("\n");
		expect(parseCommitDiscipline(message, [])).toContain(
			"CMD3 fix 提交缺少「红相:」证明（写明在旧代码上失败的那条测试）",
		);
	});

	it("非 fix 提交不要求红相", () => {
		const message = [
			"feat(web): add backup restore section",
			"",
			"验证: pnpm exec vitest run --project unit-web",
			"未验证: 无",
		].join("\n");
		expect(
			parseCommitDiscipline(message, [
				"packages/web/src/shell/NextSettings.tsx",
				"packages/web/test/s3-zero-placebo.test.tsx",
			]),
		).toEqual([]);
	});

	it("改 src 却无测试改动且无豁免判 CMD4", () => {
		const message = [
			"feat(core): add guard",
			"",
			"验证: pnpm run typecheck",
			"未验证: 无",
		].join("\n");
		expect(
			parseCommitDiscipline(message, ["packages/core/src/chat/guard.ts"]),
		).toContain(
			"CMD4 改动 src/apps 却无测试改动，且无「无测试改动: <原因>」豁免",
		);
	});

	it("「无测试改动: <原因>」可豁免 CMD4", () => {
		const message = [
			"feat(core): add guard",
			"",
			"验证: pnpm run typecheck",
			"未验证: 无",
			"无测试改动: 纯注释与导出整理，行为未变",
		].join("\n");
		expect(
			parseCommitDiscipline(message, ["packages/core/src/chat/guard.ts"]),
		).toEqual([]);
	});

	it("src 内联单测（如 Rust #[cfg(test)]）满足 CMD4", () => {
		const message = [
			"feat(desktop): harden safe mode",
			"",
			"验证: cargo test",
			"未验证: 无",
		].join("\n");
		const violations = parseCommitDiscipline(
			message,
			["apps/desktop/src/safe_mode.rs"],
			() => "#[cfg(test)]\nmod tests {}\n",
		);
		expect(violations).toEqual([]);
	});

	it("merge 与 revert 提交跳过", () => {
		expect(
			parseCommitDiscipline("Merge branch 'x'", ["packages/core/src/a.ts"]),
		).toEqual([]);
		expect(
			parseCommitDiscipline('Revert "fix(core): x"', [
				"packages/core/src/a.ts",
			]),
		).toEqual([]);
	});

	it("列表式「验证:」段按条目计数", () => {
		const message = [
			"fix(server): keep 409 fidelity",
			"",
			"红相: packages/server/test/routes-conflict.test.ts 旧代码返回 200",
			"验证:",
			"- pnpm exec vitest run packages/server/test/routes-conflict.test.ts",
			"- pnpm run invariants",
			"未验证: 未跑 e2e",
		].join("\n");
		expect(
			parseCommitDiscipline(message, [
				"packages/server/src/routes-common.ts",
				"packages/server/test/routes-conflict.test.ts",
			]),
		).toEqual([]);
	});

	it("把披露写成列表项（- 验证:）同样通过", () => {
		const message = [
			"fix(core): close lock bypass",
			"",
			"- 红相: packages/core/test/turn-lock.test.ts 旧代码覆盖了玩家锁",
			"- 验证: pnpm exec vitest run packages/core/test/turn-lock.test.ts",
			"- 未验证: 未跑 e2e",
		].join("\n");
		expect(
			parseCommitDiscipline(message, [
				"packages/core/src/chat/turn.ts",
				"packages/core/test/turn-lock.test.ts",
			]),
		).toEqual([]);
	});

	it("列表项形式缺「未验证:」仍判 CMD2", () => {
		const message = [
			"fix(core): close lock bypass",
			"",
			"- 红相: packages/core/test/turn-lock.test.ts 旧代码覆盖了玩家锁",
			"- 验证: pnpm exec vitest run packages/core/test/turn-lock.test.ts",
		].join("\n");
		expect(parseCommitDiscipline(message, [])).toContain(
			"CMD2 缺少「未验证:」披露（没有未验证项就写「无」）",
		);
	});

	it("列表项形式缺「验证:」仍判 CMD1", () => {
		const message = ["chore: tidy", "", "- 未验证: 无"].join("\n");
		expect(parseCommitDiscipline(message, [])).toContain(
			"CMD1 缺少「验证:」披露（列出实际跑过的命令）",
		);
	});
});
