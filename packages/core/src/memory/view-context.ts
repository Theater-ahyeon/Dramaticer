import type { ContextItemSource } from "../domain/context-trace.js";
import type { StoryStore } from "../store/story-store.js";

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
				label:
					entry.slot === null
						? entry.source
						: `${entry.slot} · ${entry.source}`,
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
