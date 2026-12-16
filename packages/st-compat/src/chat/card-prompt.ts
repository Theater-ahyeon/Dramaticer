import {
	type LlmCallOptions,
	type LlmClient,
	type LlmRequest,
	type LlmStream,
	type LlmStreamingClient,
	type StoryStore,
	isJsonObject,
} from "@dramaticer/core";
import type { StCharacterCard } from "../character-card.js";
import { resolveStPresetSampling } from "../preset.js";
import { createStMacroEngine } from "../st-content/macros.js";
import { parseStRegexScript } from "../st-content/regex.js";
import { applyCardPromptRegexesToMessages } from "../subplugins/card-prompt-regex.js";
import {
	ST_PRESET_RAW_KV_KEY,
	readArchivedCardRegexScripts,
} from "../subplugins/importer.js";
import { createStStoryMacroRuntime } from "../subplugins/story-macros.js";

/** 角色卡描述是提示词投影；导入与直接装配都先应用卡正则，避免后台路径绕过发送阶段。 */
export function applyCardRegexesToCharacterPrompt(
	card: StCharacterCard,
	characterPrompt: string,
	context?: { readonly store: StoryStore; readonly storyId: string },
): string {
	const rawScripts = card.extensions.regex_scripts;
	const scripts = Array.isArray(rawScripts)
		? rawScripts
				.map((item) => parseStRegexScript(item))
				.filter((item) => item !== null)
		: [];
	if (scripts.length === 0) return characterPrompt;
	const runtime =
		context === undefined
			? null
			: createStStoryMacroRuntime(
					context.store,
					context.storyId,
					context.store.getHead(context.storyId)?.id ?? null,
					{ characterPrompt },
				);
	const substitute =
		runtime?.engine.substitute ??
		createStMacroEngine({
			card: {
				charPrompt: characterPrompt,
				charInstruction: card.systemPrompt,
				charJailbreak: card.postHistoryInstructions,
				description: card.description,
				personality: card.personality,
				scenario: card.scenario,
			},
		}).substitute;
	const messages = applyCardPromptRegexesToMessages(
		[{ role: "user", content: characterPrompt }],
		scripts,
		{ characterName: card.name, substitute },
	);
	runtime?.persist();
	return messages[0]?.content ?? characterPrompt;
}

function rewriteCardPromptRequest(
	request: LlmRequest,
	store: StoryStore,
	storyId: string,
): LlmRequest {
	const scripts = readArchivedCardRegexScripts(store, storyId);
	if (scripts.length === 0) return request;
	const settings = store.getStorySettings(storyId);
	const runtime = createStStoryMacroRuntime(
		store,
		storyId,
		store.getHead(storyId)?.id ?? null,
		{
			characterPrompt: settings.characterPrompt,
			persona: settings.persona,
		},
	);
	const messages = applyCardPromptRegexesToMessages(request.messages, scripts, {
		characterName: settings.cardName,
		substitute: runtime.engine.substitute,
	});
	if (runtime.engine.getFuelStats().totalExpansions > 0) runtime.persist();
	return messages === request.messages ? request : { ...request, messages };
}

function applyPresetSamplingToRequest(
	request: LlmRequest,
	store: StoryStore,
	storyId: string,
): LlmRequest {
	const rawPreset = store.getStoryValue(storyId, ST_PRESET_RAW_KV_KEY);
	if (!isJsonObject(rawPreset)) return request;
	const sampling = resolveStPresetSampling(rawPreset);
	const topP =
		request.topP === undefined ? (sampling.topP ?? request.topP) : request.topP;
	const frequencyPenalty =
		request.frequencyPenalty === undefined
			? (sampling.frequencyPenalty ?? request.frequencyPenalty)
			: request.frequencyPenalty;
	const presencePenalty =
		request.presencePenalty === undefined
			? (sampling.presencePenalty ?? request.presencePenalty)
			: request.presencePenalty;
	if (
		topP === request.topP &&
		frequencyPenalty === request.frequencyPenalty &&
		presencePenalty === request.presencePenalty
	) {
		return request;
	}
	return {
		...request,
		...(topP === undefined ? {} : { topP }),
		...(frequencyPenalty === undefined ? {} : { frequencyPenalty }),
		...(presencePenalty === undefined ? {} : { presencePenalty }),
	};
}

/** 主回合与后台任务在故事客户端出口统一应用卡正则。 */
export function createCardPromptRegexClient(
	client: LlmClient,
	store: StoryStore,
	storyId: string,
): LlmClient {
	return {
		complete(request, options) {
			return client.complete(
				rewriteCardPromptRequest(request, store, storyId),
				options,
			);
		},
	};
}

/** 主回合使用流式客户端；与后台共用同一次请求改写实现。 */
export function createCardPromptRegexStreamingClient(
	client: LlmStreamingClient,
	store: StoryStore,
	storyId: string,
): LlmStreamingClient {
	return {
		complete(request, options) {
			return client.complete(
				applyPresetSamplingToRequest(
					rewriteCardPromptRequest(request, store, storyId),
					store,
					storyId,
				),
				options,
			);
		},
		stream(request: LlmRequest, options?: LlmCallOptions): LlmStream {
			return client.stream(
				applyPresetSamplingToRequest(
					rewriteCardPromptRequest(request, store, storyId),
					store,
					storyId,
				),
				options,
			);
		},
	};
}
