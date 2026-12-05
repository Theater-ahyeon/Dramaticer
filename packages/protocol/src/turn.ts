import type {
	BlockDisplayStrategy,
	DirectorPush,
	FeatureSwitchOverrides,
	LlmUsage,
	NodeTurnKind,
	ParsedContent,
	PlotNote,
	RerollReason,
	StateDiff,
	TimelineNode,
	TurnTrace,
} from "@dramaticer/core";
import type { ApiErrorBody } from "./errors.js";
import type { WritingMode } from "./settings.js";

export type { TurnTrace };

export interface TurnRequest {
	readonly text: string;
	/** 可选导演批注（IC+OOC 附注或纯 OOC 导演推进）。 */
	readonly oocDirective?: string;
	/** 可选楼层交互类型（`normal` 或纯 OOC `director_cue`）。 */
	readonly turnKind?: NodeTurnKind;
	/** 单轮模式；省略时使用故事设置的 `turnMode`。 */
	readonly mode?: WritingMode;
	/** 单轮推进档位；省略时是常规回合。 */
	readonly push?: DirectorPush;
	/** 本轮临时开关：只影响这一轮，叠在功能页的设置上；省略时按功能页。 */
	readonly features?: FeatureSwitchOverrides;
	/** 乐观锁期望 head 节点 id（不匹配返回 409）。 */
	readonly expectedHeadId?: string | null;
	/** 乐观锁期望 head_revision（不匹配返回 409）。 */
	readonly expectedRevision?: number;
}

/**
 * `POST /api/nodes/:id/regenerate` 的请求体：重 roll 的原因。
 * 原因进入偏好信号、写成一条长期有效的纠正，并作为本次重写的即时指示。
 */
export interface NodeRegenerateRequest {
	readonly reason?: RerollReason;
	readonly expectedHeadId?: string | null;
	readonly expectedRevision?: number;
}

/** SSE 的 event 字段取值；客户端按这些名字分发。 */
export const SSE_EVENT_NAMES = {
	turnStarted: "turn.started",
	textDelta: "text.delta",
	thinkingDelta: "thinking.delta",
	blocksReplace: "blocks.replace",
	toolCall: "tool.call",
	turnProgress: "turn.progress",
	draftReplace: "draft.replace",
	turnSteering: "turn.steering",
	turnCommitted: "turn.committed",
	turnCompleted: "turn.completed",
	turnError: "turn.error",
} as const;

export type SseEventName =
	(typeof SSE_EVENT_NAMES)[keyof typeof SSE_EVENT_NAMES];

export interface TurnStartedPayload {
	readonly storyId: string;
	readonly userNodeId: string;
	/** 深回合的运行 id；快回合没有运行记录，为 null。 */
	readonly runId: string | null;
}

export interface TextDeltaPayload {
	readonly delta: string;
}

export interface ThinkingDeltaPayload {
	readonly delta: string;
}

export interface DisplayedText {
	readonly kind: "text";
	readonly text: string;
}

/** 可以 JSON 传输的块：解析时的注册表定义换成只看显示的字段。 */
export interface DisplayedBlock {
	readonly kind: "block";
	readonly name: string;
	readonly complete: boolean;
	readonly raw: string;
	readonly content: readonly DisplayedContent[];
	/** 块注册表给出的显示策略；没有策略时为 null，界面按原文显示。 */
	readonly display: BlockDisplayStrategy | null;
}

export type DisplayedContent = DisplayedText | DisplayedBlock;

/** 把解析结果摊平成显示载荷；块注册表在解析时已经挂到 `type` 上。 */
export function toDisplayedBlocks(
	items: readonly ParsedContent[],
): readonly DisplayedContent[] {
	return items.map((item): DisplayedContent => {
		if (item.kind === "text") return { kind: "text", text: item.text };
		return {
			kind: "block",
			name: item.name,
			complete: item.complete,
			raw: item.raw,
			content: toDisplayedBlocks(item.content),
			display: item.type.display,
		};
	});
}

export interface BlocksReplacePayload {
	readonly blocks: readonly DisplayedContent[];
}

export interface ToolCallPayload {
	readonly name: string;
	readonly ok: boolean;
}

/** 深回合执行工具前的阶段提示；同一阶段连续调用只发一次。 */
export interface TurnProgressPayload {
	readonly phase: string;
	readonly detail: string;
}

/** 深回合草稿整份替换后的快照；提交前不会写成楼层。 */
export interface DraftReplacePayload {
	readonly text: string;
	readonly version: number;
}

/** `POST /api/stories/:id/turns/:runId/steering` 的请求体。 */
export interface TurnSteeringRequest {
	readonly text: string;
}

export interface TurnSteeringAcceptedView {
	readonly runId: string;
}

/** 运行中接受的追加要求回显；不写楼层，只影响后续步骤。 */
export interface TurnSteeringPayload {
	readonly runId: string;
	readonly text: string;
}

/** 草稿提交为助手楼层：模型调用提交工具，或运行结束自动提交。 */
export interface TurnCommittedPayload {
	readonly storyId: string;
	readonly runId: string;
	readonly nodeId: string;
	readonly blocks: readonly DisplayedContent[];
	readonly commit: "tool" | "auto";
}

export interface TurnCompletedPayload {
	readonly storyId: string;
	readonly userNode: TimelineNode;
	readonly node: TimelineNode;
	readonly blocks: readonly DisplayedContent[];
	readonly stateDiffs: readonly StateDiff[];
	readonly plotNotes: readonly PlotNote[];
	readonly usage: LlmUsage;
	readonly trace: TurnTrace;
	readonly firstTokenMs: number | null;
}

export type TurnErrorPayload = ApiErrorBody;

export interface SseEventMap {
	"turn.started": TurnStartedPayload;
	"text.delta": TextDeltaPayload;
	"thinking.delta": ThinkingDeltaPayload;
	"blocks.replace": BlocksReplacePayload;
	"tool.call": ToolCallPayload;
	"turn.progress": TurnProgressPayload;
	"draft.replace": DraftReplacePayload;
	"turn.steering": TurnSteeringPayload;
	"turn.committed": TurnCommittedPayload;
	"turn.completed": TurnCompletedPayload;
	"turn.error": TurnErrorPayload;
}

/** 一帧 SSE：event 字段与解析后的 JSON 数据。 */
export type SseEvent = {
	[N in SseEventName]: { readonly event: N; readonly data: SseEventMap[N] };
}[SseEventName];
