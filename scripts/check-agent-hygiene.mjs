import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

/**
 * Agent 指令一致性、技能自检与实验高频缺陷防回归门禁（AGY）：
 * 将面向 Agent 的可机械判定规则与盲评高频缺陷下沉为运行前机器门禁，而非继续堆叠文字规则：
 * 1. 文档自洽：`HANDOFF.md <= 40 行`、`session-prompt.md` 严禁 `git add -A/.`、`GLOSSARY.md` 无过时 6-tab 工作台描述；
 * 2. Skill 与交互地标完整性：`NEXT_TESTIDS` 以中性层 `packages/web/src/lib/testids.ts` 为单一源，禁止 `packages/web/src/**` 硬编码 `data-testid="next-*"`；`verify-dramaticer/features/*.md` 全量索引且 `data-testid` 零漂移；`verify-replay-protocol/model/states` 零残留；
 * 3. 零新增静默吞错棘轮：`packages/web/src/**` 空 `.catch(() => {})/undefined/null` 只降不升；
 * 4. ST Prompt 正则穷尽映射与字段保留守卫：禁止非穷尽 `role === "assistant" ? aiOutput : userInput` 三元及正则循环内丢失附件的 `{ role: msg.role, content }` 重建；
 * 5. 移动端长按生命周期守卫：`packages/web/src/shell/**` 含 `onTouchStart` + `setTimeout` 必须配对 `onTouchCancel`；
 * 6. 服务端冲突错误边界与并发四态互斥守卫：禁止 `instanceof ReplayConflictError/CasConflictError`，`toBadRequest` 必须保真 409；路由禁止手写局部 `turns.replay/correct/isActive/isStoryLocked`，统一走 `TurnCoordinator` 四态互斥；
 * 7. 测试防拷贝、重试安全与死组件防复活：`packages/web/test/**` 重复 `MiniNode/MiniDocument` 归零（`0`），`packages/<pkg>/test/**` `as unknown as` 类型逃逸棘轮 `<= 184`，测试 `rmSync` 必带 `maxRetries`；禁止 `shell/` 引入已退场组件或 `apps/android/` 引用已删除 v4 选择器；
 * 8. CI 完整性：`.github/workflows/check.yml` 必须配置 `fetch-depth: 0`（保障 G1/G2/G10 merge-base 棘轮生效）、执行 `pnpm check`、前端体积预算 `budget.mjs` 与并发协议实码守卫 `repro-findings.mjs --assert-all-fixed`。
 */

export const HANDOFF_MAX_LINES = 40;
export const WEB_MINIDOM_CLASS_CEILING = 0;
export const TEST_TYPE_ESCAPE_CEILING = 184;

/**
 * 冻结的 `packages/web/src/**` 静默吞错（`.catch(() => {})` / `undefined` / `null`）基线（只降不升）。
 */
export const FROZEN_WEB_SILENT_CATCH_BASELINE = Object.freeze({
	"packages/web/src/components/chat/FloorFrame.tsx": 1,
	"packages/web/src/features/audio-bgm/bgm-engine.ts": 4,
	"packages/web/src/features/canon/CanonShelfPanel.tsx": 1,
	"packages/web/src/features/canon/useCanonCursor.ts": 1,
	"packages/web/src/features/studios/studio-store.ts": 1,
	"packages/web/src/features/visual-stage/VisualImageGenTab.tsx": 1,
	"packages/web/src/features/visual-stage/VisualStageWorkbench.tsx": 1,
	"packages/web/src/lib/resource-store.ts": 1,
	"packages/web/src/main.tsx": 1,
	"packages/web/src/sandbox/CardFrontendBanner.tsx": 1,
	"packages/web/src/sandbox/StorySandboxHost.tsx": 6,
	"packages/web/src/shell/NextLoginView.tsx": 1,
	"packages/web/src/shell/NextPlayStageExtras.tsx": 2,
	"packages/web/src/shell/NextSettingsModulesSection.tsx": 2,
	"packages/web/src/shell/NextVisualStageSlot.tsx": 2,
	"packages/web/src/shell/NextWorkbenchSlots.tsx": 1,
	"packages/web/src/shell/useBranchReplay.ts": 1,
	"packages/web/src/shell/usePlaySession.ts": 1,
});

const TS_FILE_RE = /\.tsx?$/;
const SILENT_CATCH_RE =
	/\.catch\(\s*\(\s*\)\s*=>\s*(?:\{\s*\}|undefined|null)\s*\)/g;
const GIT_ADD_ALL_RE = /\bgit\s+add\s+(?:-A|--all|\.(?:\s|$|&&|;|`))/;
const NEGATION_RE = /严禁|禁止|不得|never|do not|don't/i;
const ST_NON_EXHAUSTIVE_TERNARY_RE =
	/\.role\s*===\s*["']assistant["']\s*\?\s*ST_REGEX_PLACEMENT\.aiOutput\s*:\s*ST_REGEX_PLACEMENT\.userInput/;
const LOSSY_REGEX_MSG_REBUILD_RE =
	/\{\s*role:\s*(?:msg|message)\.role,\s*content(?:\s*:\s*updated)?\s*\}/;
const MINIDOM_CLASS_RE = /\bclass\s+Mini(?:Node|Document)\b/g;
const TEST_TYPE_ESCAPE_RE = /\bas\s+unknown\s+as\b/g;
const TEST_FILE_RE = /\.test\.tsx?$/;
const INSTANCEOF_CONFLICT_ERROR_RE =
	/\binstanceof\s+(ReplayConflictError|CasConflictError)\b/g;
const CONFLICT_ERROR_DOMAIN_ALLOWLIST = new Set([
	"packages/core/src/domain/replay.ts",
	"packages/core/src/domain/cas.ts",
]);
const HAND_ROLLED_TURN_GUARD_RE =
	/\bturns\.(?:replay|correct)\.(?:isActive|hasAnyActive)\s*\(/g;
const PARTIAL_TURN_BUSY_CHECK_RE =
	/\bturns\.(?:isActive|isStoryLocked)\s*\(/g;
const RAW_NEXT_TESTID_RE =
	/\bdata-testid\s*=\s*(?:["'](next-[a-z0-9-]+)["']|\{\s*`(next-[a-z0-9-]+))/g;
const TEST_RMSYNC_CALL_RE = /\brmSync\s*\(([^;]{0,240})\)/g;
const CORE_SPECIFIER_RE = /^@dramaticer\/core(?:\/|$)/;
const DYNAMIC_CORE_IMPORT_RE =
	/\b(?:import|require)\s*\(\s*["'](@dramaticer\/core(?:\/[^"']*)?)["']\s*\)/g;
const STATIC_IMPORT_RE =
	/(?:^|[;\n])\s*import\s+([\s\S]*?)\s+from\s+["']([^"']+)["']/g;
const SIDE_EFFECT_IMPORT_RE = /(?:^|[;\n])\s*import\s+["']([^"']+)["']/g;
const STATIC_REEXPORT_RE =
	/(?:^|[;\n])\s*export\s+([\s\S]*?)\s+from\s+["']([^"']+)["']/g;

function walkFiles(dir, pattern, out = []) {
	if (!existsSync(dir)) return out;
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === "node_modules" || entry.name === "dist") continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			walkFiles(full, pattern, out);
		} else if (pattern.test(entry.name)) {
			out.push(full);
		}
	}
	out.sort();
	return out;
}

function toPosixRel(root, fullPath) {
	return relative(root, fullPath).split(sep).join("/");
}

function checkAgentDocs(root, failures) {
	const handoffPath = join(root, "docs", "dev", "HANDOFF.md");
	if (!existsSync(handoffPath)) {
		failures.push("Agent 文档门禁被检文件缺失：docs/dev/HANDOFF.md");
	} else {
		const lines = readFileSync(handoffPath, "utf8").split(/\r?\n/);
		const effectiveLines =
			lines.length > 0 && lines[lines.length - 1] === ""
				? lines.length - 1
				: lines.length;
		if (effectiveLines > HANDOFF_MAX_LINES) {
			failures.push(
				`docs/dev/HANDOFF.md 超出 ${HANDOFF_MAX_LINES} 行上限（实测 ${effectiveLines} 行）`,
			);
		}
	}

	const sessionPromptPath = join(root, "tools", "devloop", "session-prompt.md");
	if (!existsSync(sessionPromptPath)) {
		failures.push("Agent 文档门禁被检文件缺失：tools/devloop/session-prompt.md");
	} else {
		const lines = readFileSync(sessionPromptPath, "utf8").split(/\r?\n/);
		for (let i = 0; i < lines.length; i += 1) {
			const line = lines[i] ?? "";
			if (GIT_ADD_ALL_RE.test(line) && !NEGATION_RE.test(line)) {
				failures.push(
					`tools/devloop/session-prompt.md:${i + 1} 含禁止的 "git add -A / ." 指令，与 AGENTS.md 精准提交规则冲突`,
				);
			}
		}
	}

	const glossaryPath = join(root, "GLOSSARY.md");
	if (!existsSync(glossaryPath)) {
		failures.push("Agent 文档门禁被检文件缺失：GLOSSARY.md");
	} else {
		const glossaryText = readFileSync(glossaryPath, "utf8");
		if (glossaryText.includes("设定与写作 / 检视器 / 助手")) {
			failures.push(
				"GLOSSARY.md 仍保留过时的 6-tab 工作台描述（助手已独立为抽屉，工作台为 5 签）",
			);
		}
	}
}

function checkSkillIntegrity(root, failures) {
	const testidsPath = join(
		root,
		"packages",
		"web",
		"src",
		"lib",
		"testids.ts",
	);
	const featuresDir = join(
		root,
		".agents",
		"skills",
		"verify-dramaticer",
		"features",
	);
	const readmePath = join(featuresDir, "README.md");

	if (!existsSync(testidsPath)) {
		failures.push(
			"Skill 完整性门禁被检文件缺失：packages/web/src/lib/testids.ts",
		);
		return;
	}
	if (!existsSync(readmePath)) {
		failures.push(
			"Skill 完整性门禁被检文件缺失：.agents/skills/verify-dramaticer/features/README.md",
		);
		return;
	}

	const testidsSrc = readFileSync(testidsPath, "utf8");
	const exactIds = new Set();
	const prefixIds = [];
	for (const match of testidsSrc.matchAll(/:\s*"(next-[a-z0-9-]+)"/g)) {
		const val = match[1];
		if (!val) continue;
		if (val.endsWith("-")) {
			prefixIds.push(val);
		} else {
			exactIds.add(val);
		}
	}

	const readmeText = readFileSync(readmePath, "utf8");
	const featureFiles = readdirSync(featuresDir)
		.filter((name) => name.endsWith(".md"))
		.sort();

	for (const name of featureFiles) {
		if (name !== "README.md" && !readmeText.includes(name)) {
			failures.push(
				`.agents/skills/verify-dramaticer/features/${name} 未在 features/README.md 索引`,
			);
		}
		const content = readFileSync(join(featuresDir, name), "utf8");
		for (const match of content.matchAll(
			/data-testid\s*[*^]?=\s*["']?(next-[a-z0-9-]+)/g,
		)) {
			const id = match[1];
			if (!id) continue;
			const valid =
				exactIds.has(id) ||
				prefixIds.some((prefix) => id.startsWith(prefix) || `${id}-` === prefix);
			if (!valid) {
				failures.push(
					`.agents/skills/verify-dramaticer/features/${name} 引用了 testids.ts 中不存在的 data-testid "${id}"`,
				);
			}
		}
	}

	const tlcStatesDir = join(
		root,
		".agents",
		"skills",
		"verify-replay-protocol",
		"model",
		"states",
	);
	if (existsSync(tlcStatesDir)) {
		failures.push(
			".agents/skills/verify-replay-protocol/model/states/ 存在未清理的 TLC 临时状态目录",
		);
	}

	const deepCraftSkill = join(
		root,
		".agents",
		"skills",
		"deep-change-craft",
		"SKILL.md",
	);
	if (!existsSync(deepCraftSkill)) {
		failures.push(
			"Skill 完整性门禁被检文件缺失：.agents/skills/deep-change-craft/SKILL.md",
		);
	} else {
		const lines = readFileSync(deepCraftSkill, "utf8").split(/\r?\n/);
		for (let i = 0; i < lines.length; i += 1) {
			const line = lines[i] ?? "";
			if (GIT_ADD_ALL_RE.test(line) && !NEGATION_RE.test(line)) {
				failures.push(
					`.agents/skills/deep-change-craft/SKILL.md:${i + 1} 含禁止的 "git add -A / ." 指令`,
				);
			}
		}
	}
}

function checkCiWorkflowHygiene(root, failures) {
	const workflowPath = join(root, ".github", "workflows", "check.yml");
	if (!existsSync(workflowPath)) {
		failures.push("CI 门禁被检文件缺失：.github/workflows/check.yml");
		return;
	}
	const text = readFileSync(workflowPath, "utf8");
	if (!/fetch-depth:\s*0\b/.test(text)) {
		failures.push(
			".github/workflows/check.yml 缺少 fetch-depth: 0，浅克隆会导致 G1/G2/G10 merge-base 棘轮被跳过",
		);
	}
	if (!text.includes("pnpm check")) {
		failures.push(".github/workflows/check.yml 未执行 pnpm check");
	}
	if (!text.includes("packages/web/scripts/budget.mjs")) {
		failures.push(
			".github/workflows/check.yml 未执行前端体积预算门禁 packages/web/scripts/budget.mjs",
		);
	}
	if (!text.includes("repro-findings.mjs --assert-all-fixed")) {
		failures.push(
			".github/workflows/check.yml 未执行并发协议实码守卫 repro-findings.mjs --assert-all-fixed",
		);
	}
}

function checkWebSilentCatchRatchet(root, failures) {
	const webSrcDir = join(root, "packages", "web", "src");
	if (!existsSync(webSrcDir)) {
		failures.push("静默吞错棘轮被检目录缺失：packages/web/src");
		return 0;
	}
	const files = walkFiles(webSrcDir, TS_FILE_RE);
	let total = 0;
	for (const full of files) {
		const rel = toPosixRel(root, full);
		const text = readFileSync(full, "utf8");
		const matches = text.match(SILENT_CATCH_RE);
		const count = matches ? matches.length : 0;
		if (count === 0) continue;
		total += count;
		const ceiling = FROZEN_WEB_SILENT_CATCH_BASELINE[rel];
		if (ceiling === undefined) {
			failures.push(
				`${rel} 新增静默吞错 ".catch(() => {} / undefined / null)"（${count} 处）；请显式处理或上报错误`,
			);
		} else if (count > ceiling) {
			failures.push(
				`${rel} 静默吞错数量上涨（实测 ${count} > 冻结基线 ${ceiling}）；只允许下降`,
			);
		}
	}
	return total;
}

function checkStPromptRegexSafety(root, failures) {
	const stSrcDir = join(root, "packages", "st-compat", "src");
	if (!existsSync(stSrcDir)) {
		failures.push("ST 正则安全门禁被检目录缺失：packages/st-compat/src");
		return;
	}
	const files = walkFiles(stSrcDir, TS_FILE_RE);
	for (const full of files) {
		const rel = toPosixRel(root, full);
		const text = readFileSync(full, "utf8");
		if (ST_NON_EXHAUSTIVE_TERNARY_RE.test(text)) {
			failures.push(
				`${rel} 出现非穷尽角色三元映射 "role === 'assistant' ? aiOutput : userInput"，会误伤 system/tool 消息；请改用 resolveStPromptRegexPlacement`,
			);
		}
		if (
			(rel.endsWith("subplugins/card-sandbox.ts") ||
				rel.endsWith("st-content/spreset.ts")) &&
			LOSSY_REGEX_MSG_REBUILD_RE.test(text)
		) {
			failures.push(
				`${rel} 在 prompt 改写中重建 "{ role: msg.role, content }" 会静默丢失 attachments 等可选字段；请改用 "{ ...msg, content }"`,
			);
		}
	}
}

function checkTouchLifecycleAndNoResurrection(root, failures) {
	const shellDir = join(root, "packages", "web", "src", "shell");
	if (!existsSync(shellDir)) {
		failures.push("Shell 卫生门禁被检目录缺失：packages/web/src/shell");
		return;
	}
	const shellFiles = walkFiles(shellDir, TS_FILE_RE);
	for (const full of shellFiles) {
		const rel = toPosixRel(root, full);
		const text = readFileSync(full, "utf8");
		if (
			text.includes("onTouchStart") &&
			text.includes("setTimeout") &&
			!text.includes("onTouchCancel")
		) {
			failures.push(
				`${rel} 绑定了 onTouchStart + setTimeout 长按计时器但缺少 onTouchCancel 清理`,
			);
		}
		if (/\b(?:AudioBgmStudio|PanelStudio)\b/.test(text)) {
			failures.push(
				`${rel} 引用了已退场占位组件（AudioBgmStudio / PanelStudio）`,
			);
		}
	}

	const webSrcDir = join(root, "packages", "web", "src");
	if (existsSync(webSrcDir)) {
		const webSrcFiles = walkFiles(webSrcDir, TS_FILE_RE);
		for (const full of webSrcFiles) {
			const rel = toPosixRel(root, full);
			if (
				rel === "packages/web/src/lib/testids.ts" ||
				rel === "packages/web/src/shell/testids.ts"
			) {
				continue;
			}
			const text = readFileSync(full, "utf8");
			for (const match of text.matchAll(RAW_NEXT_TESTID_RE)) {
				const rawId = match[1] ?? match[2] ?? "next-*";
				failures.push(
					`${rel} 硬编码 data-testid "${rawId}"；请统一从 packages/web/src/lib/testids.ts 导入 NEXT_TESTIDS`,
				);
			}
		}
	}

	const androidMain = join(
		root,
		"apps",
		"android",
		"app",
		"src",
		"main",
		"java",
		"com",
		"dramaticer",
		"app",
		"MainActivity.java",
	);
	if (existsSync(androidMain)) {
		const javaText = readFileSync(androidMain, "utf8");
		if (
			javaText.includes(".dockwrap.open") ||
			javaText.includes(".branch-drawer")
		) {
			failures.push(
				"apps/android/.../MainActivity.java 仍引用已删除的 v4 选择器（.dockwrap.open / .branch-drawer）",
			);
		}
	}
}

function checkMiniDomAndTestEscapeRatchets(root, failures) {
	const webTestDir = join(root, "packages", "web", "test");
	if (!existsSync(webTestDir)) {
		failures.push("MiniDOM 棘轮被检目录缺失：packages/web/test");
		return { miniDomClassCount: 0, testTypeEscapeCount: 0 };
	}
	const testFiles = walkFiles(webTestDir, TS_FILE_RE);
	let miniDomClassCount = 0;
	for (const full of testFiles) {
		const rel = toPosixRel(root, full);
		if (rel === "packages/web/test/helpers/mini-dom.ts") continue;
		const text = readFileSync(full, "utf8");
		const matches = text.match(MINIDOM_CLASS_RE);
		if (matches) miniDomClassCount += matches.length;
	}
	if (miniDomClassCount > WEB_MINIDOM_CLASS_CEILING) {
		failures.push(
			`packages/web/test/ 中重复声明 MiniNode/MiniDocument 数量上涨（实测 ${miniDomClassCount} > 上限 ${WEB_MINIDOM_CLASS_CEILING}）；请复用 packages/web/test/helpers/mini-dom.ts`,
		);
	}

	const packagesDir = join(root, "packages");
	const allPackageTests = walkFiles(packagesDir, TEST_FILE_RE);
	let testTypeEscapeCount = 0;
	for (const full of allPackageTests) {
		const rel = toPosixRel(root, full);
		const text = readFileSync(full, "utf8");
		const matches = text.match(TEST_TYPE_ESCAPE_RE);
		if (matches) testTypeEscapeCount += matches.length;
		for (const match of text.matchAll(TEST_RMSYNC_CALL_RE)) {
			const args = match[1] ?? "";
			if (!/\bmaxRetries\b/.test(args)) {
				const line = text.slice(0, match.index ?? 0).split(/\r?\n/).length;
				failures.push(
					`${rel}:${line} 调用 rmSync 缺少 maxRetries（Windows SQLite 句柄释放易 EBUSY/EPERM）；请改为 { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }`,
				);
			}
		}
	}
	if (testTypeEscapeCount > TEST_TYPE_ESCAPE_CEILING) {
		failures.push(
			`packages/*/test/** 中 "as unknown as" 类型逃逸上涨（实测 ${testTypeEscapeCount} > 上限 ${TEST_TYPE_ESCAPE_CEILING}）；请复用真实端口或强类型工厂`,
		);
	}

	return { miniDomClassCount, testTypeEscapeCount };
}

function checkServerConflictErrorDiscipline(root, failures) {
	const packagesDir = join(root, "packages");
	if (existsSync(packagesDir)) {
		const srcFiles = walkFiles(packagesDir, TS_FILE_RE).filter((full) => {
			const rel = toPosixRel(root, full);
			return /^packages\/[^/]+\/src\//.test(rel);
		});
		for (const full of srcFiles) {
			const rel = toPosixRel(root, full);
			if (CONFLICT_ERROR_DOMAIN_ALLOWLIST.has(rel)) continue;
			const text = readFileSync(full, "utf8");
			for (const match of text.matchAll(INSTANCEOF_CONFLICT_ERROR_RE)) {
				const cls = match[1];
				const predicate =
					cls === "ReplayConflictError"
						? "isReplayConflictError"
						: "isCasConflictError";
				failures.push(
					`${rel} 使用脆弱的 "instanceof ${cls}"；请改用 ${predicate}(error) 或交由 packages/server/src/routes-common.ts 的 toBadRequest 统一保真 409`,
				);
			}
		}
	}

	const routesCommonPath = join(
		root,
		"packages",
		"server",
		"src",
		"routes-common.ts",
	);
	if (!existsSync(routesCommonPath)) {
		failures.push(
			"服务端冲突错误边界门禁被检文件缺失：packages/server/src/routes-common.ts",
		);
		return;
	}
	const routesCommonText = readFileSync(routesCommonPath, "utf8");
	const toBadReqMatch = routesCommonText.match(
		/export\s+function\s+toBadRequest[\s\S]*?\n\}/,
	);
	if (
		!toBadReqMatch ||
		!toBadReqMatch[0].includes("isCasConflictError") ||
		!toBadReqMatch[0].includes("isReplayConflictError")
	) {
		failures.push(
			"packages/server/src/routes-common.ts 的 toBadRequest 必须保真 isCasConflictError / isReplayConflictError 为 HTTP 409 conflict，禁止静默降级为 400 bad_request",
		);
	}
}

function checkTurnCoordinatorRouteDiscipline(root, failures) {
	const serverSrcDir = join(root, "packages", "server", "src");
	if (!existsSync(serverSrcDir)) {
		failures.push("TurnCoordinator 并发门禁被检目录缺失：packages/server/src");
		return;
	}
	const routeFiles = walkFiles(serverSrcDir, TS_FILE_RE).filter((full) =>
		/^packages\/server\/src\/routes-/.test(toPosixRel(root, full)),
	);
	for (const full of routeFiles) {
		const rel = toPosixRel(root, full);
		const text = readFileSync(full, "utf8");
		for (const match of text.matchAll(HAND_ROLLED_TURN_GUARD_RE)) {
			failures.push(
				`${rel} 手写局部并发检查 "${match[0]}"；请统一改用 turns.isStoryBusy / turns.hasActiveStoryTask / turns.hasAnyActive / turns.abortAllStoryTasks`,
			);
		}
		for (const match of text.matchAll(PARTIAL_TURN_BUSY_CHECK_RE)) {
			failures.push(
				`${rel} 在路由中直接调用局部状态 "${match[0]}" 易遗漏 replay/correct/exclusiveLock；请改用 turns.isStoryBusy / turns.hasActiveStoryTask / turns.describeBusyConflict`,
			);
		}
	}

	const turnsPath = join(serverSrcDir, "turns.ts");
	if (!existsSync(turnsPath)) {
		failures.push("TurnCoordinator 并发门禁被检文件缺失：packages/server/src/turns.ts");
		return;
	}
	const turnsText = readFileSync(turnsPath, "utf8");
	const hasActiveMatch = turnsText.match(
		/\bhasAnyActive\s*\(\s*\)\s*:\s*boolean\s*\{[\s\S]*?\n\t\}/,
	);
	if (
		!hasActiveMatch ||
		!hasActiveMatch[0].includes("this.replay.hasAnyActive()") ||
		!hasActiveMatch[0].includes("this.correct.hasAnyActive()")
	) {
		failures.push(
			"packages/server/src/turns.ts 的 TurnCoordinator.hasAnyActive() 必须覆盖 foreground/replay/correct/exclusiveLocks 全部四态",
		);
	}
	const isBusyMatch = turnsText.match(
		/\bisStoryBusy\s*\([^)]*\)\s*:\s*boolean\s*\{[\s\S]*?\n\t\}/,
	);
	if (
		!isBusyMatch ||
		(!isBusyMatch[0].includes("hasActiveStoryTask") &&
			!isBusyMatch[0].includes("this.correct.isActive"))
	) {
		failures.push(
			"packages/server/src/turns.ts 的 TurnCoordinator.isStoryBusy() 必须覆盖 foreground/replay/correct/exclusiveLocks 全部四态",
		);
	}
}

function stripCommentsPreserveStrings(source) {
	return source.replace(
		/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g,
		(match, str) => (str !== undefined ? str : ""),
	);
}

function isAllNamedTypeOnlyClause(clause) {
	const trimmed = clause.trim();
	if (/^type\b/.test(trimmed)) return true;
	const namedMatch = trimmed.match(/^\{([\s\S]*)\}$/);
	if (!namedMatch) return false;
	const specs = namedMatch[1]
		.split(",")
		.map((s) => s.trim())
		.filter((s) => s.length > 0);
	return specs.length > 0 && specs.every((s) => /^type\s+/.test(s));
}

function checkWebCoreRuntimeImportBoundary(root, failures) {
	const webSrcDir = join(root, "packages", "web", "src");
	if (!existsSync(webSrcDir)) return;
	for (const full of walkFiles(webSrcDir, TS_FILE_RE)) {
		const rel = toPosixRel(root, full);
		const stripped = stripCommentsPreserveStrings(readFileSync(full, "utf8"));
		for (const match of stripped.matchAll(STATIC_IMPORT_RE)) {
			const clause = match[1] ?? "";
			const spec = match[2] ?? "";
			if (!CORE_SPECIFIER_RE.test(spec)) continue;
			if (!isAllNamedTypeOnlyClause(clause)) {
				failures.push(
					`${rel} 存在非 type 的 "${spec}" 运行时值导入（web 禁止引入 @dramaticer/core 运行时值，请迁移/改从 @dramaticer/protocol 导入）`,
				);
			}
		}
		for (const match of stripped.matchAll(SIDE_EFFECT_IMPORT_RE)) {
			const spec = match[1] ?? "";
			if (CORE_SPECIFIER_RE.test(spec)) {
				failures.push(
					`${rel} 存在副作用运行时导入 "${spec}"（web 禁止引入 @dramaticer/core 运行时值）`,
				);
			}
		}
		for (const match of stripped.matchAll(STATIC_REEXPORT_RE)) {
			const clause = match[1] ?? "";
			const spec = match[2] ?? "";
			if (!CORE_SPECIFIER_RE.test(spec)) continue;
			if (!isAllNamedTypeOnlyClause(clause)) {
				failures.push(
					`${rel} 存在非 type 的 "${spec}" 运行时值重导出（web 禁止引入 @dramaticer/core 运行时值）`,
				);
			}
		}
		for (const match of stripped.matchAll(DYNAMIC_CORE_IMPORT_RE)) {
			const spec = match[1] ?? "";
			failures.push(
				`${rel} 存在动态运行时导入 "${spec}"（web 禁止引入 @dramaticer/core 运行时值）`,
			);
		}
	}
}

/**
 * 运行 Agent 卫生、技能一致性、CI 完整性与实验防回归全量门禁。
 */
export function checkAgentHygiene(root) {
	const failures = [];
	checkAgentDocs(root, failures);
	checkSkillIntegrity(root, failures);
	checkCiWorkflowHygiene(root, failures);
	const silentCatchCount = checkWebSilentCatchRatchet(root, failures);
	checkStPromptRegexSafety(root, failures);
	checkTouchLifecycleAndNoResurrection(root, failures);
	checkServerConflictErrorDiscipline(root, failures);
	checkTurnCoordinatorRouteDiscipline(root, failures);
	checkWebCoreRuntimeImportBoundary(root, failures);
	const { miniDomClassCount, testTypeEscapeCount } =
		checkMiniDomAndTestEscapeRatchets(root, failures);
	return {
		ok: failures.length === 0,
		failures,
		silentCatchCount,
		miniDomClassCount,
		testTypeEscapeCount,
	};
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const result = checkAgentHygiene(process.cwd());
	if (!result.ok) {
		console.error(
			`check-agent-hygiene: ${result.failures.length} violation(s)`,
		);
		for (const item of result.failures) {
			console.error(`  [AGY] ${item}`);
		}
		process.exit(1);
	}
	console.log(
		`check-agent-hygiene: ok (silentCatch=${result.silentCatchCount}, miniDomDupes=${result.miniDomClassCount}/${WEB_MINIDOM_CLASS_CEILING}, testEscapes=${result.testTypeEscapeCount}/${TEST_TYPE_ESCAPE_CEILING})`,
	);
}
