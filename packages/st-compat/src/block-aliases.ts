import {
	registerConditionalLoreRule,
	registerExternalBlockAliases,
	registerLedgerPathGuideSnippet,
	unregisterExternalBlockAliases,
	unregisterLedgerPathGuideSnippet,
} from "@dramaticer/core";
import { isLegacyCardClue } from "./import-audit.js";

export const ST_BLOCK_ALIAS_SOURCE_ID = "compat.st-blocks";
export const ST_MVU_PATH_GUIDE_SNIPPET_ID = "compat.st-mvu";

/** SillyTavern / MVU 生态常见的非正文协议块标签名（大小写不敏感）。 */
export const ST_EXTERNAL_BLOCK_ALIASES: readonly string[] = Object.freeze([
	"UpdateVariable",
	"JSONPatch",
	"tucao",
	"planning",
	"initvar",
	"status_current_variables",
	"tableEdit",
	"table_edit",
]);

/** SillyTavern 生态可省略闭合标签的自包含占位标签名。 */
export const ST_PLACEHOLDER_BLOCK_ALIASES: readonly string[] = Object.freeze([
	"StatusPlaceHolderImpl",
]);

const ST_PLANNING_TAG_RE = /^[\w-]*planning[\w~-]*$/i;

/** D10：由 st-compat 插件注册的 `mvu.*` 台账路径说明片段。 */
export const ST_MVU_PATH_GUIDE_LINES: readonly string[] = Object.freeze([
	"- mvu.* 是卡片变量，只由卡片输出的变量更新块经程序写入，这里一律不写。",
]);

/** 向核心块注册表挂接 ST/MVU 协议块别名（D9 / I15）。 */
export function registerStCompatBlockAliases(): () => void {
	return registerExternalBlockAliases({
		sourceId: ST_BLOCK_ALIAS_SOURCE_ID,
		aliases: ST_EXTERNAL_BLOCK_ALIASES,
		stripUnclosedAliases: ["UpdateVariable", "JSONPatch"],
		placeholderAliases: ST_PLACEHOLDER_BLOCK_ALIASES,
		matchers: [(tagName) => ST_PLANNING_TAG_RE.test(tagName)],
	});
}

/** 向核心台账路径指南挂接 `mvu.*` 命名空间说明片段（D10 / I15）。 */
export function registerStCompatLedgerPathGuide(): () => void {
	return registerLedgerPathGuideSnippet({
		id: ST_MVU_PATH_GUIDE_SNIPPET_ID,
		lines: ST_MVU_PATH_GUIDE_LINES,
	});
}

let disposeClueRule: (() => void) | undefined;

export function registerStCompatCoreHooks(): () => void {
	disposeClueRule = registerConditionalLoreRule(isLegacyCardClue);
	const disposeAliases = registerStCompatBlockAliases();
	const disposeGuide = registerStCompatLedgerPathGuide();
	return () => {
		disposeClueRule?.();
		disposeAliases();
		disposeGuide();
	};
}

/** 注销由 st-compat 挂接的核心块别名与路径指南片段。 */
export function unregisterStCompatCoreHooks(): void {
	disposeClueRule?.();
	unregisterExternalBlockAliases(ST_BLOCK_ALIAS_SOURCE_ID);
	unregisterLedgerPathGuideSnippet(ST_MVU_PATH_GUIDE_SNIPPET_ID);
}
