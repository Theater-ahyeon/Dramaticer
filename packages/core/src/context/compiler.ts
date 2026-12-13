import {
	type CompiledCacheMeta,
	type CompiledChapterArchive,
	type CompiledHistoryBlock,
	type CompiledPromptMessage,
	type CompiledTurnIR,
	type CompiledZoneTokens,
	type SerializeCompiledTurnOptions,
	type TransportRewriter,
	createCompiledTurnIR,
	estimateAttachmentTokens,
	fingerprintColdPrefix,
	serializeCompiledTurnIR,
} from "../domain/compiled-turn.js";
import {
	DEFAULT_TURN_HOOK_BUDGET_MS,
	type TurnHookTraceEntry,
} from "../domain/extensions.js";
import type { LlmMessage } from "../domain/llm.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";
import type {
	AssembledContext,
	AssembledContextSegment,
	ContextTrace,
	ContextTraceEntry,
} from "./assembler.js";
import { WRITING_CONTRACT_SEGMENT_ID } from "./template.js";

/** 原生模式 `hotSuffix` 默认预算上限（tokens），守住三层单调缓存热后缀紧凑性。 */
export const DEFAULT_NATIVE_HOT_SUFFIX_TOKEN_BUDGET = 800;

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
	/** 原生热后缀硬上限（可选，原生模式默认 800 tokens）。 */
	readonly hotSuffixBudgetTokens?: number;
	readonly supplements?: readonly TurnContextSupplement[];
	readonly inHistoryInsertions?: readonly InHistoryInsertion[];
	readonly assistantPrefill?: string | null;
	readonly transportRewriter?: TransportRewriter | null;
	readonly transportRewriterPlugin?: string;
	readonly rewriterBudgetMs?: number;
	readonly tokenEstimator?: TokenEstimator;
	readonly forceIncludeSegmentIds?: readonly string[];
}

export interface CompiledTurnResult {
	readonly ir: CompiledTurnIR;
	readonly messages: readonly LlmMessage[];
	readonly trace: ContextTrace;
	readonly cache: CompiledCacheMeta;
	readonly hookTrace?: TurnHookTraceEntry;
}

function toPromptMessage(msg: CompiledPromptMessage): CompiledPromptMessage {
	return msg.attachments !== undefined && msg.attachments.length > 0
		? { role: msg.role, content: msg.content, attachments: msg.attachments }
		: { role: msg.role, content: msg.content };
}

function estimateMessageTokens(
	message: CompiledPromptMessage,
	estimator: TokenEstimator,
): number {
	return (
		estimator(message.content) + estimateAttachmentTokens(message.attachments)
	);
}

function estimateMessagesTokens(
	messages: readonly CompiledPromptMessage[],
	estimator: TokenEstimator,
): number {
	let total = 0;
	for (const m of messages) total += estimateMessageTokens(m, estimator);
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

function truncateTextToTokenBudget(
	text: string,
	maxTokens: number,
	estimator: TokenEstimator,
): string {
	if (estimator(text) <= maxTokens) return text;
	if (maxTokens <= 0) return "";
	const suffix = "…（已截断）";
	const suffixTokens = estimator(suffix);
	const bodyBudget = Math.max(1, maxTokens - suffixTokens);
	const lines = text.split("\n");
	const keptLines: string[] = [];
	for (const line of lines) {
		const candidate =
			keptLines.length === 0 ? line : `${keptLines.join("\n")}\n${line}`;
		if (estimator(candidate) <= bodyBudget) {
			keptLines.push(line);
			continue;
		}
		if (keptLines.length === 0) {
			const sentences = line.split(/(?<=[。！？；.!?\n])/);
			let acc = "";
			for (const sentence of sentences) {
				const next = `${acc}${sentence}`;
				if (estimator(next) <= bodyBudget) {
					acc = next;
				} else {
					break;
				}
			}
			if (acc.trim().length > 0) {
				keptLines.push(acc.trimEnd());
			} else {
				let lo = 0;
				let hi = line.length;
				while (lo < hi) {
					const mid = Math.ceil((lo + hi) / 2);
					if (estimator(line.slice(0, mid)) <= bodyBudget) lo = mid;
					else hi = mid - 1;
				}
				if (lo > 0) keptLines.push(line.slice(0, lo).trimEnd());
			}
		}
		break;
	}
	const joined = keptLines.join("\n").trimEnd();
	if (joined.length === 0) {
		let lo = 0;
		let hi = text.length;
		while (lo < hi) {
			const mid = Math.ceil((lo + hi) / 2);
			if (estimator(text.slice(0, mid)) <= bodyBudget) lo = mid;
			else hi = mid - 1;
		}
		return lo > 0
			? `${text.slice(0, lo).trimEnd()}${suffix}`
			: text.slice(0, 1);
	}
	return `${joined}${suffix}`;
}

function resolveHotSuffixSlotSoftCap(
	segmentId: string,
	slot: string | null,
	budgetTokens: number,
): number | null {
	if (segmentId === "plan:本轮准备") {
		return 450;
	}
	const scale = Math.max(
		1,
		budgetTokens / DEFAULT_NATIVE_HOT_SUFFIX_TOKEN_BUDGET,
	);
	const key = slot ?? segmentId;
	if (key === "lore_dynamic" || key === "codex_dynamic") {
		return Math.round(380 * scale);
	}
	if (key === "situation") return Math.round(220 * scale);
	if (key === "memory") return Math.round(200 * scale);
	if (
		key === "director" ||
		key === "scene_card" ||
		key === "blueprint" ||
		key === "world:幕后动态"
	) {
		return Math.round(250 * scale);
	}
	return null;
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
		if (block?.kind !== "scene-anchor" && block?.role === "user") {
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
		for (const m of ir.coldPrefix) baseMessages.push(toPromptMessage(m));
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

		for (let i = 0; i <= historyCount; i += 1) {
			for (const item of insertAt.get(i) ?? []) {
				baseMessages.push(toPromptMessage(item.message));
			}
			const block = ir.historyBlocks[i];
			if (block !== undefined) {
				baseMessages.push(
					block.kind !== "scene-anchor" &&
						block.attachments !== undefined &&
						block.attachments.length > 0
						? {
								role: block.role,
								content: block.content,
								attachments: block.attachments,
							}
						: { role: block.role, content: block.content },
				);
			}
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
	let contract: CompiledPromptMessage | null = null;
	let trailingSceneAnchor: CompiledPromptMessage | null = null;
	let trailingPlayerMessage: CompiledPromptMessage | null = null;
	let layoutDegraded = false;
	let layoutDegradationReason: string | null = null;
	let layoutBreakFloor: number | null = null;

	const assembledEntries = input.assembled.trace.entries.map((entry) => ({
		...entry,
	}));
	const assembledEntryById = new Map<
		string,
		(typeof assembledEntries)[number]
	>();
	for (const entry of assembledEntries) {
		if (entry.status === "included") {
			assembledEntryById.set(entry.segmentId, entry);
		}
	}

	interface HotSuffixEntry {
		readonly sourceKind: "assembled" | "supplement";
		readonly segmentId: string;
		readonly slot: string | null;
		readonly priority: number;
		readonly forced: boolean;
		tokens: number;
		messages: readonly CompiledPromptMessage[];
	}
	const hotSuffixEntries: HotSuffixEntry[] = [];
	const forceIncludeSet = new Set(input.forceIncludeSegmentIds ?? []);
	const pushAssembledHotSuffix = (segment: AssembledContextSegment): void => {
		const msgs = segment.messages.map(toPromptMessage);
		const traceEntry = assembledEntryById.get(segment.segmentId);
		hotSuffixEntries.push({
			sourceKind: "assembled",
			segmentId: segment.segmentId,
			slot: segment.slot,
			priority: traceEntry?.priority ?? 0,
			forced:
				forceIncludeSet.has(segment.segmentId) ||
				msgs.some((m) => m.role === "user"),
			tokens: estimateMessagesTokens(msgs, estimator),
			messages: msgs,
		});
	};

	segments.forEach((segment, index) => {
		if (segment.segmentId === WRITING_CONTRACT_SEGMENT_ID) {
			const first = segment.messages[0];
			if (first !== undefined) {
				contract = { role: first.role, content: first.content };
			}
			return;
		}
		if (segment.zone === "hotSuffix") {
			pushAssembledHotSuffix(segment);
			return;
		}
		if (historyIdx !== -1 && index === historyIdx) {
			const applied = applySuffixToHistoryBlocks(
				input.assembled,
				segmentToHistoryBlocks(segment),
			);
			const lastBlock = applied[applied.length - 1];
			if (
				lastBlock !== undefined &&
				lastBlock.kind !== "scene-anchor" &&
				lastBlock.role === "user"
			) {
				trailingPlayerMessage = {
					role: "user",
					content: lastBlock.content,
					...(lastBlock.attachments === undefined ||
					lastBlock.attachments.length === 0
						? {}
						: { attachments: lastBlock.attachments }),
				};
				applied.pop();
				const prevBlock = applied[applied.length - 1];
				if (
					prevBlock !== undefined &&
					prevBlock.kind === "scene-anchor" &&
					(prevBlock.sceneStartNodeId === lastBlock.nodeId ||
						prevBlock.nodeId === `scene-anchor:${lastBlock.nodeId}`)
				) {
					trailingSceneAnchor = {
						role: prevBlock.role,
						content: prevBlock.content,
					};
					applied.pop();
				}
			}
			historyBlocks = applied;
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
			for (const message of segment.messages)
				coldPrefix.push(toPromptMessage(message));
			return;
		}
		pushAssembledHotSuffix(segment);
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
			tokens: estimateMessageTokens(insertion.message, estimator),
		});
		orderIndex += 1;
	}

	const initialBudget = Math.max(
		0,
		input.budgetTokens - input.assembled.trace.totalTokens,
	);
	// G4：由 assembler 一次性强制带入的热后缀分段（如 reinject memory）不得挤压基准冷前缀补充项的预算判定，
	// 否则重注入一轮会让 writing:写作选项 等冷前缀补充项被挤出并击穿整条 coldHash。
	const forcedAssembledTokens =
		forceIncludeSet.size === 0
			? 0
			: assembledEntries.reduce(
					(sum, entry) =>
						entry.status === "included" && forceIncludeSet.has(entry.segmentId)
							? sum + entry.tokens
							: sum,
					0,
				);
	const baselineBudget = Math.max(
		0,
		input.budgetTokens -
			Math.max(0, input.assembled.trace.totalTokens - forcedAssembledTokens),
	);
	const byPriority = [...candidates].sort(
		(left, right) =>
			right.item.priority - left.item.priority ||
			left.orderIndex - right.orderIndex,
	);
	const baselineOrders = new Set<number>();
	{
		let baselineRemaining = baselineBudget;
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
	const extraEntryById = new Map<string, ContextTraceEntry>();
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
		const entry: ContextTraceEntry = {
			segmentId: candidate.item.id,
			kind: "static",
			slot: null,
			source: candidate.item.source,
			priority: candidate.item.priority,
			tokens: candidate.tokens,
			status: included ? "included" : "budget-dropped",
			zone,
			...(preview === undefined ? {} : { preview }),
		};
		extraEntries.push(entry);
		extraEntryById.set(candidate.item.id, entry);
		if (!included) continue;
		addedTokens += candidate.tokens;
		if (candidate.kind === "in-history") {
			keptInHistory.push(candidate.item);
		} else if (zone === "coldPrefix") {
			for (const msg of candidate.item.messages)
				coldPrefix.push(toPromptMessage(msg));
		} else {
			const msgs = candidate.item.messages.map(toPromptMessage);
			hotSuffixEntries.push({
				sourceKind: "supplement",
				segmentId: candidate.item.id,
				slot: null,
				priority: candidate.item.priority,
				forced:
					forceIncludeSet.has(candidate.item.id) ||
					candidate.item.id.startsWith("reroll:") ||
					candidate.item.id.startsWith("reinject:") ||
					msgs.some((msg) => msg.role === "user"),
				tokens: candidate.tokens,
				messages: msgs,
			});
		}
	}

	let droppedAssembledTokens = 0;
	const truncateEntry = (entry: HotSuffixEntry, targetTokens: number): void => {
		if (entry.tokens <= targetTokens || entry.messages.length === 0) return;
		const lastMsg = entry.messages[entry.messages.length - 1];
		if (lastMsg === undefined) return;
		const prefixTokens = estimateMessagesTokens(
			entry.messages.slice(0, -1),
			estimator,
		);
		const attTokens = estimateAttachmentTokens(lastMsg.attachments);
		const msgBudget = Math.max(1, targetTokens - prefixTokens - attTokens);
		const truncated = truncateTextToTokenBudget(
			lastMsg.content,
			msgBudget,
			estimator,
		);
		const nextMsgs = [
			...entry.messages.slice(0, -1),
			toPromptMessage({ ...lastMsg, content: truncated }),
		];
		const nextTokens = estimateMessagesTokens(nextMsgs, estimator);
		const delta = entry.tokens - nextTokens;
		if (delta <= 0) return;
		entry.messages = nextMsgs;
		entry.tokens = nextTokens;
		if (entry.sourceKind === "assembled") {
			const traceIdx = assembledEntries.findIndex(
				(item) =>
					item.segmentId === entry.segmentId && item.status === "included",
			);
			if (traceIdx !== -1) {
				const prev = assembledEntries[traceIdx] as ContextTraceEntry;
				assembledEntries[traceIdx] = { ...prev, tokens: nextTokens };
				droppedAssembledTokens += delta;
			}
		} else {
			const extraIdx = extraEntries.findIndex(
				(item) =>
					item.segmentId === entry.segmentId && item.status === "included",
			);
			if (extraIdx !== -1) {
				const prev = extraEntries[extraIdx] as ContextTraceEntry;
				extraEntries[extraIdx] = { ...prev, tokens: nextTokens };
				addedTokens -= delta;
			}
		}
	};

	if (input.hotSuffixBudgetTokens !== undefined) {
		const hotBudget = input.hotSuffixBudgetTokens;
		for (const entry of hotSuffixEntries) {
			const softCap = resolveHotSuffixSlotSoftCap(
				entry.segmentId,
				entry.slot,
				hotBudget,
			);
			if (
				softCap !== null &&
				entry.tokens > softCap &&
				(!entry.forced || entry.segmentId === "plan:本轮准备")
			) {
				truncateEntry(entry, softCap);
			}
		}

		let hotTokens = hotSuffixEntries.reduce(
			(sum, item) => sum + item.tokens,
			0,
		);
		if (hotTokens > hotBudget) {
			const forcedTokens = hotSuffixEntries
				.filter((item) => item.forced)
				.reduce((sum, item) => sum + item.tokens, 0);
			const reducible = hotSuffixEntries.filter((item) => !item.forced);
			const totalReducible = reducible.reduce(
				(sum, item) => sum + item.tokens,
				0,
			);
			const availableForNonForced = Math.max(0, hotBudget - forcedTokens);
			if (totalReducible > 0 && availableForNonForced > 0) {
				for (const entry of reducible) {
					const share = Math.max(
						40,
						Math.floor((entry.tokens * availableForNonForced) / totalReducible),
					);
					if (entry.tokens > share) {
						truncateEntry(entry, share);
					}
				}
				hotTokens = hotSuffixEntries.reduce(
					(sum, item) => sum + item.tokens,
					0,
				);
			}
		}
		while (hotTokens > hotBudget) {
			let dropIndex = -1;
			let lowestPriority = Number.POSITIVE_INFINITY;
			for (let i = 0; i < hotSuffixEntries.length; i += 1) {
				const item = hotSuffixEntries[i];
				if (item === undefined || item.forced) continue;
				if (item.priority <= lowestPriority) {
					lowestPriority = item.priority;
					dropIndex = i;
				}
			}
			if (dropIndex === -1) break;
			const [dropped] = hotSuffixEntries.splice(dropIndex, 1);
			if (dropped === undefined) break;
			hotTokens -= dropped.tokens;
			if (dropped.sourceKind === "assembled") {
				const traceIdx = assembledEntries.findIndex(
					(entry) =>
						entry.segmentId === dropped.segmentId &&
						entry.status === "included",
				);
				if (traceIdx !== -1) {
					const prev = assembledEntries[traceIdx] as ContextTraceEntry;
					const preview =
						prev.preview ?? formatSupplementPreview(dropped.messages);
					assembledEntries[traceIdx] = {
						...prev,
						status: "budget-dropped",
						zone: "hotSuffix",
						...(preview === undefined ? {} : { preview }),
					};
					droppedAssembledTokens += prev.tokens;
				}
			} else {
				const extraIdx = extraEntries.findIndex(
					(entry) =>
						entry.segmentId === dropped.segmentId &&
						entry.status === "included",
				);
				if (extraIdx !== -1) {
					const prev = extraEntries[extraIdx] as ContextTraceEntry;
					extraEntries[extraIdx] = {
						...prev,
						status: "budget-dropped",
					};
					addedTokens -= prev.tokens;
				}
			}
		}
	}
	if (trailingSceneAnchor !== null) {
		hotSuffixEntries.push({
			sourceKind: "assembled",
			segmentId: "history:scene-anchor",
			slot: null,
			priority: 100,
			forced: true,
			tokens: estimator(trailingSceneAnchor.content),
			messages: [trailingSceneAnchor],
		});
	}
	if (trailingPlayerMessage !== null) {
		hotSuffixEntries.push({
			sourceKind: "assembled",
			segmentId: "history:player-input",
			slot: null,
			priority: 100,
			forced: true,
			tokens: estimateMessageTokens(trailingPlayerMessage, estimator),
			messages: [trailingPlayerMessage],
		});
	}
	const hotSuffix: CompiledPromptMessage[] = hotSuffixEntries.flatMap(
		(item) => item.messages,
	);

	const zoneTokens: CompiledZoneTokens = {
		coldPrefix: estimateMessagesTokens(coldPrefix, estimator),
		chapterArchives: chapterArchives.reduce(
			(sum, archive) => sum + estimator(archive.content),
			0,
		),
		historyBlocks: historyBlocks.reduce(
			(sum, block) => sum + estimator(block.content),
			0,
		),
		hotSuffix: estimateMessagesTokens(hotSuffix, estimator),
		contract: contract === null ? 0 : estimator(contract.content),
	};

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
			zoneTokens,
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
	let hookTrace: TurnHookTraceEntry | undefined;
	if (activeRewriter !== null) {
		const rewriterBudgetMs =
			input.rewriterBudgetMs ?? DEFAULT_TURN_HOOK_BUDGET_MS;
		const rewriterPlugin =
			input.transportRewriterPlugin ?? "transport.rewriter";
		const startedAt = performance.now();
		try {
			const rewritten = activeRewriter(baseIR);
			const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
			if (durationMs > rewriterBudgetMs) {
				const reason = `传输改写器超时（${durationMs}ms > ${rewriterBudgetMs}ms），已跳过改写并回退原生编译序列`;
				messages = serializeCompiledTurnIR(baseIR, serializeOptions);
				finalIR = createCompiledTurnIR({
					coldPrefix,
					chapterArchives,
					historyBlocks,
					hotSuffix,
					contract,
					assistantPrefill: input.assistantPrefill ?? null,
					cache: {
						degraded: true,
						degradationReason: reason,
						breakFloor: baseIR.cache.breakFloor,
						coldPrefixHash,
						zoneTokens,
					},
				});
				hookTrace = {
					extension: "transport.rewriter",
					plugin: rewriterPlugin,
					hook: "transport.rewriter",
					durationMs,
					outcome: "timeout",
					reason,
				};
			} else {
				messages = rewritten.messages;
				finalIR = createCompiledTurnIR({
					coldPrefix,
					chapterArchives,
					historyBlocks,
					hotSuffix,
					contract,
					assistantPrefill: input.assistantPrefill ?? null,
					cache: {
						degraded: rewritten.degraded,
						degradationReason: rewritten.degradationReason,
						breakFloor: rewritten.breakFloor,
						coldPrefixHash,
						zoneTokens,
					},
				});
			}
		} catch (error) {
			const durationMs = Math.max(0, Math.round(performance.now() - startedAt));
			const reason =
				error instanceof Error
					? `传输改写器异常回退：${error.message}`
					: "传输改写器异常，已回退原生编译序列";
			messages = serializeCompiledTurnIR(baseIR, serializeOptions);
			finalIR = createCompiledTurnIR({
				coldPrefix,
				chapterArchives,
				historyBlocks,
				hotSuffix,
				contract,
				assistantPrefill: input.assistantPrefill ?? null,
				cache: {
					degraded: true,
					degradationReason: reason,
					breakFloor: baseIR.cache.breakFloor,
					coldPrefixHash,
					zoneTokens,
				},
			});
			hookTrace = {
				extension: "transport.rewriter",
				plugin: rewriterPlugin,
				hook: "transport.rewriter",
				durationMs,
				outcome: "timeout",
				reason,
			};
		}
	} else {
		messages = serializeCompiledTurnIR(baseIR, serializeOptions);
	}

	const trace: ContextTrace = {
		budgetTokens: input.budgetTokens,
		totalTokens: Math.max(
			0,
			input.assembled.trace.totalTokens - droppedAssembledTokens + addedTokens,
		),
		entries: [...assembledEntries, ...extraEntries],
	};

	return {
		ir: finalIR,
		messages,
		trace,
		cache: finalIR.cache,
		...(hookTrace === undefined ? {} : { hookTrace }),
	};
}
