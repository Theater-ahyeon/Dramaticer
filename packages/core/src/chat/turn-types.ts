import type { ParsedContent } from "../blocks/types.js";
import type { ContextSlotProviders } from "../context/assembler.js";
import type { ContextTemplate } from "../context/template.js";
import type { DirectorPush } from "../direction/lines.js";
import type { HeadCasGuard, NodeTurnKind } from "../domain/cas.js";
import type { TransportRewriter } from "../domain/compiled-turn.js";
import type {
	StoryAfterTurnHook,
	StoryTurnCommitHook,
	WorldSchemaAndGuard,
} from "../domain/host-extensions.js";
import type { DeepToolDefinition, ToolPhase } from "../domain/tools.js";
import type { LlmToolTransport } from "../llm/channels.js";
import type { EmbeddingClient } from "../llm/embeddings.js";
import type { RerankClient } from "../llm/rerank.js";
import { DEFAULT_TRUNCATION_TERMINATORS } from "../llm/truncation.js";
import type { LlmReasoningLevel, LlmStreamingClient } from "../llm/types.js";
import type { PlotNote } from "../memory/plot-note.js";
import type { ReconcileRollingArchiveResult } from "../memory/rolling-archive.js";
import type { CodexSlotRenderResult } from "../memory/world-codex.js";
import type { RerollReason } from "../preferences/reroll.js";
import type { FeatureSwitchOverrides } from "../settings/features.js";
import type { StoryStore } from "../store/story-store.js";
import type {
	StructuredOutputCollection,
	StructuredOutputMode,
} from "../structured/types.js";
import type { StateDiff, TimelineNode } from "../timeline.js";
import type { ToolProgressEvent } from "../tools/registry.js";
import type { TurnTrace } from "../trace.js";
import type { TurnDraftSnapshot } from "./draft.js";
import type { ModelTurnResult } from "./executor.js";
import type { TurnStartedInfo } from "./guidance.js";
import type { TurnMode } from "./mode.js";
import type { ChatProfile } from "./profile.js";

export interface TurnAssemblyCache {
	readonly reconciledByKey: Map<string, ReconcileRollingArchiveResult>;
	readonly historyWindowNodeIdsByNodeId: Map<string, ReadonlySet<string>>;
	readonly renderedHistoryNodeIdsByNodeId: Map<string, ReadonlySet<string>>;
	readonly codexSceneL1ByNodeId: Map<string, CodexSlotRenderResult | null>;
}

export interface ChatTurnOptions {
	readonly store: StoryStore;
	readonly client: LlmStreamingClient;
	readonly storyId: string;
	readonly userText: string;
	/** 可选本轮导演批注（IC+OOC 附注或纯 OOC 导演推进）。 */
	readonly oocDirective?: string | null;
	/** 可选楼层交互类型（默认为 `normal`）。 */
	readonly turnKind?: NodeTurnKind;
	readonly template: ContextTemplate;
	readonly providers?: ContextSlotProviders;
	/** 故事级显式原样终态序列化器（启用时强制标 cache-degraded，替代已废除的 request.rewrite）。 */
	readonly transportRewriter?: TransportRewriter | null;
	readonly transportRewriterPlugin?: string;
	readonly rewriterBudgetMs?: number;
	readonly worldGuards?: readonly WorldSchemaAndGuard[];
	readonly afterTurnHooks?: readonly StoryAfterTurnHook[];
	/** 插件注册的按阶段工具列表；默认按 fast/deep 并入模型可用工具。 */
	readonly pluginTools?: Readonly<
		Record<ToolPhase, readonly DeepToolDefinition[]>
	>;
	/** 插件注册的未启用工具声明；用于在调用时给出明确禁用原因。 */
	readonly disabledPluginTools?: Readonly<
		Record<ToolPhase, readonly DeepToolDefinition[]>
	>;
	/** 插件注册的楼层提交/场景观察扩展钩子。 */
	readonly turnCommitHooks?: readonly StoryTurnCommitHook<StoryStore>[];
	/** 可选尾预填充文本，按渠道 supportsPrefill 透传或回落。 */
	readonly assistantPrefill?: string | null;
	readonly supportsPrefill?: boolean;
	readonly prefillFallback?: "omit" | "nudge";
	/** 回合钩子的时间预算；不设置时使用默认值。 */
	readonly hookBudgetMs?: number;
	readonly budgetTokens: number;
	readonly structuredOutput: StructuredOutputMode;
	/** 工具调用传输；不设置时走原生函数调用。 */
	readonly toolTransport?: LlmToolTransport | null;
	/** 有 embedding 客户端时 memory_search 启用向量路。 */
	readonly embedder?: EmbeddingClient | null;
	/** memory_search 的融合后重排序客户端。 */
	readonly reranker?: RerankClient | null;
	/** 知情者视角；不设置时读取工具返回全知结果。 */
	readonly viewpoint?: string | null;
	/** 单轮模式；不设置时使用故事设置里的锁定值。 */
	readonly turnMode?: TurnMode | null;
	/** 对话档位；不设置时是 native。naive 不提供读写工具，也不写台账。 */
	readonly profile?: ChatProfile;
	/** 读取工具软上限；不设置时使用故事设置。 */
	readonly maxReadRounds?: number | null;
	/** 单轮推进档位；规划准备按它取对应的备稿。 */
	readonly directorPush?: DirectorPush | null;
	/** 本轮临时开关：只影响这一轮，叠在功能页的设置上（DESIGN §22）。 */
	readonly featureOverrides?: FeatureSwitchOverrides | null;
	/** 故事作用域已解析启用的插件集合（用于按插件能力过滤可用工具）。 */
	readonly activePluginIds?: ReadonlySet<string> | null;
	readonly model?: string;
	readonly maxTokens?: number;
	readonly temperature?: number;
	/** 采样种子；评测用它区分两次同配置生成。 */
	readonly seed?: number;
	readonly reasoning?: LlmReasoningLevel;
	readonly signal?: AbortSignal;
	readonly onTextDelta?: (
		delta: string,
		snapshot: readonly ParsedContent[],
	) => void;
	readonly onThinkingDelta?: (delta: string) => void;
	/** 每次读取工具执行后回调，服务端用它转发 SSE 事件。 */
	readonly onToolCall?: (call: {
		readonly name: string;
		readonly ok: boolean;
	}) => void;
	/** 工具执行前的进度阶段；同一阶段连续调用只回调一次。 */
	readonly onToolProgress?: (event: ToolProgressEvent) => void;
	/** 深回合草稿整份替换后的快照；服务端用它发 SSE。 */
	readonly onDraftReplace?: (draft: TurnDraftSnapshot) => void;
	/** 运行开始后、第一次模型请求前的启动信息；快回合没有运行句柄。 */
	readonly onTurnStarted?: (started: TurnStartedInfo) => void;
	readonly now?: () => number;
}

export interface GenerateAssistantTurnOptions
	extends Omit<ChatTurnOptions, "userText"> {
	readonly userNodeId: string;
	/** 重新生成时被放弃的助手楼层；不设置时是普通生成，不写偏好记录。 */
	readonly swipeFromNodeId?: string | null;
	/**
	 * 重 roll 的原因；只与被放弃楼层一起使用。原因进入偏好信号的载荷、
	 * 写成一条长期有效的纠正，并作为本次重写的即时指示。
	 */
	readonly rerollReason?: RerollReason | null;
	/** 可选头指针 CAS 护栏；在写助手楼层提交时原子校验。 */
	readonly cas?: HeadCasGuard;
}

export interface RegenerateAssistantTurnOptions
	extends Omit<GenerateAssistantTurnOptions, "userNodeId" | "swipeFromNodeId"> {
	readonly assistantNodeId: string;
}

export interface ChatTurnResult {
	readonly userNode: TimelineNode;
	readonly node: TimelineNode;
	readonly stateDiffs: readonly StateDiff[];
	readonly plotNotes: readonly PlotNote[];
	readonly structured: StructuredOutputCollection;
	readonly blocks: readonly ParsedContent[];
	readonly reasoning: string;
	readonly trace: TurnTrace;
}

/** 正文里需要成对闭合的写入标签；续写与截断检测共用。 */
export const WRITE_BLOCK_TAGS = ["state_update", "plot_note"] as const;

/**
 * 截断检测口径：未闭合的写入标签、没有以结束字符收尾的正文都算截断；
 * 以完整标签收尾的回复不算突然中断。
 */
export const TRUNCATION_OPTIONS = {
	expectedTags: WRITE_BLOCK_TAGS,
	terminators: `${DEFAULT_TRUNCATION_TERMINATORS}>`,
	detectAbruptEnd: true,
} as const;

export interface ResolvedDeepTurnSettings {
	readonly maxToolCalls: number;
	readonly maxDurationMs: number;
	readonly contextTokenLimit: number;
	readonly recentToolSteps: number;
	/** 模板放开的工具名；null 表示注册表里的全部工具。 */
	readonly tools: readonly string[] | null;
	/** 是否放开导演手记；模板缺省为 true。 */
	readonly notesEnabled: boolean;
}

export interface ResolvedFastTurnMode {
	readonly mode: "fast";
	readonly maxReadRounds: number;
	readonly deep: null;
}

export interface ResolvedDeepTurnMode {
	readonly mode: "deep";
	/** 快回合的软上限；深回合不使用它。 */
	readonly maxReadRounds: number;
	readonly deep: ResolvedDeepTurnSettings;
}

export type ResolvedTurnMode = ResolvedFastTurnMode | ResolvedDeepTurnMode;

/**
 * 深回合在达到上限、超时或没有任何正文时结束，又没有提交草稿：
 * 运行记为失败，不写助手楼层，head 停在用户楼层。
 */
export class DeepTurnWithoutCommitError extends Error {
	readonly runId: string;
	readonly reason: ModelTurnResult["stopReason"];

	constructor(
		message: string,
		runId: string,
		reason: ModelTurnResult["stopReason"],
	) {
		super(message);
		this.name = "DeepTurnWithoutCommitError";
		this.runId = runId;
		this.reason = reason;
	}
}
