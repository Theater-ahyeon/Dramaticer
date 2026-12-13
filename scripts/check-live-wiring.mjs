import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

/**
 * 静态活线反安慰剂门禁（W1–W4）：
 * 将「建表不消费 / 导出写接口零调用 / 静态资源死链 / 空 catch 吞错」四类安慰剂缺陷
 * 下沉为运行前静态机器门禁（fail-closed + 只降不升棘轮）：
 * - W1 活表门禁：核心业务资产表/KV 必须存在定义，且在非测试、非纯存储层运行期路径存在真实消费者；
 * - W2 活 API 门禁：`packages/web/src/api/*.ts` 的写操作导出不得新增全仓 0 消费死线；
 * - W3 静态资源防死链：前端引用的 `/audio/`、`/images/` 等静态路径必须存在对应公开文件或后端动态路由；
 * - W4 空 `catch {}` 零新增：禁止 `packages/web/src/**` 新增空 `catch {}` 块（含同步 `localStorage` 吞错）。
 */

export const CORE_LIVE_ASSET_TABLES = Object.freeze([
	{
		name: "text_transforms",
		kind: "table",
		consumerSymbols: [
			"listTextTransforms",
			"applyTextTransforms",
			"applyTextTransformsToAssembled",
			"text_transforms",
		],
		requiredRuntimePrefixes: ["packages/core/src/chat/"],
	},
	{
		name: "lore_libraries",
		kind: "table",
		consumerSymbols: [
			"listLoreLibraries",
			"listStoryLoreLibraries",
			"lore_libraries",
		],
		requiredRuntimePrefixes: ["packages/core/src/chat/"],
	},
	{
		name: "lore_library_links",
		kind: "table",
		consumerSymbols: ["listLoreLibraryLinks", "lore_library_links"],
		requiredRuntimePrefixes: ["packages/core/src/chat/"],
	},
	{
		name: "mcp_servers",
		kind: "kv",
		definitionFile: "packages/server/src/mcp/types.ts",
		kvKey: "mcp_servers",
		consumerSymbols: ["MCP_SERVERS_KV_KEY", "mcp_servers"],
		requiredRuntimePrefixes: ["packages/server/src/mcp/"],
		excludeDefinitionFiles: ["packages/server/src/mcp/types.ts"],
	},
	{
		name: "writing_presets",
		kind: "table",
		consumerSymbols: [
			"listWritingPresets",
			"getWritingPreset",
			"getDefaultWritingPreset",
			"writing_presets",
		],
		requiredRuntimePrefixes: ["packages/server/src/"],
	},
	{
		name: "context_templates",
		kind: "table",
		consumerSymbols: [
			"getContextTemplate",
			"listContextTemplates",
			"context_templates",
		],
		requiredRuntimePrefixes: ["packages/core/src/chat/"],
	},
	{
		name: "personas",
		kind: "table",
		consumerSymbols: [
			"listPersonas",
			"getPersona",
			"getDefaultPersona",
			"personas",
		],
		requiredRuntimePrefixes: ["packages/server/src/"],
	},
	{
		name: "character_profiles",
		kind: "table",
		consumerSymbols: [
			"listCharacterProfiles",
			"getCharacterProfile",
			"character_profiles",
		],
		requiredRuntimePrefixes: ["packages/core/src/chat/"],
	},
	{
		name: "image_workflows",
		kind: "table",
		consumerSymbols: [
			"listImageWorkflows",
			"getImageWorkflow",
			"image_workflows",
		],
		requiredRuntimePrefixes: ["packages/visual-stage/src/"],
	},
	{
		name: "background_assets",
		kind: "table",
		consumerSymbols: [
			"listBackgroundAssets",
			"getBackgroundAsset",
			"background_assets",
		],
		requiredRuntimePrefixes: ["packages/visual-stage/src/"],
	},
	{
		name: "world_axioms",
		kind: "table",
		consumerSymbols: ["listWorldAxioms", "world_axioms"],
		requiredRuntimePrefixes: ["packages/core/src/"],
	},
	{
		name: "story_rules",
		kind: "table",
		consumerSymbols: ["listStoryRules", "story_rules"],
		requiredRuntimePrefixes: ["packages/core/src/chat/"],
	},
	{
		name: "lore_entries",
		kind: "table",
		consumerSymbols: ["listLoreEntries", "lore_entries"],
		requiredRuntimePrefixes: ["packages/core/src/context/"],
	},
	{
		name: "plugin_installations",
		kind: "table",
		consumerSymbols: ["listPluginInstallations", "plugin_installations"],
		requiredRuntimePrefixes: ["packages/server/src/"],
	},
]);

/**
 * 冻结的 `packages/web/src/api/` 合法保留但当前全仓 0 消费写接口基线（只降不升）。
 * 新增任何未被非 `api/` 前端源码消费的写接口都会直接触发 W2 失败；
 * 既有保留项被接入消费或删除时允许自然减少，绝不误报。
 */
export const FROZEN_UNCONSUMED_WRITE_API_BASELINE = Object.freeze([
	"packages/web/src/api/assets.ts::restoreBackup",
	"packages/web/src/api/assets.ts::testStoryRegex",
	"packages/web/src/api/assets.ts::updateStorySettings",
	"packages/web/src/api/auth-api.ts::logoutSession",
	"packages/web/src/api/canon.ts::advanceCanon",
	"packages/web/src/api/canon.ts::compileCanonBook",
	"packages/web/src/api/canon.ts::editCanonEvent",
	"packages/web/src/api/canon.ts::importCanonPackage",
	"packages/web/src/api/canon.ts::mergeCanonChapter",
	"packages/web/src/api/canon.ts::pauseCanonExtraction",
	"packages/web/src/api/canon.ts::reextractCanonChapter",
	"packages/web/src/api/canon.ts::rollbackCanonEvent",
	"packages/web/src/api/canon.ts::splitCanonChapter",
	"packages/web/src/api/canon.ts::startCanonExtraction",
	"packages/web/src/api/canon.ts::updateCanonChapter",
	"packages/web/src/api/client.ts::abortCorrect",
	"packages/web/src/api/client.ts::convertImportAuditMemory",
	"packages/web/src/api/client.ts::importCard",
	"packages/web/src/api/client.ts::rebuildEmbeddings",
	"packages/web/src/api/client.ts::recordChoice",
	"packages/web/src/api/client.ts::sceneControl",
	"packages/web/src/api/client.ts::streamCorrectNode",
	"packages/web/src/api/client.ts::swipeNode",
	"packages/web/src/api/client.ts::updateImportAuditEntry",
	"packages/web/src/api/client.ts::updateImportAuditEntryMemory",
	"packages/web/src/api/codex.ts::createCodexAxiom",
	"packages/web/src/api/codex.ts::createCodexEntity",
	"packages/web/src/api/codex.ts::createCodexRelation",
	"packages/web/src/api/codex.ts::createCodexThread",
	"packages/web/src/api/codex.ts::deleteCodexAxiom",
	"packages/web/src/api/codex.ts::deleteCodexRelation",
	"packages/web/src/api/codex.ts::deleteCodexThread",
	"packages/web/src/api/codex.ts::migrateCodexLore",
	"packages/web/src/api/codex.ts::updateCodexAxiom",
	"packages/web/src/api/codex.ts::updateCodexEntityProfile",
	"packages/web/src/api/codex.ts::updateCodexThread",
	"packages/web/src/api/images.ts::deleteImageWorkflow",
	"packages/web/src/api/images.ts::importStoryImage",
	"packages/web/src/api/images.ts::saveCharacterOutfits",
	"packages/web/src/api/images.ts::saveImageOrganizerRules",
	"packages/web/src/api/images.ts::saveStoryTagLibrary",
	"packages/web/src/api/lore-batch-api.ts::batchEntries",
	"packages/web/src/api/mcp-api.ts::callTool",
	"packages/web/src/api/memory.ts::acceptBlueprintSuggestion",
	"packages/web/src/api/memory.ts::createProposal",
	"packages/web/src/api/memory.ts::deleteStoryCheckpoint",
	"packages/web/src/api/memory.ts::editDirection",
	"packages/web/src/api/memory.ts::editDirectorLine",
	"packages/web/src/api/memory.ts::editMemoryEntry",
	"packages/web/src/api/memory.ts::editStoryBlueprint",
	"packages/web/src/api/memory.ts::forkStoryAtNode",
	"packages/web/src/api/memory.ts::fulfillClue",
	"packages/web/src/api/memory.ts::rejectBlueprintSuggestion",
	"packages/web/src/api/memory.ts::requestBlueprintSuggestions",
	"packages/web/src/api/memory.ts::rollbackMemoryEdit",
	"packages/web/src/api/memory.ts::simulateStoryLore",
	"packages/web/src/api/memory.ts::testStoryRegex",
	"packages/web/src/api/memory.ts::updateDirectorPlan",
	"packages/web/src/api/memory.ts::updateKnowledge",
	"packages/web/src/api/memory.ts::updateStoryLedgerBounds",
	"packages/web/src/api/memory.ts::upsertStoryCheckpoint",
	"packages/web/src/api/personas-api.ts::importStPersonas",
	"packages/web/src/api/search.ts::cloneStoryWorld",
	"packages/web/src/api/settings.ts::createTemplate",
	"packages/web/src/api/settings.ts::deleteTemplate",
	"packages/web/src/api/settings.ts::generateOpenings",
	"packages/web/src/api/settings.ts::installFloorRenderer",
	"packages/web/src/api/settings.ts::migrateStoryLore",
	"packages/web/src/api/settings.ts::pickOpening",
	"packages/web/src/api/settings.ts::probeReranker",
	"packages/web/src/api/settings.ts::setFloorRendererEnabled",
	"packages/web/src/api/settings.ts::updateSessionZero",
	"packages/web/src/api/settings.ts::updateTemplate",
	"packages/web/src/api/settings.ts::updateWritingExemplars",
	"packages/web/src/api/sync.ts::fetchSyncBlob",
	"packages/web/src/api/vertex-api.ts::saveVertexCredentials",
	"packages/web/src/api/worldsmith.ts::abortWorldsmithTurn",
	"packages/web/src/api/worldsmith.ts::cancelWorldsmithTurn",
	"packages/web/src/api/worldsmith.ts::createWorldsmithSession",
	"packages/web/src/api/worldsmith.ts::deleteStorySkill",
	"packages/web/src/api/worldsmith.ts::deleteWorldsmithSession",
	"packages/web/src/api/worldsmith.ts::finalizeWorldsmithSession",
	"packages/web/src/api/worldsmith.ts::installStorySkill",
	"packages/web/src/api/worldsmith.ts::parseSkillMarkdown",
	"packages/web/src/api/worldsmith.ts::streamWorldsmithTurn",
	"packages/web/src/api/worldsmith.ts::updateStorySkill",
	"packages/web/src/api/worldsmith.ts::updateWorldsmithSession",
]);

/**
 * 冻结的既有静态资源死链基线（只降不升）。
 * 待已退场的 AudioBgmStudio 清理后，此基线应进一步收口至 0。
 */
export const FROZEN_DEAD_STATIC_ASSET_BASELINE = Object.freeze([
	"packages/web/src/features/audio-bgm/AudioBgmStudio.tsx::/audio/calm-harbor.mp3",
	"packages/web/src/features/audio-bgm/AudioBgmStudio.tsx::/audio/custom.mp3",
	"packages/web/src/features/audio-bgm/AudioBgmStudio.tsx::/audio/rain-mystery.mp3",
	"packages/web/src/features/audio-bgm/AudioBgmStudio.tsx::/audio/tense-battle.mp3",
]);

/**
 * 冻结的 `packages/web/src/**` 空 `catch {}` 块逐文件基线（只降不升）。
 * 覆盖所有同步/异步空 `catch {}` 与 `catch (e) {}`（含 `localStorage` 吞错）。
 */
export const FROZEN_WEB_EMPTY_CATCH_BASELINE = Object.freeze({
	"packages/web/src/api/http.ts": 1,
	"packages/web/src/features/canon/canon-cursor-state.ts": 1,
	"packages/web/src/lib/composer-store.ts": 2,
	"packages/web/src/lib/compute-profile.ts": 2,
	"packages/web/src/lib/entity-matcher.ts": 1,
	"packages/web/src/lib/on-demand-modules.ts": 1,
	"packages/web/src/lib/play-bookmarks.ts": 3,
	"packages/web/src/lib/stage.ts": 7,
	"packages/web/src/lib/theme-packs.ts": 2,
	"packages/web/src/sandbox/sandbox-panel-mode.ts": 2,
	"packages/web/src/sandbox/story-event-bus.ts": 1,
	"packages/web/src/sandbox/story-sandbox-sync.ts": 2,
	"packages/web/src/shell/NextFloorWindow.tsx": 1,
	"packages/web/src/shell/NextWorkbenchDiagnosticsSlot.tsx": 1,
	"packages/web/src/shell/channels-helpers.ts": 1,
	"packages/web/src/shell/next-context.tsx": 2,
	"packages/web/src/shell/prose-sanitize.ts": 1,
	"packages/web/src/shell/useBranchReplay.ts": 1,
});

const TS_FILE_RE = /\.tsx?$/;
const WEB_ASSET_SCAN_FILE_RE = /\.(?:tsx?|css)$/;
const CREATE_TABLE_RE =
	/CREATE\s+(?:VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]?([A-Za-z_][A-Za-z0-9_]*)/gi;
const WRITE_HTTP_VERBS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const HTTP_CALL_METHODS = new Set([
	"json",
	"send",
	"binaryJson",
	"sendBinary",
	"text",
	"blob",
	"stream",
]);
const STATIC_ASSET_DIR_RE =
	/^\/(?:audio|images|img|icons|fonts|media|sounds|sfx|bgm|static)\/[A-Za-z0-9._/@-]+$/;
const STATIC_ROOT_ASSET_RE =
	/^\/(?:icon[^/\s]*\.(?:png|svg|ico)|apple-touch-icon\.png|favicon\.ico|manifest\.webmanifest|sw\.js)$/;
const HTML_ATTR_STATIC_RE =
	/\b(?:src|href)\s*=\s*["']([^"'?#]+)(?:[?#][^"']*)?["']/gi;
const CSS_URL_STATIC_RE =
	/url\(\s*["']?([^"')?#]+)(?:[?#][^"')]+)?["']?\s*\)/gi;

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

function escapeRegExp(text) {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseSourceFile(filePath, sourceText) {
	const kind = filePath.endsWith(".tsx")
		? ts.ScriptKind.TSX
		: filePath.endsWith(".jsx")
			? ts.ScriptKind.JSX
			: ts.ScriptKind.TS;
	return ts.createSourceFile(
		filePath,
		sourceText,
		ts.ScriptTarget.Latest,
		true,
		kind,
	);
}

function collectMigrationTables(storeDir) {
	const tables = new Set();
	for (const name of readdirSync(storeDir).sort()) {
		if (!/^migrations-(?:baseline|v)[^/]*\.ts$/.test(name)) continue;
		const text = readFileSync(join(storeDir, name), "utf8");
		for (const match of text.matchAll(CREATE_TABLE_RE)) {
			if (match[1]) tables.add(match[1]);
		}
	}
	return tables;
}

function isNonTestRuntimeFile(rel) {
	if (!/^packages\/[^/]+\/src\//.test(rel)) return false;
	if (/^packages\/core\/src\/store\//.test(rel)) return false;
	if (/^packages\/protocol\/src\//.test(rel)) return false;
	if (/^packages\/web\/src\/api\//.test(rel)) return false;
	return true;
}

/**
 * W1 活表门禁：核心业务资产表/KV 必须存在定义，且在非测试运行期路径存在真实消费者。
 */
export function checkLiveTables(
	root,
	failures,
	assets = CORE_LIVE_ASSET_TABLES,
) {
	const storeDir = join(root, "packages", "core", "src", "store");
	if (!existsSync(storeDir)) {
		failures.push(
			"[W1] 活表门禁被检存储目录缺失（fail-closed）：packages/core/src/store",
		);
		return { checkedTables: 0 };
	}
	const migrationTables = collectMigrationTables(storeDir);
	const packagesDir = join(root, "packages");
	if (!existsSync(packagesDir)) {
		failures.push("[W1] 活表门禁被检目录缺失（fail-closed）：packages/");
		return { checkedTables: 0 };
	}

	const runtimeFiles = walkFiles(packagesDir, TS_FILE_RE)
		.map((full) => ({
			rel: toPosixRel(root, full),
			text: readFileSync(full, "utf8"),
		}))
		.filter((entry) => isNonTestRuntimeFile(entry.rel));

	for (const asset of assets) {
		if (asset.kind === "kv") {
			const defPath = join(root, ...asset.definitionFile.split("/"));
			if (!existsSync(defPath)) {
				failures.push(
					`[W1] 核心 KV 资产 "${asset.name}" 定义文件缺失：${asset.definitionFile}`,
				);
				continue;
			}
			const defText = readFileSync(defPath, "utf8");
			if (
				!defText.includes(`"${asset.kvKey}"`) &&
				!defText.includes(`'${asset.kvKey}'`)
			) {
				failures.push(
					`[W1] 核心 KV 资产 "${asset.name}" 未在 ${asset.definitionFile} 声明键 "${asset.kvKey}"`,
				);
				continue;
			}
		} else if (!migrationTables.has(asset.name)) {
			failures.push(
				`[W1] 核心业务资产表 "${asset.name}" 未在 packages/core/src/store/migrations-*.ts 建表`,
			);
			continue;
		}

		const excluded = new Set(asset.excludeDefinitionFiles ?? []);
		const symbolRes = asset.consumerSymbols.map(
			(sym) => new RegExp(`\\b${escapeRegExp(sym)}\\b`),
		);
		const matchingFiles = [];
		for (const file of runtimeFiles) {
			if (excluded.has(file.rel)) continue;
			if (symbolRes.some((re) => re.test(file.text))) {
				matchingFiles.push(file.rel);
			}
		}

		if (matchingFiles.length === 0) {
			failures.push(
				`[W1] 核心业务资产 "${asset.name}" 存在 0 个非测试运行期消费者（疑似建表不消费安慰剂）`,
			);
			continue;
		}

		const requiredPrefixes = asset.requiredRuntimePrefixes ?? [];
		if (
			requiredPrefixes.length > 0 &&
			!matchingFiles.some((rel) =>
				requiredPrefixes.some((prefix) => rel.startsWith(prefix)),
			)
		) {
			failures.push(
				`[W1] 核心业务资产 "${asset.name}" 缺少目标运行期消费路径（期望命中 ${requiredPrefixes.join(" / ")}，实际仅命中 ${matchingFiles.join(", ")}）`,
			);
		}
	}

	return { checkedTables: assets.length };
}

function hasWriteHttpCall(node) {
	let found = false;
	function visit(curr) {
		if (found) return;
		if (ts.isCallExpression(curr)) {
			const expr = curr.expression;
			if (ts.isPropertyAccessExpression(expr)) {
				const methodName = expr.name.text;
				if (
					HTTP_CALL_METHODS.has(methodName) &&
					curr.arguments.length >= 1 &&
					ts.isStringLiteralLike(curr.arguments[0]) &&
					WRITE_HTTP_VERBS.has(curr.arguments[0].text.toUpperCase())
				) {
					found = true;
					return;
				}
			}
			for (const arg of curr.arguments) {
				if (!ts.isObjectLiteralExpression(arg)) continue;
				for (const prop of arg.properties) {
					if (
						ts.isPropertyAssignment(prop) &&
						ts.isIdentifier(prop.name) &&
						prop.name.text === "method" &&
						ts.isStringLiteralLike(prop.initializer) &&
						WRITE_HTTP_VERBS.has(prop.initializer.text.toUpperCase())
					) {
						found = true;
						return;
					}
				}
			}
		}
		ts.forEachChild(curr, visit);
	}
	visit(node);
	return found;
}

function isFactoryFunctionName(name) {
	return /^create[A-Z].*Api$/.test(name);
}

function extractWriteApiMembers(filePath, sourceText) {
	const sf = parseSourceFile(filePath, sourceText);
	const members = [];
	const seen = new Set();

	function record(name) {
		if (isFactoryFunctionName(name) || seen.has(name)) return;
		seen.add(name);
		members.push(name);
	}

	function visit(node) {
		if (
			ts.isFunctionDeclaration(node) &&
			node.name &&
			node.body &&
			node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
		) {
			if (!isFactoryFunctionName(node.name.text) && hasWriteHttpCall(node.body)) {
				record(node.name.text);
			}
		}
		if (
			ts.isMethodDeclaration(node) &&
			ts.isIdentifier(node.name) &&
			node.body &&
			hasWriteHttpCall(node.body)
		) {
			record(node.name.text);
		}
		if (
			ts.isPropertyAssignment(node) &&
			ts.isIdentifier(node.name) &&
			(ts.isArrowFunction(node.initializer) ||
				ts.isFunctionExpression(node.initializer)) &&
			hasWriteHttpCall(node.initializer.body)
		) {
			record(node.name.text);
		}
		ts.forEachChild(node, visit);
	}
	visit(sf);
	return members;
}

/**
 * W2 活 API 门禁：`packages/web/src/api/` 导出的核心写接口不得新增全仓 0 消费死线。
 */
export function checkLiveWriteApis(
	root,
	failures,
	frozenBaseline = FROZEN_UNCONSUMED_WRITE_API_BASELINE,
) {
	const webSrcDir = join(root, "packages", "web", "src");
	const apiDir = join(webSrcDir, "api");
	if (!existsSync(apiDir)) {
		failures.push(
			"[W2] 活 API 门禁被检目录缺失（fail-closed）：packages/web/src/api",
		);
		return { checkedWriteApis: 0, unconsumedWriteApis: 0 };
	}

	const apiFiles = walkFiles(apiDir, TS_FILE_RE);
	const consumerFiles = walkFiles(webSrcDir, TS_FILE_RE).filter((full) => {
		const rel = toPosixRel(root, full);
		return !rel.startsWith("packages/web/src/api/");
	});
	const consumerCorpus = consumerFiles
		.map((full) => readFileSync(full, "utf8"))
		.join("\n");

	const baselineSet = new Set(frozenBaseline);
	let checkedWriteApis = 0;
	let unconsumedWriteApis = 0;

	for (const full of apiFiles) {
		const rel = toPosixRel(root, full);
		const text = readFileSync(full, "utf8");
		const members = extractWriteApiMembers(full, text);
		for (const name of members) {
			checkedWriteApis += 1;
			const consumed = new RegExp(`\\b${escapeRegExp(name)}\\b`).test(
				consumerCorpus,
			);
			if (!consumed) {
				unconsumedWriteApis += 1;
				const key = `${rel}::${name}`;
				if (!baselineSet.has(key)) {
					failures.push(
						`[W2] 写接口死线 "${key}" 在 packages/web/src/**（api/ 外）消费数为 0 且不在冻结基线内；请接入真实 UI 调用或删除死接口`,
					);
				}
			}
		}
	}

	return { checkedWriteApis, unconsumedWriteApis };
}

function isStaticAssetPath(candidate) {
	if (typeof candidate !== "string") return false;
	const clean = candidate.split(/[?#]/)[0] ?? "";
	if (clean.includes(":")) return false;
	return STATIC_ASSET_DIR_RE.test(clean) || STATIC_ROOT_ASSET_RE.test(clean);
}

function collectBackendDynamicPrefixes(root) {
	const serverSrcDir = join(root, "packages", "server", "src");
	const prefixes = new Set();
	if (!existsSync(serverSrcDir)) return prefixes;
	for (const full of walkFiles(serverSrcDir, TS_FILE_RE)) {
		const text = readFileSync(full, "utf8");
		for (const match of text.matchAll(
			/["'`](\/(?:api\/media|api\/images|audio|images|media|icons|fonts|static)\/)/g,
		)) {
			if (match[1]) prefixes.add(match[1]);
		}
	}
	return prefixes;
}

function extractStaticAssetRefsFromTs(filePath, sourceText) {
	const sf = parseSourceFile(filePath, sourceText);
	const refs = [];
	function visit(node) {
		if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
			const val = node.text.trim();
			if (isStaticAssetPath(val)) {
				const line =
					sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
				refs.push({ assetPath: val.split(/[?#]/)[0], line });
			}
		}
		ts.forEachChild(node, visit);
	}
	visit(sf);
	return refs;
}

function extractStaticAssetRefsFromText(sourceText, regex) {
	const refs = [];
	for (const match of sourceText.matchAll(regex)) {
		const val = (match[1] ?? "").trim();
		if (!isStaticAssetPath(val)) continue;
		const line = sourceText.slice(0, match.index ?? 0).split(/\r?\n/).length;
		refs.push({ assetPath: val, line });
	}
	return refs;
}

/**
 * W3 静态资源防死链：扫描前端引用的 `/audio/`、`/images/` 等静态路径，
 * 确认 `packages/web/public/` 存在对应文件或命中后端动态路由前缀。
 */
export function checkStaticAssetLinks(
	root,
	failures,
	frozenBaseline = FROZEN_DEAD_STATIC_ASSET_BASELINE,
) {
	const webDir = join(root, "packages", "web");
	const webSrcDir = join(webDir, "src");
	const publicDir = join(webDir, "public");
	if (!existsSync(webSrcDir)) {
		failures.push(
			"[W3] 静态资源防死链门禁被检目录缺失（fail-closed）：packages/web/src",
		);
		return { checkedStaticRefs: 0, deadStaticRefs: 0 };
	}
	if (!existsSync(publicDir)) {
		failures.push(
			"[W3] 静态资源防死链门禁公开资源目录缺失（fail-closed）：packages/web/public",
		);
		return { checkedStaticRefs: 0, deadStaticRefs: 0 };
	}

	const backendPrefixes = collectBackendDynamicPrefixes(root);
	const baselineSet = new Set(frozenBaseline);
	const findings = [];

	for (const full of walkFiles(webSrcDir, WEB_ASSET_SCAN_FILE_RE)) {
		const rel = toPosixRel(root, full);
		const text = readFileSync(full, "utf8");
		const refs = TS_FILE_RE.test(full)
			? extractStaticAssetRefsFromTs(full, text)
			: extractStaticAssetRefsFromText(text, CSS_URL_STATIC_RE);
		for (const ref of refs) {
			findings.push({ rel, ...ref });
		}
	}

	const indexHtml = join(webDir, "index.html");
	if (existsSync(indexHtml)) {
		const text = readFileSync(indexHtml, "utf8");
		for (const ref of extractStaticAssetRefsFromText(text, HTML_ATTR_STATIC_RE)) {
			findings.push({ rel: "packages/web/index.html", ...ref });
		}
	}

	let deadStaticRefs = 0;
	for (const item of findings) {
		const publicFile = join(publicDir, ...item.assetPath.slice(1).split("/"));
		const existsInPublic = existsSync(publicFile);
		const matchesBackendRoute = [...backendPrefixes].some((prefix) =>
			item.assetPath.startsWith(prefix),
		);
		if (existsInPublic || matchesBackendRoute) continue;
		deadStaticRefs += 1;
		const key = `${item.rel}::${item.assetPath}`;
		if (!baselineSet.has(key)) {
			failures.push(
				`[W3] 静态资源死链 ${item.rel}:${item.line} 引用 "${item.assetPath}"，在 packages/web/public/ 不存在且未命中后端动态路由`,
			);
		}
	}

	return { checkedStaticRefs: findings.length, deadStaticRefs };
}

/**
 * W4 空 `catch {}` 零新增：使用 TS AST 精准拦截 `packages/web/src/**` 中的空 `catch` 块
 * （含同步 `try { localStorage... } catch {}` 吞错），按逐文件冻结基线只降不升。
 */
export function checkEmptyCatchBlocks(
	root,
	failures,
	frozenBaseline = FROZEN_WEB_EMPTY_CATCH_BASELINE,
) {
	const webSrcDir = join(root, "packages", "web", "src");
	if (!existsSync(webSrcDir)) {
		failures.push(
			"[W4] 空 catch 门禁被检目录缺失（fail-closed）：packages/web/src",
		);
		return { emptyCatchCount: 0, localStorageEmptyCatchCount: 0 };
	}

	let emptyCatchCount = 0;
	let localStorageEmptyCatchCount = 0;

	for (const full of walkFiles(webSrcDir, TS_FILE_RE)) {
		const rel = toPosixRel(root, full);
		const text = readFileSync(full, "utf8");
		const sf = parseSourceFile(full, text);
		const hits = [];

		function visit(node) {
			if (
				ts.isTryStatement(node) &&
				node.catchClause &&
				node.catchClause.block.statements.length === 0
			) {
				const line =
					sf.getLineAndCharacterOfPosition(node.catchClause.getStart(sf)).line +
					1;
				const tryText = node.tryBlock.getText(sf);
				const isStorageSwallow = /\b(?:localStorage|sessionStorage)\b/.test(
					tryText,
				);
				hits.push({ line, isStorageSwallow });
			}
			ts.forEachChild(node, visit);
		}
		visit(sf);

		const count = hits.length;
		const storageHits = hits.filter((h) => h.isStorageSwallow).length;
		emptyCatchCount += count;
		localStorageEmptyCatchCount += storageHits;

		const allowed = frozenBaseline[rel] ?? 0;
		if (count > allowed) {
			const locations = hits
				.map((h) =>
					h.isStorageSwallow
						? `L${h.line}(storage)`
						: `L${h.line}`,
				)
				.join(", ");
			failures.push(
				`[W4] ${rel} 空 catch {} 数量上涨（实测 ${count} > 基线 ${allowed}；命中 ${locations}）；请显式处理/上报异常或写入告警日志`,
			);
		}
	}

	return { emptyCatchCount, localStorageEmptyCatchCount };
}

/**
 * 运行 W1–W4 静态活线反安慰剂全量门禁。
 */
export function checkLiveWiring(root = process.cwd(), options = {}) {
	const failures = [];
	const { checkedTables } = checkLiveTables(
		root,
		failures,
		options.coreAssets ?? CORE_LIVE_ASSET_TABLES,
	);
	const { checkedWriteApis, unconsumedWriteApis } = checkLiveWriteApis(
		root,
		failures,
		options.unconsumedWriteApiBaseline ?? FROZEN_UNCONSUMED_WRITE_API_BASELINE,
	);
	const { checkedStaticRefs, deadStaticRefs } = checkStaticAssetLinks(
		root,
		failures,
		options.deadStaticAssetBaseline ?? FROZEN_DEAD_STATIC_ASSET_BASELINE,
	);
	const { emptyCatchCount, localStorageEmptyCatchCount } =
		checkEmptyCatchBlocks(
			root,
			failures,
			options.emptyCatchBaseline ?? FROZEN_WEB_EMPTY_CATCH_BASELINE,
		);

	return {
		ok: failures.length === 0,
		failures,
		stats: {
			checkedTables,
			checkedWriteApis,
			unconsumedWriteApis,
			checkedStaticRefs,
			deadStaticRefs,
			emptyCatchCount,
			localStorageEmptyCatchCount,
		},
	};
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const result = checkLiveWiring(process.cwd());
	if (!result.ok) {
		console.error(
			`check-live-wiring: ${result.failures.length} violation(s)`,
		);
		for (const item of result.failures) {
			console.error(`  ${item}`);
		}
		process.exit(1);
	}
	const s = result.stats;
	console.log(
		`check-live-wiring: ok (tables=${s.checkedTables}, writeApis=${s.checkedWriteApis} [unconsumed=${s.unconsumedWriteApis}/${FROZEN_UNCONSUMED_WRITE_API_BASELINE.length}], staticRefs=${s.checkedStaticRefs} [dead=${s.deadStaticRefs}/${FROZEN_DEAD_STATIC_ASSET_BASELINE.length}], emptyCatches=${s.emptyCatchCount} [storage=${s.localStorageEmptyCatchCount}])`,
	);
}
