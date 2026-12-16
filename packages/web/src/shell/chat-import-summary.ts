import type {
	ImportAuditWarning,
	ImportChatResult,
} from "@dramaticer/protocol";

export function withImportNotices(
	summary: string,
	warnings: readonly ImportAuditWarning[] = [],
): string {
	const titles = new Set(warnings.map((warning) => warning.title));
	return [summary, ...titles].join(" · ");
}

export function chatImportSummary(result: ImportChatResult): string {
	const summary = `已导入对话记录「${result.story.title}」（共 ${result.nodeCount} 楼）`;
	return withImportNotices(summary, result.warnings);
}
