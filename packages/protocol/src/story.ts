import type {
	BackgroundBudgetSnapshot,
	BackgroundJobCounts,
	BackgroundJobStatus,
	CardDependencyReport,
	CompiledZoneTokens,
	NodeRewriteRange,
	NodeTurnKind,
	TextAnchorSpan,
	TimelineNode,
	TimelineRole,
} from "@dramaticer/core";
import type { BackgroundHealthView } from "./background.js";
import type { DirectionView } from "./direction.js";
import type { NodeImage } from "./images.js";
import type { ImportAuditWarning } from "./import-audit.js";
import type { StoryDockView, StoryGreetingsView } from "./panels.js";
import type { StoryPluginsView } from "./plugins.js";
import type { SandboxDomainSuggestionView } from "./sandbox-surface.js";
import type {
	StoryFeatureView,
	StorySettings,
	WritingView,
} from "./settings.js";
import type { ActiveTurnStatusView } from "./turn.js";

export type { TextAnchorSpan };

/** 非树写操作（台账、锁、设定、知情编辑）共用的 editRevision 乐观锁护栏（D15/D17）。 */
export interface EditCasGuard {
	readonly expectedEditRevision?: number;
}

/** 故事双轨修订号快照：headRevision 仅追踪楼层树指针，editRevision 追踪非树写操作。 */
export interface StoryRevisionSnapshot {
	readonly headRevision: number;
	readonly editRevision: number;
	readonly memoryRevision?: number;
}

export interface HealthView {
	readonly status: string;
	readonly version: {
		readonly major: number;
		readonly minor: number;
		readonly patch: number;
	};
	readonly schemaVersion: number;
}

export interface ActiveTasksView {
	readonly activeTurnCount: number;
	readonly activeAssistantCount: number;
	readonly activeWorldsmithCount: number;
}

/** 故事来源类型（供书架来源筛选与轻标示）。 */
export type StorySourceKind = "card" | "canon" | "worldsmith" | "blank";

/** 故事列表与详情共用的视图；head 为空表示还没有楼层。 */
export interface StoryView {
	readonly id: string;
	readonly title: string;
	/** 当前绑定的角色卡；未绑定时为 null。 */
	readonly cardId?: string | null;
	readonly createdAt: string;
	readonly headNodeId: string | null;
	/** 单调递增的头指针乐观锁版本；写楼/切分支/swipe/编辑可携带校验。 */
	readonly headRevision?: number;
	/** 非树写操作（台账/锁/设定）单调递增修订号，与 headRevision 独立。 */
	readonly editRevision?: number;
	/** 移出书架的时间；未归档时为 null 或省略。 */
	readonly archivedAt?: string | null;
	/** 聚合书架摘要字段（`GET /api/stories` 单次返回，消除 N+1 概览请求风暴）。 */
	readonly floors?: number;
	readonly chapter?: number;
	readonly lines?: number;
	readonly openPromises?: number;
	readonly recap?: string;
	readonly updatedAt?: string | null;
	readonly tags?: readonly string[];
	readonly pinned?: boolean;
	readonly sourceKind?: StorySourceKind;
	readonly hasCardFrontend?: boolean;
	readonly forkedFromTitle?: string | null;
}

export interface StoryProfileUpdateRequest {
	readonly profileId: string | null;
}

export interface StoryProfileUpdateResponse {
	readonly storyId: string;
	readonly profileId: string | null;
}

export interface StoryLoreLibraryLinkView {
	readonly storyId: string;
	readonly libraryId: string;
	readonly enabled: boolean;
	readonly priority: number;
	readonly updatedAt: string;
}

export interface StoryLoreLibraryLinksView {
	readonly storyId: string;
	readonly links: readonly StoryLoreLibraryLinkView[];
}

export interface StoryLoreLibraryLinkUpdateRequest {
	readonly enabled?: boolean;
	readonly priority?: number;
}

export interface StoryTextTransformLinkView {
	readonly storyId: string;
	readonly transformId: string;
	readonly enabled: boolean;
	readonly sortOrder: number;
	readonly updatedAt: string;
}

export interface StoryTextTransformLinksView {
	readonly storyId: string;
	readonly links: readonly StoryTextTransformLinkView[];
}

export interface StoryTextTransformLinkUpdateRequest {
	readonly enabled?: boolean;
	readonly sortOrder?: number;
}

export interface StoryTextTransformReorderRequest {
	readonly transformIds: readonly string[];
}

export interface StoryLoreLibraryLinkUpdateResponse {
	readonly link: StoryLoreLibraryLinkView;
}
export interface StoryTextTransformLinkUpdateResponse {
	readonly link: StoryTextTransformLinkView;
}
export interface StoryLinkDeleteResponse {
	readonly deleted: boolean;
}

/** `PATCH /api/stories/:id/meta` 请求体：持久化书架置顶与自定义标签。 */
export interface UpdateStoryMetaRequest {
	readonly pinned?: boolean;
	readonly tags?: readonly string[];
}

/** `PATCH /api/stories/:id/meta` 响应体。 */
export interface StoryMetaView {
	readonly storyId: string;
	readonly pinned: boolean;
	readonly tags: readonly string[];
}

/** 后台任务最近一次失败；重试中的任务也会出现在这里。 */
export interface StoryJobErrorView {
	readonly jobId: number;
	readonly nodeId: string | null;
	readonly kind: string;
	readonly status: BackgroundJobStatus;
	readonly attempts: number;
	readonly error: string;
	/** 失败时间；重试中的任务还没有最终失败时间时用开始时间或创建时间。 */
	readonly recordedAt: string;
}

/** `GET /api/stories/:id/jobs` 的响应。 */
export interface StoryJobsView {
	readonly storyId: string;
	readonly counts: BackgroundJobCounts;
	/** 按最近一次错误时间倒序，最多 5 条。 */
	readonly recentErrors: readonly StoryJobErrorView[];
	/**
	 * 实际发出的后台模型调用次数，分三类（v5 §3.2 的预算口径）：计入每楼预算的
	 * （局面更新、场末整理、章末清点、预跑）、一次性的导入任务（开局、导入分型、
	 * 角色外观、原著导入）、玩家开的插图。`floors` 是助手楼层数，用来算每楼平均。
	 * `*Tokens` 是对应调用的 token 合计。
	 */
	readonly calls: {
		readonly perFloor: number;
		readonly oneTime: number;
		readonly images: number;
		readonly floors: number;
		readonly perFloorTokens: number;
		readonly oneTimeTokens: number;
	};
	/** I11 后台预算核算：常规 2N 配额、单楼自动重试、三类显式豁免独立记账与延后原因。 */
	readonly budget?: BackgroundBudgetSnapshot;
	/** 嵌入模型漂移或旧库待重建向量数（v91 chunk_vector_meta.stale = 1）。 */
	readonly staleVectorCount?: number;
	/** 最近检测到的漂移旧模型标识（例如 legacy-unknown 或前代模型名）。 */
	readonly driftedEmbeddingModel?: string | null;
}

export interface CreateStoryRequest {
	/** 不提供时由服务端生成。 */
	readonly id?: string;
	readonly title: string;
	/** 可选第 0 楼开场正文；非空时随故事一起原子写入。 */
	readonly openingText?: string;
	readonly personaId?: string;
	readonly persona?: string;
	readonly presetJson?: string;
	readonly presetName?: string;
	readonly presetLibraryId?: string;
	/** 显式设为 `false` 时跳过全局默认写作预设的自动套用。 */
	readonly applyDefaultPreset?: boolean;
}

export interface UpdateStoryRequest {
	readonly title?: string;
}

/** PNG 角色卡：`data` 是不带 data URI 前缀的 base64。 */
export interface PngCharacterCard {
	readonly format: "png";
	readonly data: string;
}

/** JSON 角色卡：`data` 是卡片的 JSON 文本。 */
export interface JsonCharacterCard {
	readonly format: "json";
	readonly data: string;
}

/** CharX V3 ZIP 角色卡：`data` 是不带 data URI 前缀的 base64。 */
export interface CharxCharacterCard {
	readonly format: "charx";
	readonly data: string;
}

export type ImportCharacterCard =
	| PngCharacterCard
	| JsonCharacterCard
	| CharxCharacterCard;

export interface ImportStoryRequest {
	/** 角色卡；当仅向已有故事补充导入外部世界书且 `worlds` 非空时可省略。 */
	readonly card?: ImportCharacterCard;
	/** 外部世界书的 JSON 文本，按数组顺序导入。 */
	readonly worlds?: readonly string[];
}

export interface CreateStoryFromCardRequest
	extends Omit<ImportStoryRequest, "card"> {
	readonly card: ImportCharacterCard;
	/** 不填或为空时取卡片名称。 */
	readonly title?: string;
	readonly personaId?: string;
	readonly persona?: string;
	readonly presetJson?: string;
	readonly presetName?: string;
	readonly presetLibraryId?: string;
	/** 显式设为 `false` 时跳过全局默认写作预设的自动套用。 */
	readonly applyDefaultPreset?: boolean;
}

export interface ImportStoryCounts {
	readonly entities: {
		readonly created: number;
		readonly merged: number;
		readonly aliases: number;
		readonly skipped: number;
	};
	readonly lore: {
		readonly inserted: number;
		readonly existing: number;
		readonly skipped: number;
	};
	readonly events: { readonly inserted: number; readonly updated: number };
	readonly npcAgendas: { readonly inserted: number; readonly updated: number };
	/** 卡片随附的剧情小品；重复导入时整批替换。 */
	readonly bits: { readonly replaced: number };
	/** 卡片声明的检定与资源扣减；重复导入时整批替换。 */
	readonly rules: { readonly replaced: number };
	/** 卡片声明的依赖核对结果；全部满足时 `issues` 为空。 */
	readonly dependencies: CardDependencyReport;
}

export interface ImportedCardFrontendSummary {
	readonly hasFrontend: boolean;
	readonly sandboxEnabled: boolean;
	readonly detectedDomainSuggestions: readonly SandboxDomainSuggestionView[];
}

export interface ImportStoryResult {
	readonly story: StoryView;
	readonly cardName: string;
	readonly settings: StorySettings;
	readonly imported: ImportStoryCounts;
	readonly cardFrontend?: ImportedCardFrontendSummary;
}

export interface ImportChatRequest {
	/** 不填或为空时从导入内容或默认名称推导。 */
	readonly title?: string;
	/** 对话记录文本（JSONL 格式）。 */
	readonly content: string;
	/** 可选叠加的角色卡：补充设定、世界书与卡面，不覆盖对话楼层。 */
	readonly card?: ImportCharacterCard;
	/** 外部世界书 JSON 文本，按数组顺序导入。 */
	readonly worlds?: readonly string[];
	readonly personaId?: string;
	readonly persona?: string;
	readonly presetJson?: string;
	readonly presetName?: string;
	readonly presetLibraryId?: string;
	/** 显式设为 `false` 时跳过全局默认写作预设的自动套用。 */
	readonly applyDefaultPreset?: boolean;
}

export interface ImportStoryPackResult {
	readonly story: StoryView;
	readonly counts: {
		readonly nodes: number;
		readonly entities: number;
		readonly axioms: number;
		readonly rules: number;
		readonly playerEdits: number;
		readonly mediaFiles: number;
	};
}

export interface StoryCardView {
	readonly storyId: string;
	readonly cardId: string | null;
	readonly card: {
		readonly name: string;
		readonly version: string;
		readonly importedAt: string;
		readonly recommendedMode?: string | null;
	} | null;
	readonly recommendedMode: string | null;
}

export interface StoryCardDiffResult {
	readonly storyId: string;
	readonly same: boolean;
	readonly added: readonly string[];
	readonly changed: readonly string[];
	readonly removed: readonly string[];
}

export interface StoryFeatureStatsView {
	readonly storyId: string;
	readonly costs: Readonly<Record<string, number>>;
	readonly uses: Readonly<Record<string, string>>;
}

export interface ImportWritingPresetResult extends WritingView {
	readonly report: {
		readonly inHistory: number;
		readonly unresolvedMacros: number;
		readonly dropped: number;
	};
}

export interface ImportChatResult {
	readonly story: StoryView;
	readonly mainPathNodeIds: readonly string[];
	readonly nodeCount: number;
	readonly stateDiffCount: number;
	readonly authorNoteImported: boolean;
	readonly importedCard?: ImportStoryCounts;
	/** 本次导入中需要告知玩家的调整，完整记录也可在导入体检中查看。 */
	readonly warnings?: readonly ImportAuditWarning[];
}

export interface ExportChatResult {
	readonly storyId: string;
	readonly fileName: string;
	readonly format: "jsonl";
	readonly content: string;
	readonly messageCount: number;
}

/** 楼层用户上传附件视图（图片/音频/文件；图片通过 content-addressed blob 提供）。 */
export interface NodeAttachmentView {
	readonly id: string;
	readonly mediaBlobId: string;
	readonly mimeType: string;
	readonly url: string;
	readonly filename?: string;
}

/** 路径上的一个楼层：原文加附属插图；图片不属于原文。 */
export interface StoryPathNode extends TimelineNode {
	readonly images: readonly NodeImage[];
	/** 用户或楼层关联的多模态附件视图。 */
	readonly attachments?: readonly NodeAttachmentView[];
	/** 同父节点下的兄弟候选总数（含自身）。 */
	readonly candidateCount?: number;
	/** 当前节点在同父兄弟候选中的 1-based 序号（按创建时间升序）。 */
	readonly candidateIndex?: number;
	/** 交互类型：普通对话或纯 OOC 导演提示锚点。 */
	readonly turnKind?: NodeTurnKind;
	/** 附带 OOC 导演批注（绝不进入 nodes.raw）。 */
	readonly oocDirective?: string | null;
	/** 局部重写/截断续写的来源节点 id。 */
	readonly rewriteSourceNodeId?: string | null;
	/** 局部重写/截断续写的字符范围。 */
	readonly rewriteRange?: NodeRewriteRange | null;
}

/** 同一父节点下的单个候选楼层摘要（按需分页加载；冷候选正文默认省略）。 */
export interface FloorCandidate {
	readonly id: string;
	readonly parentId: string | null;
	readonly role: TimelineRole;
	readonly createdAt: string;
	readonly preview: string;
	/** 原文完整字符数（未展开全文时也能显示准确字数）。 */
	readonly charCount?: number;
	/** 仅当 `includeContent=1` 时返回完整正文；冷候选默认省略。 */
	readonly content?: string;
	readonly hasChildren: boolean;
	readonly childCount: number;
	/** 沿该候选分支继续向下延伸时的最深叶节点 id；无子节点时为自身 id。 */
	readonly latestLeafId: string;
	readonly isHead: boolean;
}

/** `GET /api/nodes/:id/candidates` 的分页候选视图。 */
export interface NodeCandidatesView {
	readonly nodeId: string;
	readonly parentId: string | null;
	readonly storyId: string;
	readonly total: number;
	readonly offset: number;
	readonly limit: number;
	readonly candidates: readonly FloorCandidate[];
}

/** 锚点楼层到根节点的路径，按根到当前页最后一个节点的顺序。 */
export interface StoryPath {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly headRevision?: number;
	readonly editRevision?: number;
	readonly nodes: readonly StoryPathNode[];
	/** 当前页之外还有更早的楼层可以继续向上加载。 */
	readonly hasMore: boolean;
	/** 居中跳转旧楼层时，当前页之后还有更新的楼层可回到最新。 */
	readonly hasMoreAfter?: boolean;
	/** 当前页首楼在整条路径上的 1-based 楼层号。 */
	readonly startFloorNo?: number;
}

/** 楼层树里的一个节点；原文只在路径接口里返回。 */
export interface StoryTreeNode {
	readonly id: string;
	readonly parentId: string | null;
	readonly role: TimelineRole;
	readonly createdAt: string;
	/** 原文开头的一小段，供列表显示。 */
	readonly preview: string;
	/** 子节点 id，按创建时间升序。 */
	readonly childIds: readonly string[];
}

export interface StoryTree {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly headRevision?: number;
	readonly editRevision?: number;
	/** 根楼层 id，按创建时间升序。 */
	readonly roots: readonly string[];
	readonly nodes: readonly StoryTreeNode[];
}

/** 单楼双口径缓存摘要（框架可控前缀稳定率 + 实测渠道 cached_tokens 命中率）。 */
export interface FloorCostCacheSummary {
	readonly hitTokens: number | null;
	readonly promptTokens: number | null;
	readonly source: "channel" | "none";
	readonly prefixBytes?: number;
	readonly previousPrefixBytes?: number | null;
	readonly stablePrefixBytes?: number;
	readonly prefixStabilityRate?: number | null;
	readonly prefixRebuildReason?: string | null;
	readonly cachedTokensRate?: number | null;
	readonly degraded?: boolean;
	readonly degradationReason?: string | null;
	readonly breakFloor?: number | null;
	readonly coldPrefixHash?: string | null;
	readonly zoneTokens?: CompiledZoneTokens | null;
}

/** 规划写法单个固定阶段的耗时与用量。 */
export interface FloorCostPlanPhase {
	readonly name: string;
	readonly durationMs: number;
	readonly promptTokens: number | null;
	readonly completionTokens: number | null;
}

/** 规划写法阶段摘要。 */
export interface FloorCostPlanSummary {
	readonly prepared: boolean;
	readonly schedule: readonly string[];
	readonly phases: readonly FloorCostPlanPhase[];
}

/** `/api/stories/:id/floors` 返回的单楼耗时与双口径缓存开销。 */
export interface FloorCost {
	readonly outputLimitReached?: boolean;
	readonly input: number | null;
	readonly output: number | null;
	readonly cached: number | null;
	readonly waitMs: number | null;
	readonly firstTokenMs?: number | null;
	readonly totalMs?: number | null;
	readonly mode: string;
	readonly plan?: FloorCostPlanSummary | null;
	readonly prefixStabilityRate?: number | null;
	readonly stablePrefixBytes?: number;
	readonly prefixBytes?: number;
	readonly previousPrefixBytes?: number | null;
	readonly prefixRebuildReason?: string | null;
	readonly cachedTokensRate?: number | null;
	readonly cache?: FloorCostCacheSummary | null;
}

export interface StoryArchivedView {
	readonly archived: boolean;
}

export interface StoryOverviewView {
	readonly storyId: string;
	readonly floors: number;
	readonly chapter: number;
	readonly lines: number;
	readonly openPromises: number;
	readonly recap: string;
	readonly updatedAt: string | null;
}

export interface FloorNoteView {
	readonly tone: "gold" | "plain";
	readonly title: string;
	readonly text: string;
	readonly undoLineId?: string;
	readonly hintAction?: {
		readonly kind: "suspectedInfoLeak" | "suspectedOoc" | "bannedWords";
		readonly reason: string;
		readonly excerpt?: string;
	};
}

export interface FloorMetaView {
	readonly nodeId: string;
	readonly role: string;
	readonly no: number;
	readonly slate: {
		readonly scene: number;
		readonly present: readonly string[];
		readonly change: string | null;
	} | null;
	readonly notes: readonly FloorNoteView[];
	readonly cost: FloorCost | null;
}

export interface StoryFloorsView {
	readonly storyId?: string;
	readonly headNodeId: string | null;
	readonly floors: readonly FloorMetaView[];
}

export interface VectorRequeueResult {
	readonly storyId: string;
	readonly requeued: number;
	readonly staleVectorCount: number;
	readonly driftedEmbeddingModel: string | null;
}

/** 分叉故事写入 `story_kv["story.fork_origin"]` 的父故事回链视图。 */
export interface StoryForkOriginView {
	readonly storyId: string;
	readonly storyTitle: string;
	readonly nodeId: string;
	readonly floor: number;
	readonly forkedAt: string;
}

/** `POST /api/stories/:id/nodes/:nodeId/fork-story` 请求体。 */
export interface ForkStoryRequest {
	readonly title?: string;
}

/** `POST /api/stories/:id/nodes/:nodeId/fork-story` 响应体。 */
export interface ForkStoryResponse {
	readonly story: StoryView;
	readonly origin: StoryForkOriginView;
	readonly nodeCount: number;
}

/** 单个命名存档点条目。 */
export interface StoryCheckpointView {
	readonly label: string;
	readonly createdAt: string;
}

/** `GET /api/stories/:id/checkpoints` 响应体。 */
export interface StoryCheckpointsView {
	readonly storyId: string;
	readonly checkpoints: Readonly<Record<string, StoryCheckpointView>>;
}

/** `PUT /api/stories/:id/checkpoints` 请求体。 */
export interface UpsertStoryCheckpointRequest {
	readonly nodeId: string;
	readonly label: string;
}

/** `PUT /api/stories/:id/checkpoints` 响应体。 */
export interface UpsertStoryCheckpointResponse {
	readonly storyId: string;
	readonly nodeId: string;
	readonly checkpoint: StoryCheckpointView;
	readonly checkpoints: Readonly<Record<string, StoryCheckpointView>>;
}

/** `DELETE /api/stories/:id/checkpoints` 响应体。 */
export interface DeleteStoryCheckpointResponse {
	readonly storyId: string;
	readonly nodeId: string;
	readonly deleted: boolean;
	readonly checkpoints: Readonly<Record<string, StoryCheckpointView>>;
}

/** `POST /api/stories/demo` 响应体（0-LLM 一键体验示例故事）。 */
export interface CreateDemoStoryResponse {
	readonly story: StoryView;
	readonly counts: {
		readonly floors: number;
		readonly candidates: number;
		readonly entities: number;
		readonly relations: number;
		readonly axioms: number;
		readonly openThreads: number;
		readonly directorLines: number;
		readonly traces: number;
	};
}

/** 服务端实时失效推送事件类型（`GET /api/events` SSE 通道，取代盲目定时轮询）。 */
export type ServerEventKind =
	| "connected"
	| "turn.state"
	| "jobs.updated"
	| "story.updated"
	| "ledger.settled"
	| "channels.updated"
	| "assistant.updated"
	| "worldsmith.updated"
	| "canon.updated";

export type ServerEventVersionKey = Exclude<ServerEventKind, "connected">;

/** `connected` 首帧事件（X7）：下发本次服务进程唯一 bootId 与各事件通道单调版本向量。 */
export interface ServerConnectedEvent {
	readonly kind: "connected";
	readonly bootId: string;
	readonly versions: Readonly<Record<string, number>>;
	readonly storyId?: string | null;
	readonly at: string;
}

/** `ledger.settled` 失效信号（D15）：仅通知台账已落盘，绝不携带引文载荷。 */
export interface LedgerSettledEvent {
	readonly kind: "ledger.settled";
	readonly storyId: string;
	readonly nodeId: string;
	readonly memoryRevision: number;
	readonly at: string;
}

/** `story.updated` 事件携带的故事修订号与当前运行标识。 */
export interface StoryUpdatedPayload {
	readonly kind: "story.updated";
	readonly storyId?: string | null;
	readonly at: string;
	readonly headRevision?: number;
	readonly memoryRevision?: number;
	readonly editRevision?: number;
	readonly activeRunId?: string | null;
}

/** 后台任务状态计数。 */
export interface JobHealthCounts {
	readonly pending: number;
	readonly running: number;
	readonly failed: number;
	readonly done?: number;
}

/** `jobs.updated` 事件携带的后台任务状态计数。 */
export interface JobsUpdatedPayload {
	readonly kind: "jobs.updated";
	readonly storyId?: string | null;
	readonly at: string;
	readonly healthCounts?: JobHealthCounts;
}

/** `GET /api/events` SSE 事件载荷。 */
export interface ServerEventPayload {
	readonly kind: ServerEventKind;
	readonly storyId?: string | null;
	readonly nodeId?: string;
	readonly bootId?: string;
	readonly versions?: Readonly<Record<string, number>>;
	readonly at: string;
	readonly detail?: Readonly<Record<string, unknown>>;
	readonly headRevision?: number;
	readonly memoryRevision?: number;
	readonly editRevision?: number;
	readonly activeRunId?: string | null;
	readonly healthCounts?: JobHealthCounts;
}

/** `GET /api/stories/:id/bootstrap` 附带的助手摘要，供首屏未展开抽屉时水合徽标。 */
export interface StoryAssistantSummaryView {
	readonly running: boolean;
	readonly failed: boolean;
	readonly pendingActions: number;
	readonly conversationId: string | null;
}

/** `GET /api/stories/:id/bootstrap` 单次聚合首屏启动视图（取代 15+ 次并发初始化请求）。 */
export interface StoryBootstrapView {
	readonly story: StoryView;
	readonly path: StoryPath;
	readonly floors: StoryFloorsView;
	readonly activeTurn: ActiveTurnStatusView;
	readonly settings: StorySettings;
	readonly features: StoryFeatureView;
	readonly plugins: StoryPluginsView;
	readonly dock: StoryDockView;
	readonly greetings: StoryGreetingsView;
	readonly direction: DirectionView;
	readonly backgroundHealth: BackgroundHealthView;
	readonly assistantSummary?: StoryAssistantSummaryView;
}

/** `DELETE /api/stories/:id?permanent=true` 返回的整本物理清除结果（ADR-0179）。 */
export interface StoryPurgedView {
	readonly storyId: string;
	readonly purged: true;
	readonly purgedNodes: number;
	readonly removedMediaFiles: number;
	readonly garbageCollectedBlobs: number;
}

/** `POST /api/stories/:id/nodes/:nodeId/retract` 请求体。 */
export interface RetractNodeRequest {
	readonly expectedHeadId?: string | null;
	readonly expectedHeadRevision?: number;
}

/** `POST /api/stories/:id/nodes/:nodeId/retract` 响应体。 */
export interface RetractNodeResponse {
	readonly storyId: string;
	readonly retractedNodeId: string;
	readonly headNodeId: string | null;
	readonly headRevision: number;
	readonly editRevision: number;
}
