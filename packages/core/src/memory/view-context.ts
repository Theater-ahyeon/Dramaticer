import type { ContextItemSource } from "../domain/context-trace.js";
import type { StoryStore } from "../store/story-store.js";

const CONTEXT_SLOT_LABELS: Readonly<Record<string, string>> = {
	user_will: "偏好",
	summary: "时间线",
	history: "原文",
	situation: "此刻局面",
	state: "状态",
	scene: "场面",
	scene_card: "本场目标",
	memory: "记录",
	world_index: "世界索引",
	pages: "百科页",
	profile: "人物档案",
	reunion: "重逢提醒",
	lore: "设定",
	lore_constant: "常驻设定",
	lore_dynamic: "动态设定",
	character: "角色底色",
	persona: "人设",
	director: "导演",
	blueprint: "剧情走向",
};

const CONTEXT_SOURCE_LABELS: Readonly<Record<string, string>> = {
	"craft:director-cue": "导演提示（本轮）",
	"craft:ooc-directive": "附带导演批注",
	"craft:style-exemplars": "文风示范片段",
	"craft:session-zero": "开局校准",
	"writing:写作选项": "写作选项",
	"world:幕后动态": "幕后动态",
	"plan:本轮准备": "规划准备",
	"deep:导演手记": "导演手记",
	"deep:自查清单": "自查清单",
	"deep:工作区说明": "草稿工作区说明",
	model: "模型输出",
};

const CONTEXT_SOURCE_PREFIX_LABELS: Readonly<Record<string, string>> = {
	state: "状态",
	history: "正文历史",
	persona: "人设",
	character: "角色底色",
	summary: "时间线摘要",
	compression: "章节压缩",
	profile: "人物档案",
	reunion: "重逢提醒",
	userWill: "偏好",
	situation: "此刻局面",
	world_index: "世界索引",
	pages: "百科页",
	scene: "场面分析",
	scene_card: "本场目标",
	reroll: "重写原因",
	reinject: "再次带入",
	blueprint: "剧情走向",
	codex: "世界图谱",
	lore: "设定",
	slot: "插槽",
};

function formatContextFallbackLabel(
	slot: string | null,
	source: string,
): string {
	const direct = CONTEXT_SOURCE_LABELS[source];
	if (direct !== undefined) return direct;
	const colon = source.indexOf(":");
	let localizedSource = source;
	if (colon > 0) {
		const prefix = source.slice(0, colon);
		const rest = source.slice(colon + 1).trim();
		const prefixLabel = CONTEXT_SOURCE_PREFIX_LABELS[prefix];
		if (prefixLabel !== undefined) {
			const cleanRest = rest
				.replace(/\s*\bdiff\b/g, "变化")
				.replace(/^rolling\((.+)\)$/, "滚动归档 $1 卷");
			localizedSource =
				cleanRest.length > 0 ? `${prefixLabel}：${cleanRest}` : prefixLabel;
		}
	}
	if (slot === null) return localizedSource;
	const slotLabel = CONTEXT_SLOT_LABELS[slot] ?? slot;
	if (localizedSource.startsWith(`${slotLabel}：`)) return localizedSource;
	return `${slotLabel} · ${localizedSource}`;
}

/** 上下文里的一条内容：多少 token，来自哪个对象，去哪里改。 */
export interface ContextBreakdownItem {
	readonly label: string;
	readonly tokens: number;
	readonly status: string;
	/** 来源对象；能直接定位到设定、记录、百科页或状态项。 */
	readonly source: ContextItemSource;
	/** 去哪一页修改，以及那一页里的哪个分页或对象。 */
	readonly page: "memory" | "lore" | "play" | "outline" | "prefs";
	readonly tab: string | null;
}

/** 上下文里的一类：它占了多少 token，里面有哪些内容。 */
export interface ContextBreakdownCategory {
	readonly id: string;
	readonly label: string;
	readonly tokens: number;
	readonly items: readonly ContextBreakdownItem[];
}

const CONTEXT_CATEGORIES: readonly {
	id: string;
	label: string;
	slots: readonly string[];
	page: "memory" | "lore" | "play" | "outline" | "prefs";
	tab: string | null;
}[] = [
	{
		id: "pref",
		label: "偏好",
		slots: ["user_will"],
		page: "memory",
		tab: "rule",
	},
	{
		id: "timeline",
		label: "时间线",
		slots: ["summary"],
		page: "memory",
		tab: "line",
	},
	{ id: "raw", label: "原文", slots: ["history"], page: "play", tab: null },
	{
		id: "state",
		label: "此刻局面",
		slots: ["situation", "state", "scene", "scene_card"],
		page: "memory",
		tab: "state",
	},
	{
		id: "record",
		label: "记录",
		slots: ["memory"],
		page: "memory",
		tab: "wiki",
	},
	{
		id: "wiki",
		label: "百科",
		slots: ["world_index", "pages", "profile", "reunion"],
		page: "memory",
		tab: "wiki",
	},
	{
		id: "lore",
		label: "设定",
		slots: ["lore", "lore_constant", "lore_dynamic", "character", "persona"],
		page: "lore",
		tab: null,
	},
	{
		id: "director",
		label: "导演与大纲",
		slots: ["director", "blueprint"],
		page: "outline",
		tab: null,
	},
];

interface ContextBreakdownBucket {
	id: string;
	label: string;
	tokens: number;
	items: ContextBreakdownItem[];
}

/** 某一楼生成时模型实际看到的内容，按类别给出大小与每一条的来源。 */
export function readContextBreakdown(
	store: StoryStore,
	nodeId: string,
): {
	nodeId: string;
	totalTokens: number;
	budgetTokens: number;
	categories: ContextBreakdownCategory[];
} | null {
	const trace = store.getTurnTrace(nodeId);
	if (trace === null) return null;
	const categories = new Map<string, ContextBreakdownBucket>();
	const other = {
		id: "other",
		label: "写作要求与其他",
		page: "prefs" as const,
		tab: "write",
	};
	for (const entry of trace.context.entries) {
		if (entry.status !== "included") continue;
		const category =
			CONTEXT_CATEGORIES.find(
				(item) => entry.slot !== null && item.slots.includes(entry.slot),
			) ?? other;
		let bucket = categories.get(category.id);
		if (bucket === undefined) {
			bucket = { id: category.id, label: category.label, tokens: 0, items: [] };
			categories.set(category.id, bucket);
		}
		bucket.tokens += entry.tokens;
		const items = entry.items ?? [];
		if (items.length === 0) {
			bucket.items.push({
				label: formatContextFallbackLabel(entry.slot, entry.source),
				tokens: entry.tokens,
				status: entry.status,
				page: category.page,
				tab: category.tab,
				source: { kind: "segment", segmentId: entry.segmentId },
			});
			continue;
		}
		for (const item of items) {
			bucket.items.push({
				label: item.label,
				tokens: item.tokens,
				status: entry.status,
				page: category.page,
				tab: category.tab,
				source: item.source,
			});
		}
	}
	return {
		nodeId,
		totalTokens: trace.context.totalTokens,
		budgetTokens: trace.context.budgetTokens,
		categories: [...categories.values()],
	};
}
