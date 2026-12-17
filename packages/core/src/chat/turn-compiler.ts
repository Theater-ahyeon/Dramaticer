import type { AssembledContext } from "../context/assembler.js";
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
import type { TransportRewriter } from "../domain/compiled-turn.js";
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
	readCharacterDepthPrompt,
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
import { applyPromptTextTransformsToAssembled } from "./text-transform-pipeline.js";

export {
	type ApplyTextTransformsOptions,
	type TextTransformViewMode,
	applyDisplayTextTransforms,
	applyPromptTextTransformsToAssembled,
	applyTextTransformsToText,
	isTextTransformBoundToStory,
} from "./text-transform-pipeline.js";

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
		const prompt = readCharacterDepthPrompt(input.store, input.storyId);
		if (prompt)
			inHistoryInsertions.push({
				...prompt,
				id: "character:depth",
				source: "角色深度提示",
				order: 0,
				priority: 85,
			});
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
