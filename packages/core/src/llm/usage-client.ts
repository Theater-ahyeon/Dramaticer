import {
	type LlmUsageEventInput,
	type LlmUsageRole,
	type UsageWritingMode,
	estimateLlmMessagesTokens,
	estimateLlmOutputTokens,
	resolveLlmUsageTokens,
} from "../domain/usage-stats.js";
import { createEventStream } from "./event-stream.js";
import type {
	LlmCallOptions,
	LlmRequest,
	LlmResult,
	LlmStream,
	LlmStreamEvent,
	LlmStreamingClient,
} from "./types.js";

export interface UsageRecordingClientOptions {
	readonly role: LlmUsageRole;
	readonly source: string;
	readonly mode?: UsageWritingMode | null;
	readonly onRecord: (event: LlmUsageEventInput) => void;
	readonly now?: () => number;
}

/**
 * 包装任意 `LlmStreamingClient`（同时覆盖 `complete` 与 `stream`），
 * 在每次真实调用结束后统一通过 `onRecord` 上报脱敏用量，渠道缺报时自动估算兜底。
 */
export function createUsageRecordingClient(
	client: LlmStreamingClient,
	options: UsageRecordingClientOptions,
): LlmStreamingClient {
	const now = options.now ?? Date.now;
	const emitRecord = (
		request: LlmRequest,
		result: LlmResult,
		startedAt: number,
		firstTokenMs: number | null,
	): void => {
		if (result.cached === true) return;
		const resolved = resolveLlmUsageTokens(result.usage, {
			promptTokens: estimateLlmMessagesTokens(request.messages),
			completionTokens: estimateLlmOutputTokens(result.text, result.reasoning),
		});
		const calls = Math.max(1, result.attempts ?? result.rounds ?? 1);
		options.onRecord({
			createdAt: now(),
			role: options.role,
			source: options.source,
			mode: options.mode ?? null,
			model: result.model || request.model || "unknown",
			channel: result.channel,
			calls,
			promptTokens: resolved.promptTokens,
			completionTokens: resolved.completionTokens,
			totalTokens: resolved.totalTokens,
			cachedTokens: resolved.cachedTokens,
			firstTokenMs,
			durationMs: Math.max(0, now() - startedAt),
			estimated: resolved.estimated,
		});
	};

	return {
		async complete(
			request: LlmRequest,
			callOptions?: LlmCallOptions,
		): Promise<LlmResult> {
			const startedAt = now();
			const result = await client.complete(request, callOptions);
			emitRecord(request, result, startedAt, null);
			return result;
		},
		stream(request: LlmRequest, callOptions?: LlmCallOptions): LlmStream {
			const startedAt = now();
			return createEventStream<LlmStreamEvent, LlmResult>(async (emit) => {
				let firstTokenMs: number | null = null;
				const inner = client.stream(request, callOptions);
				for await (const event of inner) {
					if (event.type === "text_delta" && firstTokenMs === null) {
						firstTokenMs = Math.max(0, now() - startedAt);
					}
					emit(event);
				}
				const result = await inner.result();
				emitRecord(request, result, startedAt, firstTokenMs);
				return result;
			});
		},
	};
}
