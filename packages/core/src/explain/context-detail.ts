import type {
	AssembledContextSegment,
	ContextItemSource,
	ContextTraceEntry,
} from "../context/assembler.js";
import type { ContextPackAssembled } from "../context/pack-format.js";
import {
	type ContextReinjectEntry,
	readQueuedContextReinjects,
} from "../context/reinject.js";
import {
	type ContextMessage,
	WRITING_CONTRACT_SEGMENT_ID,
} from "../context/template.js";
import type {
	CompiledZoneTokens,
	PrefixRebuildReason,
} from "../domain/trace.js";
import type { TurnTrace } from "../domain/turn-trace.js";
import type { StoryStore } from "../store/story-store.js";

export type ContextBlockZone =
	| "coldPrefix"
	| "chapterArchive"
	| "history"
	| "hotSuffix"
	| "contract";

export interface ContextDetailBlockMessage {
	readonly role: "system" | "user" | "assistant";
	readonly content: string;
}

export interface ContextDetailBlock {
	readonly segmentId: string;
	readonly zone: ContextBlockZone;
	readonly zoneLabel: string;
	readonly label: string;
	readonly source: string;
	readonly tokens: number;
	readonly messages: readonly ContextDetailBlockMessage[];
	readonly appendedTo?: "last-user";
}

export interface ContextDetailCategoryItem {
	readonly label: string;
	readonly tokens: number;
	readonly status: string;
	readonly source: ContextItemSource;
	readonly page: "memory" | "lore" | "play" | "outline" | "prefs";
	readonly tab: string | null;
}

export interface ContextDetailCategory {
	readonly id: string;
	readonly label: string;
	readonly tokens: number;
	readonly items: readonly ContextDetailCategoryItem[];
}

export interface ContextDetailDroppedItem {
	readonly segmentId: string;
	readonly slot: string | null;
	readonly label: string;
	readonly source: string;
	readonly reason: string;
	readonly tokens: number;
	readonly preview: string | null;
	readonly page: "memory" | "lore" | "play" | "outline" | "prefs";
	readonly tab: string | null;
	readonly itemSource: ContextItemSource;
	readonly items: readonly ContextDetailCategoryItem[];
}

export interface ContextDetailSkippedItem {
	readonly segmentId: string;
	readonly slot: string | null;
	readonly label: string;
	readonly source: string;
	readonly reason: string;
	readonly page: "memory" | "lore" | "play" | "outline" | "prefs";
	readonly tab: string | null;
	readonly itemSource: ContextItemSource;
}

export interface NodeContextCacheSummary {
	readonly hitTokens: number | null;
	readonly promptTokens: number | null;
	readonly source: "channel" | "none";
	readonly prefixStabilityRate: number | null;
	readonly prefixRebuildReason: PrefixRebuildReason | null;
	readonly cachedTokensRate: number | null;
	readonly degraded: boolean;
	readonly degradationReason: string | null;
	readonly breakFloor: number | null;
	readonly coldPrefixHash: string | null;
	readonly prefixBytes: number | null;
	readonly previousPrefixBytes: number | null;
	readonly stablePrefixBytes: number | null;
	readonly zoneTokens: CompiledZoneTokens | null;
}

export interface NodeContextDetail {
	readonly storyId: string;
	readonly nodeId: string;
	readonly parentNodeId: string | null;
	readonly hasTrace: boolean;
	readonly budgetTokens: number;
	readonly totalTokens: number;
	readonly blocks: readonly ContextDetailBlock[];
	readonly categories: readonly ContextDetailCategory[];
	readonly dropped: readonly ContextDetailDroppedItem[];
	readonly missingSlots: readonly ContextDetailSkippedItem[];
	readonly conditionFalse: readonly ContextDetailSkippedItem[];
	readonly queuedReinjects: readonly ContextReinjectEntry[];
	readonly cache: NodeContextCacheSummary | null;
}

const ZONE_LABELS: Readonly<Record<ContextBlockZone, string>> = {
	coldPrefix: "冷前缀",
	chapterArchive: "章节归档",
	history: "对话历史",
	hotSuffix: "热后缀",
	contract: "写作要求",
};

const ZONE_ORDER: Readonly<Record<ContextBlockZone, number>> = {
	coldPrefix: 0,
	chapterArchive: 1,
	history: 2,
	hotSuffix: 3,
	contract: 4,
};

interface CategoryDef {
	readonly id: string;
	readonly label: string;
	readonly slots: readonly string[];
	readonly page: "memory" | "lore" | "play" | "outline" | "prefs";
	readonly tab: string | null;
}

const DETAIL_CATEGORIES: readonly CategoryDef[] = [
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

const OTHER_CATEGORY: CategoryDef = {
	id: "other",
	label: "写作要求与其他",
	slots: [],
	page: "prefs",
	tab: "write",
};

const SEGMENT_LABELS: Readonly<Record<string, string>> = {
	character: "角色卡",
	persona: "主角设定",
	lore: "设定条目",
	lore_constant: "常驻设定",
	lore_dynamic: "触发设定",
	summary: "章节归档",
	history: "对话历史",
	state: "当前状态",
	situation: "此刻局面",
	world_index: "百科索引",
	pages: "百科页",
	director: "导演建议",
	memory: "记忆检索",
	scene: "场次划分",
	profile: "人物档案",
	reunion: "重逢回忆",
	scene_card: "场景卡",
	blueprint: "故事大纲",
	user_will: "用户偏好",
	block_format: "格式参考",
	[WRITING_CONTRACT_SEGMENT_ID]: "写作契约",
};

function resolveCategory(entry: ContextTraceEntry): CategoryDef {
	if (entry.slot !== null) {
		const bySlot = DETAIL_CATEGORIES.find((cat) =>
			cat.slots.includes(entry.slot as string),
		);
		if (bySlot !== undefined) return bySlot;
	}
	const bySeg = DETAIL_CATEGORIES.find((cat) =>
		cat.slots.includes(entry.segmentId),
	);
	return bySeg ?? OTHER_CATEGORY;
}

function resolveSegmentLabel(entry: ContextTraceEntry): string {
	const key = entry.slot ?? entry.segmentId;
	const mapped = SEGMENT_LABELS[key] ?? SEGMENT_LABELS[entry.segmentId];
	if (mapped !== undefined) return mapped;
	if (entry.segmentId === "writing:写作选项") return "写作选项";
	if (entry.segmentId === "plan:本轮准备") return "本轮准备";
	if (entry.segmentId === "deep:导演手记") return "导演手记";
	if (entry.segmentId === "deep:自查清单") return "自查清单";
	if (entry.segmentId === "deep:工作区说明") return "工作区说明";
	if (entry.segmentId.startsWith("reroll:")) return "重写修正说明";
	if (entry.segmentId.startsWith("reinject:")) {
		return entry.source.replace(/^reinject:/, "") || "下轮带入内容";
	}
	if (entry.segmentId.startsWith("writing:")) {
		return entry.segmentId.replace(/^writing:/, "");
	}
	if (entry.items !== undefined && entry.items.length > 0) {
		return entry.items.map((item) => item.label).join("、");
	}
	return entry.source;
}

function resolveEntryItemSource(
	entry: ContextTraceEntry,
	category: CategoryDef,
): ContextItemSource {
	const first = entry.items?.[0]?.source;
	if (first !== undefined) return first;
	if (entry.slot === "character") return { kind: "card", id: "character" };
	if (entry.slot === "persona") return { kind: "card", id: "persona" };
	if (
		entry.slot === "lore" ||
		entry.slot === "lore_constant" ||
		entry.slot === "lore_dynamic"
	) {
		return { kind: "slot", slot: entry.slot };
	}
	if (entry.slot !== null) return { kind: "slot", slot: entry.slot };
	if (category.id === "lore") return { kind: "slot", slot: "lore" };
	return { kind: "segment", segmentId: entry.segmentId };
}

function resolveZone(
	entry: ContextTraceEntry,
	index: number,
	historyIndex: number,
): ContextBlockZone {
	if (
		entry.segmentId === WRITING_CONTRACT_SEGMENT_ID ||
		entry.segmentId === "block_format"
	) {
		return "contract";
	}
	if (entry.slot === "history" || entry.segmentId === "history") {
		return "history";
	}
	if (entry.zone === "coldPrefix") return "coldPrefix";
	if (entry.zone === "hotSuffix") return "hotSuffix";
	if (entry.zone === "in-history") return "history";
	if (historyIndex === -1 || index < historyIndex) {
		if (entry.slot === "summary" || entry.segmentId === "summary") {
			return "chapterArchive";
		}
		return "coldPrefix";
	}
	return "hotSuffix";
}

function applySuffixToHistoryMessages(
	assembled: ContextPackAssembled | null,
	messages: readonly ContextMessage[],
): ContextDetailBlockMessage[] {
	if (assembled === null) {
		return messages.map((msg) => ({ role: msg.role, content: msg.content }));
	}
	const hasSuffix = assembled.trace.entries.some(
		(entry) => entry.appendedTo === "last-user",
	);
	if (!hasSuffix) {
		return messages.map((msg) => ({ role: msg.role, content: msg.content }));
	}
	let lastAssembledUser: string | null = null;
	for (let i = assembled.messages.length - 1; i >= 0; i -= 1) {
		const msg = assembled.messages[i];
		if (msg?.role === "user") {
			lastAssembledUser = msg.content;
			break;
		}
	}
	const next = messages.map((msg) => ({
		role: msg.role,
		content: msg.content,
	}));
	if (lastAssembledUser === null) return next;
	for (let i = next.length - 1; i >= 0; i -= 1) {
		const msg = next[i];
		if (msg?.role === "user") {
			next[i] = { role: "user", content: lastAssembledUser };
			break;
		}
	}
	return next;
}

function buildEntryItems(
	entry: ContextTraceEntry,
	category: CategoryDef,
): ContextDetailCategoryItem[] {
	const items = entry.items ?? [];
	if (items.length === 0) {
		return [
			{
				label: resolveSegmentLabel(entry),
				tokens: entry.tokens,
				status: entry.status,
				page: category.page,
				tab: category.tab,
				source: resolveEntryItemSource(entry, category),
			},
		];
	}
	return items.map((item) => ({
		label: item.label,
		tokens: item.tokens,
		status: entry.status,
		page: category.page,
		tab: category.tab,
		source: item.source,
	}));
}

function buildNodeContextCacheSummary(
	trace: TurnTrace,
): NodeContextCacheSummary | null {
	const cache = trace.cache;
	if (cache === undefined) return null;
	const hitTokens = cache.hitTokens ?? trace.llm.usage.cachedTokens;
	const promptTokens = cache.promptTokens ?? trace.llm.usage.promptTokens;
	const cachedTokensRate =
		cache.cachedTokensRate !== undefined
			? cache.cachedTokensRate
			: hitTokens !== null && promptTokens !== null && promptTokens > 0
				? Math.min(1, hitTokens / promptTokens)
				: null;
	return {
		hitTokens,
		promptTokens,
		source: cache.source,
		prefixStabilityRate: cache.prefixStabilityRate ?? null,
		prefixRebuildReason: cache.prefixRebuildReason ?? null,
		cachedTokensRate,
		degraded: cache.degraded === true,
		degradationReason: cache.degradationReason ?? null,
		breakFloor: cache.breakFloor ?? null,
		coldPrefixHash: cache.coldPrefixHash ?? null,
		prefixBytes: cache.prefixBytes ?? null,
		previousPrefixBytes: cache.previousPrefixBytes ?? null,
		stablePrefixBytes: cache.stablePrefixBytes ?? null,
		zoneTokens: cache.zoneTokens ?? null,
	};
}

/** 合并楼层 Trace、上下文包原文与丢弃/未触发分段，返回统一的上下文详情视图。 */
export function readNodeContextDetail(
	store: StoryStore,
	nodeId: string,
): NodeContextDetail | null {
	const node = store.getNode(nodeId);
	if (node === null) return null;
	const queuedReinjects = readQueuedContextReinjects(store, node.storyId);
	const trace = store.getTurnTrace(nodeId);
	if (trace === null) {
		return {
			storyId: node.storyId,
			nodeId: node.id,
			parentNodeId: node.parentId,
			hasTrace: false,
			budgetTokens: 0,
			totalTokens: 0,
			blocks: [],
			categories: [],
			dropped: [],
			missingSlots: [],
			conditionFalse: [],
			queuedReinjects,
			cache: null,
		};
	}

	const pack =
		trace.parentNodeId !== null && store.getNode(trace.parentNodeId) !== null
			? store.getContextPack(trace.parentNodeId)
			: null;
	const assembled = pack?.payload.assembled ?? null;
	const segmentById = new Map<string, AssembledContextSegment>();
	for (const seg of assembled?.segments ?? []) {
		segmentById.set(seg.segmentId, seg);
	}

	const entries = trace.context.entries;
	const historyIndex = entries.findIndex(
		(entry) =>
			entry.status === "included" &&
			(entry.slot === "history" || entry.segmentId === "history"),
	);

	const rawBlocks: {
		readonly zoneOrder: number;
		readonly index: number;
		readonly block: ContextDetailBlock;
	}[] = [];
	const categoryBuckets = new Map<
		string,
		{
			id: string;
			label: string;
			tokens: number;
			items: ContextDetailCategoryItem[];
		}
	>();
	const dropped: ContextDetailDroppedItem[] = [];
	const missingSlots: ContextDetailSkippedItem[] = [];
	const conditionFalse: ContextDetailSkippedItem[] = [];

	const timedOutHooks = new Set(
		(trace.hooks ?? [])
			.filter((hook) => hook.outcome === "timeout")
			.map((hook) => hook.hook),
	);

	entries.forEach((entry, index) => {
		const category = resolveCategory(entry);
		const label = resolveSegmentLabel(entry);
		const itemSource = resolveEntryItemSource(entry, category);
		const builtItems = buildEntryItems(entry, category);

		if (entry.status === "included") {
			let bucket = categoryBuckets.get(category.id);
			if (bucket === undefined) {
				bucket = {
					id: category.id,
					label: category.label,
					tokens: 0,
					items: [],
				};
				categoryBuckets.set(category.id, bucket);
			}
			bucket.tokens += entry.tokens;
			bucket.items.push(...builtItems);

			const zone = resolveZone(entry, index, historyIndex);
			const packSeg = segmentById.get(entry.segmentId);
			let messages: ContextDetailBlockMessage[] = [];
			if (packSeg !== undefined && packSeg.messages.length > 0) {
				messages =
					zone === "history"
						? applySuffixToHistoryMessages(assembled, packSeg.messages)
						: packSeg.messages.map((msg) => ({
								role: msg.role,
								content: msg.content,
							}));
			} else if (entry.preview !== undefined && entry.preview.length > 0) {
				messages = [{ role: "system", content: entry.preview }];
			} else if (entry.items !== undefined && entry.items.length > 0) {
				messages = [
					{
						role: "system",
						content: entry.items.map((item) => item.label).join("\n"),
					},
				];
			}

			rawBlocks.push({
				zoneOrder: ZONE_ORDER[zone],
				index,
				block: {
					segmentId: entry.segmentId,
					zone,
					zoneLabel: ZONE_LABELS[zone],
					label,
					source: entry.source,
					tokens: entry.tokens,
					messages,
					...(entry.appendedTo === undefined
						? {}
						: { appendedTo: entry.appendedTo }),
				},
			});
			return;
		}

		if (entry.status === "budget-dropped") {
			dropped.push({
				segmentId: entry.segmentId,
				slot: entry.slot,
				label,
				source: entry.source,
				reason: "超出预算",
				tokens: entry.tokens,
				preview: entry.preview ?? null,
				page: category.page,
				tab: category.tab,
				itemSource,
				items: builtItems,
			});
			return;
		}

		if (entry.status === "missing-slot") {
			const timedOut = entry.slot !== null && timedOutHooks.has(entry.slot);
			missingSlots.push({
				segmentId: entry.segmentId,
				slot: entry.slot,
				label,
				source: entry.source,
				reason: timedOut ? "插件超时跳过" : "本轮无内容",
				page: category.page,
				tab: category.tab,
				itemSource,
			});
			return;
		}

		if (entry.status === "condition-false") {
			conditionFalse.push({
				segmentId: entry.segmentId,
				slot: entry.slot,
				label,
				source: entry.source,
				reason: "条件未触发",
				page: category.page,
				tab: category.tab,
				itemSource,
			});
		}
	});

	rawBlocks.sort(
		(left, right) =>
			left.zoneOrder - right.zoneOrder || left.index - right.index,
	);

	return {
		storyId: node.storyId,
		nodeId: node.id,
		parentNodeId: trace.parentNodeId,
		hasTrace: true,
		budgetTokens: trace.context.budgetTokens,
		totalTokens: trace.context.totalTokens,
		blocks: rawBlocks.map((item) => item.block),
		categories: [...categoryBuckets.values()],
		dropped,
		missingSlots,
		conditionFalse,
		queuedReinjects,
		cache: buildNodeContextCacheSummary(trace),
	};
}
