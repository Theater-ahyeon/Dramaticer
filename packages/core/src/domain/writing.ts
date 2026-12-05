import type { LlmRole } from "./llm.js";

/**
 * 写作选项：玩家用几个明确的选项定下文风、双人称、长度、节奏、尺度、思考与
 * 输入处理档位。每一项的取值是固定的几个词，进入上下文时换成一句要求。
 */
export const WRITING_DIAL_CHOICES = {
	style: ["card", "cold", "rich", "spoken"],
	person: ["second", "first", "third"],
	protagonistPerson: ["inherit", "second", "first", "third"],
	characterPerson: ["third", "first"],
	length: ["short", "medium", "long"],
	pace: ["slow", "medium", "fast"],
	rating: ["card", "restrained"],
	thinking: ["off", "low", "high"],
	inputHandling: ["strict", "polish", "followthrough"],
} as const;

export type WritingDialId = keyof typeof WRITING_DIAL_CHOICES;

export type WritingDials = {
	readonly [K in WritingDialId]: (typeof WRITING_DIAL_CHOICES)[K][number];
} & {
	/** 关掉后，角色不会替玩家说话或做决定（与 inputHandling 协同兼容）。 */
	readonly actForMe: boolean;
	/** 防媚 User：拒绝无条件顺从与强行好感。 */
	readonly antiSycophancy: boolean;
	/** 去油腻：避免高频 AI 腔调与廉价修辞。 */
	readonly antiGrease: boolean;
	/** 导入预设里对应不上选项的条目，作为文风包整体开关。 */
	readonly stylePack: boolean;
};

export interface WritingDialChoiceMeta<T extends string = string> {
	readonly value: T;
	readonly label: string;
}

export interface WritingDialMeta<K extends WritingDialId = WritingDialId> {
	readonly id: K;
	readonly title: string;
	readonly hint: string;
	readonly choices: readonly WritingDialChoiceMeta<
		(typeof WRITING_DIAL_CHOICES)[K][number]
	>[];
}

export const WRITING_DIAL_CATALOG: readonly WritingDialMeta[] = [
	{
		id: "style",
		title: "文风",
		hint: "跟着卡 / 冷叙述 / 细腻 / 口语",
		choices: [
			{ value: "card", label: "跟着卡" },
			{ value: "cold", label: "冷叙述" },
			{ value: "rich", label: "细腻" },
			{ value: "spoken", label: "口语" },
		],
	},
	{
		id: "person",
		title: "人称",
		hint: "叙述时怎么称呼你",
		choices: [
			{ value: "second", label: "你" },
			{ value: "first", label: "我" },
			{ value: "third", label: "他" },
		],
	},
	{
		id: "protagonistPerson",
		title: "主角人称",
		hint: "单独指定主角视角；「跟随主设置」沿用上面的人称",
		choices: [
			{ value: "inherit", label: "跟随主设置" },
			{ value: "second", label: "你" },
			{ value: "first", label: "我" },
			{ value: "third", label: "他" },
		],
	},
	{
		id: "characterPerson",
		title: "角色人称",
		hint: "叙述其他角色视角与动作时的人称",
		choices: [
			{ value: "third", label: "第三人称他/她" },
			{ value: "first", label: "多视角第一人称" },
		],
	},
	{
		id: "length",
		title: "长度",
		hint: "每一楼写多少",
		choices: [
			{ value: "short", label: "短" },
			{ value: "medium", label: "中" },
			{ value: "long", label: "长" },
		],
	},
	{
		id: "pace",
		title: "节奏",
		hint: "没有你指示时走多快",
		choices: [
			{ value: "slow", label: "慢" },
			{ value: "medium", label: "适中" },
			{ value: "fast", label: "快" },
		],
	},
	{
		id: "rating",
		title: "尺度",
		hint: "跟着卡的设定，或者收一点",
		choices: [
			{ value: "card", label: "跟着卡" },
			{ value: "restrained", label: "收敛" },
		],
	},
	{
		id: "thinking",
		title: "思考",
		hint: "写之前想多久",
		choices: [
			{ value: "off", label: "关闭" },
			{ value: "low", label: "低" },
			{ value: "high", label: "高" },
		],
	},
	{
		id: "inputHandling",
		title: "输入处理",
		hint: "如何处理你输入的角色行动与对白",
		choices: [
			{ value: "strict", label: "严格防抢话" },
			{ value: "polish", label: "仅扩写润色" },
			{ value: "followthrough", label: "顺势推进少量动作" },
		],
	},
];

export const WRITING_MODE_DESCRIPTORS = [
	{
		value: "fast",
		label: "快速",
		settingsLabel: "快速（默认）",
		experimental: false,
	},
	{
		value: "plan",
		label: "规划（实验）",
		settingsLabel: "规划（实验）",
		experimental: true,
	},
	{
		value: "deep",
		label: "深度（实验）",
		settingsLabel: "深度（实验）",
		experimental: true,
	},
] as const;

export const MAX_STYLE_EXEMPLARS = 3;
export const MAX_STYLE_EXEMPLAR_CHARS = 600;

export const WRITING_DIAL_SWITCH_META = [
	{
		id: "antiSycophancy",
		title: "防媚 User",
		hint: "角色保持独立立场与因果逻辑，不无条件顺从或强行讨好玩家",
	},
	{
		id: "antiGrease",
		title: "去油腻",
		hint: "以动作与细节传情，减少高频套话与浮夸修辞",
	},
] as const;

function buildWritingDialLabels(): Readonly<
	Record<
		WritingDialId,
		{ title: string; hint: string; choices: readonly string[] }
	>
> {
	const map = {} as Record<
		WritingDialId,
		{ title: string; hint: string; choices: readonly string[] }
	>;
	for (const item of WRITING_DIAL_CATALOG) {
		map[item.id] = {
			title: item.title,
			hint: item.hint,
			choices: item.choices.map((choice) => choice.label),
		};
	}
	return map;
}

export const WRITING_DIAL_LABELS: Readonly<
	Record<
		WritingDialId,
		{ title: string; hint: string; choices: readonly string[] }
	>
> = buildWritingDialLabels();

/** 30 秒开局校准（Session Zero，可选）：对齐主角切入点、初始关系张力与创作边界。 */
export interface SessionZeroCalibration {
	readonly entryPoint: string;
	readonly initialTension: string;
	readonly boundaries: string;
	readonly completedAt: string | null;
}

export interface SessionZeroUpdateInput {
	readonly entryPoint?: string;
	readonly initialTension?: string;
	readonly boundaries?: string;
	readonly skipped?: boolean;
	readonly exemplars?: readonly string[];
}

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
	/** 2–3 段文风示范片段（可选）。 */
	readonly exemplars?: readonly string[];
	/** 可选 30 秒开局校准。 */
	readonly sessionZero?: SessionZeroCalibration | null;
}
