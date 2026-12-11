import type { JsonObject } from "./json.js";

export type TimelineRole = "system" | "user" | "assistant";

export interface Story {
	readonly id: string;
	readonly title: string;
	readonly createdAt: string;
	readonly archivedAt?: string | null;
	readonly cardId?: string;
}

export interface TimelineNode {
	readonly id: string;
	readonly storyId: string;
	readonly parentId: string | null;
	readonly role: TimelineRole;
	readonly raw: string;
	readonly createdAt: string;
}
export type StateDiffOp = "set" | "delete";

/** 事实成立的故事内时间段；起点、终点都可以为空。 */
export interface StoryTime {
	readonly start: string | null;
	readonly end: string | null;
}

/** 持久化出处锚点（相对楼层原文的左闭右开字符区间）；无法唯一定位时为 null。 */
export type TextAnchorSpan = {
	readonly start: number;
	readonly end: number;
} | null;

export interface StateDiff {
	readonly id: number;
	readonly storyId: string;
	readonly nodeId: string;
	readonly ordinal: number;
	/** 状态路径，例如 ["角色", "卫宫", "好感度"]。空路径不允许。 */
	readonly path: readonly string[];
	readonly op: StateDiffOp;
	/** op 为 set 时是 JSON 值；op 为 delete 时为 null。 */
	readonly value: unknown;
	readonly reason: string | null;
	readonly source: string;
	readonly storyTime: StoryTime | null;
	/** 结算置信度，0 到 1；空表示这条事实来自正文模型而不是结算器。 */
	readonly confidence: number | null;
	readonly createdAt: string;
	/** 重放代次；0 表示初始写入，仅在 >0 时附带。 */
	readonly replayGeneration?: number;
	/** 持久化出处锚点；仅在持久化了合法区间时附带。 */
	readonly anchor?: TextAnchorSpan;
}

interface NewStateDiffBase {
	readonly storyId: string;
	readonly nodeId: string;
	readonly path: readonly string[];
	readonly reason?: string | null;
	readonly source: string;
	readonly storyTime?: StoryTime | null;
	readonly confidence?: number | null;
	readonly replayGeneration?: number;
	readonly anchor?: TextAnchorSpan;
}

export type NewStateDiff =
	| (NewStateDiffBase & { readonly op: "set"; readonly value: unknown })
	| (NewStateDiffBase & { readonly op: "delete" });

/** 某个楼层末端的累计状态；缓存值，可随时由 diff 重算。 */
export interface StateSnapshot {
	readonly nodeId: string;
	readonly storyId: string;
	readonly state: JsonObject;
	readonly computedAt: string;
}
