import type { JsonValue, TimelineRole } from "@dramaticer/core";

/** 分支对比中的单个楼层摘要节点（用于共同起点与分叉后楼层列表）。 */
export interface BranchCompareFloorNode {
	readonly nodeId: string;
	readonly floorNo: number;
	readonly role: TimelineRole;
	readonly excerpt: string;
	readonly charCount: number;
	readonly createdAt: string;
	/** 若该节点设有命名存档点，附带其标签。 */
	readonly checkpointLabel?: string;
}

/** 单侧分叉分支摘要（自共同起点之后的分叉楼层与字数统计）。 */
export interface BranchCompareSide {
	readonly targetNodeId: string;
	readonly targetFloorNo: number;
	readonly targetRole: TimelineRole;
	readonly targetExcerpt: string;
	readonly checkpointLabel?: string;
	/** 自共同起点（不含）之后推进的分叉步数。 */
	readonly divergedSteps: number;
	/** 自共同起点（不含）之后的分叉楼层总字数。 */
	readonly totalChars: number;
	/** 自共同起点（不含）之后的楼层列表（按从早到晚顺序）。 */
	readonly floors: readonly BranchCompareFloorNode[];
	/** 若分叉后楼层超出单次返回上限，记录省略的楼层数。 */
	readonly truncatedFloors?: number;
}

/** 结构化台账单条字段差异类型（以左分支为基准对比右分支）。 */
export type BranchStateDiffKind = "added" | "removed" | "changed";

/** 结构化台账在左右两分支终点间的字段级差异项。 */
export interface BranchStateDiffItem {
	/** 规范化点分路径（例如 `character.林雪.位置`）。 */
	readonly key: string;
	/** 原始路径段数组。 */
	readonly path: readonly string[];
	/** 顶层命名空间（如 `character`、`relation`、`item`、`scene`、`time`、`mvu`）。 */
	readonly namespace: string;
	/** 差异类型：`added`（仅右分支有）、`removed`（仅左分支有）、`changed`（左右值不同）。 */
	readonly kind: BranchStateDiffKind;
	/** 左侧分支终点该路径的值；`added` 时省略。 */
	readonly leftValue?: JsonValue;
	/** 右侧分支终点该路径的值；`removed` 时省略。 */
	readonly rightValue?: JsonValue;
}

/** 左右两分支终点完全一致的结构化台账字段（供取消「只看变化」时对照查看）。 */
export interface BranchStateUnchangedItem {
	readonly key: string;
	readonly path: readonly string[];
	readonly namespace: string;
	readonly value: JsonValue;
}

/** 结构化台账对比汇总计数。 */
export interface BranchCompareStateSummary {
	readonly total: number;
	readonly added: number;
	readonly removed: number;
	readonly changed: number;
	readonly unchangedKeys: number;
}

/** `GET /api/stories/:id/branches/compare?left=<nodeId>&right=<nodeId>` 响应体。 */
export interface BranchCompareView {
	readonly storyId: string;
	readonly leftNodeId: string;
	readonly rightNodeId: string;
	/** 两条路径的最低公共祖先；若分别位于不同开场根节点下则为 `null`。 */
	readonly lca: BranchCompareFloorNode | null;
	readonly leftBranch: BranchCompareSide;
	readonly rightBranch: BranchCompareSide;
	readonly stateDiffs: readonly BranchStateDiffItem[];
	readonly unchangedStates?: readonly BranchStateUnchangedItem[];
	readonly stateSummary: BranchCompareStateSummary;
}
