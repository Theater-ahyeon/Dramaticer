import type { ChatProfile, TurnMode } from "./chat.js";
import {
	type CompiledCacheMeta,
	type CompiledPrefixZones,
	type CompiledZoneTokens,
	comparePrefixStability,
} from "./compiled-turn.js";
import type { ContextTrace } from "./context-trace.js";
import type { ContextLayoutKind } from "./context.js";
import type { TurnHookTraceEntry } from "./extensions.js";
import type { LedgerNumericClampEvent } from "./ledger-bounds.js";
import type {
	LlmModelRole,
	LlmStopReason,
	LlmToolTransport,
	LlmTruncationReason,
	LlmUsage,
} from "./llm.js";
import type { RerollReason } from "./preferences.js";
import type { TurnRunStatus } from "./run-log.js";
import type {
	StructuredOutputIssue,
	StructuredOutputMode,
} from "./structured.js";
import type { ToolPermission } from "./tools.js";
import type { PrefixRebuildReason } from "./trace.js";

export interface TurnTraceLlm {
	/** 这一轮使用的模型角色；正文生成为 writer。 */
	readonly role: LlmModelRole;
	readonly model: string;
	readonly channel: string | null;
	readonly stopReason: LlmStopReason;
	readonly finishReason: string | null;
	/** 检出的全部截断原因；没有截断时为空数组。 */
	readonly truncations: readonly LlmTruncationReason[];
	readonly usage: LlmUsage;
	readonly attempts: number;
	readonly rounds: number;
	readonly cached: boolean;
	/** 渠道协议不支持并由传输层剥离的参数名。 */
	readonly droppedParams?: readonly string[];
}

/** 渠道透传的前缀缓存统计与编译期冷前缀元信息。 */
export interface TurnTraceCache {
	/** 渠道报告命中的 token 数。 */
	readonly hitTokens: number | null;
	/** 输入侧的 token 总数，缓存命中率的分子分母都用它。 */
	readonly promptTokens: number | null;
	/** 数值来源：`channel` 表示渠道用量里带了缓存字段，`none` 表示没有报告。 */
	readonly source: "channel" | "none";
	/** 启用原样模式/历史中插等破缓存布局时强制标为 true（G4）。 */
	readonly degraded?: boolean;
	readonly degradationReason?: string | null;
	/** 发生前缀击穿的楼层序号（若可定位）。 */
	readonly breakFloor?: number | null;
	/** 冷前缀（coldPrefix + chapterArchives + historyBlocks）稳定指纹。 */
	readonly coldPrefixHash?: string;
	/** 本轮框架可控前缀（coldPrefix + chapterArchives + historyBlocks）总字节数。 */
	readonly prefixBytes?: number;
	/** 同分支上一助手轮次的前缀总字节数；首轮为 null。 */
	readonly previousPrefixBytes?: number | null;
	/** 本轮中与上一轮字节完全一致的前缀字节数。 */
	readonly stablePrefixBytes?: number;
	/** 框架可控的前缀字节稳定率（`stablePrefixBytes / previousPrefixBytes`，0..1）；首轮为 null。 */
	readonly prefixStabilityRate?: number | null;
	/** 发生前缀重建时的原因分类；零重建时为 null。 */
	readonly prefixRebuildReason?: PrefixRebuildReason | null;
	/** 与上一轮对比冷前缀是否保持字节不变。 */
	readonly prefixStable?: boolean;
	/** 实测渠道 `cached_tokens` 命中率（`hitTokens / promptTokens`，0..1）；未知时为 null。 */
	readonly cachedTokensRate?: number | null;
	/** 分区指纹与字节长度快照，供同分支下一轮 O(1) 比较稳定率。 */
	readonly prefixZones?: CompiledPrefixZones;
	/** 各分区估算 token 数（coldPrefix / chapterArchives / historyBlocks / hotSuffix / contract）。 */
	readonly zoneTokens?: CompiledZoneTokens;
}

export interface TurnTraceStructuredOutput {
	readonly mode: StructuredOutputMode;
	readonly acceptedStateUpdates: number;
	readonly acceptedNotes: number;
	readonly issues: readonly StructuredOutputIssue[];
}

function computeCachedTokensRate(usage: LlmUsage): number | null {
	if (
		usage.cachedTokens === null ||
		usage.promptTokens === null ||
		usage.promptTokens <= 0
	) {
		return null;
	}
	return Math.min(1, Math.max(0, usage.cachedTokens / usage.promptTokens));
}

/** 把本轮渠道用量、可选编译缓存元信息与同分支上一轮缓存统计换成 Trace 里的双口径缓存统计。 */
export function cacheTraceFromUsage(
	usage: LlmUsage,
	compiled?: CompiledCacheMeta | null,
	previous?: TurnTraceCache | null,
): TurnTraceCache {
	const cachedTokensRate = computeCachedTokensRate(usage);
	if (compiled === undefined || compiled === null) {
		return {
			hitTokens: usage.cachedTokens,
			promptTokens: usage.promptTokens,
			source: usage.cachedTokens === null ? "none" : "channel",
			cachedTokensRate,
		};
	}
	const stability =
		compiled.prefixZones === undefined
			? null
			: comparePrefixStability(
					previous?.prefixZones ?? null,
					compiled.prefixZones,
					compiled.degraded,
					compiled.breakFloor,
				);
	return {
		hitTokens: usage.cachedTokens,
		promptTokens: usage.promptTokens,
		source: usage.cachedTokens === null ? "none" : "channel",
		degraded: compiled.degraded,
		degradationReason: compiled.degradationReason,
		breakFloor: compiled.breakFloor,
		coldPrefixHash: compiled.coldPrefixHash,
		cachedTokensRate,
		...(compiled.prefixBytes === undefined
			? {}
			: { prefixBytes: compiled.prefixBytes }),
		...(compiled.prefixZones === undefined
			? {}
			: { prefixZones: compiled.prefixZones }),
		...(compiled.zoneTokens === undefined
			? {}
			: { zoneTokens: compiled.zoneTokens }),
		...(stability === null
			? {}
			: {
					previousPrefixBytes: stability.previousPrefixBytes,
					stablePrefixBytes: stability.stablePrefixBytes,
					prefixStabilityRate: stability.prefixStabilityRate,
					prefixStable: stability.prefixStable,
					prefixRebuildReason: stability.prefixRebuildReason,
				}),
	};
}

export interface TurnTraceToolCall {
	readonly name: string;
	readonly ok: boolean;
	/** 失败原因；成功时为 null。 */
	readonly error: string | null;
	/** 本次调用的权限级别；未注册的工具为 null。 */
	readonly permission: ToolPermission | null;
}

/** 文本协议里被拒绝、没有执行的工具调用。 */
export interface TurnTraceToolRejection {
	readonly name: string;
	readonly reason: string;
}

export interface TurnTraceTools {
	/** 工具调用使用的传输方式：原生函数调用或文本协议。 */
	readonly transport: LlmToolTransport;
	/** 实际执行工具的轮数。 */
	readonly rounds: number;
	/** 快回合每轮读取工具的软上限；深回合按工具调用总次数收束。 */
	readonly maxRounds: number;
	/** 模型在软上限处仍请求工具，本轮按上限收束。 */
	readonly capped: boolean;
	/** 每次工具调用的结果与权限级别，按调用顺序；参数非法的调用也记录。 */
	readonly calls: readonly TurnTraceToolCall[];
	/** 被拒绝、没有执行的工具调用；只记录未知工具名。 */
	readonly rejected: readonly TurnTraceToolRejection[];
}

export interface TurnTraceImages {
	/** 本楼接受的出图登记数。 */
	readonly accepted: number;
	/** 被拒绝的 illustrate 调用原因，按调用顺序。 */
	readonly rejected: readonly string[];
}

export interface TurnTraceTiming {
	/** 第一个正文增量到达的毫秒数；没有正文时为 null。 */
	readonly firstTokenMs: number | null;
	readonly durationMs: number;
}

/** 深回合的收束原因；快回合不写这一段。 */
export const DEEP_TURN_STOP_REASONS = [
	"completed",
	"max_tool_calls",
	"timeout",
	"aborted",
	"error",
] as const;

export type DeepTurnStopReason = (typeof DEEP_TURN_STOP_REASONS)[number];

const DEEP_TURN_STOP_REASON_SET: ReadonlySet<string> = new Set(
	DEEP_TURN_STOP_REASONS,
);

export function isDeepTurnStopReason(
	value: unknown,
): value is DeepTurnStopReason {
	return typeof value === "string" && DEEP_TURN_STOP_REASON_SET.has(value);
}

/** 深回合每次请求前对工具往返做的成对省略。 */
export interface TurnTraceDeepContextOmitted {
	/** 省略的工具往返对数。 */
	readonly pairs: number;
	/** 省略的消息条数。 */
	readonly messages: number;
	/** 省略消息的估算 token 数。 */
	readonly tokens: number;
	readonly reason: "context_limit";
}

/** 深回合的防失控上限与运行结果；快回合为 null。 */
export interface TurnTraceDeep {
	readonly maxToolCalls: number;
	readonly maxDurationMs: number;
	/** 实际执行的工具调用次数。 */
	readonly toolCallCount: number;
	readonly durationMs: number;
	readonly stopReason: DeepTurnStopReason;
	/** 楼层怎么来的：模型调用提交工具、运行结束自动提交，或没有提交。 */
	readonly commit: "tool" | "auto" | "none";
	/** 正常结束但没有调用提交工具时记为 missing_commit；其余为 null。 */
	readonly drift: "missing_commit" | null;
	/** 工具往返的成对省略；没有省略时不写这一段。 */
	readonly contextOmitted?: TurnTraceDeepContextOmitted;
}

/** 本轮对应的运行日志；快回合不写运行表，为 null。 */
export interface TurnTraceRun {
	readonly runId: string;
	/** 运行结束时的状态。 */
	readonly status: TurnRunStatus;
	/** 这次运行写入的事件条数。 */
	readonly eventCount: number;
}

/** 一轮生成的完整记录，按楼层节点存放。 */
export interface TurnTrace {
	readonly storyId: string;
	readonly nodeId: string;
	readonly parentNodeId: string | null;
	readonly templateId: string;
	/** 本轮的回合模式；由玩家选择，程序不自动切换。 */
	readonly turnMode: TurnMode;
	/** 规划写法走过的阶段；其余写法没有这个字段。 */
	readonly plan?: {
		readonly prepared: boolean;
		/** 程序规定的阶段顺序；数量有上限。 */
		readonly schedule: readonly string[];
		readonly phases: readonly {
			readonly name: string;
			readonly durationMs: number;
			readonly promptTokens: number | null;
			readonly completionTokens: number | null;
		}[];
	};
	/** 本轮的对话档位：native 使用全部槽位，naive 是 B0 基线。 */
	readonly profile: ChatProfile;
	/**
	 * 本轮是带原因的重写时，玩家给出的原因；其余情况为 null 或缺省。
	 * 原因同时写进偏好信号与用户意志。
	 */
	readonly rerollReason?: RerollReason | null;
	readonly createdAt: string;
	readonly context: ContextTrace;
	/** 实际生效的段落排布；自定义模板记 `custom`。旧 Trace 没有这个字段。 */
	readonly layout?: ContextLayoutKind;
	/** 模板里的片段 id，按生效顺序排列。旧 Trace 没有这个字段。 */
	readonly segmentOrder?: readonly string[];
	readonly llm: TurnTraceLlm;
	/** 本轮请求的缓存统计；旧 Trace 没有这个字段。 */
	readonly cache?: TurnTraceCache;
	readonly tools: TurnTraceTools;
	readonly structured: TurnTraceStructuredOutput;
	readonly images?: TurnTraceImages;
	readonly timing: TurnTraceTiming;
	/** 深回合的上限与收束原因；快回合为 null。 */
	readonly deep: TurnTraceDeep | null;
	/** 本轮运行日志；快回合为 null。 */
	readonly run: TurnTraceRun | null;
	/**
	 * 回合内钩子的耗时与跳过原因；没有被计时的钩子时没有这个字段。
	 * 超时跳过的提供者按缺失槽位处理，回合继续。
	 */
	readonly hooks?: readonly TurnHookTraceEntry[];
	/** 本轮被 0-LLM 数值护栏自动钳制的台账写入；未触发时省略。 */
	readonly ledgerClamps?: readonly LedgerNumericClampEvent[];
}
