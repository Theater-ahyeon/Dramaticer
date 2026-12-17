import type { ImportAuditEntry, NewImportAuditEntry } from "@dramaticer/core";
import type { StWorldInfo } from "./world-info.js";
import { classifyWorldbookEntry } from "./worldbook-classify.js";

export interface WorldbookAuditOptions {
	/** 来源前缀，默认 `world-info`；完整来源是 `<前缀>:<世界书名称>:<条目键>`。 */
	readonly source?: string;
	/** 世界书名称；没有时用 `StWorldInfo.name`，再没有时用 `world`。 */
	readonly worldName?: string;
}

function isKeywordClue(title: string, rules: readonly string[]): boolean {
	return (
		rules.includes("structure:keyed") ||
		rules.includes("structure:keyword-trigger") ||
		(rules.includes("content:name-list") && !/名册|名单|名录|清单/.test(title))
	);
}

export function isLegacyCardClue(record: ImportAuditEntry): boolean {
	const rules = record.matches[0]?.rules;
	return (
		record.source.startsWith("character-book:") &&
		record.matches.length === 1 &&
		rules?.length === 1 &&
		isKeywordClue(record.title, rules)
	);
}

/**
 * 一本世界书的全部条目（含停用、没有名称与空内容）转成导入审计行。
 * 来源与 lore 条目一致，分型结果逐条保存；条目的正文与标题照原样记录。
 */
export function buildWorldbookAuditEntries(
	worldInfo: StWorldInfo,
	options: WorldbookAuditOptions = {},
): NewImportAuditEntry[] {
	const sourcePrefix = options.source ?? "world-info";
	const worldName = options.worldName ?? worldInfo.name ?? "world";
	return worldInfo.entries.map((entry) => {
		const classified = classifyWorldbookEntry(entry);
		// 内嵌卡的关键词决定何时揭示正文。短句和短行本身不能证明它是公开档案。
		const rules = classified.matches[0]?.rules ?? [];
		const conditional =
			sourcePrefix === "character-book" &&
			!entry.constant &&
			entry.keys.some((key) => key.trim().length > 0) &&
			(classified.primaryKind === "unknown" ||
				isKeywordClue(classified.title, rules));
		return {
			source: `${sourcePrefix}:${worldName}:${classified.sourceKey}`,
			title: classified.title,
			content: entry.content,
			matches: conditional
				? [{ kind: "rule", rules: ["structure:keyword-trigger"] }]
				: classified.matches,
			rulePrimary: conditional ? "rule" : classified.primaryKind,
			constant: entry.constant,
		};
	});
}
