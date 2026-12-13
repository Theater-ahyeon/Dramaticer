import type {
	AssembledContext,
	AssembledContextSegment,
} from "../context/assembler.js";
import type { TextTransformRecord } from "../domain/assets.js";
import type { CompiledHistoryBlock } from "../domain/compiled-turn.js";
import type { StoryStore } from "../store/story-store.js";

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
