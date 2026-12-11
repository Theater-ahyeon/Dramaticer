import { createPromptViewNodeTokenEstimator } from "../blocks/prompt-view-cache.js";
import type {
	ContextItemSource,
	ContextSlotContent,
	ContextSlotProvider,
	ContextTraceItem,
} from "../context/assembler.js";
import {
	type ChapterCompression,
	formatCompressionSections,
} from "../memory/compression.js";
import { reconcileRollingArchiveForNode } from "../memory/rolling-archive.js";
import type { SummaryLevel } from "../memory/summary.js";
import type { StoryStore } from "../store/story-store.js";
import { type TokenEstimator, createTokenEstimator } from "../tokens.js";
import type { TurnAssemblyCache } from "./turn-types.js";

export interface SummarySlotProviderOptions {
	/** 摘要段占用的 token 上限，默认 800。 */
	readonly tokenLimit?: number;
	/** 八段式压缩占用的 token 上限，默认 2,000。 */
	readonly compressionTokenLimit?: number;
	readonly tokenEstimator?: TokenEstimator;
	readonly turnCache?: TurnAssemblyCache;
}

export const DEFAULT_SUMMARY_TOKEN_LIMIT = 800;
/** 实测三份 20 楼章节压缩为 1,146、1,210、1,491 token，默认预算要容得下完整八段。 */
export const DEFAULT_COMPRESSION_TOKEN_LIMIT = 2_000;

const SUMMARY_HEADER = "故事摘要：";
const COMPRESSION_HEADER = "故事压缩：";

function contextItem(
	label: string,
	tokens: number,
	source: ContextItemSource,
): ContextTraceItem {
	return { label, tokens, source };
}

function formatCompressionForPrompt(
	compression: ChapterCompression,
	willOnly: boolean,
): string {
	const label = compression.level === "mainline" ? "主线压缩" : "章节压缩";
	if (willOnly) {
		return `【${label}·用户意志】\n【用户意志】\n${compression.sections.用户意志}`;
	}
	return `【${label}】\n${formatCompressionSections(compression.sections)}`;
}

/**
 * 主线压缩全部注入，另加最近一条章节压缩；整段放不进预算时退化为只保留
 * 该压缩的用户意志段，用户意志段不受预算裁剪。
 */
function buildCompressionSlotContent(
	store: StoryStore,
	compressions: readonly ChapterCompression[],
	headNodeId: string,
	tokenLimit: number,
	estimator: TokenEstimator,
): ContextSlotContent | null {
	const latestChapter = compressions
		.filter((compression) => compression.level === "chapter")
		.at(-1);
	const mainlines = compressions.filter(
		(compression) => compression.level === "mainline",
	);
	const selected =
		latestChapter === undefined ? mainlines : [...mainlines, latestChapter];
	if (selected.length === 0) return null;
	const path = store.getPathToNode(headNodeId);
	const positions = new Map(
		path.map((node, index) => [node.id, index] as const),
	);
	const byRecency = [...selected].sort(
		(left, right) =>
			(positions.get(right.endNodeId) ?? -1) -
			(positions.get(left.endNodeId) ?? -1),
	);
	let used = estimator(COMPRESSION_HEADER);
	const full = new Set<string>();
	const willOnly = new Set<string>();
	for (const compression of byRecency) {
		const fullTokens = estimator(
			formatCompressionForPrompt(compression, false),
		);
		if (used + fullTokens <= tokenLimit) {
			used += fullTokens;
			full.add(compression.id);
			continue;
		}
		used += estimator(formatCompressionForPrompt(compression, true));
		willOnly.add(compression.id);
	}
	const keptMainlines = mainlines.filter(
		(compression) => full.has(compression.id) || willOnly.has(compression.id),
	);
	const chapterKept =
		latestChapter !== undefined &&
		(full.has(latestChapter.id) || willOnly.has(latestChapter.id));
	const lines = [COMPRESSION_HEADER];
	const items: ContextTraceItem[] = [];
	for (const compression of keptMainlines) {
		const text = formatCompressionForPrompt(
			compression,
			!full.has(compression.id),
		);
		lines.push(text);
		items.push(
			contextItem(
				compression.level === "mainline" ? "主线压缩" : "章节压缩",
				estimator(text),
				{ kind: "summary", id: compression.id },
			),
		);
	}
	if (chapterKept && latestChapter !== undefined) {
		const text = formatCompressionForPrompt(
			latestChapter,
			!full.has(latestChapter.id),
		);
		lines.push(text);
		items.push(
			contextItem("章节压缩", estimator(text), {
				kind: "summary",
				id: latestChapter.id,
			}),
		);
	}
	const levels: SummaryLevel[] = [];
	if (keptMainlines.length > 0) levels.push("mainline");
	if (chapterKept) levels.push("chapter");
	return {
		messages: [{ role: "system", content: lines.join("\n") }],
		source: `compression:${levels.join("+")}`,
		items,
	};
}

/**
 * 摘要槽位提供者：
 * 1. 先同步对账双水位滚动归档（与 history 槽位共享幂等 UoW，消除并发组装竞态）；
 * 2. 命中活动滚动档案时直接返回结构化 `chapterArchives`（由编译器冻结进 BP2）；
 * 3. 无滚动档案时回落既有主线/章节摘要与八段式压缩。
 */
export function createSummarySlotProvider(
	store: StoryStore,
	options: SummarySlotProviderOptions = {},
): ContextSlotProvider {
	const tokenLimit = options.tokenLimit ?? DEFAULT_SUMMARY_TOKEN_LIMIT;
	const compressionTokenLimit =
		options.compressionTokenLimit ?? DEFAULT_COMPRESSION_TOKEN_LIMIT;
	if (!Number.isInteger(tokenLimit) || tokenLimit < 1) {
		throw new Error("摘要槽位的 token 上限必须是正整数");
	}
	if (!Number.isInteger(compressionTokenLimit) || compressionTokenLimit < 1) {
		throw new Error("压缩槽位的 token 上限必须是正整数");
	}
	const estimator = options.tokenEstimator ?? createTokenEstimator();
	const header = SUMMARY_HEADER;
	return {
		packKey: `summary:${tokenLimit}:${compressionTokenLimit}`,
		provide(request): ContextSlotContent | null {
			const headNodeId =
				request.nodeId ?? store.getHead(request.storyId)?.id ?? null;
			if (headNodeId === null) return null;

			const cacheKey = `${headNodeId}:${request.budgetTokens ?? ""}`;
			const cached = options.turnCache?.reconciledByKey.get(cacheKey);
			const reconciled =
				cached ??
				reconcileRollingArchiveForNode(store, request.storyId, headNodeId, {
					budgetTokens: request.budgetTokens,
					estimator,
					estimateNodeTokens: createPromptViewNodeTokenEstimator(
						store,
						request.storyId,
						{ estimator },
					),
				});
			if (cached === undefined) {
				options.turnCache?.reconciledByKey.set(cacheKey, reconciled);
			}
			const chapterArchives = reconciled.window.chapterArchives;
			if (chapterArchives.length > 0) {
				return {
					messages: chapterArchives.map((archive) => ({
						role: "system",
						content: archive.content,
					})),
					chapterArchives,
					source: `summary:rolling(${chapterArchives.length})`,
					items: chapterArchives.map((archive) =>
						contextItem("滚动章摘要", estimator(archive.content), {
							kind: "summary",
							id: archive.id,
						}),
					),
				};
			}

			const compressions = store.getValidCompressions(
				request.storyId,
				headNodeId,
			);
			if (compressions.length > 0) {
				return buildCompressionSlotContent(
					store,
					compressions,
					headNodeId,
					compressionTokenLimit,
					estimator,
				);
			}
			const valid = store.getValidSummaries(request.storyId, headNodeId);
			const latestChapter = valid
				.filter((summary) => summary.level === "chapter")
				.at(-1);
			const mainlines = valid.filter((summary) => summary.level === "mainline");
			const selected =
				latestChapter === undefined ? mainlines : [...mainlines, latestChapter];
			if (selected.length === 0) return null;

			const path = store.getPathToNode(headNodeId);
			const positions = new Map(
				path.map((node, index) => [node.id, index] as const),
			);
			const byRecency = [...selected].sort(
				(left, right) =>
					(positions.get(right.endNodeId) ?? -1) -
					(positions.get(left.endNodeId) ?? -1),
			);
			let used = estimator(header);
			const kept = new Set<string>();
			const keptTokens = new Map<string, number>();
			for (const summary of byRecency) {
				const tokens = estimator(summary.text);
				if (used + tokens > tokenLimit) continue;
				used += tokens;
				kept.add(summary.id);
				keptTokens.set(summary.id, tokens);
			}
			if (kept.size === 0) return null;

			const lines = [header];
			const items: ContextTraceItem[] = [];
			const keptMainlines = mainlines.filter((summary) => kept.has(summary.id));
			for (const summary of keptMainlines) {
				lines.push(`【主线】${summary.text}`);
			}
			const chapterKept =
				latestChapter !== undefined && kept.has(latestChapter.id);
			if (chapterKept && latestChapter !== undefined) {
				lines.push(`【章节】${latestChapter.text}`);
			}
			for (const summary of keptMainlines) {
				items.push(
					contextItem("主线摘要", keptTokens.get(summary.id) ?? 0, {
						kind: "summary",
						id: summary.id,
					}),
				);
			}
			if (chapterKept && latestChapter !== undefined) {
				items.push(
					contextItem("章节摘要", keptTokens.get(latestChapter.id) ?? 0, {
						kind: "summary",
						id: latestChapter.id,
					}),
				);
			}
			const levels: SummaryLevel[] = [];
			if (keptMainlines.length > 0) levels.push("mainline");
			if (chapterKept) levels.push("chapter");
			return {
				messages: [{ role: "system", content: lines.join("\n") }],
				source: `summary:${levels.join("+")}`,
				items,
			};
		},
	};
}
