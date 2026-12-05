import type { JsonObject } from "../json.js";
import type { LlmToolDefinition } from "./llm.js";

/**
 * 工具权限级别：只读、只收集待提交写入、运行控制、有外部副作用。
 * 安装时的权限展示属于插件内核，这里只声明与执行。
 */
export const TOOL_PERMISSIONS = [
	"read",
	"propose",
	"control",
	"side_effect",
] as const;

export type ToolPermission = (typeof TOOL_PERMISSIONS)[number];

const TOOL_PERMISSION_SET: ReadonlySet<string> = new Set(TOOL_PERMISSIONS);

export const CODEX_LOOKUP_TOOL_NAME = "codex_lookup";
export const NOTE_READ_TOOL_NAME = "note_read";
export const NOTE_WRITE_TOOL_NAME = "note_write";
export const AUDIT_DRAFT_TOOL_NAME = "audit_draft";

/** 内置深回合工具名集合，供上下文模板在 L0 阶段静态校验。 */
export const BUILTIN_DEEP_TURN_TOOL_NAMES = [
	"memory_search",
	CODEX_LOOKUP_TOOL_NAME,
	"lore_lookup",
	"state_get",
	"ledger_read",
	"history_read",
	NOTE_READ_TOOL_NAME,
	"ledger_write",
	NOTE_WRITE_TOOL_NAME,
	"file_read",
	"file_search",
	"file_write",
	"file_patch",
	"draft_write",
	"commit_draft",
	"rule_check",
	AUDIT_DRAFT_TOOL_NAME,
] as const;

const BUILTIN_DEEP_TURN_TOOL_NAME_SET: ReadonlySet<string> = new Set(
	BUILTIN_DEEP_TURN_TOOL_NAMES,
);

export function isBuiltinDeepTurnToolName(name: string): boolean {
	return BUILTIN_DEEP_TURN_TOOL_NAME_SET.has(name);
}

/** 插件提供的工具执行上下文；运行期由工具执行器注入。 */
export interface StoryToolContext {
	readonly storyId: string;
	readonly beforeNodeId: string;
	readonly store: unknown;
	readonly embedder?: unknown;
	readonly reranker?: unknown;
	readonly viewpoint?: string | null;
}

export type StoryToolExecutor = (
	args: JsonObject,
	context: StoryToolContext,
) => unknown;

/** 深回合可用的工具定义：在模型看到的定义之上声明权限与进度阶段。 */
export interface DeepToolDefinition extends LlmToolDefinition {
	readonly permission: ToolPermission;
	/** 界面进度阶段文字，例如“回忆中……”。 */
	readonly progressLabel: string;
	/**
	 * 插件提供的只读工具执行函数；返回 JSON 值或字符串。
	 * 内置工具没有这个字段，按工具名走内置实现。
	 */
	readonly execute?: (args: JsonObject, context?: StoryToolContext) => unknown;
	/**
	 * 只用在 `disabledTools` 里：模型调用这个未启用的工具时，
	 * 拒绝原因随工具错误一起写进 Trace 与工具结果。
	 */
	readonly disabledReason?: string;
}

/** 执行工具前发给界面的进度事件。 */
export interface ToolProgressEvent {
	readonly type: "progress";
	readonly phase: string;
	readonly detail: string;
}

export function isToolPermission(value: unknown): value is ToolPermission {
	return typeof value === "string" && TOOL_PERMISSION_SET.has(value);
}

export function assertToolPermission(
	value: unknown,
	label: string,
): asserts value is ToolPermission {
	if (!isToolPermission(value)) {
		throw new Error(
			`${label} 只能是 ${TOOL_PERMISSIONS.join("、")}，收到 ${JSON.stringify(value)}`,
		);
	}
}

/** 工具开放的回合模式；快回合只有只读工具，深回合包含全部工具。 */
export const TOOL_PHASES = ["fast", "deep"] as const;

export type ToolPhase = (typeof TOOL_PHASES)[number];

const TOOL_PHASE_SET: ReadonlySet<string> = new Set(TOOL_PHASES);

export function isToolPhase(value: unknown): value is ToolPhase {
	return typeof value === "string" && TOOL_PHASE_SET.has(value);
}

export interface DeepToolRegistry {
	readonly tools: readonly DeepToolDefinition[];
	get(name: string): DeepToolDefinition | undefined;
	has(name: string): boolean;
}

/**
 * 建立工具注册表：工具名必须唯一，权限必须是已声明级别，
 * 进度阶段文字不能为空。
 */
export function createDeepToolRegistry(
	definitions: readonly DeepToolDefinition[],
): DeepToolRegistry {
	const byName = new Map<string, DeepToolDefinition>();
	for (const tool of definitions) {
		if (typeof tool.name !== "string" || tool.name.trim().length === 0) {
			throw new Error("工具名必须是非空字符串");
		}
		assertToolPermission(tool.permission, `工具 ${tool.name} 的 permission`);
		if (
			typeof tool.progressLabel !== "string" ||
			tool.progressLabel.trim().length === 0
		) {
			throw new Error(`工具 ${tool.name} 的 progressLabel 必须是非空字符串`);
		}
		if (tool.execute !== undefined && typeof tool.execute !== "function") {
			throw new Error(`工具 ${tool.name} 的 execute 必须是函数`);
		}
		if (byName.has(tool.name)) {
			throw new Error(`重复的工具名：${tool.name}`);
		}
		byName.set(tool.name, tool);
	}
	const tools = Object.freeze([...byName.values()]);
	return {
		tools,
		get: (name) => byName.get(name),
		has: (name) => byName.has(name),
	};
}
