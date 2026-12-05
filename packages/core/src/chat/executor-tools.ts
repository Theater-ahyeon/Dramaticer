import type { LlmCacheBreakpoints } from "../domain/llm.js";
import type { JsonObject } from "../json.js";
import type { LlmMessage, LlmToolDefinition, LlmUsage } from "../llm/types.js";
import type { AcceptedStateUpdate } from "../structured/types.js";
import {
	AUDIT_DRAFT_TOOL_NAME,
	executeAuditDraftTool,
} from "../tools/audit-tools.js";
import {
	COMMIT_DRAFT_TOOL_NAME,
	DRAFT_WRITE_TOOL_NAME,
	executeDraftCommitTool,
	executeDraftWriteTool,
} from "../tools/draft-tools.js";
import {
	NOTE_WRITE_TOOL_NAME,
	executeNoteWriteTool,
} from "../tools/note-tools.js";
import {
	type ReadToolContext,
	executeReadTool,
	isReadToolName,
	validateReadToolArguments,
} from "../tools/read-tools.js";
import type { DeepToolDefinition } from "../tools/registry.js";
import {
	RULE_CHECK_TOOL_NAME,
	executeRuleCheckTool,
} from "../tools/rule-tools.js";
import {
	FILE_PATCH_TOOL_NAME,
	FILE_WRITE_TOOL_NAME,
	executeWorkspacePatchTool,
	executeWorkspaceReadTool,
	executeWorkspaceWriteTool,
	isWorkspaceReadToolName,
	workspaceContextOf,
} from "../tools/workspace-tools.js";
import {
	LEDGER_WRITE_TOOL_NAME,
	executeLedgerWriteTool,
} from "../tools/write-tools.js";
import type { TurnDraftController } from "./draft.js";
import type { TurnNoteController } from "./notes.js";
import { renderToolProtocol } from "./tool-protocol.js";

/**
 * 按权限执行一次工具调用：只读直接执行，待提交写入只收集，
 * 侧效应工具只登记，控制工具交给运行内的草稿控制器。
 */
export async function runTool(
	definition: DeepToolDefinition,
	args: JsonObject,
	context: ReadToolContext,
	proposed: AcceptedStateUpdate[],
	draft: TurnDraftController | null,
	notes: TurnNoteController | null,
): Promise<{ content: string; ok: boolean; error: string | null }> {
	switch (definition.permission) {
		case "read": {
			if (definition.execute !== undefined) {
				const content = formatToolExecuteResult(
					await definition.execute(args, context),
				);
				return { content, ok: true, error: null };
			}
			if (definition.name === AUDIT_DRAFT_TOOL_NAME) {
				const content = executeAuditDraftTool(args, context);
				return { content, ok: true, error: null };
			}
			if (isWorkspaceReadToolName(definition.name)) {
				const outcome = executeWorkspaceReadTool(
					definition.name,
					args,
					workspaceContextOf(context),
				);
				return {
					content: outcome.content,
					ok: outcome.ok,
					error: outcome.error,
				};
			}
			if (!isReadToolName(definition.name)) {
				throw new Error(
					`工具 ${definition.name} 声明为只读，但没有对应的读取实现`,
				);
			}
			const validated = validateReadToolArguments(definition.name, args);
			const content = await executeReadTool(
				definition.name,
				validated,
				context,
			);
			return { content, ok: true, error: null };
		}
		case "propose": {
			if (definition.name === NOTE_WRITE_TOOL_NAME) {
				if (notes === null) {
					throw new Error(`工具 ${definition.name} 没有运行句柄`);
				}
				const outcome = executeNoteWriteTool(args, notes);
				return {
					content: outcome.content,
					ok: outcome.ok,
					error: outcome.error,
				};
			}
			if (definition.name === RULE_CHECK_TOOL_NAME) {
				const outcome = executeRuleCheckTool(args, context, proposed);
				proposed.push(...outcome.accepted);
				return { content: outcome.content, ok: true, error: null };
			}
			if (definition.name !== LEDGER_WRITE_TOOL_NAME) {
				throw new Error(
					`工具 ${definition.name} 声明为待提交写入，但没有对应的收集实现`,
				);
			}
			const outcome = executeLedgerWriteTool(args);
			for (const proposal of outcome.accepted) {
				proposed.push({
					path: proposal.path,
					op: "set",
					value: proposal.value,
					reason: null,
					storyTime: proposal.storyTime,
					confidence: proposal.confidence,
				});
			}
			return { content: outcome.content, ok: outcome.ok, error: outcome.error };
		}
		case "side_effect":
			return { content: "已登记，后台会处理。", ok: true, error: null };
		case "control": {
			if (draft === null) {
				throw new Error(`控制工具 ${definition.name} 没有运行句柄`);
			}
			if (definition.name === DRAFT_WRITE_TOOL_NAME) {
				return executeDraftWriteTool(args, draft);
			}
			if (definition.name === COMMIT_DRAFT_TOOL_NAME) {
				return executeDraftCommitTool(args, draft);
			}
			if (definition.name === FILE_WRITE_TOOL_NAME) {
				return executeWorkspaceWriteTool(args, draft);
			}
			if (definition.name === FILE_PATCH_TOOL_NAME) {
				return executeWorkspacePatchTool(args, draft);
			}
			throw new Error(
				`工具 ${definition.name} 声明为控制工具，但没有对应的运行句柄实现`,
			);
		}
	}
}

/** 插件工具的返回值统一转成文本；字符串原样返回，其余按 JSON 输出。 */
function formatToolExecuteResult(value: unknown): string {
	if (typeof value === "string") return value;
	const json = JSON.stringify(value);
	return json === undefined ? "null" : json;
}

/** 文本协议把工具说明插在开头几条 system 消息之后，正文与历史保持原顺序。 */
export function insertToolProtocol(
	messages: LlmMessage[],
	tools: readonly LlmToolDefinition[],
): number {
	const protocol: LlmMessage = {
		role: "system",
		content: renderToolProtocol(tools),
	};
	const index = messages.findIndex((message) => message.role !== "system");
	if (index === -1) {
		messages.push(protocol);
		return messages.length - 1;
	}
	messages.splice(index, 0, protocol);
	return index;
}

export function shiftBreakpointsAfterInsert(
	breakpoints: LlmCacheBreakpoints | null,
	insertedAt: number,
): LlmCacheBreakpoints | null {
	if (breakpoints === null) return null;
	const shift = (idx: number | null): number | null =>
		idx !== null && idx >= insertedAt ? idx + 1 : idx;
	return {
		bp1MessageIndex: shift(breakpoints.bp1MessageIndex),
		bp2MessageIndex: shift(breakpoints.bp2MessageIndex),
		bp3MessageIndex: shift(breakpoints.bp3MessageIndex),
	};
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
	if (signal?.aborted) throw signal.reason;
}

export function emptyUsage(): LlmUsage {
	return {
		promptTokens: null,
		completionTokens: null,
		totalTokens: null,
		reasoningTokens: null,
		cachedTokens: null,
	};
}

export function addUsage(left: LlmUsage, right: LlmUsage): LlmUsage {
	return {
		promptTokens: addNullable(left.promptTokens, right.promptTokens),
		completionTokens: addNullable(
			left.completionTokens,
			right.completionTokens,
		),
		totalTokens: addNullable(left.totalTokens, right.totalTokens),
		reasoningTokens: addNullable(left.reasoningTokens, right.reasoningTokens),
		cachedTokens: addNullable(left.cachedTokens, right.cachedTokens),
	};
}

function addNullable(left: number | null, right: number | null): number | null {
	if (left === null) return right;
	if (right === null) return left;
	return left + right;
}
