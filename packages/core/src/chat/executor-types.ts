import type { ParsedContent } from "../blocks/types.js";
import type { LlmCacheBreakpoints } from "../domain/llm.js";
import type { JsonObject } from "../json.js";
import type { LlmToolTransport } from "../llm/channels.js";
import type {
	LlmContinuationOptions,
	LlmMessage,
	LlmReasoningLevel,
	LlmResult,
	LlmStreamingClient,
	LlmToolCall,
	LlmToolDefinition,
	LlmUsage,
} from "../llm/types.js";
import type { TurnRunEventInput } from "../run-log.js";
import type { AcceptedStateUpdate } from "../structured/types.js";
import type { ReadToolContext } from "../tools/read-tools.js";
import type {
	DeepToolDefinition,
	ToolPermission,
	ToolProgressEvent,
} from "../tools/registry.js";
import type {
	DeepContextOmission,
	DeepContextWindow,
} from "./context-window.js";
import type { TurnDraftController } from "./draft.js";
import type { TurnGuidanceController } from "./guidance.js";
import type { TurnNoteController } from "./notes.js";

/** 中止时把已经生成的部分正文交给调用方，便于保存不完整回复。 */
export class TurnAbortedError extends Error {
	readonly partialText: string;
	readonly partialReasoning: string;
	readonly firstTokenMs: number | null;
	/** 中止之前已经执行的工具调用次数。 */
	readonly toolCallCount: number;

	constructor(
		reason: unknown,
		partialText: string,
		partialReasoning: string,
		firstTokenMs: number | null,
		toolCallCount = 0,
	) {
		super(
			reason instanceof Error
				? reason.message
				: typeof reason === "string" && reason.length > 0
					? reason
					: "回合被中止",
			{ cause: reason },
		);
		this.name = "TurnAbortedError";
		this.partialText = partialText;
		this.partialReasoning = partialReasoning;
		this.firstTokenMs = firstTokenMs;
		this.toolCallCount = toolCallCount;
	}
}

export interface ModelTurnOptions {
	readonly client: LlmStreamingClient;
	readonly messages: readonly LlmMessage[];
	/** 来自 CompiledTurnIR 的三级前缀缓存断点，由渠道适配器映射。 */
	readonly cacheBreakpoints?: LlmCacheBreakpoints | null;
	/** 可选提示词缓存路由键（如按 storyId + 角色构造）。 */
	readonly promptCacheKey?: string | null;
	/** 结构化输出工具；只在函数调用模式下提供。 */
	readonly structuredTools?: readonly LlmToolDefinition[];
	/** 本模式启用的工具；读取、待提交写入与会登记的侧效应工具都走这里。 */
	readonly tools?: readonly DeepToolDefinition[];
	/** 已声明但当前未启用的工具；调用时返回工具错误并记录。 */
	readonly disabledTools?: readonly DeepToolDefinition[];
	readonly toolContext: ReadToolContext;
	/** 读取工具软上限；达到后正常收束。 */
	readonly maxReadRounds?: number;
	/**
	 * 工具调用总次数上限；深回合设置。设置后按调用次数而不是轮数收束，
	 * 超出上限的调用被拒绝，不再发出请求。
	 */
	readonly maxToolCalls?: number;
	/** 运行时长上限（毫秒）；每次发出请求之前检查。 */
	readonly maxDurationMs?: number;
	/**
	 * 深回合的工具往返上下文卫生；每次请求前超过上限就成对省略较早的
	 * 工具往返。快回合不传，不套用这条规则。
	 */
	readonly contextWindow?: DeepContextWindow;
	/** 深回合的草稿控制器；控制工具用它整份替换与提交草稿。 */
	readonly draft?: TurnDraftController | null;
	/** 深回合的手记控制器；note_write 用它收集提交前的修改。 */
	readonly notes?: TurnNoteController | null;
	/** 运行内的追加要求；每次请求前整批取出并作为用户消息追加。 */
	readonly guidance?: TurnGuidanceController | null;
	/** 工具传输方式；不设置时走原生函数调用。 */
	readonly toolTransport?: LlmToolTransport;
	readonly model?: string;
	readonly maxTokens?: number;
	readonly temperature?: number;
	/** 采样种子；评测用它区分两次同配置生成。 */
	readonly seed?: number;
	readonly reasoning?: LlmReasoningLevel;
	readonly signal?: AbortSignal;
	readonly continuation?: LlmContinuationOptions;
	readonly onTextDelta?: (
		delta: string,
		snapshot: readonly ParsedContent[],
	) => void;
	readonly onThinkingDelta?: (delta: string) => void;
	/** 每次读取工具执行后回调，服务端用它转发 SSE 事件。 */
	readonly onToolCall?: (call: ToolCallTrace) => void;
	/** 工具执行前的进度阶段；同一阶段连续调用只回调一次。 */
	readonly onToolProgress?: (event: ToolProgressEvent) => void;
	/**
	 * 深回合的运行事件；快回合不传这个回调，运行表保持为空。
	 * 事件载荷只放计数、长度与状态，不放正文、参数或路径。
	 */
	readonly onRunEvent?: (event: TurnRunEventInput) => void;
	readonly now?: () => number;
}

export interface ToolCallTrace {
	readonly name: string;
	readonly ok: boolean;
	/** 执行失败的原因；成功时为 null。 */
	readonly error: string | null;
	/** 本次调用使用的权限级别；未知工具为 null。 */
	readonly permission: ToolPermission | null;
}

/** 被拒绝、没有执行的工具调用：模型调用了未注册的工具名。 */
export interface ToolCallRejection {
	readonly name: string;
	readonly reason: string;
}

/** 执行器收束的原因：自然结束、工具调用达到上限或运行超时。 */
export type ModelTurnStopReason = "completed" | "max_tool_calls" | "timeout";

export interface ModelTurnResult {
	readonly result: LlmResult;
	/** 全部轮次里的工具调用，供结构化输出收集写出类工具。 */
	readonly toolCalls: readonly LlmToolCall[];
	readonly blocks: readonly ParsedContent[];
	/** 实际执行的读取工具轮数。 */
	readonly rounds: number;
	/** 模型在软上限处仍请求读取工具，本轮按上限收束。 */
	readonly capped: boolean;
	readonly calls: readonly ToolCallTrace[];
	readonly rejected: readonly ToolCallRejection[];
	readonly usage: LlmUsage;
	readonly attempts: number;
	readonly modelRounds: number;
	readonly cached: boolean;
	readonly firstTokenMs: number | null;
	/** 实际执行的工具调用次数；被上限拒绝的调用不计入。 */
	readonly toolCallCount: number;
	readonly stopReason: ModelTurnStopReason;
	/** 深回合累计省略的工具往返；没有省略或快回合时为 null。 */
	readonly contextOmitted: DeepContextOmission | null;
	/** propose 工具收集的台账写入；提交楼层时统一写入。 */
	readonly proposedStateUpdates: readonly AcceptedStateUpdate[];
}

export interface RoundToolCall {
	readonly id: string;
	readonly name: string;
	readonly arguments: JsonObject | null;
	/** 原生工具调用里随响应返回的渠道字段。 */
	readonly native?: JsonObject;
	/** 文本协议里参数无法解析时的原因。 */
	readonly error: string | null;
}
