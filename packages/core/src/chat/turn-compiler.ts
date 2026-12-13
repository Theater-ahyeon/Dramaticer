import type {
	AssembledContext,
	AssembledContextSegment,
} from "../context/assembler.js";
import {
	type CompiledTurnResult,
	type InHistoryInsertion,
	type TurnContextSupplement,
	compileTurnContext,
} from "../context/compiler.js";
import { readQueuedContextReinjects } from "../context/reinject.js";
import {
	formatWorldBeatsSupplementWithIds,
	selectReleasableWorldBeats,
} from "../direction/rhythm-lock.js";
import type { TextTransformRecord } from "../domain/assets.js";
import type {
	CompiledHistoryBlock,
	TransportRewriter,
} from "../domain/compiled-turn.js";
import { formatDirectorNotes } from "../domain/director-notes.js";
import {
	type RerollReason,
	formatRerollCorrection,
} from "../preferences/reroll.js";
import {
	formatWriterSkillsPrompt,
	readWriterSkills,
} from "../settings/skills.js";
import {
	type WritingEntry,
	readWritingEntries,
} from "../settings/writing-entries.js";
import {
	formatSessionZero,
	formatStyleExemplars,
	formatWritingDials,
	readWritingView,
} from "../settings/writing.js";
import type { StoryStore } from "../store/story-store.js";
import type { TokenEstimator } from "../tokens.js";

export interface TurnCompilationInputs {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly userNodeId: string;
	readonly assembled: AssembledContext;
	readonly budgetTokens: number;
	readonly hotSuffixBudgetTokens?: number;
	readonly writesLedger: boolean;
	readonly includeDirectorNotes: boolean;
	readonly planPreparationText: string | null;
	readonly deepChecklistText: string | null;
	readonly deepWorkspaceGuideText: string | null;
	readonly rerollReason: RerollReason | null;
	readonly activePluginIds?: ReadonlySet<string> | null;
	readonly assistantPrefill?: string | null;
	readonly supportsPrefill?: boolean;
	readonly prefillFallback?: "omit" | "nudge";
	readonly transportRewriter?: TransportRewriter | null;
	readonly transportRewriterPlugin?: string;
	readonly rewriterBudgetMs?: number;
	readonly tokenEstimator?: TokenEstimator;
}

export interface CompiledChatTurnResult extends CompiledTurnResult {
	readonly surfacedWorldBeatIds: readonly string[];
}

const PLACEMENT_LABELS: Readonly<Record<WritingEntry["placement"], string>> = {
	"before-history": "历史之前",
	"after-history": "历史之后",
	"in-history": "历史中",
};

const USER_PLACEMENT_TAGS = new Set(["user", "user_input", "1"]);
const ASSISTANT_PLACEMENT_TAGS = new Set(["assistant", "ai", "ai_output", "2"]);
const UNSAFE_TRANSFORM_REGEX =
	/\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)[+*{]|\\[1-9](?:[^()\\]|\\.)*\)[+*{]|(?:\.\*|\.\+){3,}/;

export type TextTransformViewMode = "prompt" | "display";

export interface ApplyTextTransformsOptions {
	readonly storyId: string;
	readonly view: TextTransformViewMode;
	readonly role: "user" | "assistant";
	readonly depth?: number;
}

function readExtStringList(
	ext: Readonly<Record<string, unknown>>,
	key: string,
): readonly string[] {
	const raw = ext[key];
	return Array.isArray(raw)
		? raw.filter(
				(v): v is string => typeof v === "string" && v.trim().length > 0,
			)
		: [];
}

/** 判断一条文本变换规则是否作用于指定故事（无 storyIds/storyId 绑定时为全局生效）。 */
export function isTextTransformBoundToStory(
	transform: TextTransformRecord,
	storyId: string,
): boolean {
	const excluded = readExtStringList(transform.ext, "excludedStoryIds");
	if (excluded.includes(storyId)) return false;
	const storyIds = readExtStringList(transform.ext, "storyIds");
	if (storyIds.length > 0) return storyIds.includes(storyId);
	const singleStoryId = transform.ext.storyId;
	if (typeof singleStoryId === "string" && singleStoryId.trim().length > 0) {
		return singleStoryId.trim() === storyId;
	}
	return true;
}

function isTransformApplicable(
	transform: TextTransformRecord,
	options: ApplyTextTransformsOptions,
): boolean {
	if (
		transform.disabled ||
		!isTextTransformBoundToStory(transform, options.storyId)
	) {
		return false;
	}
	const placement = transform.placement.map((p) => p.trim().toLowerCase());
	const hasDisplayTag = placement.includes("display");
	const hasPromptTag = placement.includes("prompt");
	const hasUserRoleTag = placement.some((p) => USER_PLACEMENT_TAGS.has(p));
	const hasAssistantRoleTag = placement.some((p) =>
		ASSISTANT_PLACEMENT_TAGS.has(p),
	);
	const hasRoleTag = hasUserRoleTag || hasAssistantRoleTag;

	if (options.view === "prompt") {
		if (transform.displayOnly && !transform.promptOnly) return false;
		if (
			hasDisplayTag &&
			!hasPromptTag &&
			!transform.promptOnly &&
			!hasRoleTag
		) {
			return false;
		}
	} else {
		if (transform.promptOnly && !transform.displayOnly) return false;
		if (
			hasPromptTag &&
			!hasDisplayTag &&
			!transform.displayOnly &&
			!hasRoleTag
		) {
			return false;
		}
	}
	if (hasRoleTag) {
		if (options.role === "user" && !hasUserRoleTag) return false;
		if (options.role === "assistant" && !hasAssistantRoleTag) return false;
	}
	if (options.depth !== undefined) {
		if (transform.minDepth !== null && options.depth < transform.minDepth) {
			return false;
		}
		if (transform.maxDepth !== null && options.depth > transform.maxDepth) {
			return false;
		}
	}
	return true;
}

function compileTransformRegex(findRegex: string): RegExp | null {
	if (findRegex.length === 0 || findRegex.length > 2_000) return null;
	if (UNSAFE_TRANSFORM_REGEX.test(findRegex)) return null;
	const slashMatch = /^\/([\s\S]+)\/([gimsuydv]*)$/.exec(findRegex);
	const pattern = slashMatch?.[1] ?? findRegex;
	const flags = slashMatch?.[2] ?? "gu";
	try {
		return new RegExp(pattern, flags);
	} catch {
		try {
			return new RegExp(pattern, flags.replace(/u/g, ""));
		} catch {
			return null;
		}
	}
}

/** 对叙事文本派生视图执行匹配的 `text_transforms`（严守 I4/I8 不改写原文）。 */
export function applyTextTransformsToText(
	text: string,
	transforms: readonly TextTransformRecord[],
	options: ApplyTextTransformsOptions,
): string {
	if (text.length === 0 || transforms.length === 0) return text;
	let output = text;
	for (const transform of transforms) {
		if (!isTransformApplicable(transform, options)) continue;
		const re = compileTransformRegex(transform.findRegex);
		if (re === null) continue;
		try {
			if (
				transform.trimStrings.length === 0 &&
				!transform.replaceString.includes("{{match}}")
			) {
				output = output.replace(re, transform.replaceString);
				continue;
			}
			output = output.replace(re, (...args) => {
				let matched = String(args[0] ?? "");
				for (const trim of transform.trimStrings) {
					if (trim.length > 0) matched = matched.split(trim).join("");
				}
				const captureGroups = args
					.slice(1, -2)
					.map((v) => (typeof v === "string" ? v : ""));
				return transform.replaceString
					.replace(/\{\{match\}\}/g, matched)
					.replace(/\$(\d+|&)/g, (_tok, ref: string) => {
						if (ref === "&") return matched;
						const idx = Number.parseInt(ref, 10) - 1;
						return captureGroups[idx] ?? "";
					});
			});
		} catch {
			// 单条坏规则不得中断上下文编译或展示渲染
		}
	}
	return output;
}

/** 对显示视图应用故事/全局 `text_transforms`（I4/I8：仅派生显示文本，不改 `node.raw`）。 */
export function applyDisplayTextTransforms(
	store: Pick<StoryStore, "listTextTransforms">,
	storyId: string,
	text: string,
	options: {
		readonly role?: "user" | "assistant";
		readonly depth?: number;
	} = {},
): string {
	if (typeof store.listTextTransforms !== "function") return text;
	const transforms = store.listTextTransforms();
	return applyTextTransformsToText(text, transforms, {
		storyId,
		view: "display",
		role: options.role ?? "assistant",
		...(options.depth === undefined ? {} : { depth: options.depth }),
	});
}

/**
 * 仅对 `history` 槽位中的叙事消息（user/assistant）应用 prompt 视图文本变换：
 * - 严守 I4 不修改 `node.raw`；
 * - 严禁作用于任何原生 `system` 记忆/台账/导演/世界书槽位与 scene-anchor。
 */
export function applyPromptTextTransformsToAssembled(
	store: Pick<StoryStore, "listTextTransforms">,
	storyId: string,
	assembled: AssembledContext,
): AssembledContext {
	if (typeof store.listTextTransforms !== "function") return assembled;
	const transforms = store
		.listTextTransforms()
		.filter((t) => !t.disabled && isTextTransformBoundToStory(t, storyId));
	if (transforms.length === 0) return assembled;

	let changed = false;
	const nextSegments: AssembledContextSegment[] = assembled.segments.map(
		(segment) => {
			if (segment.slot !== "history") return segment;
			let segChanged = false;
			const narrativeIndices: number[] = [];
			for (let i = 0; i < segment.messages.length; i += 1) {
				const msg = segment.messages[i];
				if (msg?.role === "user" || msg?.role === "assistant") {
					narrativeIndices.push(i);
				}
			}
			const depthByMsgIdx = new Map<number, number>();
			for (let k = 0; k < narrativeIndices.length; k += 1) {
				const idx = narrativeIndices[k];
				if (idx !== undefined) {
					depthByMsgIdx.set(idx, narrativeIndices.length - 1 - k);
				}
			}
			const nextMessages = segment.messages.map((msg, idx) => {
				if (msg.role !== "user" && msg.role !== "assistant") return msg;
				const updated = applyTextTransformsToText(msg.content, transforms, {
					storyId,
					view: "prompt",
					role: msg.role,
					depth: depthByMsgIdx.get(idx),
				});
				if (updated === msg.content) return msg;
				segChanged = true;
				return { ...msg, content: updated };
			});
			let nextBlocks = segment.historyBlocks;
			if (segment.historyBlocks !== undefined) {
				const narrativeBlockIndices: number[] = [];
				for (let i = 0; i < segment.historyBlocks.length; i += 1) {
					const block = segment.historyBlocks[i];
					if (
						block !== undefined &&
						block.kind !== "scene-anchor" &&
						(block.role === "user" || block.role === "assistant")
					) {
						narrativeBlockIndices.push(i);
					}
				}
				const depthByBlockIdx = new Map<number, number>();
				for (let k = 0; k < narrativeBlockIndices.length; k += 1) {
					const idx = narrativeBlockIndices[k];
					if (idx !== undefined) {
						depthByBlockIdx.set(idx, narrativeBlockIndices.length - 1 - k);
					}
				}
				const mappedBlocks: CompiledHistoryBlock[] = segment.historyBlocks.map(
					(block, idx) => {
						if (
							block.kind === "scene-anchor" ||
							(block.role !== "user" && block.role !== "assistant")
						) {
							return block;
						}
						const updated = applyTextTransformsToText(
							block.content,
							transforms,
							{
								storyId,
								view: "prompt",
								role: block.role,
								depth: depthByBlockIdx.get(idx),
							},
						);
						if (updated === block.content) return block;
						segChanged = true;
						return { ...block, content: updated };
					},
				);
				nextBlocks = mappedBlocks;
			}
			if (!segChanged) return segment;
			changed = true;
			return {
				...segment,
				messages: nextMessages,
				...(nextBlocks === undefined ? {} : { historyBlocks: nextBlocks }),
			};
		},
	);

	if (!changed) return assembled;
	const historyMsgOrder: Array<AssembledContext["messages"][number]> = [];
	for (const seg of nextSegments) {
		for (const msg of seg.messages) historyMsgOrder.push(msg);
	}
	return {
		...assembled,
		segments: nextSegments,
		messages:
			historyMsgOrder.length === assembled.messages.length
				? historyMsgOrder
				: assembled.messages,
	};
}

function writingEntrySource(entry: WritingEntry): string {
	const where =
		entry.placement === "in-history"
			? `${PLACEMENT_LABELS[entry.placement]}·深度 ${entry.depth}`
			: PLACEMENT_LABELS[entry.placement];
	return `writing:条目 ${entry.name}（${where}）`;
}

/**
 * 收编原 `turn.ts:643-751` 的全部旁路消息（导演手记、写作条目、写作选项、
 * 规划准备、深回合自查/工作区、重 roll 纠正）进主编译器 `compileTurnContext`，
 * 统一受预算、dropped 追踪与 CompiledTurnIR 品牌冻结管理。
 */
export function compileChatTurn(
	input: TurnCompilationInputs,
): CompiledChatTurnResult {
	const supplements: TurnContextSupplement[] = [];
	const inHistoryInsertions: InHistoryInsertion[] = [];
	let candidateWorldBeatIds: readonly string[] = [];
	const forceIncludeSegmentIds: string[] = [];
	const userNode =
		typeof input.userNodeId === "string" && input.userNodeId.length > 0
			? input.store.getNode(input.userNodeId)
			: null;
	const userMeta =
		typeof input.userNodeId === "string" && input.userNodeId.length > 0
			? input.store.getNodeMetadata(input.userNodeId)
			: null;
	const craftActive =
		input.activePluginIds === undefined ||
		input.activePluginIds === null ||
		input.activePluginIds.has("native.narrative-craft");
	const livingWorldActive =
		input.activePluginIds === undefined ||
		input.activePluginIds === null ||
		input.activePluginIds.has("native.living-world");
	const compatPresetActive =
		input.activePluginIds?.has("compat.st-preset") === true;

	if (userMeta?.turnKind === "director_cue") {
		const cueText = userMeta.oocDirective ?? userNode?.raw ?? "";
		if (cueText.trim().length > 0) {
			forceIncludeSegmentIds.push("craft:director-cue");
			supplements.push({
				id: "craft:director-cue",
				source: "craft:director-cue",
				zone: "hotSuffix",
				priority: 97,
				messages: [
					{
						role: "user",
						content: `【导演提示（请据此推进下一段正文）】\n${cueText.trim()}`,
					},
				],
			});
		}
	} else if (
		userMeta?.oocDirective !== undefined &&
		userMeta.oocDirective !== null &&
		userMeta.oocDirective.trim().length > 0
	) {
		forceIncludeSegmentIds.push("craft:ooc-directive");
		supplements.push({
			id: "craft:ooc-directive",
			source: "craft:ooc-directive",
			zone: "hotSuffix",
			priority: 97,
			messages: [
				{
					role: "system",
					content: `【导演批注（仅本轮生效，勿写进正文或复述）】\n${userMeta.oocDirective.trim()}`,
				},
			],
		});
	}

	if (input.includeDirectorNotes) {
		const entries = input.store.readDirectorNoteEntries(input.userNodeId);
		if (entries.length > 0) {
			supplements.push({
				id: "deep:导演手记",
				source: "deep:导演手记",
				zone: "hotSuffix",
				priority: 88,
				messages: [{ role: "system", content: formatDirectorNotes(entries) }],
			});
		}
	}

	if (
		input.writesLedger &&
		!compatPresetActive &&
		readWritingView(input.store, input.storyId).dials.stylePack
	) {
		const active = readWritingEntries(input.store, input.storyId)
			.map((entry, index) => ({ entry, index }))
			.filter(
				({ entry }) =>
					entry.scope === "turn" &&
					entry.enabled &&
					entry.content.trim().length > 0,
			)
			.sort(
				(left, right) =>
					left.entry.order - right.entry.order || left.index - right.index,
			)
			.map(({ entry }) => entry);
		for (const entry of active) {
			const source = writingEntrySource(entry);
			if (entry.placement === "before-history") {
				supplements.push({
					id: source,
					source,
					zone: "coldPrefix",
					priority: 85,
					messages: [{ role: entry.role, content: entry.content }],
				});
			} else if (entry.placement === "after-history" || entry.depth === 0) {
				supplements.push({
					id: source,
					source,
					zone: "hotSuffix",
					priority: 85,
					messages: [{ role: entry.role, content: entry.content }],
				});
			} else {
				inHistoryInsertions.push({
					id: source,
					source,
					depth: entry.depth,
					order: entry.order,
					priority: 85,
					message: { role: entry.role, content: entry.content },
				});
			}
		}
	}

	if (input.writesLedger) {
		const writerSkills = formatWriterSkillsPrompt(
			readWriterSkills(input.store, input.storyId),
		);
		if (writerSkills !== null) {
			supplements.push({
				id: "skills:writer",
				source: "skills:writer",
				zone: "coldPrefix",
				priority: 85,
				messages: [{ role: "system", content: writerSkills }],
			});
		}
		if (!compatPresetActive) {
			const writing = formatWritingDials(input.store, input.storyId);
			if (writing !== null) {
				supplements.push({
					id: "writing:写作选项",
					source: "writing:写作选项",
					zone: "coldPrefix",
					priority: 92,
					messages: [{ role: "system", content: writing }],
				});
			}
		}
		if (craftActive) {
			if (!compatPresetActive) {
				const exemplars = formatStyleExemplars(input.store, input.storyId);
				if (exemplars !== null) {
					supplements.push({
						id: "craft:style-exemplars",
						source: "craft:style-exemplars",
						zone: "coldPrefix",
						priority: 87,
						messages: [{ role: "system", content: exemplars }],
					});
				}
			}
			const sessionZero = formatSessionZero(input.store, input.storyId);
			if (sessionZero !== null) {
				supplements.push({
					id: "craft:session-zero",
					source: "craft:session-zero",
					zone: "coldPrefix",
					priority: 86,
					messages: [{ role: "system", content: sessionZero }],
				});
			}
		}
		if (livingWorldActive) {
			const anchorNodeId = userNode?.parentId ?? input.userNodeId;
			const { beats } = selectReleasableWorldBeats(
				input.store,
				input.storyId,
				anchorNodeId,
				2,
			);
			const formattedWorld = formatWorldBeatsSupplementWithIds(beats);
			if (formattedWorld !== null) {
				supplements.push({
					id: "world:幕后动态",
					source: "world:幕后动态",
					zone: "hotSuffix",
					priority: 84,
					messages: [{ role: "system", content: formattedWorld.text }],
				});
				candidateWorldBeatIds = formattedWorld.includedBeatIds;
			}
		}
	}

	if (
		typeof input.planPreparationText === "string" &&
		input.planPreparationText.length > 0
	) {
		supplements.push({
			id: "plan:本轮准备",
			source: "plan:本轮准备",
			zone: "hotSuffix",
			priority: 90,
			messages: [{ role: "system", content: input.planPreparationText }],
		});
	}

	if (
		typeof input.deepChecklistText === "string" &&
		input.deepChecklistText.length > 0
	) {
		supplements.push({
			id: "deep:自查清单",
			source: "deep:自查清单",
			zone: "hotSuffix",
			priority: 91,
			messages: [{ role: "system", content: input.deepChecklistText }],
		});
	}

	if (
		typeof input.deepWorkspaceGuideText === "string" &&
		input.deepWorkspaceGuideText.length > 0
	) {
		supplements.push({
			id: "deep:工作区说明",
			source: "deep:工作区说明",
			zone: "hotSuffix",
			priority: 93,
			messages: [{ role: "system", content: input.deepWorkspaceGuideText }],
		});
	}

	if (input.rerollReason !== undefined && input.rerollReason !== null) {
		supplements.push({
			id: `reroll:${input.rerollReason}`,
			source: `reroll:${input.rerollReason}`,
			zone: "hotSuffix",
			priority: 96,
			messages: [
				{
					role: "system",
					content: formatRerollCorrection(input.rerollReason),
				},
			],
		});
	}

	const includedSegments = new Set(
		input.assembled.segments.map((segment) => segment.segmentId),
	);
	const supplementIds = new Set(supplements.map((supplement) => supplement.id));
	const inHistoryIds = new Set(
		inHistoryInsertions.map((insertion) => insertion.id),
	);
	for (const item of readQueuedContextReinjects(input.store, input.storyId)) {
		if (item.segmentId !== undefined && item.segmentId.length > 0) {
			forceIncludeSegmentIds.push(item.segmentId);
		}
		if (
			item.content !== undefined &&
			item.content.trim().length > 0 &&
			(item.segmentId === undefined ||
				(!includedSegments.has(item.segmentId) &&
					!supplementIds.has(item.segmentId) &&
					!inHistoryIds.has(item.segmentId)))
		) {
			const supplementId = `reinject:${item.id}`;
			forceIncludeSegmentIds.push(supplementId);
			supplements.push({
				id: supplementId,
				source: item.source ?? `reinject:${item.label}`,
				zone: "hotSuffix",
				priority: 95,
				messages: [{ role: "system", content: item.content }],
			});
		}
	}

	const transformedAssembled = applyPromptTextTransformsToAssembled(
		input.store,
		input.storyId,
		input.assembled,
	);
	const compiled = compileTurnContext({
		assembled: transformedAssembled,
		budgetTokens: input.budgetTokens,
		...(input.hotSuffixBudgetTokens === undefined
			? {}
			: { hotSuffixBudgetTokens: input.hotSuffixBudgetTokens }),
		supplements,
		inHistoryInsertions,
		...(forceIncludeSegmentIds.length > 0 ? { forceIncludeSegmentIds } : {}),
		assistantPrefill: input.assistantPrefill,
		supportsPrefill: input.supportsPrefill,
		prefillFallback: input.prefillFallback,
		transportRewriter: input.transportRewriter,
		...(input.transportRewriterPlugin === undefined
			? {}
			: { transportRewriterPlugin: input.transportRewriterPlugin }),
		...(input.rewriterBudgetMs === undefined
			? {}
			: { rewriterBudgetMs: input.rewriterBudgetMs }),
		...(input.tokenEstimator === undefined
			? {}
			: { tokenEstimator: input.tokenEstimator }),
	});
	const worldIncluded = compiled.trace.entries.some(
		(entry) =>
			entry.segmentId === "world:幕后动态" && entry.status === "included",
	);
	return {
		...compiled,
		surfacedWorldBeatIds: worldIncluded ? candidateWorldBeatIds : [],
	};
}
