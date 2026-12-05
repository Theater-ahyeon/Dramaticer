import type { HistoryViewTrace } from "./blocks.js";
import type {
	CompiledChapterArchive,
	CompiledHistoryBlock,
} from "./compiled-turn.js";
import type {
	ContextMessage,
	ContextSegment,
	ContextSlotName,
} from "./context.js";
import type { TurnHookTraceEntry } from "./extensions.js";
import type { RetrievalHit, RetrievalRouteRanking } from "./retrieval.js";

/** 槽位内容里需要随上下文包复核的引用。 */
export interface ContextSlotReferences {
	/** 实际注入的世界书条目 id；被删除后旧包不再复用。 */
	readonly loreEntryIds?: readonly string[];
	/** 实际注入的现场分析所在楼层；不在当前路径上时旧包不再复用。 */
	readonly sceneAnalysisNodeId?: string | null;
}

export interface ContextSlotContent {
	readonly messages: readonly ContextMessage[];
	/**
	 * 追加到最后一条 user 消息末尾的文本，不产生独立消息。
	 * 预算按 suffix 自己的 token 计算，裁剪时整段一起丢弃；原文不改写。
	 */
	readonly suffix?: string;
	/** 写进 Trace 的来源描述，例如"世界书：2 条常驻、3 条检索"。 */
	readonly source: string;
	/** 这一类内容逐条的来源对象；没有逐条来源的槽位不产生这个字段。 */
	readonly items?: readonly ContextTraceItem[];
	/** 历史槽位的块视图统计；其它槽位不产生这个字段。 */
	readonly history?: HistoryViewTrace;
	/** 历史槽位的节点级派生视图块（含 viewCacheKey），供 CompiledTurnIR 直接承接。 */
	readonly historyBlocks?: readonly CompiledHistoryBlock[];
	/** 摘要槽位的结构化章摘要块，供 CompiledTurnIR 直接承接。 */
	readonly chapterArchives?: readonly CompiledChapterArchive[];
	/** 记忆检索的每一路名次、融合结果与实际注入的楼层。 */
	readonly retrieval?: ContextRetrievalTrace;
	/** 上下文包需要复核的引用；没有引用的槽位不产生这个字段。 */
	readonly references?: ContextSlotReferences;
}

/**
 * 上下文里一条内容的来源对象。`id` 能直接定位到设定、记录、百科页或状态项；
 * 原文楼、场次与摘要各有自己的定位方式。
 */
export type ContextItemSource =
	| { readonly kind: "lore"; readonly id: string; readonly name: string }
	| {
			readonly kind: "record";
			readonly ids: readonly string[];
			readonly nodeId: string;
			readonly floorNo: number;
	  }
	| { readonly kind: "wiki"; readonly id: string; readonly name: string }
	| { readonly kind: "state"; readonly target: string; readonly label: string }
	| {
			readonly kind: "floor";
			readonly nodeId: string;
			readonly floorNo: number;
	  }
	| { readonly kind: "scene"; readonly nodeId: string }
	| { readonly kind: "summary"; readonly id: string }
	| { readonly kind: "pref"; readonly id: string }
	| { readonly kind: "card"; readonly id: "character" | "persona" }
	| { readonly kind: "outline"; readonly id: string }
	| { readonly kind: "slot"; readonly slot: ContextSlotName }
	| { readonly kind: "segment"; readonly segmentId: string }
	| {
			readonly kind: "extension";
			readonly pluginId: string;
			readonly refType: string;
			readonly refId: string;
			readonly meta?: Readonly<Record<string, string | number | boolean>>;
	  }
	| {
			readonly kind: "codex";
			readonly section: "axiom" | "profile" | "relation" | "thread";
			readonly id: string;
			readonly name: string;
	  };

/** 上下文里一条可单独定位的内容；tokens 由槽位提供者估算。 */
export interface ContextTraceItem {
	readonly label: string;
	readonly tokens: number;
	readonly source: ContextItemSource;
}

/** 一次注入的范围：父段只包含楼层的一部分，整楼是整层原文。 */
export type RetrievalInjectionScope = "segment" | "floor";

export interface RetrievalInjectionTrace {
	readonly nodeId: string;
	readonly kind: RetrievalHit["kind"];
	readonly scope: RetrievalInjectionScope;
	readonly parentOrdinal: number | null;
}

/** 记忆槽位的检索记录：每一路的原始名次、RRF 融合结果与最终进入上下文的楼层。 */
export interface ContextRetrievalTrace {
	readonly routes: readonly RetrievalRouteRanking[];
	readonly hits: readonly RetrievalHit[];
	/** 实际写进上下文消息的楼层 id，按注入顺序；可能少于 `hits`。 */
	readonly injectedNodeIds: readonly string[];
	/** 每次注入的范围；旧 Trace 没有这个字段。 */
	readonly injected?: readonly RetrievalInjectionTrace[];
}

export type ContextTraceStatus =
	| "included"
	| "condition-false"
	| "missing-slot"
	| "budget-dropped";

export interface ContextTraceEntry {
	readonly segmentId: string;
	readonly kind: ContextSegment["kind"];
	readonly slot: ContextSlotName | null;
	readonly source: string;
	readonly priority: number;
	readonly tokens: number;
	readonly status: ContextTraceStatus;
	/** 片段正文摘要（可选，供丢弃分段与回合补充项在详情视图中预览；兼容历史 Trace）。 */
	readonly preview?: string;
	/** 补充项所在分区（可选，供详情视图还原投喂位置）。 */
	readonly zone?: "coldPrefix" | "hotSuffix" | "in-history";
	/** 这一片段里逐条内容的来源对象；旧 Trace 没有这个字段。 */
	readonly items?: readonly ContextTraceItem[];
	/** suffix 实际拼接到最后一条 user 消息时记录；没有玩家消息时槽位记为 missing-slot。 */
	readonly appendedTo?: "last-user";
	/** 历史槽位生效的块视图策略与省略量；没有省略时 omitted 为空。 */
	readonly history?: HistoryViewTrace;
	/** 记忆槽位的检索名次与融合结果；其它槽位不产生这个字段。 */
	readonly retrieval?: ContextRetrievalTrace;
}

export interface ContextTrace {
	readonly budgetTokens: number;
	readonly totalTokens: number;
	/** 按模板顺序列出每一个片段，包括没有进入上下文的部分。 */
	readonly entries: readonly ContextTraceEntry[];
}

export interface AssembledContextSegment {
	readonly segmentId: string;
	readonly kind: ContextSegment["kind"];
	readonly slot: ContextSlotName | null;
	readonly source: string;
	readonly tokens: number;
	readonly messages: readonly ContextMessage[];
	readonly zone?: "hotSuffix";
	readonly historyBlocks?: readonly CompiledHistoryBlock[];
	readonly chapterArchives?: readonly CompiledChapterArchive[];
}

export interface ContextAssemblyReferences {
	readonly loreEntryIds: readonly string[];
	readonly sceneAnalysisNodeId: string | null;
	readonly retrievalNodeIds: readonly string[];
}

export interface AssembledContext {
	/** 按模板顺序拼接；可直接作为 LlmRequest 的 messages。 */
	readonly messages: readonly ContextMessage[];
	readonly segments: readonly AssembledContextSegment[];
	readonly trace: ContextTrace;
	/** 进入上下文的引用；上下文包据此复核复用是否仍然有效。 */
	readonly references: ContextAssemblyReferences;
	/** 本次组装的槽位钩子耗时与跳过原因；不写进上下文包。 */
	readonly hooks?: readonly TurnHookTraceEntry[];
}
