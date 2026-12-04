import type { LlmRole } from "./llm.js";

/**
 * 写作选项：玩家用几个明确的选项定下文风、人称、长度、节奏、尺度、思考与
 * 是否替自己行动。每一项的取值是固定的几个词，进入上下文时换成一句要求。
 */
export const WRITING_DIAL_CHOICES = {
	style: ["card", "cold", "rich", "spoken"],
	person: ["second", "first", "third"],
	length: ["short", "medium", "long"],
	pace: ["slow", "medium", "fast"],
	rating: ["card", "restrained"],
	thinking: ["off", "low", "high"],
} as const;

export type WritingDialId = keyof typeof WRITING_DIAL_CHOICES;

export type WritingDials = {
	readonly [K in WritingDialId]: (typeof WRITING_DIAL_CHOICES)[K][number];
} & {
	/** 关掉后，角色不会替玩家说话或做决定。 */
	readonly actForMe: boolean;
	/** 导入预设里对应不上选项的条目，作为文风包整体开关。 */
	readonly stylePack: boolean;
};

/**
 * 写作条目：玩家或导入的写作指令，按位置与角色放进本轮上下文。
 * - `before-history`：系统设定之后、第一条历史消息之前；
 * - `after-history`：全部历史之后、紧贴生成位置；
 * - `in-history`：插在历史里，`depth` 是它后面还有几条历史消息（0 等于最末尾）。
 */
export const WRITING_ENTRY_PLACEMENTS = [
	"before-history",
	"after-history",
	"in-history",
] as const;

export type WritingEntryPlacement = (typeof WRITING_ENTRY_PLACEMENTS)[number];

/**
 * 条目用在哪个回合槽位：正文回合，或者画面整理。两套互不混入。
 */
export const WRITING_ENTRY_SCOPES = ["turn", "image_organizer"] as const;

export type WritingEntryScope = (typeof WRITING_ENTRY_SCOPES)[number];

export interface WritingEntry {
	readonly id: string;
	readonly name: string;
	readonly content: string;
	readonly role: LlmRole;
	readonly placement: WritingEntryPlacement;
	/** 只对 `in-history` 有意义；其余位置为 0。 */
	readonly depth: number;
	/** 同一位置（同一深度）里从小到大排列。 */
	readonly order: number;
	readonly enabled: boolean;
	readonly scope: WritingEntryScope;
}

/** 导入预设后的对应结果：多少条对应到了选项，多少条进了文风包。 */
export interface WritingPresetMapping {
	readonly name: string;
	readonly total: number;
	readonly mapped: number;
	readonly packCount: number;
	/** 文风包的正文：对应不上的条目按原顺序拼接。 */
	readonly packText: string;
}

export interface WritingView {
	readonly dials: WritingDials;
	/** 卡的推荐；卡没有带时为 null。 */
	readonly recommended: Partial<WritingDials> | null;
	/** 玩家叠在推荐之上的调整。 */
	readonly overrides: Partial<WritingDials>;
	readonly preset: Omit<WritingPresetMapping, "packText"> | null;
	/** 写作条目：按位置与角色放进上下文的写作指令（导入预设或玩家自建）。 */
	readonly entries: readonly WritingEntry[];
}
