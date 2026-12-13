import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	HANDOFF_MAX_LINES,
	TEST_TYPE_ESCAPE_CEILING,
	WEB_MINIDOM_CLASS_CEILING,
	checkAgentHygiene,
} from "../../../scripts/check-agent-hygiene.mjs";

function writeFixtureFile(root: string, relPath: string, content: string) {
	const full = join(root, ...relPath.split("/"));
	mkdirSync(join(full, ".."), { recursive: true });
	writeFileSync(full, content, "utf8");
}

function createCleanFixtureRoot(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-agy-gate-"));
	onTestFinished(() =>
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 }),
	);
	writeFixtureFile(dir, "docs/dev/HANDOFF.md", "# 交接\n- 一切正常\n");
	writeFixtureFile(
		dir,
		"tools/devloop/session-prompt.md",
		"严禁使用 `git add -A`，只精准 `git add <file>`。\n",
	);
	writeFixtureFile(
		dir,
		"GLOSSARY.md",
		"| 工作台 | 记忆与状态 / 导演 / 时空 / 设定与写作 / 检视器 |\n",
	);
	writeFixtureFile(
		dir,
		"packages/web/src/lib/testids.ts",
		'export const NEXT_TESTIDS = { playView: "next-play-view", floorPrefix: "next-floor-" } as const;\n',
	);
	writeFixtureFile(
		dir,
		".agents/skills/verify-dramaticer/features/README.md",
		"- [Play](./play.md)\n",
	);
	writeFixtureFile(
		dir,
		".agents/skills/verify-dramaticer/features/play.md",
		'Click `[data-testid="next-play-view"]` and `[data-testid="next-floor-1"]`.\n',
	);
	writeFixtureFile(
		dir,
		".agents/skills/deep-change-craft/SKILL.md",
		"# Deep Change Craft\n",
	);
	writeFixtureFile(
		dir,
		".github/workflows/check.yml",
		"fetch-depth: 0\npnpm check\npackages/web/scripts/budget.mjs\nrepro-findings.mjs --assert-all-fixed\n",
	);
	writeFixtureFile(
		dir,
		"packages/web/src/shell/NextPlay.tsx",
		"export function NextPlay() { return null; }\n",
	);
	writeFixtureFile(
		dir,
		"packages/web/test/smoke.test.ts",
		"export const ok = true;\n",
	);
	writeFixtureFile(
		dir,
		"packages/st-compat/src/st-content/regex.ts",
		"export const ok = true;\n",
	);
	writeFixtureFile(
		dir,
		"packages/server/src/routes-common.ts",
		"export function toBadRequest(error: unknown, path: string) {\n\tif (isCasConflictError(error)) return 409;\n\tif (isReplayConflictError(error)) return 409;\n\treturn path;\n}\n",
	);
	writeFixtureFile(
		dir,
		"packages/server/src/turns.ts",
		"export class TurnCoordinator {\n\tisStoryBusy(storyId: string): boolean {\n\t\treturn this.hasActiveStoryTask(storyId);\n\t}\n\thasAnyActive(): boolean {\n\t\treturn this.replay.hasAnyActive() || this.correct.hasAnyActive();\n\t}\n}\n",
	);
	return dir;
}

describe("Agent 卫生与实验防回归机器门禁（check-agent-hygiene）", () => {
	it("空目录必须 fail-closed，拒绝静默通过", () => {
		const emptyRoot = mkdtempSync(join(tmpdir(), "dramaticer-agy-empty-"));
		onTestFinished(() =>
			rmSync(emptyRoot, { recursive: true, force: true, maxRetries: 5 }),
		);
		const result = checkAgentHygiene(emptyRoot);
		expect(result.ok).toBe(false);
		expect(result.failures.length).toBeGreaterThanOrEqual(6);
		expect(result.failures.every((msg: string) => msg.includes("缺失"))).toBe(
			true,
		);
	});

	it("合成干净夹具全绿，每类违规变异均准确判红", () => {
		const clean = createCleanFixtureRoot();
		expect(checkAgentHygiene(clean).ok).toBe(true);

		// 1. HANDOFF.md 超过 40 行
		const longHandoff = createCleanFixtureRoot();
		writeFixtureFile(
			longHandoff,
			"docs/dev/HANDOFF.md",
			`${Array.from({ length: HANDOFF_MAX_LINES + 1 }, (_, i) => `line ${i + 1}`).join("\n")}\n`,
		);
		const rHandoff = checkAgentHygiene(longHandoff);
		expect(rHandoff.ok).toBe(false);
		expect(
			rHandoff.failures.some((f: string) => f.includes("HANDOFF.md")),
		).toBe(true);

		// 2. session-prompt.md 出现未否定的 git add -A
		const badSession = createCleanFixtureRoot();
		writeFixtureFile(
			badSession,
			"tools/devloop/session-prompt.md",
			"提交：`git add -A && git commit -m 'x'`\n",
		);
		const rSession = checkAgentHygiene(badSession);
		expect(rSession.ok).toBe(false);
		expect(
			rSession.failures.some((f: string) => f.includes("session-prompt.md")),
		).toBe(true);

		// 3. Skill feature 漏索引 + 漂移 data-testid + TLC states 残留
		const badSkill = createCleanFixtureRoot();
		writeFixtureFile(
			badSkill,
			".agents/skills/verify-dramaticer/features/orphan.md",
			'Click `[data-testid="next-nonexistent-btn"]`.\n',
		);
		writeFixtureFile(
			badSkill,
			".agents/skills/verify-replay-protocol/model/states/run/x.st",
			"scratch",
		);
		const rSkill = checkAgentHygiene(badSkill);
		expect(rSkill.ok).toBe(false);
		expect(
			rSkill.failures.some((f: string) =>
				f.includes("未在 features/README.md 索引"),
			),
		).toBe(true);
		expect(
			rSkill.failures.some((f: string) => f.includes("next-nonexistent-btn")),
		).toBe(true);
		expect(
			rSkill.failures.some((f: string) => f.includes("model/states/")),
		).toBe(true);

		// 4. packages/web/src 新增静默吞错 .catch(() => {})
		const badCatch = createCleanFixtureRoot();
		writeFixtureFile(
			badCatch,
			"packages/web/src/shell/NewComponent.tsx",
			"export const run = (p: Promise<void>) => p.catch(() => {});\n",
		);
		const rCatch = checkAgentHygiene(badCatch);
		expect(rCatch.ok).toBe(false);
		expect(
			rCatch.failures.some((f: string) => f.includes("新增静默吞错")),
		).toBe(true);

		// 5. ST Prompt 正则非穷尽三元 & 丢失附件重建
		const badRegex = createCleanFixtureRoot();
		writeFixtureFile(
			badRegex,
			"packages/st-compat/src/subplugins/card-sandbox.ts",
			`const placement = message.role === "assistant" ? ST_REGEX_PLACEMENT.aiOutput : ST_REGEX_PLACEMENT.userInput;
const rebuilt = { role: message.role, content };
`,
		);
		const rRegex = checkAgentHygiene(badRegex);
		expect(rRegex.ok).toBe(false);
		expect(
			rRegex.failures.some((f: string) =>
				f.includes("resolveStPromptRegexPlacement"),
			),
		).toBe(true);
		expect(
			rRegex.failures.some((f: string) => f.includes("{ ...msg, content }")),
		).toBe(true);

		// 6. 移动端长按缺 onTouchCancel + 复活已退场组件
		const badTouch = createCleanFixtureRoot();
		writeFixtureFile(
			badTouch,
			"packages/web/src/shell/TouchCard.tsx",
			'import { PanelStudio } from "../features/studios/PanelStudio.js";\nexport const x = () => { const t = setTimeout(() => {}, 450); return { onTouchStart: t, PanelStudio }; };\n',
		);
		const rTouch = checkAgentHygiene(badTouch);
		expect(rTouch.ok).toBe(false);
		expect(
			rTouch.failures.some((f: string) => f.includes("onTouchCancel")),
		).toBe(true);
		expect(
			rTouch.failures.some((f: string) => f.includes("已退场占位组件")),
		).toBe(true);

		// 7. CI 退化（缺 fetch-depth: 0 / budget.mjs / repro-findings）
		const badCi = createCleanFixtureRoot();
		writeFixtureFile(badCi, ".github/workflows/check.yml", "pnpm check\n");
		const rCi = checkAgentHygiene(badCi);
		expect(rCi.ok).toBe(false);
		expect(rCi.failures.some((f: string) => f.includes("fetch-depth: 0"))).toBe(
			true,
		);
		expect(rCi.failures.some((f: string) => f.includes("budget.mjs"))).toBe(
			true,
		);
		expect(
			rCi.failures.some((f: string) => f.includes("repro-findings.mjs")),
		).toBe(true);

		// 8. MiniDOM 重复拷贝与测试类型逃逸超上限
		const badRatchet = createCleanFixtureRoot();
		writeFixtureFile(
			badRatchet,
			"packages/web/test/dup.test.ts",
			`${Array.from({ length: WEB_MINIDOM_CLASS_CEILING + 1 }, () => "class MiniNode {}").join("\n")}\n${Array.from({ length: TEST_TYPE_ESCAPE_CEILING + 1 }, () => "const x = 1 as unknown as string;").join("\n")}\n`,
		);
		const rRatchet = checkAgentHygiene(badRatchet);
		expect(rRatchet.ok).toBe(false);
		expect(
			rRatchet.failures.some((f: string) =>
				f.includes("MiniNode/MiniDocument"),
			),
		).toBe(true);
		expect(
			rRatchet.failures.some((f: string) => f.includes("as unknown as")),
		).toBe(true);

		// 9. 服务端冲突错误边界（instanceof ReplayConflictError + toBadRequest 丢失 409 保真）
		const badConflict = createCleanFixtureRoot();
		writeFixtureFile(
			badConflict,
			"packages/server/src/routes-sync.ts",
			"export const f = (e: unknown) => (e instanceof ReplayConflictError ? 409 : 400);\n",
		);
		writeFixtureFile(
			badConflict,
			"packages/server/src/routes-common.ts",
			"export function toBadRequest(error: unknown, path: string) {\n\treturn { error, path };\n}\n",
		);
		const rConflict = checkAgentHygiene(badConflict);
		expect(rConflict.ok).toBe(false);
		expect(
			rConflict.failures.some((f: string) =>
				f.includes("isReplayConflictError"),
			),
		).toBe(true);
		expect(
			rConflict.failures.some((f: string) => f.includes("toBadRequest")),
		).toBe(true);

		// 10. 服务端路由手写局部 TurnCoordinator 并发判断
		const badTurns = createCleanFixtureRoot();
		writeFixtureFile(
			badTurns,
			"packages/server/src/routes-sync.ts",
			"export const busy = (o: any) => o.turns.replay.hasAnyActive() || o.turns.isActive('s1');\n",
		);
		writeFixtureFile(
			badTurns,
			"packages/server/src/turns.ts",
			"export class TurnCoordinator {\n\tisStoryBusy(storyId: string): boolean {\n\t\treturn false;\n\t}\n\thasAnyActive(): boolean {\n\t\treturn false;\n\t}\n}\n",
		);
		const rTurns = checkAgentHygiene(badTurns);
		expect(rTurns.ok).toBe(false);
		expect(
			rTurns.failures.some((f: string) =>
				f.includes("turns.replay.hasAnyActive("),
			),
		).toBe(true);
		expect(
			rTurns.failures.some((f: string) => f.includes("turns.isActive(")),
		).toBe(true);
		expect(
			rTurns.failures.some((f: string) =>
				f.includes("TurnCoordinator.hasAnyActive()"),
			),
		).toBe(true);
		expect(
			rTurns.failures.some((f: string) =>
				f.includes("TurnCoordinator.isStoryBusy()"),
			),
		).toBe(true);

		// 11. web/src 硬编码 next-* data-testid（字符串或模板字面量）
		const badTestId = createCleanFixtureRoot();
		writeFixtureFile(
			badTestId,
			"packages/web/src/features/mcp/McpCard.tsx",
			'export const C = ({ id }: { id: string }) => <div data-testid="next-mcp-add-btn"><span data-testid={`next-mcp-server-${id}`} /></div>;\n',
		);
		const rTestId = checkAgentHygiene(badTestId);
		expect(rTestId.ok).toBe(false);
		expect(
			rTestId.failures.some((f: string) => f.includes("next-mcp-add-btn")),
		).toBe(true);
		expect(
			rTestId.failures.some((f: string) => f.includes("next-mcp-server-")),
		).toBe(true);

		// 12. 测试清理 rmSync 缺少 maxRetries（Windows SQLite 句柄释放易 EBUSY）
		const badRm = createCleanFixtureRoot();
		writeFixtureFile(
			badRm,
			"packages/core/test/cleanup.test.ts",
			`import { rmSync } from "node:fs";\nexport const clean = (d: string) => ${"rm"}Sync(d, { recursive: true, force: true });\n`,
		);
		const rRm = checkAgentHygiene(badRm);
		expect(rRm.ok).toBe(false);
		expect(rRm.failures.some((f: string) => f.includes("maxRetries"))).toBe(
			true,
		);

		// 13. packages/web/src/** 禁止非 type 的 @dramaticer/core 运行时值导入（允许纯 import type）
		const cleanTypeOnly = createCleanFixtureRoot();
		writeFixtureFile(
			cleanTypeOnly,
			"packages/web/src/lib/types-only.ts",
			'import type { TimelineNode } from "@dramaticer/core";\nimport { type JsonValue, type LlmClient } from "@dramaticer/core";\nexport type X = TimelineNode | JsonValue | LlmClient;\n',
		);
		expect(checkAgentHygiene(cleanTypeOnly).ok).toBe(true);

		const badWebCore = createCleanFixtureRoot();
		writeFixtureFile(
			badWebCore,
			"packages/web/src/shell/BadRuntimeImport.tsx",
			'import { parseBlocks } from "@dramaticer/core/blocks";\nexport const run = parseBlocks;\n',
		);
		writeFixtureFile(
			badWebCore,
			"packages/web/src/lib/BadMixedImport.ts",
			'import { type LlmClient, NO_CONTINUATION } from "@dramaticer/core";\nexport const opt = NO_CONTINUATION;\nexport type C = LlmClient;\n',
		);
		writeFixtureFile(
			badWebCore,
			"packages/web/src/lib/BadDynamicImport.ts",
			'export const load = () => import("@dramaticer/core/sandbox");\n',
		);
		writeFixtureFile(
			badWebCore,
			"packages/web/src/lib/BadReExport.ts",
			'export { formatLocalizedLedgerError } from "@dramaticer/core/ledger-labels";\n',
		);
		const rWebCore = checkAgentHygiene(badWebCore);
		expect(rWebCore.ok).toBe(false);
		expect(
			rWebCore.failures.some((f: string) => f.includes("BadRuntimeImport.tsx")),
		).toBe(true);
		expect(
			rWebCore.failures.some((f: string) => f.includes("BadMixedImport.ts")),
		).toBe(true);
		expect(
			rWebCore.failures.some((f: string) => f.includes("BadDynamicImport.ts")),
		).toBe(true);
		expect(
			rWebCore.failures.some((f: string) => f.includes("BadReExport.ts")),
		).toBe(true);
	});

	it("真实仓库全量通过 Agent 卫生与实验防回归门禁", () => {
		const repoRoot = join(import.meta.dirname, "../../..");
		const result = checkAgentHygiene(repoRoot);
		expect(result.failures).toEqual([]);
		expect(result.ok).toBe(true);
	});
});
