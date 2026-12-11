import { validateBlockSpanBoundary } from "../blocks/parser.js";
import {
	type CanonicalProseViewOptions,
	deriveCanonicalProseView,
} from "../blocks/prose-view.js";
import type {
	HeadCasGuard,
	NodeRewriteMode,
	NodeRewriteRange,
} from "../domain/cas.js";
import {
	estimateLlmMessagesTokens,
	estimateLlmOutputTokens,
	resolveLlmUsageTokens,
} from "../domain/usage-stats.js";
import { validateLedgerDiff } from "../ledger/schema.js";
import { userWillStableId } from "../ledger/user-will.js";
import type { LlmMessage, LlmStreamingClient } from "../llm/types.js";
import type { StoryStore } from "../store/story-store.js";
import type { NewStateDiff, TimelineNode } from "../timeline.js";

/** 选中片段在楼层原文里的位置；两端都是字符下标，右端不含。 */
export interface CorrectionSpan {
	readonly start: number;
	readonly end: number;
	/** 选中的原文，逐字取自楼层。 */
	readonly text: string;
}

export interface LocateCorrectionSpanOptions {
	readonly range?: { readonly start: number; readonly end: number };
	readonly mode?: NodeRewriteMode;
}

/**
 * 在楼层原文里定位玩家选中的片段并做块标签/段落边界校验。
 * 未传显式 `range` 时，片段必须逐字出现且只出现一次。
 */
export function locateCorrectionSpan(
	raw: string,
	quote: string,
	options: LocateCorrectionSpanOptions = {},
): CorrectionSpan {
	if (typeof quote !== "string" || quote.trim().length === 0) {
		throw new Error("选中的片段必须是非空字符串");
	}
	const mode: NodeRewriteMode = options.mode ?? "replace";
	let start: number;
	let end: number;
	if (options.range !== undefined) {
		start = options.range.start;
		end = options.range.end;
		if (
			!Number.isInteger(start) ||
			!Number.isInteger(end) ||
			start < 0 ||
			end > raw.length ||
			start >= end
		) {
			throw new Error("选中的字符范围不合法");
		}
		if (raw.slice(start, end) !== quote) {
			throw new Error("选中的范围与原文片段不一致");
		}
	} else {
		start = raw.indexOf(quote);
		if (start === -1) {
			throw new Error("选中的片段不在这个楼层的原文里");
		}
		if (raw.indexOf(quote, start + 1) !== -1) {
			throw new Error("选中的片段在楼层里出现了不止一次，请多选几个字再试");
		}
		end = start + quote.length;
	}
	validateBlockSpanBoundary(raw, start, end, mode);
	return { start, end, text: quote };
}

/**
 * 只替换选中的片段（`replace`）或保留前缀从截断处续写（`truncate_continue`）：
 * 其余保留字符逐字一致；结果为空或与原文相同时拒绝，避免写出没有变化的新楼层。
 */
export function applyCorrectionSpan(
	raw: string,
	span: CorrectionSpan,
	replacement: string,
	mode: NodeRewriteMode = "replace",
): string {
	if (typeof replacement !== "string" || replacement.trim().length === 0) {
		throw new Error(
			mode === "truncate_continue" ? "续写结果不能为空" : "改写结果不能为空",
		);
	}
	const trimmed = replacement.replace(/^[\r\n]+|[\r\n]+$/gu, "");
	if (trimmed.trim().length === 0) {
		throw new Error(
			mode === "truncate_continue"
				? "续写结果不能只有换行"
				: "改写结果不能只有换行",
		);
	}
	if (mode === "truncate_continue") {
		const prefix = raw.slice(0, span.end);
		const needsBreak =
			prefix.length > 0 &&
			!/[\s\r\n]$/u.test(prefix) &&
			!/^[，。！？；：、,.!?;:」』"'\s]/u.test(trimmed);
		const nextRaw = needsBreak
			? `${prefix}\n\n${trimmed}`
			: `${prefix}${trimmed}`;
		if (nextRaw === raw) {
			throw new Error("续写结果与原楼层完全相同");
		}
		return nextRaw;
	}
	if (trimmed === span.text) {
		throw new Error("改写结果与选中的原文相同");
	}
	return `${raw.slice(0, span.start)}${trimmed}${raw.slice(span.end)}`;
}

export const REPLACE_SYSTEM_PROMPT = [
	"你在精修一段剧情正文。玩家选中了局部片段并说明修改意图。",
	"- 只重写选中片段，严格承接前后文的人称、时态、叙述视角与语调；避开与紧邻前文重复的动作词或意象，确保无缝衔接。",
	"- 严守既定物理状态与角色知情边界，保留原段关键事实锚点；不新增未出场人物，不抢写后文事件。",
	"- 用具体动作、器物细节与感官白描替代抽象情绪词和 AI 套话。",
	"- 篇幅与原段相近（玩家另有要求除外）；只输出替换后的这一段正文，零引号、零解释、零前后缀。",
].join("\n");

export const TRUNCATE_CONTINUE_SYSTEM_PROMPT = [
	"你在从截断锚点无缝接续一段剧情正文。前缀原文已锁定，严禁改写或复述。",
	"- 从断口后第一个字顺接写完本楼，严禁重复前缀内容，并保持人称、时态、视角与文风一致。",
	"- 严守既定物理状态、锁定事实与角色知情边界，不吃书、不借不知情角色剧透。",
	"- 用具体动作、器物声响与潜台词推进局面，杜绝 AI 套话与结尾升华；在把行动权自然交还玩家的一刻收笔。",
	"- 严格遵循玩家续写要求；若约定文末状态标签，正文收束后另起行干净输出。只输出续写正文，零引号、零解释、零前后缀。",
].join("\n");

/** 局部改写/截断续写上下文读取的楼层正文视图：直接复用核心唯一正文视图（D9 / I8）。 */
export function readCorrectionProseView(
	raw: string,
	options?: CanonicalProseViewOptions,
): string {
	return deriveCanonicalProseView(raw, options);
}

function clipBrief(text: string | null | undefined, maxLen: number): string {
	if (typeof text !== "string") return "";
	const trimmed = text.trim();
	return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
}

function buildCorrectionContext(
	store: StoryStore,
	node: TimelineNode,
): string[] {
	const lines: string[] = [];
	const settings = store.getStorySettings(node.storyId);
	const charBrief = clipBrief(settings.characterPrompt, 360);
	if (charBrief.length > 0) {
		lines.push(`角色与背景简述：${charBrief}`);
	}
	if (node.parentId !== null) {
		const parent = store.getNode(node.parentId);
		const parentBrief = clipBrief(
			parent === null ? undefined : readCorrectionProseView(parent.raw),
			360,
		);
		if (parent !== null && parentBrief.length > 0) {
			lines.push(
				`${parent.role === "user" ? "上一楼玩家输入" : "上一楼前文"}：${parentBrief}`,
			);
		}
	}
	return lines;
}

function buildUserContent(
	node: TimelineNode,
	span: CorrectionSpan,
	instruction: string,
	mode: NodeRewriteMode,
	contextLines: readonly string[] = [],
): string {
	const contextHeader = contextLines.length > 0 ? [...contextLines, ""] : [];
	if (mode === "truncate_continue") {
		const prefix = readCorrectionProseView(node.raw.slice(0, span.end));
		return [
			...contextHeader,
			"保留的前文：",
			prefix,
			"",
			`截断锚点：${span.text}`,
			"",
			`玩家续写要求：${instruction}`,
			"",
			"请从截断位置直接续写完本楼（不要重复保留的前文）。",
		].join("\n");
	}
	return [
		...contextHeader,
		"整个楼层：",
		readCorrectionProseView(node.raw),
		"",
		`选中的片段（从第 ${span.start} 个字符起）：`,
		span.text,
		"",
		`玩家说：${instruction}`,
		"",
		"只输出改写后的这一段。",
	].join("\n");
}

export interface RewriteCorrectionInput {
	readonly store: StoryStore;
	readonly client: LlmStreamingClient;
	readonly storyId: string;
	/** 被纠正的助手楼层；旧楼层与它的 Trace 都保留。 */
	readonly nodeId: string;
	/** 玩家选中的原文，必须逐字出现在楼层里（未传 range 时需唯一）。 */
	readonly quote: string;
	/** 玩家对这一段的意见或续写要求。 */
	readonly instruction: string;
	readonly mode?: NodeRewriteMode;
	readonly range?: { readonly start: number; readonly end: number };
	readonly persistWill?: boolean;
	readonly cas?: HeadCasGuard;
	readonly model?: string;
	readonly maxTokens?: number;
	readonly temperature?: number;
	readonly signal?: AbortSignal;
}

export interface RewriteCorrectionResult {
	/** 纠正/续写后的新楼层；它是旧楼层的兄弟节点，head 已经移过来。 */
	readonly node: TimelineNode;
	/** 旧楼层。 */
	readonly beforeNodeId: string;
	readonly mode: NodeRewriteMode;
	readonly span: CorrectionSpan;
	readonly rewriteRange: NodeRewriteRange;
	readonly replacement: string;
	/** 这次纠正写进用户意志时用的稳定 id；没有写入时为 null。 */
	readonly willId: string | null;
}

/**
 * 段落级局部重写 / 从此处截断续写（I4 / G6）：
 * 仅由模型生成目标替换/续写片段，服务端拼合后经 `NodesPort`（带 CAS）新建同父兄弟节点
 * 并记录 `rewrite_source_node_id` 与 `rewrite_range_json`，绝不 `UPDATE nodes`。
 */
export async function rewriteFloorSegment(
	input: RewriteCorrectionInput,
): Promise<RewriteCorrectionResult> {
	if (!input.store.getStory(input.storyId)) {
		throw new Error(`故事不存在：${input.storyId}`);
	}
	const node = input.store.getNode(input.nodeId);
	if (node === null) {
		throw new Error(`楼层节点不存在：${input.nodeId}`);
	}
	if (node.storyId !== input.storyId) {
		throw new Error(`楼层节点 ${input.nodeId} 属于另一个故事 ${node.storyId}`);
	}
	if (node.role !== "assistant") {
		throw new Error(`只能纠正助手楼层：${input.nodeId}`);
	}
	const instruction = input.instruction.trim();
	if (instruction.length === 0) {
		throw new Error("纠正意见必须是非空字符串");
	}
	const mode: NodeRewriteMode = input.mode ?? "replace";
	const span = locateCorrectionSpan(node.raw, input.quote, {
		range: input.range,
		mode,
	});
	const contextLines = buildCorrectionContext(input.store, node);
	const messages: LlmMessage[] = [
		{
			role: "system",
			content:
				mode === "truncate_continue"
					? TRUNCATE_CONTINUE_SYSTEM_PROMPT
					: REPLACE_SYSTEM_PROMPT,
		},
		{
			role: "user",
			content: buildUserContent(node, span, instruction, mode, contextLines),
		},
	];
	const startedAt = Date.now();
	const result = await input.client.complete({
		messages,
		...(input.model === undefined ? {} : { model: input.model }),
		...(input.maxTokens === undefined ? {} : { maxTokens: input.maxTokens }),
		temperature: input.temperature ?? 0.8,
		signal: input.signal,
	});
	const durationMs = Math.max(0, Date.now() - startedAt);
	const resolvedUsage = resolveLlmUsageTokens(result.usage, {
		promptTokens: estimateLlmMessagesTokens(messages),
		completionTokens: estimateLlmOutputTokens(result.text, result.reasoning),
	});
	const rewriteCalls =
		result.cached === true ? 0 : Math.max(1, result.attempts ?? 1);
	input.store.recordLlmUsage({
		role: "writer",
		source: "rewrite",
		mode: null,
		model: result.model || input.model || "unknown",
		channel: result.channel,
		calls: rewriteCalls,
		promptTokens: resolvedUsage.promptTokens,
		completionTokens: resolvedUsage.completionTokens,
		totalTokens: resolvedUsage.totalTokens,
		cachedTokens: resolvedUsage.cachedTokens,
		firstTokenMs: null,
		durationMs,
		estimated: resolvedUsage.estimated,
		storyId: input.storyId,
	});
	const replacement = result.text.trim();
	const raw = applyCorrectionSpan(node.raw, span, replacement, mode);
	const persistWill = input.persistWill ?? mode === "replace";
	const willText = instruction;
	const willId = persistWill ? userWillStableId(willText) : null;
	const willValue =
		willId === null
			? null
			: {
					kind: "correction",
					text: willText,
					sourceNodeId: node.id,
					createdAt: new Date().toISOString(),
				};
	if (willId !== null && willValue !== null) {
		validateLedgerDiff({
			path: ["userWill", willId],
			op: "set",
			value: willValue,
			source: "player",
		});
	}
	const rewriteRange: NodeRewriteRange = {
		start: span.start,
		end: span.end,
		mode,
	};
	return input.store.uow.run(({ nodes, ledgerDiffs }) => {
		const created = nodes.editNode(node.id, raw, input.cas);
		nodes.saveNodeMetadata({
			nodeId: created.id,
			storyId: input.storyId,
			rewriteSourceNodeId: node.id,
			rewriteRange,
		});
		if (willId !== null && willValue !== null) {
			const diffs: NewStateDiff[] = [
				{
					storyId: input.storyId,
					nodeId: created.id,
					path: ["userWill", willId],
					op: "set",
					value: willValue,
					source: "player",
					reason: "就地纠正",
				},
			];
			ledgerDiffs.appendStateDiffs(diffs);
		}
		return {
			node: created,
			beforeNodeId: node.id,
			mode,
			span,
			rewriteRange,
			replacement,
			willId,
		};
	});
}
