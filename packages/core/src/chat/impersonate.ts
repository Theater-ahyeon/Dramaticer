import {
	type LlmMessage,
	type LlmReasoningLevel,
	type LlmStopReason,
	type LlmStreamingClient,
	type LlmUsage,
	buildAdaptiveContinuationPrompt,
} from "../domain/llm.js";
import type { StoryStore } from "../store/story-store.js";

export { buildAdaptiveContinuationPrompt };

export const DEFAULT_IMPERSONATE_HISTORY_FLOORS = 12;

export interface ImpersonatePlayerTurnOptions {
	readonly store: StoryStore;
	readonly client: LlmStreamingClient;
	readonly storyId: string;
	/** 锚点楼层；缺省取当前故事 head。 */
	readonly anchorNodeId?: string | null;
	/** 可选玩家意图提示或半成品草稿。 */
	readonly draftHint?: string | null;
	/** 带入的最近可见楼层上限，默认 12。 */
	readonly maxHistoryFloors?: number;
	readonly model?: string;
	readonly maxTokens?: number;
	readonly temperature?: number;
	readonly reasoning?: LlmReasoningLevel;
	readonly signal?: AbortSignal;
	readonly onTextDelta?: (delta: string) => void;
	readonly onThinkingDelta?: (delta: string) => void;
}

export interface ImpersonatePlayerTurnResult {
	readonly text: string;
	readonly reasoning: string;
	readonly model: string;
	readonly channel: string | null;
	readonly usage: LlmUsage;
	readonly stopReason: LlmStopReason;
	readonly droppedParams?: readonly string[];
}

/**
 * 流式代写下一条玩家发言草稿（不写入任何楼层节点，供玩家审阅修改后再发送）。
 * 自动跳过 `hidden_from_prompt = 1` 与纯导演提示楼层，并沿用当前故事的人设与行文语言。
 */
export async function impersonatePlayerTurn(
	options: ImpersonatePlayerTurnOptions,
): Promise<ImpersonatePlayerTurnResult> {
	const storyId = options.storyId.trim();
	if (storyId.length === 0) {
		throw new Error("故事 id 不能为空");
	}
	const story = options.store.getStory(storyId);
	if (story === null) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const maxHistoryFloors =
		options.maxHistoryFloors ?? DEFAULT_IMPERSONATE_HISTORY_FLOORS;
	if (!Number.isInteger(maxHistoryFloors) || maxHistoryFloors < 1) {
		throw new Error("maxHistoryFloors 必须是正整数");
	}
	const settings = options.store.getStorySettings(storyId);
	const anchorId =
		options.anchorNodeId !== undefined && options.anchorNodeId !== null
			? options.anchorNodeId
			: (options.store.getHead(storyId)?.id ?? null);
	let visibleHistory: {
		readonly role: "user" | "assistant";
		readonly raw: string;
	}[] = [];
	if (anchorId !== null) {
		const anchorNode = options.store.getNode(anchorId);
		if (anchorNode === null || anchorNode.storyId !== storyId) {
			throw new Error(`楼层节点不存在或不属于当前故事：${anchorId}`);
		}
		const path = options.store.getPathToNode(anchorId);
		const hiddenIds = new Set(options.store.listHiddenNodeIdsForStory(storyId));
		const metaById = options.store.listNodeMetadataForNodes(
			path.map((node) => node.id),
		);
		visibleHistory = path
			.filter(
				(node) =>
					(node.role === "user" || node.role === "assistant") &&
					!hiddenIds.has(node.id) &&
					metaById.get(node.id)?.turnKind !== "director_cue" &&
					node.raw.trim().length > 0,
			)
			.slice(-maxHistoryFloors)
			.map((node) => ({
				role: node.role as "user" | "assistant",
				raw: node.raw,
			}));
	}

	const systemParts = [
		"你是互动叙事中的玩家代笔助手。请严格站在玩家角色（user）的视角，用与前文一致的语言、人称与节奏，写出下一条自然的玩家行动或对白。",
		"只输出玩家即将发送的正文内容本身，不要添加元说明、标签、标题或替对方角色抢戏。",
	];
	if (settings.persona !== null && settings.persona.trim().length > 0) {
		systemParts.push(`【玩家人设】\n${settings.persona.trim()}`);
	}
	if (
		settings.characterPrompt !== null &&
		settings.characterPrompt.trim().length > 0
	) {
		systemParts.push(`【场景与角色背景】\n${settings.characterPrompt.trim()}`);
	}
	if (settings.viewpoint !== null && settings.viewpoint.trim().length > 0) {
		systemParts.push(`【叙事视角】\n${settings.viewpoint.trim()}`);
	}

	const messages: LlmMessage[] = [
		{ role: "system", content: systemParts.join("\n\n") },
		...visibleHistory.map(
			(item): LlmMessage => ({ role: item.role, content: item.raw }),
		),
	];
	const hint = options.draftHint?.trim() ?? "";
	const sampleText =
		hint.length > 0 ? hint : visibleHistory.map((item) => item.raw).join("\n");
	const instruction =
		hint.length > 0
			? `请根据以下意图/草稿写出玩家接下来的发言：\n${hint}`
			: sampleText.length > 0 &&
					!/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(sampleText)
				? "Write the next in-character player reply continuing the scene naturally."
				: "请以玩家角色口吻，自然写出接下来的一段玩家行动与对白。";
	messages.push({ role: "user", content: instruction });

	const stream = options.client.stream(
		{
			messages,
			model: options.model,
			maxTokens: options.maxTokens ?? Math.min(1024, settings.maxTokens),
			temperature: options.temperature ?? settings.temperature,
			reasoning: options.reasoning ?? settings.reasoning,
			signal: options.signal,
		},
		{ continuation: { maxRounds: 0 } },
	);
	for await (const event of stream) {
		if (event.type === "text_delta") {
			options.onTextDelta?.(event.delta);
		} else if (event.type === "thinking_delta") {
			options.onThinkingDelta?.(event.delta);
		}
	}
	const result = await stream.result();
	return {
		text: result.text,
		reasoning: result.reasoning,
		model: result.model,
		channel: result.channel,
		usage: result.usage,
		stopReason: result.stopReason,
		...(result.droppedParams === undefined
			? {}
			: { droppedParams: result.droppedParams }),
	};
}
