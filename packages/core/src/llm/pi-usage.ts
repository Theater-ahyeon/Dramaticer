// 流式渠道原始用量事件观察器：防尾包全零覆盖，并区分「未上报用量/未上报缓存」与实报 0。
import type { Usage as PiUsage } from "@earendil-works/pi-ai";
import { type JsonObject, isJsonObject } from "../json.js";
import type { LlmChannelApi } from "./channels.js";
import type { LlmUsage } from "./types.js";

export interface ObservedStreamUsage {
	hasUsage: boolean;
	hasCacheField: boolean;
	promptTokens: number | null;
	completionTokens: number | null;
	totalTokens: number | null;
	reasoningTokens: number | null;
	cachedTokens: number | null;
}

export function createObservedStreamUsage(): ObservedStreamUsage {
	return {
		hasUsage: false,
		hasCacheField: false,
		promptTokens: null,
		completionTokens: null,
		totalTokens: null,
		reasoningTokens: null,
		cachedTokens: null,
	};
}

function readUsageNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? value
		: null;
}

function mergeObservedNumber(
	previous: number | null,
	next: number | null,
): number | null {
	if (next === null) return previous;
	if (next > 0) return next;
	return previous === null ? 0 : previous;
}

function recordObservedOpenAiUsage(
	target: ObservedStreamUsage,
	rawUsage: JsonObject,
): void {
	const promptDetails = isJsonObject(rawUsage.prompt_tokens_details)
		? rawUsage.prompt_tokens_details
		: isJsonObject(rawUsage.input_tokens_details)
			? rawUsage.input_tokens_details
			: null;
	const completionDetails = isJsonObject(rawUsage.completion_tokens_details)
		? rawUsage.completion_tokens_details
		: isJsonObject(rawUsage.output_tokens_details)
			? rawUsage.output_tokens_details
			: null;
	const cacheRead =
		readUsageNumber(promptDetails?.cached_tokens) ??
		readUsageNumber(rawUsage.prompt_cache_hit_tokens) ??
		readUsageNumber(rawUsage.cached_tokens) ??
		readUsageNumber(rawUsage.cache_read_input_tokens);
	const cacheWrite =
		readUsageNumber(promptDetails?.cache_write_tokens) ??
		readUsageNumber(rawUsage.cache_creation_input_tokens);
	const standardPrompt =
		readUsageNumber(rawUsage.prompt_tokens) ??
		readUsageNumber(rawUsage.promptTokens);
	const anthropicInput = readUsageNumber(rawUsage.input_tokens);
	const prompt =
		standardPrompt ??
		(anthropicInput !== null
			? anthropicInput +
				(rawUsage.cache_read_input_tokens != null ? (cacheRead ?? 0) : 0) +
				(rawUsage.cache_creation_input_tokens != null ? (cacheWrite ?? 0) : 0)
			: null);
	const completion =
		readUsageNumber(rawUsage.completion_tokens) ??
		readUsageNumber(rawUsage.output_tokens) ??
		readUsageNumber(rawUsage.completionTokens);
	const total =
		readUsageNumber(rawUsage.total_tokens) ??
		readUsageNumber(rawUsage.totalTokens);
	const reasoning =
		readUsageNumber(completionDetails?.reasoning_tokens) ??
		readUsageNumber(rawUsage.reasoning_tokens);
	if (prompt !== null || completion !== null || total !== null) {
		target.hasUsage = true;
		target.promptTokens = mergeObservedNumber(target.promptTokens, prompt);
		target.completionTokens = mergeObservedNumber(
			target.completionTokens,
			completion,
		);
		target.totalTokens = mergeObservedNumber(target.totalTokens, total);
		target.reasoningTokens = mergeObservedNumber(
			target.reasoningTokens,
			reasoning,
		);
	}
	if (cacheRead !== null) {
		target.hasCacheField = true;
		target.cachedTokens = mergeObservedNumber(target.cachedTokens, cacheRead);
	}
}

export function recordObservedStreamUsage(
	target: ObservedStreamUsage,
	api: LlmChannelApi,
	rawEvent: unknown,
): void {
	if (!isJsonObject(rawEvent)) return;
	if (api === "openai-completions") {
		if (isJsonObject(rawEvent.usage)) {
			recordObservedOpenAiUsage(target, rawEvent.usage);
		}
		if (Array.isArray(rawEvent.choices)) {
			const first = rawEvent.choices[0];
			if (isJsonObject(first) && isJsonObject(first.usage)) {
				recordObservedOpenAiUsage(target, first.usage);
			}
		}
		if (
			isJsonObject(rawEvent.message) &&
			isJsonObject(rawEvent.message.usage)
		) {
			recordObservedOpenAiUsage(target, rawEvent.message.usage);
		}
		if (isJsonObject(rawEvent.x_groq) && isJsonObject(rawEvent.x_groq.usage)) {
			recordObservedOpenAiUsage(target, rawEvent.x_groq.usage);
		}
		return;
	}
	if (api === "anthropic-messages") {
		const candidates: JsonObject[] = [];
		if (
			isJsonObject(rawEvent.message) &&
			isJsonObject(rawEvent.message.usage)
		) {
			candidates.push(rawEvent.message.usage);
		}
		if (isJsonObject(rawEvent.usage)) {
			candidates.push(rawEvent.usage);
		}
		for (const rawUsage of candidates) {
			if (
				readUsageNumber(rawUsage.input_tokens) !== null ||
				readUsageNumber(rawUsage.output_tokens) !== null ||
				readUsageNumber(rawUsage.cache_read_input_tokens) !== null ||
				readUsageNumber(rawUsage.cache_creation_input_tokens) !== null
			) {
				target.hasUsage = true;
			}
			if (
				rawUsage.cache_read_input_tokens != null ||
				rawUsage.cache_creation_input_tokens != null
			) {
				target.hasCacheField = true;
			}
		}
		return;
	}
	if (isJsonObject(rawEvent.usageMetadata)) {
		const meta = rawEvent.usageMetadata;
		if (
			readUsageNumber(meta.promptTokenCount) !== null ||
			readUsageNumber(meta.candidatesTokenCount) !== null ||
			readUsageNumber(meta.totalTokenCount) !== null
		) {
			target.hasUsage = true;
		}
		if (meta.cachedContentTokenCount != null) {
			target.hasCacheField = true;
		}
	}
}

export function resolveObservedProviderUsage(
	piUsage: PiUsage,
	observed: ObservedStreamUsage | undefined,
): LlmUsage {
	const piPrompt = piUsage.input + piUsage.cacheRead + piUsage.cacheWrite;
	const piCompletion = piUsage.output;
	const piTotal = piUsage.totalTokens;
	const piReasoning = piUsage.reasoning ?? null;
	const piCached = piUsage.cacheRead;
	if (observed === undefined) {
		return {
			promptTokens: piPrompt,
			completionTokens: piCompletion,
			totalTokens: piTotal,
			reasoningTokens: piReasoning,
			cachedTokens: piCached,
		};
	}
	const piHasPositive = piPrompt > 0 || piCompletion > 0 || piTotal > 0;
	if (!piHasPositive && !observed.hasUsage) {
		return {
			promptTokens: null,
			completionTokens: null,
			totalTokens: null,
			reasoningTokens: null,
			cachedTokens: null,
		};
	}
	const promptTokens =
		piPrompt > 0
			? piPrompt
			: (observed.promptTokens ?? (observed.hasUsage ? 0 : null));
	const completionTokens =
		piCompletion > 0
			? piCompletion
			: (observed.completionTokens ?? (observed.hasUsage ? 0 : null));
	const totalTokens =
		piTotal > 0
			? piTotal
			: (observed.totalTokens ??
				(promptTokens !== null && completionTokens !== null
					? promptTokens + completionTokens
					: null));
	const cachedTokens =
		piCached > 0
			? piCached
			: observed.cachedTokens !== null
				? observed.cachedTokens
				: observed.hasCacheField
					? 0
					: null;
	const reasoningTokens =
		piReasoning !== null && piReasoning > 0
			? piReasoning
			: (observed.reasoningTokens ?? piReasoning);
	return {
		promptTokens,
		completionTokens,
		totalTokens,
		reasoningTokens,
		cachedTokens,
	};
}
