import type {
	BlueprintDiff,
	BlueprintEntry,
	BlueprintHiddenCounts,
	BlueprintSource,
	BlueprintSpoilerMode,
	BlueprintSuggestion,
	BlueprintSuggestionOperation,
	BlueprintSuggestionRequest,
	BlueprintSuggestionStatus,
	ContextBlockZone,
	ContextBreakdownCategory,
	ContextDetailBlock,
	ContextDetailBlockMessage,
	ContextDetailCategory,
	ContextDetailCategoryItem,
	ContextDetailDroppedItem,
	ContextDetailSkippedItem,
	ContextReinjectEntry,
	DirectorCandidateAction,
	DirectorConfig,
	DirectorLine,
	DirectorLineKind,
	DirectorMechanismRecord,
	DirectorMode,
	DirectorPlan,
	Entity,
	ImportEntryKind,
	ImportMode,
	JsonObject,
	JsonValue,
	LedgerChangeCard,
	LedgerChangeCardDiff,
	LedgerClue,
	LedgerFact,
	LedgerNumericBound,
	LoreEntry,
	MemoryEvent,
	MemoryPref,
	MemoryRecord,
	MemorySecret,
	MemoryStateItem,
	MemoryTimelineScene,
	MilestoneDeviation,
	NodeContextCacheSummary,
	NodeContextDetail,
	NodeRewriteMode,
	NodeRewriteRange,
	NotebookPage,
	NotebookVersion,
	OpeningCandidateRecord,
	OpeningCandidateStatus,
	PlayerEdit,
	PlayerEditKind,
	PreferenceEvent,
	SceneCard,
	SceneCardActor,
	SceneControl,
	ScenePace,
	SceneSegment,
	SecretAcquisition,
	SerialBookExport,
	SerialView,
	StateDiff,
	StoryBlueprintRecord,
	Summary,
	TimelineNode,
	TurnRunEvent,
	TurnRunRecord,
	TurnTrace,
	WikiPage,
} from "@dramaticer/core";
import type { WritingMode } from "./settings.js";
import type { StoryPath } from "./story.js";

export type {
	BlueprintSuggestionStatus,
	ImportEntryKind,
	ImportMode,
	JsonValue,
	LedgerNumericBound,
	MemorySecret,
	MemoryStateItem,
	NodeRewriteMode,
	NodeRewriteRange,
	NotebookVersion,
	PlayerEdit,
	SecretAcquisition,
};

/** 对某个楼层操作后返回新楼层与操作后的当前路径。 */
export interface NodeActionResult {
	readonly node: TimelineNode;
	readonly path: StoryPath;
}

/** `POST /api/nodes/:id/swipe` 与 `POST /api/nodes/:id/edit` 的请求体。 */
export interface NodeTextRequest {
	readonly text: string;
	readonly expectedHeadId?: string | null;
	readonly expectedRevision?: number;
}

/**
 * `POST /api/nodes/:id/correct` 的请求体：选中的原文、玩家的意见与局部重写模式。
 * 只重写选中的片段或从截断处续写，其余保留正文逐字一致。
 */
export interface NodeCorrectRequest {
	readonly quote: string;
	readonly instruction: string;
	readonly mode?: NodeRewriteMode;
	readonly range?: { readonly start: number; readonly end: number };
	readonly persistWill?: boolean;
	readonly expectedHeadId?: string | null;
	readonly expectedRevision?: number;
}

/**
 * D15 局部改写/截断续写增量操作载荷：只传 `NodeRewriteRange`（`replace` 或 `truncate_continue`），
 * 不回传上下文片段，上下文窗口由服务端直接从 `nodes.raw` 截取。
 */
export interface CorrectionOpDto {
	readonly range: NodeRewriteRange;
	readonly instruction: string;
	readonly persistWill?: boolean;
	readonly expectedHeadId?: string | null;
	readonly expectedRevision?: number;
}

/** `POST /api/nodes/:id/correct` 的响应：新楼层、路径与写进用户意志的 id。 */
export interface NodeCorrectResult {
	readonly node: TimelineNode;
	readonly path: StoryPath;
	readonly beforeNodeId: string;
	readonly mode?: NodeRewriteMode;
	readonly rewriteRange?: NodeRewriteRange;
	readonly replacement: string;
	readonly willId: string | null;
}

/**
 * `POST /api/nodes/:id/scene-control` 的请求体：四种操作各带自己的载荷。
 * `end-scene` 可以附一句备注，`jump-time` 带目标时间，`pace` 带三档之一，`scene-cut` 原子完成切场+可选跳时间+场末复盘入队。
 */
export type SceneControlRequest =
	| { readonly kind: "end-scene"; readonly note?: string }
	| { readonly kind: "jump-time"; readonly time: string }
	| { readonly kind: "pace"; readonly pace: ScenePace }
	| {
			readonly kind: "scene-cut";
			readonly note?: string;
			readonly time?: string;
	  };

/** 场面控制的结果：写入的记录与生效后的场次划分。 */
export interface SceneControlResult {
	readonly control: SceneControl;
	readonly scenes: readonly SceneSegment[];
	/** 调整节奏时是新的导演配置；其余操作为 null。 */
	readonly directorConfig: DirectorConfig | null;
	/** 一键切场时是否已入队后台 `scene_archive` 复盘任务。 */
	readonly sceneArchiveEnqueued?: boolean;
}

/**
 * `POST /api/nodes/:id/choice` 的请求体：只带玩家选中的选项正文。
 * 界面按选项块里的原始行文本发送，不做改写。
 */
export interface NodeChoiceRequest {
	readonly text: string;
}

/** `POST /api/nodes/:id/choice` 的响应：写入后的偏好记录。 */
export interface NodeChoiceResult {
	readonly event: PreferenceEvent;
}

/**
 * `POST /api/nodes/:id/retry` 的请求体：以该用户楼层为父节点重新生成回复。
 * 不写新的用户楼层；`mode` 省略时使用故事设置。
 */
export interface NodeRetryRequest {
	readonly mode?: WritingMode;
}

/** `POST /api/stories/:id/head` 的请求体。 */
export interface SetHeadRequest {
	readonly nodeId: string;
	readonly expectedHeadId?: string | null;
	readonly expectedRevision?: number;
}

/** `GET /api/nodes/:id/ledger`：该楼层的台账快照、事实与本楼 diff。 */
export interface NodeLedgerView {
	readonly nodeId: string;
	readonly storyId: string;
	readonly state: JsonValue;
	readonly facts: readonly LedgerFact[];
	readonly diffs: readonly StateDiff[];
}

/** `GET /api/nodes/:id/events` 的响应；分页参数原样回显。 */
export interface NodeEventsView {
	readonly nodeId: string;
	readonly limit: number;
	readonly offset: number;
	readonly events: readonly MemoryEvent[];
}

/**
 * `GET /api/nodes/:id/run`：运行摘要与按 seq 升序的事件。
 *
 * 楼层存在但没有运行行是合法空状态（快回合与后台生成的楼层不写 `turn_runs`），
 * 因此 `run` 可空、`events` 为空数组；楼层本身不存在仍是 404。
 */
export interface NodeRunView {
	readonly nodeId: string;
	readonly run: TurnRunRecord | null;
	readonly events: readonly TurnRunEvent[];
}

/** `GET /api/nodes/:id/compressions`：覆盖该楼层的记忆压缩记录。 */
export interface NodeCompressionsView {
	readonly nodeId: string;
	readonly compressions: readonly Summary[];
}

/** 盲盒模式下隐去指令与信号之后的导演决策；透明模式就是完整决策。 */
export interface DirectorDecisionView {
	readonly nodeId: string;
	readonly storyId: string;
	readonly directive: string | null;
	readonly mechanisms: readonly DirectorMechanismRecord[];
	/** 盲盒模式不返回。 */
	readonly signals?: JsonObject;
	readonly createdAt: string;
}

/**
 * `GET /api/nodes/:id/director`：该楼层的导演决策，没有评估过时为 null。
 * `mode` 是故事当前的导演模式；盲盒只返回机制触发状态。
 */
export interface NodeDirectorView {
	readonly nodeId: string;
	readonly mode: DirectorMode;
	readonly decision: DirectorDecisionView | null;
}

/**
 * `GET /api/nodes/:id/actions`：该楼层在间隙里准备好的候选行动。
 * 4 条行动在前、1 条场景变化在后；候选只供读取，不自动发送。
 */
export interface NodeActionsView {
	readonly nodeId: string;
	readonly actions: readonly DirectorCandidateAction[];
}

/** `GET /api/stories/:id/clues`：当前 head 路径上尚未兑现的线索。 */
export interface StoryCluesView {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly clues: readonly LedgerClue[];
}

/** `POST /api/clues/:id/fulfill` 的请求体；线索本身不记录所属故事。 */
export interface FulfillClueRequest {
	readonly storyId: string;
}

export interface FulfillClueResult {
	readonly storyId: string;
	readonly clueId: string;
	readonly headNodeId: string;
	readonly diffs: readonly StateDiff[];
}

export interface StoryEntitiesView {
	readonly storyId: string;
	readonly entities: readonly Entity[];
}

export interface StoryLoreView {
	readonly storyId: string;
	readonly entries: readonly LoreEntry[];
}

/** `GET /api/stories/:id/proposals`；`status` 为 `all` 时不过滤。 */
export interface StoryProposalsView {
	readonly storyId: string;
	readonly status: string;
	readonly proposals: readonly LedgerChangeCard[];
}

/** `POST /api/stories/:id/proposals` 的请求体：玩家直接编辑台账。 */
export interface StoryProposalCreateRequest {
	/** 修改说明；批准时同时记入用户意志。 */
	readonly text: string;
	readonly diffs: readonly LedgerChangeCardDiff[];
}

/** `POST /api/stories/:id/proposals` 的结果：待定卡与当前 head 的台账快照。 */
export interface StoryProposalCreateResult {
	readonly card: LedgerChangeCard;
	readonly ledger: NodeLedgerView | null;
}

/** 变更卡可以执行的三个动作。 */
export const PROPOSAL_DECISION_ACTIONS = [
	"approve",
	"reject",
	"rollback",
] as const;
export type ProposalDecisionAction = (typeof PROPOSAL_DECISION_ACTIONS)[number];

export function isProposalDecisionAction(
	value: unknown,
): value is ProposalDecisionAction {
	return (
		typeof value === "string" &&
		(PROPOSAL_DECISION_ACTIONS as readonly string[]).includes(value)
	);
}

/**
 * `POST /api/proposals/:id/approve|reject|rollback` 的结果：更新后的卡片，
 * 以及卡片所属故事当前 head 的台账快照；故事没有楼层时为 null。
 */
export interface ProposalDecisionResult {
	readonly card: LedgerChangeCard;
	readonly ledger: NodeLedgerView | null;
}

export interface StoryOpeningsView {
	readonly storyId: string;
	readonly status: OpeningCandidateStatus | "all";
	readonly candidates: readonly OpeningCandidateRecord[];
	/** 当前是否确有待执行或运行中的开局候选生成任务。 */
	readonly generating?: boolean;
}

/** `POST /api/stories/:id/openings/generate` 的结果；任务立即返回，生成在后台执行。 */
export interface StoryOpeningGenerateResult {
	readonly storyId: string;
	readonly jobId: number;
	readonly kind: string;
}

/** `GET` 与 `PUT /api/stories/:id/director/plan` 的载荷。 */
export interface StoryDirectorPlanView {
	readonly storyId: string;
	readonly plan: DirectorPlan;
}

/** `PUT /api/stories/:id/director/plan` 的请求体；整份替换，来源为玩家。 */
export interface StoryDirectorPlanRequest {
	readonly plan: DirectorPlan;
}

/** 选中开场候选后的结果；候选正文已经成为当前路径的根楼层。 */
export interface StoryOpeningPickResult {
	readonly candidate: OpeningCandidateRecord;
	readonly node: TimelineNode;
	readonly path: StoryPath;
}

/**
 * `GET /api/stories/:id/greetings`：卡里的开场白（开场白与备用开场白）。
 * `atOpening` 为 false 时已经开玩，不能再换；`current` 是当前开场用的第几条。
 */
export interface StoryGreetingsView {
	readonly storyId: string;
	readonly greetings: readonly string[];
	readonly current: number | null;
	readonly atOpening: boolean;
}

/** `POST /api/stories/:id/greetings/:index`：换成这一条开场白后的路径。 */
export interface StoryGreetingUseResult {
	readonly node: TimelineNode;
	readonly path: StoryPath;
}

/**
 * `GET /api/stories/:id/serial`：前情提要、章节目录、人物关系页与时间线
 * 共用的派生视图；查询参数 `nodeId` 省略时取当前 head。
 */
export type StorySerialView = SerialView;

/**
 * `GET /api/stories/:id/serial/export`：按章节目录导出的 Markdown 与
 * 建议的文件名；正文逐字来自楼层原文。
 */
export type StoryBookExport = SerialBookExport;

/** `GET /api/stories/:id/blueprint/suggestions`；`status` 为 `all` 时不过滤。 */
export interface StoryBlueprintSuggestionsView {
	readonly storyId: string;
	readonly status: BlueprintSuggestionStatus | "all";
	readonly suggestions: readonly BlueprintSuggestion[];
}

/**
 * `POST /api/stories/:id/blueprint/suggestions` 的请求体：五个操作之一与
 * 可选的补充说明。登记后由后台任务生成建议，生成时不写蓝图。
 */
export interface StoryBlueprintSuggestionCreateRequest {
	readonly operation: BlueprintSuggestionOperation;
	readonly note?: string;
}

/** 登记建议请求的结果：后台任务已经在队列里，建议随后生成。 */
export interface StoryBlueprintSuggestionCreateResult {
	readonly request: BlueprintSuggestionRequest;
	readonly jobId: number;
}

/** `POST /api/blueprint-suggestions/:id/accept` 的请求体；`nodeId` 省略时取 head。 */
export interface BlueprintSuggestionAcceptRequest {
	readonly nodeId?: string;
}

/** 接受一条建议后的建议、写入楼层的批次与更新后的蓝图。 */
export interface BlueprintSuggestionAcceptResult {
	readonly suggestion: BlueprintSuggestion;
	readonly record: StoryBlueprintRecord;
	readonly blueprint: readonly BlueprintEntry[];
}

/** `POST /api/blueprint-suggestions/:id/reject` 的结果：只改建议状态。 */
export interface BlueprintSuggestionRejectResult {
	readonly suggestion: BlueprintSuggestion;
}

/**
 * `GET /api/stories/:id/blueprint/deviation`：章末里程碑四态；受阻或已不可能
 * 的条目带三个选择。检查是只读派生，不改写蓝图。
 */
export interface StoryBlueprintDeviationView {
	readonly storyId: string;
	/** 检查所在的楼层；故事还没有楼层时为 null。 */
	readonly nodeId: string | null;
	readonly deviations: readonly MilestoneDeviation[];
}

/**
 * `GET /api/stories/:id/blueprint`：给玩家看的蓝图。剧透设置为 `hide` 时
 * AI 补的条目只给条数；`hidden` 为 null 表示这次没有隐藏任何内容。
 */
export interface StoryBlueprintView {
	readonly storyId: string;
	/** 读取所在的楼层；故事还没有楼层时为 null，此时是卡导入的默认蓝图。 */
	readonly nodeId: string | null;
	readonly spoilers: BlueprintSpoilerMode;
	readonly entries: readonly BlueprintEntry[];
	readonly hidden: BlueprintHiddenCounts | null;
}

/**
 * `POST /api/stories/:id/blueprint/edit` 的请求体：写一批修改，或回到某一版。
 * `nodeId` 省略时写到当前 head。
 */
export type StoryBlueprintEditRequest =
	| {
			readonly nodeId?: string;
			readonly diffs: readonly BlueprintDiff[];
	  }
	| {
			readonly nodeId?: string;
			readonly versionNodeId: string;
			readonly versionSeq?: number;
	  };

/** 编辑之后的批次与这个楼层的蓝图。 */
export interface StoryBlueprintEditResult {
	readonly storyId: string;
	readonly nodeId: string;
	readonly record: StoryBlueprintRecord;
	readonly entries: readonly BlueprintEntry[];
}

/** 修改历史里的一版；条目仍然由蓝图接口读取。 */
export interface StoryBlueprintVersionSummary {
	readonly nodeId: string;
	readonly seq: number;
	readonly source: BlueprintSource;
	readonly createdAt: string;
	/** 这一版改了几处。 */
	readonly changes: number;
}

/** `GET /api/stories/:id/blueprint/versions`：当前路径上的修改历史。 */
export interface StoryBlueprintVersionsView {
	readonly storyId: string;
	/** 读取所在的楼层；故事还没有楼层时为 null，此时没有版本。 */
	readonly nodeId: string | null;
	readonly versions: readonly StoryBlueprintVersionSummary[];
}

export type {
	ContextBlockZone,
	ContextDetailBlock,
	ContextDetailBlockMessage,
	ContextDetailCategory,
	ContextDetailCategoryItem,
	ContextDetailDroppedItem,
	ContextDetailSkippedItem,
	NodeContextCacheSummary,
};

/** 一次性上下文再注入队列条目。 */
export type ContextReinjectItem = ContextReinjectEntry;

/** `GET /api/nodes/:id/context-detail`：合并编译区块、分类构成、未带入与未触发条目的完整上下文视图。 */
export type NodeContextDetailView = NodeContextDetail;

/** `POST /api/stories/:id/context/reinject` 的请求体。 */
export interface ContextReinjectRequest {
	readonly label?: string;
	readonly segmentId?: string;
	readonly content?: string;
	readonly source?: string;
}

/** `GET / POST / DELETE /api/stories/:id/context/reinject` 的响应。 */
export interface ContextReinjectQueueView {
	readonly storyId: string;
	readonly items: readonly ContextReinjectItem[];
}

export interface DirectorMutedLineView {
	readonly lineId: string;
	readonly nodeId: string | null;
	readonly createdAt: string;
}

export interface DirectorLineItemView extends DirectorLine {
	readonly pinned: boolean;
	readonly locked: boolean;
	readonly by: "player" | "ai";
	readonly openedDepth: number;
	readonly lastTouchedDepth: number;
	readonly remaining: number | null;
	readonly muted: boolean;
}

export interface DirectorLinesView {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly muted: readonly DirectorMutedLineView[];
	readonly pinned: readonly string[];
	readonly maxOpenPromises: number;
	readonly lines: readonly DirectorLineItemView[];
}

export interface DirectorLineUndoResult extends DirectorLinesView {
	readonly mutedLineId: string;
}

export interface StoryMemorySituationView {
	readonly text: string;
	readonly cardStateful: boolean;
}

export interface StoryMemoryRejectionView {
	readonly id: number;
	readonly nodeId: string | null;
	readonly kind: string;
	readonly text: string;
	readonly reason: string;
	readonly createdAt: string;
}

export interface StoryMemoryView {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly notebook: readonly NotebookPage[];
	readonly pages: readonly WikiPage[];
	readonly situation: StoryMemorySituationView | null;
	readonly state: readonly MemoryStateItem[];
	readonly secrets: readonly MemorySecret[];
	readonly timeline: readonly MemoryTimelineScene[];
	readonly prefs: readonly MemoryPref[];
	readonly rejections: readonly StoryMemoryRejectionView[];
	/** 已有立绘的角色名列表；用于避免前端对无立绘角色发出 404 请求。 */
	readonly portraitNames?: readonly string[];
	readonly editRevision?: number;
	readonly memoryRevision?: number;
}

export interface NotebookHistoryView {
	readonly storyId: string;
	readonly entityId: string;
	readonly versions: readonly NotebookVersion[];
}

export interface NotebookUpdateResponse {
	readonly storyId: string;
	readonly notebook: readonly NotebookPage[];
}

export interface MemoryRecordsView {
	readonly storyId: string;
	readonly records: readonly MemoryRecord[];
}

export interface MemoryEditHistoryView {
	readonly storyId: string;
	readonly kind: PlayerEditKind;
	readonly target: string;
	readonly edits: readonly PlayerEdit[];
	readonly versions: readonly MemoryStateItem["history"][number][];
}

export interface MemoryRecomputeWikiResult {
	readonly ok: true;
	readonly pages: readonly WikiPage[];
	readonly page: WikiPage | null;
}

export interface ContextBreakdownDetailView {
	readonly nodeId: string;
	readonly totalTokens: number;
	readonly budgetTokens: number;
	readonly categories: readonly ContextBreakdownCategory[];
}

export interface ContextBreakdownResponse {
	readonly storyId: string;
	readonly nodeId: string | null;
	readonly breakdown: ContextBreakdownDetailView | null;
	readonly droppedCount: number;
}

export interface StoryDockPresentActorView {
	readonly name: string;
	readonly pageId: string | null;
	readonly want: string | null;
	readonly hides: readonly string[];
	readonly now: readonly {
		readonly target: string;
		readonly path: readonly string[];
		readonly item: string;
		readonly value: JsonValue;
	}[];
}

export interface StoryDockSoonActorView {
	readonly pageId: string;
	readonly name: string;
	readonly floorsAgo: number;
}

export interface StoryDockSceneGoalView {
	readonly nodeId: string;
	readonly present: readonly SceneCardActor[];
	readonly change: string;
	readonly source: string;
	readonly locked: boolean;
}

export interface StoryDockView {
	readonly storyId: string;
	readonly present: readonly StoryDockPresentActorView[];
	readonly secrets: readonly MemorySecret[];
	readonly soon: readonly StoryDockSoonActorView[];
	readonly sceneGoal: StoryDockSceneGoalView | null;
	readonly recap: string | null;
}

export interface StoryLoreCopyEntryView {
	readonly id: string;
	readonly source: string;
	readonly name: string;
	readonly content: string;
	readonly constant: boolean;
	readonly keywords: readonly string[];
	readonly kind: ImportEntryKind;
	readonly tokens: number;
	readonly edited: boolean;
	readonly disabled: boolean;
	readonly locked: boolean;
	readonly memory: boolean;
}

export interface StoryLoreKindCountView {
	readonly kind: ImportEntryKind;
	readonly count: number;
}

export interface StoryLoreCopyView {
	readonly storyId: string;
	readonly cardName: string | null;
	readonly importMode: ImportMode;
	readonly entries: readonly StoryLoreCopyEntryView[];
	readonly kinds: readonly StoryLoreKindCountView[];
	readonly fixedTokens: {
		readonly before: number;
		readonly after: number;
	};
}

export interface StoryLorePreviewView {
	readonly id: string;
	readonly kind: ImportEntryKind;
	readonly constant: boolean;
	readonly keywords: readonly string[];
	readonly condition: string;
	readonly hit: boolean;
	readonly reason: string;
}

export type LoreSimulateMatchKind = "constant" | "index" | "keyword" | "entity";

export interface StoryLoreSimulateRequest {
	readonly text: string;
	readonly includeRecentFloors?: boolean;
	readonly tokenLimit?: number;
}

export interface StoryLoreSimulateHitView {
	readonly id: string;
	readonly name: string;
	readonly kind: ImportEntryKind;
	readonly constant: boolean;
	readonly matchKind: LoreSimulateMatchKind;
	readonly matchedKeywords: readonly string[];
	readonly matchedAliases: readonly string[];
	readonly score: number;
	readonly tokens: number;
	readonly budgetDropped: boolean;
	readonly reason: string;
}

export interface StoryLoreSimulateResponse {
	readonly storyId: string;
	readonly importMode: ImportMode;
	readonly totalEntries: number;
	readonly activeEntries: number;
	readonly disabledEntries: number;
	readonly excludedEntries: number;
	readonly scannedRecentFloors: number;
	readonly tokenLimit: number;
	readonly totalTokens: number;
	readonly keptTokens: number;
	readonly droppedCount: number;
	readonly hits: readonly StoryLoreSimulateHitView[];
}

export interface LoreEditHistoryView {
	readonly edits: readonly PlayerEdit[];
}

export interface SceneGoalUpdateResult {
	readonly ok: true;
	readonly sceneGoal: StoryDockSceneGoalView | null;
}

/** `GET / PUT /api/stories/:id/ledger/bounds` 响应体。 */
export interface StoryLedgerBoundsView {
	readonly storyId: string;
	readonly bounds: Readonly<Record<string, LedgerNumericBound>>;
}

/** `PUT /api/stories/:id/ledger/bounds` 请求体。 */
export interface UpdateStoryLedgerBoundsRequest {
	readonly bounds: Readonly<Record<string, LedgerNumericBound>>;
}

/** `POST /api/stories/:id/memory/state` 请求体：就地修改台账状态或解锁。 */
export interface MemoryStateWriteRequest {
	readonly path: readonly string[];
	readonly value?: JsonValue | null;
	readonly locked?: boolean;
	readonly expectedEditRevision?: number;
}

/** `POST /api/stories/:id/memory/rollback` 请求体：按 editId 或目标路径恢复历史取值。 */
export type MemoryRollbackRequest =
	| { readonly editId: number; readonly expectedEditRevision?: number }
	| {
			readonly target: string;
			readonly value?: JsonValue | null;
			readonly expectedEditRevision?: number;
	  };

/** `POST /api/stories/:id/memory/edit` 请求体：编辑或锁定秘密 / 百科 / 场次摘要。 */
export interface MemoryEditRequest {
	readonly kind: PlayerEditKind;
	readonly target: string;
	readonly value?: JsonValue | null;
	readonly locked?: boolean;
	readonly disabled?: boolean;
	readonly reset?: boolean;
	readonly expectedEditRevision?: number;
}

/** `POST /api/stories/:id/memory/knowledge` 请求体：在知情面板或结构对照里按角色或名单增量编辑知情边界。 */
export interface MemoryKnowledgeEditRequest {
	readonly secretId: string;
	readonly who?: string;
	readonly knows?: boolean;
	readonly belief?: string | null;
	readonly knowers?: readonly string[];
	readonly locked?: boolean;
	readonly reset?: boolean;
	readonly expectedEditRevision?: number;
}

/** `POST /api/stories/:id/director/line` 请求体：修改、锁定或置顶一条剧情线。 */
export interface DirectorLineEditRequest {
	readonly id?: string;
	readonly line?: DirectorLine;
	readonly locked?: boolean;
	readonly disabled?: boolean;
	readonly pin?: string;
	readonly expectedEditRevision?: number;
}
