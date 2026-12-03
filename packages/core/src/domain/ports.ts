import type { JsonValue } from "../json.js";
import type {
	NewStateDiff,
	StateDiff,
	StateSnapshot,
	TimelineNode,
	TimelineRole,
} from "../timeline.js";
import type {
	HeadCasGuard,
	NodeReasoningMetadata,
	SaveNodeMetadataInput,
	StoryHeadState,
} from "./cas.js";
import type { NewPlayerEdit, PlayerEdit, PlayerEditKind } from "./edits.js";
import type { LlmAssistantNative } from "./llm.js";

/** 追加楼层节点的输入参数；不含任何修改已有 raw 的能力（I4）。 */
export interface AppendNodeInput {
	readonly id?: string;
	readonly storyId: string;
	readonly parentId: string | null;
	readonly role: TimelineRole;
	readonly raw: string;
	readonly createdAt?: string;
	/** 为 false 时只写入楼层、不移动 head；后台存下的回复版本用它。 */
	readonly moveHead?: boolean;
	/** 可选的头指针 CAS 护栏（p0a-kernel/03 强制校验）。 */
	readonly cas?: HeadCasGuard;
	/** 可选的推理原生元数据；在同事务落入独立 node_metadata 表，不改写 nodes。 */
	readonly reasoningNative?: LlmAssistantNative;
}

/** 写入楼层后由外部（如检索层）注入的纯索引回调，避免 store 反向依赖 retrieval。 */
export type NodeIndexCallback = (node: {
	readonly id: string;
	readonly storyId: string;
	readonly raw: string;
}) => void;

/** 同父节点下某个节点的候选计数与序号（1-based）。 */
export interface NodeSiblingMeta {
	readonly count: number;
	readonly index: number;
}

/** 分页查询同楼候选节点的只读选项（不包含任何修改或删改语义）。 */
export interface ListNodeCandidatesOptions {
	readonly offset?: number;
	readonly limit?: number;
	readonly includeContent?: boolean;
}

/** 轻量候选条目（按需懒加载正文）。 */
export interface NodeCandidateEntry {
	readonly id: string;
	readonly parentId: string | null;
	readonly role: TimelineRole;
	readonly createdAt: string;
	readonly preview: string;
	readonly content?: string;
	readonly hasChildren: boolean;
	readonly childCount: number;
	readonly latestLeafId: string;
	readonly isHead: boolean;
}

/** 分页候选查询结果。 */
export interface NodeCandidatesPage {
	readonly nodeId: string;
	readonly parentId: string | null;
	readonly storyId: string;
	readonly total: number;
	readonly offset: number;
	readonly limit: number;
	readonly candidates: readonly NodeCandidateEntry[];
}

/** 楼层树摘要节点：仅读取截取后的预览片段，不把全树完整正文装入内存。 */
export interface StoryNodeSummary {
	readonly id: string;
	readonly storyId: string;
	readonly parentId: string | null;
	readonly role: TimelineRole;
	readonly preview: string;
	readonly createdAt: string;
}

/**
 * `nodes` 核心表的最小窄仓储端口（I4：严禁暴露更新 raw 或删除节点的方法）。
 */
export interface NodesPort {
	appendNode(input: AppendNodeInput): TimelineNode;
	getNode(id: string): TimelineNode | null;
	listStoryNodes(storyId: string): TimelineNode[];
	listStoryNodeSummaries(storyId: string): StoryNodeSummary[];
	countSiblingsForNodes(
		storyId: string,
		nodeIds: readonly string[],
	): ReadonlyMap<string, NodeSiblingMeta>;
	listNodeCandidates(
		nodeId: string,
		options?: ListNodeCandidatesOptions,
	): NodeCandidatesPage;
	getPathToNode(nodeId: string): TimelineNode[];
	getHead(storyId: string): TimelineNode | null;
	getHeadState(storyId: string): StoryHeadState;
	setHead(storyId: string, nodeId: string, cas?: HeadCasGuard): TimelineNode;
	getPathToHead(storyId: string): TimelineNode[];
	swipeNode(nodeId: string, raw: string, cas?: HeadCasGuard): TimelineNode;
	appendReplyVariant(nodeId: string, raw: string): TimelineNode;
	editNode(nodeId: string, raw: string, cas?: HeadCasGuard): TimelineNode;
	isNodeConfirmed(nodeId: string): boolean;
	countConfirmedAssistantNodesOnPath(nodeId: string): number;
	saveNodeMetadata(input: SaveNodeMetadataInput): NodeReasoningMetadata;
	getNodeMetadata(nodeId: string): NodeReasoningMetadata | null;
}

export interface PlayerEditFilter {
	readonly kind?: PlayerEditKind;
	readonly target?: string;
}

/** `player_edits` 核心表的最小窄仓储端口（只追加，无更新与删除）。 */
export interface PlayerEditsPort {
	savePlayerEdit(input: NewPlayerEdit): PlayerEdit;
	listPlayerEdits(storyId: string, filter?: PlayerEditFilter): PlayerEdit[];
	/** 查询指定对象在当前分支路径上是否被玩家锁定，锁定时返回锁定值，否则返回 null。 */
	getLockedEditValue(
		storyId: string,
		kind: PlayerEditKind,
		target: string,
		nodeId: string,
	): JsonValue | null;
	/** 收集当前分支祖先路径上全部处于锁定状态的台账路径（供统一结算网关使用）。 */
	listLockedStatePaths(
		storyId: string,
		nodeId: string,
	): readonly (readonly string[])[];
}

export interface MemoryRejectionRecord {
	readonly storyId: string;
	readonly nodeId: string | null;
	readonly kind: string;
	readonly text: string;
	readonly reason: string;
}

/** `state_diffs` 与惰性缓存 `state_snapshots` 的最小窄仓储端口（I5）。 */
export interface LedgerDiffsPort {
	appendStateDiff(input: NewStateDiff): StateDiff;
	appendStateDiffs(inputs: readonly NewStateDiff[]): StateDiff[];
	getStateDiffs(nodeId: string): StateDiff[];
	deleteStateDiffs(nodeId: string, ids: readonly number[]): number;
	getStateDiffsAlongPath(nodeId: string): StateDiff[];
	countStateDiffsAlongPath(nodeId: string): number;
	getStateSnapshot(nodeId: string): StateSnapshot;
	getStateSnapshotAtHead(storyId: string): StateSnapshot | null;
}

/** 同步 UnitOfWork 事务作用域内发放的窄端口集合（§1.2）。 */
export interface UnitOfWorkPorts {
	readonly nodes: NodesPort;
	readonly ledgerDiffs: LedgerDiffsPort;
	readonly playerEdits: PlayerEditsPort;
}

/**
 * 跨域单事务端口（§1.2）：内部开启同步 SQLite `BEGIN IMMEDIATE` 事务。
 * 严禁传入 `async` 回调或返回任意 Promise/Thenable，运行时检测到将立即回滚并抛错。
 */
export interface UnitOfWork {
	run<T>(fn: (ports: UnitOfWorkPorts) => T): T;
}

/** 向同步 UnitOfWork.run 传入 async 回调或返回 Thenable 时抛出的致命错误。 */
export class AsyncUnitOfWorkError extends Error {
	readonly code = "ASYNC_UNIT_OF_WORK" as const;

	constructor(
		message = "UnitOfWork.run 只允许同步回调：检测到 Promise/Thenable 返回值，已立即回滚事务以防止 SQLite 写锁挂起",
	) {
		super(message);
		this.name = "AsyncUnitOfWorkError";
	}
}

export function isAsyncUnitOfWorkError(
	error: unknown,
): error is AsyncUnitOfWorkError {
	return (
		error instanceof AsyncUnitOfWorkError ||
		(typeof error === "object" &&
			error !== null &&
			(error as { readonly code?: unknown }).code === "ASYNC_UNIT_OF_WORK")
	);
}
