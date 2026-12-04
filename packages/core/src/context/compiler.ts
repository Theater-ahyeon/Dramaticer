import {
	type CompiledCacheMeta,
	type CompiledChapterArchive,
	type CompiledHistoryBlock,
	type CompiledPromptMessage,
	type CompiledTurnIR,
	type SerializeCompiledTurnOptions,
	type TransportRewriter,
	createCompiledTurnIR,
	fingerprintColdPrefix,
	serializeCompiledTurnIR,
} from "../domain/compiled-turn.js";
import type { LlmMessage } from "../domain/llm.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";
import type {
	AssembledContext,
	AssembledContextSegment,
	ContextTrace,
	ContextTraceEntry,
} from "./assembler.js";
import { WRITING_CONTRACT_SEGMENT_ID } from "./template.js";

/** 冷前缀允许放置的静态/常驻槽位；其余槽位出现在 history 之前将触发缓存降级标记。 */
const COLD_SLOT_NAMES: ReadonlySet<string> = new Set([
	"character",
	"persona",
	"lore_constant",
	"summary",
]);

/** 由主编译器纳入统一预算与 dropped 追踪的回合补充消息（取代 turn.ts 旁路追加）。 */
export interface TurnContextSupplement {
	readonly id: string;
	readonly source: string;
	readonly zone: "coldPrefix" | "hotSuffix";
	readonly messages: readonly CompiledPromptMessage[];
	readonly priority: number;
}

/** 历史中插条目（仅用于原样/历史深插，触发 TransportRewriter 并强制标 cache-degraded）。 */
export interface InHistoryInsertion {
	readonly id: string;
	readonly source: string;
	readonly depth: number;
	readonly order: number;
	readonly message: CompiledPromptMessage;
	readonly priority: number;
}

export interface CompileTurnContextInput extends SerializeCompiledTurnOptions {
	readonly assembled: AssembledContext;
	readonly budgetTokens: number;
	readonly supplements?: readonly TurnContextSupplement[];
	readonly inHistoryInsertions?: readonly InHistoryInsertion[];
	readonly assistantPrefill?: string | null;
	readonly transportRewriter?: TransportRewriter | null;
	readonly tokenEstimator?: TokenEstimator;
	readonly forceIncludeSegmentIds?: readonly string[];
}

export interface CompiledTurnResult {
	readonly ir: CompiledTurnIR;
	readonly messages: readonly LlmMessage[];
	readonly trace: ContextTrace;
	readonly cache: CompiledCacheMeta;
}

function estimateMessagesTokens(
	messages: readonly CompiledPromptMessage[],
	estimator: TokenEstimator,
): number {
	let total = 0;
	for (const message of messages) {
		total += estimator(message.content);
	}
	return total;
}

function formatSupplementPreview(
	messages: readonly CompiledPromptMessage[],
	maxLength = 2000,
): string | undefined {
	const text = messages
		.map((msg) => msg.content.trim())
		.filter((part) => part.length > 0)
		.join("\n")
		.trim();
	if (text.length === 0) return undefined;
	return text.length <= maxLength ? text : `${text.slice(0, maxLength)}…`;
}

function applySuffixToHistoryBlocks(
	assembled: AssembledContext,
	blocks: readonly CompiledHistoryBlock[],
): CompiledHistoryBlock[] {
	const hasSuffix = assembled.trace.entries.some(
		(entry) => entry.appendedTo === "last-user",
	);
	if (!hasSuffix) return [...blocks];
	let lastAssembledUser: string | null = null;
	for (let i = assembled.messages.length - 1; i >= 0; i -= 1) {
		const message = assembled.messages[i];
		if (message?.role === "user") {
			lastAssembledUser = message.content;
			break;
		}
	}
	if (lastAssembledUser === null) return [...blocks];
	const next = [...blocks];
	for (let i = next.length - 1; i >= 0; i -= 1) {
		const block = next[i];
		if (block?.role === "user") {
			next[i] = { ...block, content: lastAssembledUser };
			break;
		}
	}
	return next;
}

function segmentToChapterArchives(
	segment: AssembledContextSegment,
): CompiledChapterArchive[] {
	if (
		segment.chapterArchives !== undefined &&
		segment.chapterArchives.length > 0
	) {
		return [...segment.chapterArchives];
	}
	return segment.messages.map((message, index) => ({
		id: `${segment.segmentId}:${index}`,
		startNodeId: "",
		endNodeId: "",
		content: message.content,
	}));
}

function segmentToHistoryBlocks(
	segment: AssembledContextSegment,
): CompiledHistoryBlock[] {
	if (segment.historyBlocks !== undefined && segment.historyBlocks.length > 0) {
		return [...segment.historyBlocks];
	}
	return segment.messages.map((message, index) => ({
		nodeId: `${segment.segmentId}:${index}`,
		role: message.role,
		content: message.content,
	}));
}

/**
 * 构造历史中插专用的显式 TransportRewriter：严格标记 cache-degraded 并报告击穿楼层（G4）。
 */
export function createInHistoryTransportRewriter(
	insertions: readonly InHistoryInsertion[],
	options: SerializeCompiledTurnOptions = {},
): TransportRewriter {
	return (ir: CompiledTurnIR) => {
		const baseMessages: LlmMessage[] = [];
		for (const m of ir.coldPrefix) {
			baseMessages.push({ role: m.role, content: m.content });
		}
		for (const archive of ir.chapterArchives) {
			baseMessages.push({ role: "system", content: archive.content });
		}
		const ordered = insertions
			.map((item, index) => ({ item, index }))
			.sort(
				(left, right) =>
					right.item.depth - left.item.depth ||
					left.item.order - right.item.order ||
					left.index - right.index,
			)
			.map(({ item }) => item);

		const insertAt = new Map<number, InHistoryInsertion[]>();
		let earliestBreakIndex: number | null = null;
		const historyCount = ir.historyBlocks.length;
		for (const item of ordered) {
			const target = Math.max(0, historyCount - item.depth);
			const bucket = insertAt.get(target);
			if (bucket === undefined) insertAt.set(target, [item]);
			else bucket.push(item);
			if (earliestBreakIndex === null || target < earliestBreakIndex) {
				earliestBreakIndex = target;
			}
		}

		for (let i = 0; i < historyCount; i += 1) {
			for (const item of insertAt.get(i) ?? []) {
				baseMessages.push({
					role: item.message.role,
					content: item.message.content,
				});
			}
			const block = ir.historyBlocks[i];
			if (block !== undefined) {
				baseMessages.push({ role: block.role, content: block.content });
			}
		}
		for (const item of insertAt.get(historyCount) ?? []) {
			baseMessages.push({
				role: item.message.role,
				content: item.message.content,
			});
		}

		const tailIR = createCompiledTurnIR({
			coldPrefix: [],
			chapterArchives: [],
			historyBlocks: [],
			hotSuffix: ir.hotSuffix,
			contract: ir.contract,
			assistantPrefill: ir.assistantPrefill,
			cache: ir.cache,
		});
		const tailMessages = serializeCompiledTurnIR(tailIR, options);
		for (const msg of tailMessages) {
			baseMessages.push(msg);
		}
		const breakFloor =
			earliestBreakIndex === null
				? null
				: Math.min(historyCount, earliestBreakIndex + 1);
		return {
			messages: Object.freeze(baseMessages),
			degraded: true,
			degradationReason:
				breakFloor === null
					? "历史中插条目破坏冷前缀连续性"
					: `历史中插条目位于第 ${breakFloor} 楼之前，破坏冷前缀连续性`,
			breakFloor,
		};
	};
}

/**
 * 唯一上下文编译出口（§2.3）：
 * 1. 把模板组装结果与所有回合补充项纳入同一预算与 `dropped` 追踪；
 * 2. 铸造品牌冻结 `CompiledTurnIR`，保持冷热分离与有序多角色 `hotSuffix`；
 * 3. 默认走确定性序列化；存在历史中插或显式原样 `TransportRewriter` 时强制标 `cache-degraded`。
 */
export function compileTurnContext(
	input: CompileTurnContextInput,
): CompiledTurnResult {
	const estimator = input.tokenEstimator ?? createTokenEstimator();
	const segments = input.assembled.segments;
	const historyIdx = segments.findIndex(
		(segment) => segment.slot === "history" || segment.segmentId === "history",
	);

	const coldPrefix: CompiledPromptMessage[] = [];
	const chapterArchives: CompiledChapterArchive[] = [];
	let historyBlocks: CompiledHistoryBlock[] = [];
	const hotSuffix: CompiledPromptMessage[] = [];
	let contract: CompiledPromptMessage | null = null;
	let layoutDegraded = false;
	let layoutDegradationReason: string | null = null;
	let layoutBreakFloor: number | null = null;

	segments.forEach((segment, index) => {
		if (segment.segmentId === WRITING_CONTRACT_SEGMENT_ID) {
			const first = segment.messages[0];
			if (first !== undefined) {
				contract = { role: first.role, content: first.content };
			}
			return;
		}
		if (segment.zone === "hotSuffix") {
			for (const message of segment.messages) {
				hotSuffix.push({ role: message.role, content: message.content });
			}
			return;
		}
		if (historyIdx !== -1 && index === historyIdx) {
			historyBlocks = applySuffixToHistoryBlocks(
				input.assembled,
				segmentToHistoryBlocks(segment),
			);
			return;
		}
		if (historyIdx === -1 || index < historyIdx) {
			if (segment.slot === "summary" || segment.segmentId === "summary") {
				chapterArchives.push(...segmentToChapterArchives(segment));
				return;
			}
			if (
				historyIdx !== -1 &&
				segment.kind === "slot" &&
				segment.slot !== null &&
				!COLD_SLOT_NAMES.has(segment.slot)
			) {
				layoutDegraded = true;
				layoutDegradationReason = `非冷热分离布局：易变槽位 ${segment.slot} 位于历史之前`;
				layoutBreakFloor = 1;
			}
			for (const message of segment.messages) {
				coldPrefix.push({ role: message.role, content: message.content });
			}
			return;
		}
		for (const message of segment.messages) {
			hotSuffix.push({ role: message.role, content: message.content });
		}
	});

	// 统一预算裁剪回合补充项与历史中插项，并完整记入 trace.entries（含 budget-dropped）。
	type BudgetCandidate =
		| {
				readonly kind: "supplement";
				readonly orderIndex: number;
				readonly item: TurnContextSupplement;
				readonly tokens: number;
		  }
		| {
				readonly kind: "in-history";
				readonly orderIndex: number;
				readonly item: InHistoryInsertion;
				readonly tokens: number;
		  };

	const candidates: BudgetCandidate[] = [];
	let orderIndex = 0;
	for (const supplement of input.supplements ?? []) {
		if (supplement.messages.length === 0) continue;
		candidates.push({
			kind: "supplement",
			orderIndex,
			item: supplement,
			tokens: estimateMessagesTokens(supplement.messages, estimator),
		});
		orderIndex += 1;
	}
	for (const insertion of input.inHistoryInsertions ?? []) {
		candidates.push({
			kind: "in-history",
			orderIndex,
			item: insertion,
			tokens: estimator(insertion.message.content),
		});
		orderIndex += 1;
	}

	const forceIncludeSet = new Set(input.forceIncludeSegmentIds ?? []);
	const initialBudget = Math.max(
		0,
		input.budgetTokens - input.assembled.trace.totalTokens,
	);
	const byPriority = [...candidates].sort(
		(left, right) =>
			right.item.priority - left.item.priority ||
			left.orderIndex - right.orderIndex,
	);
	const baselineOrders = new Set<number>();
	{
		let baselineRemaining = initialBudget;
		for (const candidate of byPriority) {
			if (candidate.tokens <= baselineRemaining) {
				baselineOrders.add(candidate.orderIndex);
				baselineRemaining -= candidate.tokens;
			}
		}
	}

	const keptOrders = new Set<number>();
	const forcedToHotOrders = new Set<number>();
	if (forceIncludeSet.size === 0) {
		for (const order of baselineOrders) keptOrders.add(order);
	} else {
		let remainingBudget = initialBudget;
		// 1) 先锁定基准轮已入选的冷前缀补充项，保证 G4 coldHash/coldBytes 不变。
		for (const candidate of candidates) {
			if (
				baselineOrders.has(candidate.orderIndex) &&
				candidate.kind === "supplement" &&
				candidate.item.zone === "coldPrefix"
			) {
				keptOrders.add(candidate.orderIndex);
				remainingBudget -= candidate.tokens;
			}
		}
		// 2) 强制带入的补充项即使剩余预算为 0 也要进入热后缀（且绝不写入冷前缀）。
		for (const candidate of byPriority) {
			if (
				keptOrders.has(candidate.orderIndex) ||
				!forceIncludeSet.has(candidate.item.id)
			) {
				continue;
			}
			keptOrders.add(candidate.orderIndex);
			remainingBudget -= candidate.tokens;
			if (
				candidate.kind === "supplement" &&
				candidate.item.zone === "coldPrefix"
			) {
				forcedToHotOrders.add(candidate.orderIndex);
			}
		}
		// 3) 剩余未强制的非冷前缀补充项按优先级填充剩余预算；优先挤出低优先级热后缀项。
		for (const candidate of byPriority) {
			if (
				keptOrders.has(candidate.orderIndex) ||
				forceIncludeSet.has(candidate.item.id)
			) {
				continue;
			}
			if (
				candidate.kind === "supplement" &&
				candidate.item.zone === "coldPrefix" &&
				!baselineOrders.has(candidate.orderIndex)
			) {
				continue;
			}
			if (candidate.tokens <= remainingBudget) {
				keptOrders.add(candidate.orderIndex);
				remainingBudget -= candidate.tokens;
			}
		}
	}

	const keptInHistory: InHistoryInsertion[] = [];
	const extraEntries: ContextTraceEntry[] = [];
	let addedTokens = 0;
	for (const candidate of candidates) {
		const included = keptOrders.has(candidate.orderIndex);
		const zone =
			candidate.kind === "in-history"
				? "in-history"
				: forcedToHotOrders.has(candidate.orderIndex)
					? "hotSuffix"
					: candidate.item.zone;
		const preview =
			candidate.kind === "in-history"
				? formatSupplementPreview([candidate.item.message])
				: formatSupplementPreview(candidate.item.messages);
		extraEntries.push({
			segmentId: candidate.item.id,
			kind: "static",
			slot: null,
			source: candidate.item.source,
			priority: candidate.item.priority,
			tokens: candidate.tokens,
			status: included ? "included" : "budget-dropped",
			zone,
			...(preview === undefined ? {} : { preview }),
		});
		if (!included) continue;
		addedTokens += candidate.tokens;
		if (candidate.kind === "in-history") {
			keptInHistory.push(candidate.item);
		} else if (zone === "coldPrefix") {
			for (const msg of candidate.item.messages) {
				coldPrefix.push({ role: msg.role, content: msg.content });
			}
		} else {
			for (const msg of candidate.item.messages) {
				hotSuffix.push({ role: msg.role, content: msg.content });
			}
		}
	}

	const coldPrefixHash = fingerprintColdPrefix(
		coldPrefix,
		chapterArchives,
		historyBlocks,
	);
	const baseIR = createCompiledTurnIR({
		coldPrefix,
		chapterArchives,
		historyBlocks,
		hotSuffix,
		contract,
		assistantPrefill: input.assistantPrefill ?? null,
		cache: {
			degraded: layoutDegraded,
			degradationReason: layoutDegradationReason,
			breakFloor: layoutBreakFloor,
			coldPrefixHash,
		},
	});

	const serializeOptions: SerializeCompiledTurnOptions = {
		supportsPrefill: input.supportsPrefill,
		prefillFallback: input.prefillFallback,
	};

	const activeRewriter: TransportRewriter | null =
		input.transportRewriter ??
		(keptInHistory.length > 0
			? createInHistoryTransportRewriter(keptInHistory, serializeOptions)
			: null);

	let messages: readonly LlmMessage[];
	let finalIR: CompiledTurnIR = baseIR;
	if (activeRewriter !== null) {
		const rewritten = activeRewriter(baseIR);
		messages = rewritten.messages;
		finalIR = createCompiledTurnIR({
			coldPrefix,
			chapterArchives,
			historyBlocks,
			hotSuffix,
			contract,
			assistantPrefill: input.assistantPrefill ?? null,
			cache: {
				degraded: true,
				degradationReason: rewritten.degradationReason,
				breakFloor: rewritten.breakFloor,
				coldPrefixHash,
			},
		});
	} else {
		messages = serializeCompiledTurnIR(baseIR, serializeOptions);
	}

	const trace: ContextTrace = {
		budgetTokens: input.budgetTokens,
		totalTokens: input.assembled.trace.totalTokens + addedTokens,
		entries: [...input.assembled.trace.entries, ...extraEntries],
	};

	return {
		ir: finalIR,
		messages,
		trace,
		cache: finalIR.cache,
	};
}
