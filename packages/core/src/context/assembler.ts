import type { DirectorPush } from "../direction/lines.js";
import type { HistoryViewTrace } from "../domain/blocks.js";
import type {
	CompiledChapterArchive,
	CompiledHistoryBlock,
} from "../domain/compiled-turn.js";
import type {
	AssembledContext,
	AssembledContextSegment,
	ContextAssemblyReferences,
	ContextItemSource,
	ContextRetrievalTrace,
	ContextSlotContent,
	ContextSlotReferences,
	ContextTrace,
	ContextTraceEntry,
	ContextTraceItem,
	ContextTraceStatus,
	RetrievalInjectionScope,
	RetrievalInjectionTrace,
} from "../domain/context-trace.js";
import {
	type TurnHookBudget,
	type TurnHookTraceEntry,
	runTurnHook,
} from "../domain/extensions.js";
import type { FeatureSwitchOverrides } from "../settings/features.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";
import {
	type ContextConditionFacts,
	type ContextMessage,
	type ContextSegment,
	type ContextSlotName,
	type ContextTemplate,
	WRITING_CONTRACT_SEGMENT_ID,
	assertContextTemplate,
	evaluateContextCondition,
} from "./template.js";

export type {
	AssembledContext,
	AssembledContextSegment,
	ContextAssemblyReferences,
	ContextItemSource,
	ContextRetrievalTrace,
	ContextSlotContent,
	ContextSlotReferences,
	ContextTrace,
	ContextTraceEntry,
	ContextTraceItem,
	ContextTraceStatus,
	RetrievalInjectionScope,
	RetrievalInjectionTrace,
} from "../domain/context-trace.js";

export interface ContextSlotRequest {
	readonly slot: ContextSlotName;
	readonly storyId: string;
	readonly nodeId: string | null;
	readonly switches: Readonly<Record<string, boolean>>;
	readonly state: unknown;
	/** 本回合组装上下文的总 token 预算；提供者据此判断内容是否还放得下。 */
	readonly budgetTokens?: number;
	/** 插件槽位的时间预算；提供者按剩余时间决定做到哪里，模板执行记进 Trace。 */
	readonly budget?: TurnHookBudget;
	/** 本轮临时开关；提供者读功能开关时叠在故事设置上（DESIGN §22）。 */
	readonly featureOverrides?: FeatureSwitchOverrides;
	/** 这一轮玩家是否按了推进；原著窗口据此决定要不要给「接下来」几件。 */
	readonly directorPush?: DirectorPush | null;
}

export interface ContextSlotProvider {
	/**
	 * 上下文包复用时的配置指纹；同一槽位换配置后旧包不再复用。
	 * 不声明时只按槽位名区分。
	 */
	readonly packKey?: string;
	/**
	 * 注册该提供者的插件名；由收集内核槽位的调用方填入。
	 * 直接构造提供者的调用方不填，组装时不做计时也不跳过。
	 */
	readonly plugin?: string;
	provide(
		request: ContextSlotRequest,
	): ContextSlotContent | null | PromiseLike<ContextSlotContent | null>;
}

export type ContextSlotProviders = Readonly<
	Partial<Record<ContextSlotName, ContextSlotProvider>>
>;

export interface ContextAssemblyInput {
	readonly template: ContextTemplate;
	readonly budgetTokens: number;
	readonly storyId: string;
	readonly nodeId?: string | null;
	readonly switches?: Readonly<Record<string, boolean>>;
	readonly state?: unknown;
	readonly providers?: ContextSlotProviders;
	readonly tokenEstimator?: TokenEstimator;
	/** 每个槽位提供者的时间预算；不设置时使用默认值。 */
	readonly hookBudgetMs?: number;
	/** 本轮临时开关，原样交给每个槽位提供者。 */
	readonly featureOverrides?: FeatureSwitchOverrides;
	/** 本轮推进档位；原著窗口据此在推进时多给「接下来」几件。 */
	readonly directorPush?: DirectorPush | null;
	/** 一次性强制优先带入的分段 id（在预算分配中提权，绝不改写冷前缀顺序）。 */
	readonly forceIncludeSegmentIds?: readonly string[];
}

const MESSAGE_ROLE_BY_NAME: Readonly<Record<string, true>> = {
	system: true,
	user: true,
	assistant: true,
};

interface ResolvedSegment {
	readonly segment: ContextSegment;
	/** null 表示条件不满足或槽位没有提供内容。 */
	readonly messages: readonly ContextMessage[] | null;
	readonly source: string;
	readonly status: "candidate" | "condition-false" | "missing-slot";
	/** 拼接到最后一条 user 消息末尾的文本。 */
	readonly suffix?: string;
	readonly history?: HistoryViewTrace;
	readonly historyBlocks?: readonly CompiledHistoryBlock[];
	readonly chapterArchives?: readonly CompiledChapterArchive[];
	readonly retrieval?: ContextRetrievalTrace;
	readonly references?: ContextSlotReferences;
	readonly items?: readonly ContextTraceItem[];
	/** 槽位提供者经过内核注册时的耗时记录；直接构造的提供者没有。 */
	readonly hook?: TurnHookTraceEntry;
}

/**
 * 按模板组装上下文：条件段先求值，槽位按需向提供者取内容，
 * 然后按优先级裁剪到 token 预算内。输出顺序始终是模板顺序。
 */
export async function assembleContext(
	input: ContextAssemblyInput,
): Promise<AssembledContext> {
	assertContextTemplate(input.template);
	if (!Number.isInteger(input.budgetTokens) || input.budgetTokens < 0) {
		throw new Error("token 预算必须是非负整数");
	}
	if (typeof input.storyId !== "string" || input.storyId.length === 0) {
		throw new Error("组装上下文时 storyId 必须是非空字符串");
	}
	const nodeId = input.nodeId ?? null;
	if (nodeId !== null && (typeof nodeId !== "string" || nodeId.length === 0)) {
		throw new Error("组装上下文时 nodeId 必须是非空字符串或 null");
	}

	const facts: ContextConditionFacts = {
		switches: input.switches ?? {},
		state: input.state,
	};
	const estimator = input.tokenEstimator ?? createTokenEstimator();

	const resolved = await Promise.all(
		input.template.segments.map((segment) =>
			resolveSegment(segment, input, facts),
		),
	);

	const tokenCounts = resolved.map((item) =>
		countSegmentTokens(item, estimator),
	);

	const forceIncludeSet = new Set(input.forceIncludeSegmentIds ?? []);
	const { keptIndexes, forcedHotIndexes } = selectWithinBudget(
		resolved,
		tokenCounts,
		input.budgetTokens,
		forceIncludeSet,
	);
	const emitOrder = buildEmitOrder(resolved, forcedHotIndexes);

	// 先把保留下来的消息按模板顺序（被强制落入热后缀的分段移至历史之后、契约之前）拼起来，再决定 suffix 落到哪一条 user 消息上。
	const messages: ContextMessage[] = [];
	const suffixIndexes = new Set<number>();
	const suffixes: string[] = [];
	const loreEntryIds: string[] = [];
	const retrievalNodeIds: string[] = [];
	const seenLoreEntryIds = new Set<string>();
	const seenRetrievalNodeIds = new Set<string>();
	let sceneAnalysisNodeId: string | null = null;
	for (const index of emitOrder) {
		const item = resolved[index] as ResolvedSegment;
		if (item.status !== "candidate" || !keptIndexes.has(index)) continue;
		const routedToHot = forcedHotIndexes.has(index);
		messages.push(...(item.messages ?? []));
		if (item.suffix !== undefined) {
			if (routedToHot) {
				messages.push({ role: "system", content: item.suffix });
			} else {
				suffixIndexes.add(index);
				suffixes.push(item.suffix);
			}
		}
		for (const entryId of item.references?.loreEntryIds ?? []) {
			if (seenLoreEntryIds.has(entryId)) continue;
			seenLoreEntryIds.add(entryId);
			loreEntryIds.push(entryId);
		}
		if (item.references?.sceneAnalysisNodeId !== undefined) {
			sceneAnalysisNodeId = item.references.sceneAnalysisNodeId;
		}
		for (const nodeId of item.retrieval?.injectedNodeIds ?? []) {
			if (seenRetrievalNodeIds.has(nodeId)) continue;
			seenRetrievalNodeIds.add(nodeId);
			retrievalNodeIds.push(nodeId);
		}
	}
	let lastUserIndex = -1;
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		if (messages[index]?.role === "user") {
			lastUserIndex = index;
			break;
		}
	}
	const suffixLanded = suffixIndexes.size > 0 && lastUserIndex >= 0;
	if (suffixLanded) {
		const target = messages[lastUserIndex] as ContextMessage;
		const joined = suffixes.join("\n");
		const content = target.content
			? `${target.content}${SUFFIX_SEPARATOR}${joined}`
			: joined;
		messages[lastUserIndex] = {
			role: "user",
			content,
			...(target.attachments ? { attachments: target.attachments } : {}),
		};
	}

	const segments: AssembledContextSegment[] = [];
	const entries: ContextTraceEntry[] = [];
	let totalTokens = 0;
	for (const index of emitOrder) {
		const item = resolved[index] as ResolvedSegment;
		const hasSuffix = suffixIndexes.has(index);
		const routedToHot = forcedHotIndexes.has(index);
		const tokens = tokenCounts[index] as number;
		let status: ContextTraceStatus =
			item.status === "candidate"
				? keptIndexes.has(index)
					? "included"
					: "budget-dropped"
				: item.status;
		// 没有玩家消息时 suffix 无处拼接，整个片段记为缺失且不占预算。
		if (status === "included" && hasSuffix && !suffixLanded) {
			status = "missing-slot";
		}
		const entryTokens = status === "missing-slot" ? 0 : tokens;
		if (status === "included") totalTokens += entryTokens;
		const preview =
			status === "budget-dropped" ||
			(status === "included" && forceIncludeSet.has(item.segment.id))
				? buildSegmentPreview(item.messages, item.suffix)
				: undefined;
		entries.push({
			segmentId: item.segment.id,
			kind: item.segment.kind,
			slot: item.segment.kind === "slot" ? item.segment.slot : null,
			source: item.source,
			priority: item.segment.priority ?? 0,
			tokens: entryTokens,
			status,
			...(status === "included" && routedToHot
				? { zone: "hotSuffix" as const }
				: {}),
			...(preview === undefined ? {} : { preview }),
			...(status === "included" && hasSuffix
				? { appendedTo: "last-user" as const }
				: {}),
			...(item.history === undefined ? {} : { history: item.history }),
			...(item.retrieval === undefined ? {} : { retrieval: item.retrieval }),
			...(item.items === undefined ? {} : { items: item.items }),
		});
		if (status === "included") {
			const segMessages =
				routedToHot && item.suffix !== undefined
					? [
							...(item.messages ?? []),
							{ role: "system" as const, content: item.suffix },
						]
					: (item.messages ?? []);
			segments.push({
				segmentId: item.segment.id,
				kind: item.segment.kind,
				slot: item.segment.kind === "slot" ? item.segment.slot : null,
				source: item.source,
				tokens,
				messages: segMessages,
				...(routedToHot ? { zone: "hotSuffix" as const } : {}),
				...(item.historyBlocks === undefined
					? {}
					: { historyBlocks: item.historyBlocks }),
				...(item.chapterArchives === undefined
					? {}
					: { chapterArchives: item.chapterArchives }),
			});
		}
	}

	const hooks = resolved.flatMap((item) =>
		item.hook === undefined ? [] : [item.hook],
	);

	return {
		messages,
		segments,
		trace: {
			budgetTokens: input.budgetTokens,
			totalTokens,
			entries,
		},
		references: { loreEntryIds, sceneAnalysisNodeId, retrievalNodeIds },
		...(hooks.length === 0 ? {} : { hooks }),
	};
}

async function resolveSegment(
	segment: ContextSegment,
	input: ContextAssemblyInput,
	facts: ContextConditionFacts,
): Promise<ResolvedSegment> {
	const fallbackSource =
		segment.kind === "static"
			? `template:${input.template.id}/${segment.id}`
			: `slot:${segment.slot}`;
	if (
		segment.when !== undefined &&
		!evaluateContextCondition(segment.when, facts)
	) {
		return {
			segment,
			messages: null,
			source: fallbackSource,
			status: "condition-false",
		};
	}
	if (segment.kind === "static") {
		return {
			segment,
			messages: [{ role: segment.role ?? "system", content: segment.text }],
			source: fallbackSource,
			status: "candidate",
		};
	}

	const provider = input.providers?.[segment.slot];
	if (provider === undefined) {
		return {
			segment,
			messages: null,
			source: fallbackSource,
			status: "missing-slot",
		};
	}
	const request: ContextSlotRequest = {
		slot: segment.slot,
		storyId: input.storyId,
		nodeId: input.nodeId ?? null,
		switches: facts.switches,
		state: facts.state,
		budgetTokens: input.budgetTokens,
		...(input.featureOverrides === undefined
			? {}
			: { featureOverrides: input.featureOverrides }),
		...(input.directorPush === undefined
			? {}
			: { directorPush: input.directorPush }),
	};
	let content: ContextSlotContent | null;
	let hook: TurnHookTraceEntry | undefined;
	if (provider.plugin === undefined) {
		content = await provider.provide(request);
	} else {
		const run = await runTurnHook({
			extension: "context.slot",
			hook: segment.slot,
			plugin: provider.plugin,
			budgetMs: input.hookBudgetMs,
			run: async (budget) => await provider.provide({ ...request, budget }),
		});
		hook = run.trace;
		content = run.value;
	}
	if (content === null) {
		return {
			segment,
			messages: null,
			source: fallbackSource,
			status: "missing-slot",
			...(hook === undefined ? {} : { hook }),
		};
	}
	assertSlotContent(content, segment.slot);
	if (content.messages.length === 0 && content.suffix === undefined) {
		return {
			segment,
			messages: null,
			source: fallbackSource,
			status: "missing-slot",
			...(hook === undefined ? {} : { hook }),
		};
	}
	const { historyBlocks, chapterArchives, retrieval, references, items } =
		content;
	return {
		segment,
		messages: content.messages,
		source: content.source,
		status: "candidate",
		...(hook === undefined ? {} : { hook }),
		...(content.suffix === undefined ? {} : { suffix: content.suffix }),
		...(content.history === undefined ? {} : { history: content.history }),
		...(historyBlocks ? { historyBlocks } : {}),
		...(chapterArchives ? { chapterArchives } : {}),
		...(retrieval ? { retrieval } : {}),
		...(references ? { references } : {}),
		...(items ? { items } : {}),
	};
}

function assertSlotContent(
	content: ContextSlotContent,
	slot: ContextSlotName,
): void {
	if (typeof content.source !== "string" || content.source.length === 0) {
		throw new Error(`槽位 ${slot} 的来源描述必须是非空字符串`);
	}
	if (!Array.isArray(content.messages)) {
		throw new Error(`槽位 ${slot} 的 messages 必须是数组`);
	}
	for (const message of content.messages) {
		if (MESSAGE_ROLE_BY_NAME[message.role] !== true) {
			throw new Error(
				`槽位 ${slot} 返回了不合法的消息角色：${String(message.role)}`,
			);
		}
		const hasAtt = (message.attachments?.length ?? 0) > 0;
		if (typeof message.content !== "string" || (!message.content && !hasAtt)) {
			throw new Error(`槽位 ${slot} 返回的消息内容必须是非空字符串`);
		}
	}
	if (
		content.suffix !== undefined &&
		(typeof content.suffix !== "string" || !content.suffix)
	) {
		throw new Error(`槽位 ${slot} 的 suffix 必须是非空字符串`);
	}
	if (content.items !== undefined) {
		if (!Array.isArray(content.items)) {
			throw new Error(`槽位 ${slot} 的 items 必须是数组`);
		}
		for (const item of content.items) {
			if (typeof item.label !== "string" || item.label.length === 0) {
				throw new Error(`槽位 ${slot} 的 items.label 必须是非空字符串`);
			}
			if (
				typeof item.tokens !== "number" ||
				!Number.isFinite(item.tokens) ||
				item.tokens < 0
			) {
				throw new Error(`槽位 ${slot} 的 items.tokens 必须是非负有限数字`);
			}
			if (typeof item.source?.kind !== "string") {
				throw new Error(`槽位 ${slot} 的 items.source 必须带 kind`);
			}
		}
	}
	if (content.references !== undefined) {
		const references = content.references;
		if (typeof references !== "object" || references === null) {
			throw new Error(`槽位 ${slot} 的 references 必须是对象`);
		}
		if (references.loreEntryIds !== undefined) {
			if (!Array.isArray(references.loreEntryIds)) {
				throw new Error(`槽位 ${slot} 的 references.loreEntryIds 必须是数组`);
			}
			for (const entryId of references.loreEntryIds) {
				if (typeof entryId !== "string" || entryId.length === 0) {
					throw new Error(
						`槽位 ${slot} 的 references.loreEntryIds 必须是非空字符串数组`,
					);
				}
			}
		}
		if (
			references.sceneAnalysisNodeId !== undefined &&
			references.sceneAnalysisNodeId !== null &&
			(typeof references.sceneAnalysisNodeId !== "string" ||
				references.sceneAnalysisNodeId.length === 0)
		) {
			throw new Error(
				`槽位 ${slot} 的 references.sceneAnalysisNodeId 必须是非空字符串或 null`,
			);
		}
	}
}

/** 拼接到玩家原文与多段 suffix 之间的分隔符。 */
const SUFFIX_SEPARATOR = "\n\n";

function estimateTokens(text: string, estimator: TokenEstimator): number {
	const tokens = estimator(text);
	if (!Number.isFinite(tokens) || tokens < 0) {
		throw new Error("token 估算必须返回非负有限数字");
	}
	return tokens;
}

function countSegmentTokens(
	item: ResolvedSegment,
	estimator: TokenEstimator,
): number {
	let total =
		item.messages === null ? 0 : countMessageTokens(item.messages, estimator);
	if (item.suffix !== undefined)
		total += estimateTokens(item.suffix, estimator);
	return total;
}

function countMessageTokens(
	messages: readonly ContextMessage[],
	estimator: TokenEstimator,
): number {
	let total = 0;
	for (const message of messages) {
		const tokens = estimator(message.content);
		if (!Number.isFinite(tokens) || tokens < 0) {
			throw new Error("token 估算必须返回非负有限数字");
		}
		total += tokens;
	}
	return total;
}

function buildSegmentPreview(
	messages: readonly ContextMessage[] | null,
	suffix?: string,
	maxLength = 600,
): string | undefined {
	const parts: string[] = [];
	for (const message of messages ?? []) {
		const trimmed = message.content.trim();
		if (trimmed.length > 0) parts.push(trimmed);
	}
	if (suffix !== undefined && suffix.trim().length > 0) {
		parts.push(suffix.trim());
	}
	const joined = parts.join("\n").trim();
	if (joined.length === 0) return undefined;
	return joined.length <= maxLength ? joined : `${joined.slice(0, maxLength)}…`;
}

const COLD_PREFIX_SLOTS: ReadonlySet<string> = new Set([
	"character",
	"persona",
	"lore_constant",
	"summary",
]);

function selectBaselineIndexes(
	resolved: readonly ResolvedSegment[],
	tokenCounts: readonly number[],
	budgetTokens: number,
): Set<number> {
	const candidates = resolved.flatMap((item, index) =>
		item.status === "candidate" ? [index] : [],
	);
	candidates.sort((left, right) => {
		const leftPriority = resolved[left]?.segment.priority ?? 0;
		const rightPriority = resolved[right]?.segment.priority ?? 0;
		return rightPriority - leftPriority || left - right;
	});
	const kept = new Set<number>();
	let used = 0;
	for (const index of candidates) {
		const tokens = tokenCounts[index] as number;
		if (used + tokens <= budgetTokens) {
			kept.add(index);
			used += tokens;
		}
	}
	return kept;
}

function isProtectedPrefixSegment(
	item: ResolvedSegment,
	index: number,
	historyIndex: number,
): boolean {
	if (item.segment.id === WRITING_CONTRACT_SEGMENT_ID) return false;
	if (
		item.segment.id === "history" ||
		(item.segment.kind === "slot" && item.segment.slot === "history")
	) {
		return true;
	}
	if (
		COLD_PREFIX_SLOTS.has(item.segment.id) ||
		(item.segment.kind === "slot" && COLD_PREFIX_SLOTS.has(item.segment.slot))
	) {
		return true;
	}
	return historyIndex !== -1 && index < historyIndex;
}

function buildEmitOrder(
	resolved: readonly ResolvedSegment[],
	forcedHotIndexes: ReadonlySet<number>,
): number[] {
	if (forcedHotIndexes.size === 0) {
		return resolved.map((_, index) => index);
	}
	const main: number[] = [];
	const hot: number[] = [];
	const contract: number[] = [];
	resolved.forEach((item, index) => {
		if (item.segment.id === WRITING_CONTRACT_SEGMENT_ID) {
			contract.push(index);
		} else if (forcedHotIndexes.has(index)) {
			hot.push(index);
		} else {
			main.push(index);
		}
	});
	return [...main, ...hot, ...contract];
}

function selectWithinBudget(
	resolved: readonly ResolvedSegment[],
	tokenCounts: readonly number[],
	budgetTokens: number,
	forceIncludeSet: ReadonlySet<string>,
): {
	readonly keptIndexes: ReadonlySet<number>;
	readonly forcedHotIndexes: ReadonlySet<number>;
} {
	const baselineKept = selectBaselineIndexes(
		resolved,
		tokenCounts,
		budgetTokens,
	);
	if (forceIncludeSet.size === 0) {
		return { keptIndexes: baselineKept, forcedHotIndexes: new Set() };
	}

	const historyIndex = resolved.findIndex(
		(item) =>
			item.segment.id === "history" ||
			(item.segment.kind === "slot" && item.segment.slot === "history"),
	);
	const keptIndexes = new Set<number>();
	const forcedHotIndexes = new Set<number>();
	let used = 0;

	// 第一轮：先锁定基准轮已入选的冷前缀、历史与写作契约，确保 G4 coldHash/coldBytes 绝不被再注入挤出。
	for (const index of baselineKept) {
		const item = resolved[index] as ResolvedSegment;
		if (
			isProtectedPrefixSegment(item, index, historyIndex) ||
			item.segment.id === WRITING_CONTRACT_SEGMENT_ID
		) {
			keptIndexes.add(index);
			used += tokenCounts[index] as number;
		}
	}

	// 第二轮：强制带入分段（曾丢弃的冷前缀段或预算溢出段一律落入热后缀，不改写冷前缀）。
	const forcedCandidates = resolved
		.flatMap((item, index) =>
			item.status === "candidate" &&
			!keptIndexes.has(index) &&
			forceIncludeSet.has(item.segment.id)
				? [index]
				: [],
		)
		.sort((left, right) => {
			const leftPriority = resolved[left]?.segment.priority ?? 0;
			const rightPriority = resolved[right]?.segment.priority ?? 0;
			return rightPriority - leftPriority || left - right;
		});
	for (const index of forcedCandidates) {
		const item = resolved[index] as ResolvedSegment;
		const tokens = tokenCounts[index] as number;
		const isPrefix = isProtectedPrefixSegment(item, index, historyIndex);
		keptIndexes.add(index);
		if (isPrefix || used + tokens > budgetTokens) {
			forcedHotIndexes.add(index);
		}
		used += tokens;
	}

	// 第三轮：按优先级填满剩余预算（不让基准轮未选中的冷前缀段趁机改写冷前缀）。
	const remainingCandidates = resolved
		.flatMap((item, index) => {
			if (
				item.status !== "candidate" ||
				keptIndexes.has(index) ||
				forceIncludeSet.has(item.segment.id)
			) {
				return [];
			}
			if (
				isProtectedPrefixSegment(item, index, historyIndex) &&
				!baselineKept.has(index)
			) {
				return [];
			}
			return [index];
		})
		.sort((left, right) => {
			const leftPriority = resolved[left]?.segment.priority ?? 0;
			const rightPriority = resolved[right]?.segment.priority ?? 0;
			return rightPriority - leftPriority || left - right;
		});
	for (const index of remainingCandidates) {
		const tokens = tokenCounts[index] as number;
		if (used + tokens <= budgetTokens) {
			keptIndexes.add(index);
			used += tokens;
		}
	}

	return { keptIndexes, forcedHotIndexes };
}
