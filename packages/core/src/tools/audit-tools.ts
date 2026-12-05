import { AUDIT_DRAFT_TOOL_NAME, type DeepToolDefinition } from "../domain/tools.js";
export { AUDIT_DRAFT_TOOL_NAME };
import { type JsonObject, assertPlainObject, rejectUnknownKeys } from "../json.js";
import { auditDraftText } from "../memory/text-audit.js";
import {
	readAuditorBannedWords,
	readAuditorSkills,
} from "../settings/skills.js";
import type { ReadToolContext } from "./read-tools.js";

const AUDIT_DRAFT_SCHEMA: Record<string, unknown> = {
	type: "object",
	properties: {
		text: {
			type: "string",
			description: "可选：要检查的草稿正文；省略时自动读取草稿区当前正文。",
		},
	},
	additionalProperties: false,
};

/**
 * 深回合审稿自检工具（I7）：
 * 工具定义与 Schema 完全通用，0 字节包含故事的 `auditor` 技能内容或 `bannedWords`；
 * 仅在模型主动调用该只读工具时，才读取故事级审计技能与禁用词清单并返回检查结果。
 */
export const AUDIT_DRAFT_TOOL: DeepToolDefinition = {
	name: AUDIT_DRAFT_TOOL_NAME,
	description:
		"对照本故事的审稿规范与禁用词规则核查草稿内容；可传入 text 或省略以读取草稿区正文。调用不会修改任何数据。",
	parameters: AUDIT_DRAFT_SCHEMA,
	permission: "read",
	progressLabel: "核查草稿规范……",
};

function readStoryMemoryBannedWords(
	store: ReadToolContext["store"],
	storyId: string,
): string[] {
	const raw = store.getStoryValue(storyId, "memory.banned_words");
	if (!Array.isArray(raw)) return [];
	const out: string[] = [];
	for (const item of raw) {
		if (typeof item === "string" && item.trim().length > 0) {
			out.push(item.trim());
		}
	}
	return out;
}

export function executeAuditDraftTool(
	args: JsonObject,
	context: ReadToolContext,
): string {
	const record = assertPlainObject(args, AUDIT_DRAFT_TOOL_NAME);
	rejectUnknownKeys(record, ["text"], AUDIT_DRAFT_TOOL_NAME);
	let targetText = "";
	if (record.text !== undefined) {
		if (typeof record.text !== "string") {
			throw new Error(`${AUDIT_DRAFT_TOOL_NAME}.text 必须是字符串`);
		}
		targetText = record.text;
	} else {
		targetText = context.draft?.text ?? "";
	}
	const auditorSkills = readAuditorSkills(context.store, context.storyId);
	const mergedBanned = [
		...new Set([
			...readStoryMemoryBannedWords(context.store, context.storyId),
			...readAuditorBannedWords(context.store, context.storyId),
		]),
	];
	const audit = auditDraftText(targetText, mergedBanned);
	return JSON.stringify({
		passed: audit.passed,
		bannedWordHits: audit.bannedWordHits,
		oocHits: audit.oocHits,
		bannedWords: mergedBanned,
		rules: auditorSkills.map((skill) => ({
			id: skill.id,
			name: skill.name,
			description: skill.description,
			audience: skill.audience,
			content: skill.content,
		})),
	});
}
