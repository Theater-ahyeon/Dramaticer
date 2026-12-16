import type { ImportChatResult } from "@dramaticer/protocol";

export function chatImportSummary(result: ImportChatResult): string {
	const summary = `已导入对话记录「${result.story.title}」（共 ${result.nodeCount} 楼）`;
	const notices = result.warnings?.map((warning) => warning.title) ?? [];
	return [summary, ...new Set(notices)].join(" · ");
}
