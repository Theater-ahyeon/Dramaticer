import {
	type AssistantMessage,
	type Model,
	type Context as PiContext,
	type Message as PiMessage,
	type Usage as PiUsage,
	type SimpleStreamOptions,
	type TextContent,
	type ThinkingContent,
	type ToolCall,
	normalizeContext,
} from "@earendil-works/pi-ai";
import { streamSimple as anthropicStreamSimple } from "@earendil-works/pi-ai/api/anthropic-messages";
import { streamSimple as googleStreamSimple } from "@earendil-works/pi-ai/api/google-generative-ai";
import { streamSimple as googleVertexStreamSimple } from "@earendil-works/pi-ai/api/google-vertex";
import { streamSimple as openAiStreamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { hashDeterministicHex } from "../domain/compiled-turn.js";
import { extractReasoningSignature } from "../domain/llm.js";
import { type JsonObject, isJsonObject } from "../json.js";
import {
	type ApplyBreakpointsOptions,
	applyCacheBreakpointsToPayload,
	isOpenRouterAnthropic,
	prepareBreakpointMessages,
} from "./breakpoints.js";
import type { LlmChannelApi } from "./channels.js";
import { createEventStream } from "./event-stream.js";
import {
	type ObservedStreamUsage,
	createObservedStreamUsage,
	recordObservedStreamUsage,
	resolveObservedProviderUsage,
} from "./pi-usage.js";
import {
	type LlmAssistantNative,
	type LlmChannel,
	type LlmChannelLimits,
	type LlmContinuation,
	type LlmMessage,
	type LlmModelInfo,
	LlmProviderError,
	type LlmProviderRequest,
	type LlmProviderResult,
	type LlmProviderStream,
	type LlmProviderStreamEvent,
	type LlmStopReason,
	type LlmToolCall,
	type LlmToolDefinition,
} from "./types.js";

const CONTINUE_INSTRUCTION =
	"接着上面的内容继续写，不要重复已经写过的部分，直接从断开的地方开始。";

const ZERO_COST = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	total: 0,
} as const;

export interface PiLlmChannelOptions extends LlmChannelLimits {
	readonly id: string;
	readonly api: LlmChannelApi;
	readonly baseUrl: string;
	readonly apiKey: string;
	readonly timeoutMs: number;
	/** Vertex 与 Google 适配器从这里读取项目、区域与凭证路径；缺省用进程环境。 */
	readonly env?: Readonly<Record<string, string | undefined>>;
	/** 缓存保留档位（Anthropic / Gemini 适配器生效）。 */
	readonly cacheRetention?: ApplyBreakpointsOptions["cacheRetention"];
	/** 检测到异常截断或未闭合标签时自动续拼。 */
	readonly autoContinueOnTruncation?: boolean;
	/** 可选载荷观察回调（测试或诊断用）。 */
	readonly onPayload?: (payload: unknown, api: LlmChannelApi) => void;
}

/** 进程级端点参数兼容性记忆（跨故事运行时重建复用，避免每次重载重踩 400 探测）。 */
const ENDPOINT_PARAM_CAPS = new Map<
	string,
	{ rejectsEnableThinking: boolean; rejectsPromptCacheKey: boolean }
>();

function endpointCapKey(api: LlmChannelApi, baseUrl: string): string {
	return `${api}\u0000${baseUrl.replace(/\/+$/, "").toLowerCase()}`;
}

function parseRetryAfterMs(
	headers:
		| Headers
		| Readonly<Record<string, string | string[] | undefined>>
		| undefined,
): number | null {
	if (!headers) return null;
	let raw: string | undefined;
	if (typeof (headers as Headers).get === "function") {
		raw = (headers as Headers).get("retry-after")?.trim();
	} else {
		for (const [k, v] of Object.entries(headers)) {
			if (k.toLowerCase() === "retry-after") {
				raw = Array.isArray(v) ? v[0]?.trim() : v?.trim();
				break;
			}
		}
	}
	if (!raw) return null;
	const secs = Number(raw);
	if (Number.isFinite(secs) && secs > 0) {
		return Math.min(60_000, Math.round(secs * 1_000));
	}
	const dateMs = Date.parse(raw);
	if (Number.isFinite(dateMs)) {
		const delta = dateMs - Date.now();
		if (delta > 0) return Math.min(60_000, delta);
	}
	return null;
}

/** 把 pi-ai 包装成 core/llm 的渠道适配器。 */
export class PiLlmChannel implements LlmChannel {
	readonly id: string;
	readonly api: LlmChannelApi;
	readonly baseUrl: string;
	readonly apiKey: string;
	readonly requestsPerMinute: number;
	readonly maxRetries: number;
	readonly retryBaseDelayMs: number;
	readonly timeoutMs: number;
	readonly autoContinueOnTruncation: boolean;
	private readonly env: Readonly<Record<string, string>>;
	private readonly cacheRetention: ApplyBreakpointsOptions["cacheRetention"];
	private readonly onPayloadHook:
		| ((payload: unknown, api: LlmChannelApi) => void)
		| undefined;
	/** 渠道若拒收 OpenAI 兼容的 `enable_thinking` 参数则记下，后续不再附带。 */
	private rejectsEnableThinking = false;
	/** 渠道若拒收 OpenAI 兼容的 `prompt_cache_key` 参数则记下，后续不再附带。 */
	private rejectsPromptCacheKey = false;

	constructor(options: PiLlmChannelOptions) {
		this.id = options.id;
		this.api = options.api;
		this.baseUrl = options.baseUrl;
		this.apiKey = options.apiKey;
		this.requestsPerMinute = options.requestsPerMinute;
		this.maxRetries = options.maxRetries;
		this.retryBaseDelayMs = options.retryBaseDelayMs;
		this.timeoutMs = options.timeoutMs;
		this.autoContinueOnTruncation = options.autoContinueOnTruncation === true;
		this.env = compactEnv(options.env ?? process.env);
		this.cacheRetention = options.cacheRetention;
		this.onPayloadHook = options.onPayload;
		const remembered = ENDPOINT_PARAM_CAPS.get(
			endpointCapKey(this.api, this.baseUrl),
		);
		if (remembered !== undefined) {
			this.rejectsEnableThinking = remembered.rejectsEnableThinking;
			this.rejectsPromptCacheKey = remembered.rejectsPromptCacheKey;
		}
	}

	stream(request: LlmProviderRequest): LlmProviderStream {
		return createEventStream((emit) => this.run(request, emit));
	}

	private async run(
		request: LlmProviderRequest,
		emit: (event: LlmProviderStreamEvent) => void,
	): Promise<LlmProviderResult> {
		const wantsDisableThinking =
			this.api === "openai-completions" &&
			(request.model.reasoning === false || request.reasoning === "off") &&
			!this.rejectsEnableThinking &&
			!isOfficialOpenAiBaseUrl(this.baseUrl);
		const promptCacheKey = normalizePromptCacheKey(request.promptCacheKey);
		const wantsPromptCacheKey =
			this.api === "openai-completions" &&
			this.cacheRetention !== "none" &&
			promptCacheKey !== undefined &&
			!this.rejectsPromptCacheKey;
		return this.runAttempt(
			request,
			emit,
			wantsDisableThinking,
			wantsPromptCacheKey,
			promptCacheKey,
		);
	}

	private async runAttempt(
		request: LlmProviderRequest,
		emit: (event: LlmProviderStreamEvent) => void,
		injectDisableThinking: boolean,
		injectPromptCacheKey: boolean,
		promptCacheKey: string | undefined,
	): Promise<LlmProviderResult> {
		let status: number | null = null;
		let retryAfterMs: number | null = null;
		let sentEnableThinking = false;
		let sentPromptCacheKey = false;
		let emittedDelta = false;
		const idleController = new AbortController();
		let idleTimedOut = false;
		const idleTimeoutMs =
			this.timeoutMs > 0 ? Math.min(this.timeoutMs, 90_000) : 0;
		let idleTimer: ReturnType<typeof setTimeout> | undefined;
		const resetIdleTimer = (): void => {
			if (idleTimer !== undefined) clearTimeout(idleTimer);
			if (idleTimeoutMs <= 0) return;
			idleTimer = setTimeout(() => {
				idleTimedOut = true;
				idleController.abort(
					new Error(`上游流式响应空闲超时（${idleTimeoutMs}ms）`),
				);
			}, idleTimeoutMs);
		};
		const effectiveSignal = request.signal
			? AbortSignal.any([request.signal, idleController.signal])
			: idleController.signal;
		let piModel: Model<LlmChannelApi>;
		try {
			piModel = this.buildModel(request.model);
		} catch (error) {
			throw toProviderError(error, status, request.signal);
		}
		const openRouterAnthropic =
			this.api === "openai-completions" &&
			isOpenRouterAnthropic(this.baseUrl, request.model.id);
		const prepared = prepareBreakpointMessages(
			request.messages,
			request.cacheBreakpoints,
			this.api,
			{ openRouterAnthropic },
		);
		const context = normalizeContext(
			buildPiContext(
				prepared.messages,
				request.continuation,
				piModel,
				request.tools,
			),
		);
		const useOnPayload =
			prepared.plan !== null ||
			injectDisableThinking ||
			injectPromptCacheKey ||
			this.onPayloadHook !== undefined;
		const observedUsage = createObservedStreamUsage();
		const options: SimpleStreamOptions = {
			apiKey: resolveProviderApiKey(this.api, this.apiKey),
			signal: effectiveSignal,
			temperature: request.temperature,
			maxTokens: request.maxTokens ?? request.model.maxTokens,
			...(request.seed === undefined
				? {}
				: { samplingParams: { seed: request.seed } }),
			reasoning: request.reasoning === "off" ? undefined : request.reasoning,
			...(this.cacheRetention === undefined
				? {}
				: { cacheRetention: this.cacheRetention }),
			timeoutMs: this.timeoutMs,
			maxRetries: 0,
			maxRetryDelayMs: 60_000,
			identity: { attribution: null },
			env: this.env,
			...(useOnPayload
				? {
						onPayload: (payload) => {
							const mapped = applyCacheBreakpointsToPayload(
								payload,
								this.api,
								prepared.plan,
								{ cacheRetention: this.cacheRetention, openRouterAnthropic },
							);
							let next: unknown = mapped ?? payload;
							if (injectPromptCacheKey && promptCacheKey !== undefined) {
								const patchedKey = applyPromptCacheKeyToOpenAiPayload(
									next,
									promptCacheKey,
								);
								if (patchedKey !== undefined) {
									sentPromptCacheKey = true;
									next = patchedKey;
								}
							}
							if (injectDisableThinking) {
								const patched = applyDisableThinkingToOpenAiPayload(next);
								if (patched !== undefined) {
									sentEnableThinking = true;
									next = patched;
								}
							}
							this.onPayloadHook?.(next, this.api);
							return next === payload ? undefined : next;
						},
					}
				: {}),
			onProviderStreamEvent: (rawEvent) => {
				recordObservedStreamUsage(observedUsage, this.api, rawEvent);
			},
			onResponse: (response) => {
				status = response.status;
				retryAfterMs = parseRetryAfterMs(response.headers);
			},
		};
		resetIdleTimer();
		try {
			const stream =
				this.api === "openai-completions"
					? openAiStreamSimple(
							piModel as Model<"openai-completions">,
							context,
							options,
						)
					: this.api === "anthropic-messages"
						? anthropicStreamSimple(
								piModel as Model<"anthropic-messages">,
								context,
								options,
							)
						: this.api === "google-generative-ai"
							? googleStreamSimple(
									piModel as Model<"google-generative-ai">,
									context,
									options,
								)
							: googleVertexStreamSimple(
									piModel as Model<"google-vertex">,
									context,
									options,
								);
			for await (const event of stream) {
				resetIdleTimer();
				if (event.type === "text_delta") {
					emittedDelta = true;
					emit({ type: "text_delta", delta: event.delta });
				} else if (event.type === "thinking_delta") {
					emittedDelta = true;
					emit({ type: "thinking_delta", delta: event.delta });
				}
			}
			const message = await stream.result();
			if (idleTimer !== undefined) clearTimeout(idleTimer);
			const baseResult = providerResultFromMessage(
				message,
				status,
				request.signal,
				observedUsage,
			);
			const result: LlmProviderResult =
				retryAfterMs === null ? baseResult : { ...baseResult, retryAfterMs };
			if (idleTimedOut && !request.signal?.aborted) {
				throw new LlmProviderError(
					`上游流式响应空闲超时（${idleTimeoutMs}ms）`,
					{ status: status ?? 504, retryable: true, retryAfterMs },
				);
			}
			if (
				result.stopReason === "error" &&
				!emittedDelta &&
				!request.signal?.aborted
			) {
				const fallback = this.resolveOpenAiParamFallback(
					result.status,
					result.errorMessage,
					injectDisableThinking,
					sentEnableThinking,
					injectPromptCacheKey,
					sentPromptCacheKey,
				);
				if (fallback !== null) {
					return this.runAttempt(
						request,
						emit,
						fallback.nextDisableThinking,
						fallback.nextPromptCacheKey,
						promptCacheKey,
					);
				}
			}
			return result;
		} catch (error) {
			if (idleTimer !== undefined) clearTimeout(idleTimer);
			if (idleTimedOut && !request.signal?.aborted) {
				throw new LlmProviderError(
					`上游流式响应空闲超时（${idleTimeoutMs}ms）`,
					{
						status: status ?? 504,
						retryable: true,
						retryAfterMs,
						cause: error,
					},
				);
			}
			const rawErr = toProviderError(error, status, request.signal);
			const providerError =
				retryAfterMs !== null && rawErr.retryAfterMs === null
					? new LlmProviderError(rawErr.message, {
							status: rawErr.status,
							retryable: rawErr.retryable,
							retryAfterMs,
							cause: rawErr.cause,
						})
					: rawErr;
			if (!emittedDelta && !request.signal?.aborted) {
				const fallback = this.resolveOpenAiParamFallback(
					providerError.status,
					providerError.message,
					injectDisableThinking,
					sentEnableThinking,
					injectPromptCacheKey,
					sentPromptCacheKey,
				);
				if (fallback !== null) {
					return this.runAttempt(
						request,
						emit,
						fallback.nextDisableThinking,
						fallback.nextPromptCacheKey,
						promptCacheKey,
					);
				}
			}
			throw providerError;
		}
	}

	private resolveOpenAiParamFallback(
		status: number | null,
		message: string | null | undefined,
		injectDisableThinking: boolean,
		sentEnableThinking: boolean,
		injectPromptCacheKey: boolean,
		sentPromptCacheKey: boolean,
	): {
		readonly nextDisableThinking: boolean;
		readonly nextPromptCacheKey: boolean;
	} | null {
		const mentionsPromptCacheKey =
			typeof message === "string" && /prompt_cache_key/i.test(message);
		const mentionsEnableThinking =
			typeof message === "string" && /enable_thinking/i.test(message);
		if (
			injectPromptCacheKey &&
			sentPromptCacheKey &&
			(mentionsPromptCacheKey ||
				(!mentionsEnableThinking &&
					isPromptCacheKeyRejectedError(status, message)))
		) {
			this.rejectsPromptCacheKey = true;
			this.persistEndpointParamCaps();
			return {
				nextDisableThinking: injectDisableThinking,
				nextPromptCacheKey: false,
			};
		}
		if (
			injectDisableThinking &&
			sentEnableThinking &&
			isEnableThinkingRejectedError(status, message)
		) {
			this.rejectsEnableThinking = true;
			this.persistEndpointParamCaps();
			return {
				nextDisableThinking: false,
				nextPromptCacheKey: injectPromptCacheKey,
			};
		}
		return null;
	}

	private persistEndpointParamCaps(): void {
		ENDPOINT_PARAM_CAPS.set(endpointCapKey(this.api, this.baseUrl), {
			rejectsEnableThinking: this.rejectsEnableThinking,
			rejectsPromptCacheKey: this.rejectsPromptCacheKey,
		});
	}

	private buildModel(info: LlmModelInfo): Model<LlmChannelApi> {
		const baseUrl =
			this.api === "anthropic-messages"
				? this.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "")
				: this.baseUrl;
		return {
			id: info.id,
			name: info.id,
			api: this.api,
			provider: this.id,
			baseUrl,
			input: ["text"],
			cost: ZERO_COST,
			reasoning: info.reasoning,
			contextWindow: info.contextWindow,
			maxTokens: info.maxTokens,
		};
	}
}

/**
 * 把 core 消息转换成 pi-ai 的上下文。助手消息带 `native.content` 时原样回放，
 * 只保留仍在当前消息里的工具调用；没有 `native` 时按正文与工具调用拼装。
 */
export function buildPiContext(
	messages: readonly LlmMessage[],
	continuation: LlmContinuation | undefined,
	model: Model<LlmChannelApi>,
	tools: readonly LlmToolDefinition[] | undefined,
): PiContext {
	const timestamp = Date.now();
	const converted: PiMessage[] = messages.map((message, index) => {
		const at = timestamp + index;
		if (message.role === "system") {
			return { role: "system", content: message.content, timestamp: at };
		}
		if (message.role === "user") {
			return { role: "user", content: message.content, timestamp: at };
		}
		if (message.role === "tool") {
			return {
				role: "toolResult",
				toolCallId: message.toolCallId,
				toolName: message.toolName,
				content: [{ type: "text", text: message.content }],
				isError: message.isError ?? false,
				timestamp: at,
			};
		}
		return {
			role: "assistant",
			content: assistantContentFromMessage(message),
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: zeroUsage(),
			stopReason: "stop",
			timestamp: at,
		};
	});
	if (continuation !== undefined) {
		converted.push(
			syntheticAssistant(model, continuation, timestamp + messages.length),
		);
		converted.push({
			role: "user",
			content: CONTINUE_INSTRUCTION,
			timestamp: timestamp + messages.length + 1,
		});
	}
	return {
		messages: converted,
		tools: tools?.map((tool) => ({
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters,
		})),
	};
}

function assistantContentFromMessage(message: {
	readonly content: string;
	readonly toolCalls?: readonly LlmToolCall[];
	readonly native?: LlmAssistantNative;
}): AssistantMessage["content"] {
	const toolCalls = message.toolCalls ?? [];
	if (message.native !== undefined && message.native.content.length > 0) {
		return replayNativeContent(message.native, toolCalls);
	}
	const content: AssistantMessage["content"] = [];
	if (message.content.length > 0) {
		content.push({ type: "text", text: message.content });
	}
	for (const call of toolCalls) {
		content.push(toolCallPart(call));
	}
	return content;
}

function replayNativeContent(
	native: LlmAssistantNative,
	toolCalls: readonly LlmToolCall[],
): AssistantMessage["content"] {
	const byId = new Map(toolCalls.map((call) => [call.id, call] as const));
	const content: AssistantMessage["content"] = [];
	const replayed = new Set<string>();
	for (const [index, part] of native.content.entries()) {
		const path = `native.content[${index}]`;
		if (part.type === "toolCall") {
			if (typeof part.id !== "string" || part.id.length === 0) {
				throw new Error(`${path}.id 必须是非空字符串`);
			}
			if (!byId.has(part.id)) continue;
			if (replayed.has(part.id)) {
				throw new Error(`${path}.id 重复：${part.id}`);
			}
			replayed.add(part.id);
			content.push(nativeToolCallPart(part, path));
			continue;
		}
		content.push(nativeTextPart(part, path));
	}
	for (const call of toolCalls) {
		if (!replayed.has(call.id)) content.push(toolCallPart(call));
	}
	return content;
}

function nativeTextPart(
	part: JsonObject,
	path: string,
): TextContent | ThinkingContent {
	if (part.type === "text") {
		if (typeof part.text !== "string") {
			throw new Error(`${path}.text 必须是字符串`);
		}
		const block: TextContent = { type: "text", text: part.text };
		if (part.textSignature !== undefined) {
			if (typeof part.textSignature !== "string") {
				throw new Error(`${path}.textSignature 必须是字符串`);
			}
			block.textSignature = part.textSignature;
		}
		return block;
	}
	if (part.type === "thinking") {
		if (typeof part.thinking !== "string") {
			throw new Error(`${path}.thinking 必须是字符串`);
		}
		const block: ThinkingContent = {
			type: "thinking",
			thinking: part.thinking,
		};
		if (part.thinkingSignature !== undefined) {
			if (typeof part.thinkingSignature !== "string") {
				throw new Error(`${path}.thinkingSignature 必须是字符串`);
			}
			block.thinkingSignature = part.thinkingSignature;
		}
		if (part.redacted !== undefined) {
			if (typeof part.redacted !== "boolean") {
				throw new Error(`${path}.redacted 必须是布尔值`);
			}
			block.redacted = part.redacted;
		}
		return block;
	}
	throw new Error(`${path}.type 必须是 text、thinking 或 toolCall`);
}

function nativeToolCallPart(part: JsonObject, path: string): ToolCall {
	if (typeof part.name !== "string" || part.name.length === 0) {
		throw new Error(`${path}.name 必须是非空字符串`);
	}
	if (!isJsonObject(part.arguments)) {
		throw new Error(`${path}.arguments 必须是 JSON 对象`);
	}
	const block: ToolCall = {
		type: "toolCall",
		id: part.id as string,
		name: part.name,
		arguments: part.arguments,
	};
	applyNativeToolCallFields(block, part, path);
	return block;
}

function toolCallPart(call: LlmToolCall): ToolCall {
	const block: ToolCall = {
		type: "toolCall",
		id: call.id,
		name: call.name,
		arguments: call.arguments,
	};
	if (call.native !== undefined) {
		applyNativeToolCallFields(block, call.native, `toolCall ${call.id}.native`);
	}
	return block;
}

function applyNativeToolCallFields(
	block: ToolCall,
	native: JsonObject,
	path: string,
): void {
	if (native.thoughtSignature !== undefined) {
		if (typeof native.thoughtSignature !== "string") {
			throw new Error(`${path}.thoughtSignature 必须是字符串`);
		}
		block.thoughtSignature = native.thoughtSignature;
	}
	if (native.namespace !== undefined) {
		if (typeof native.namespace !== "string") {
			throw new Error(`${path}.namespace 必须是字符串`);
		}
		block.namespace = native.namespace;
	}
	if (native.argumentsError !== undefined) {
		if (typeof native.argumentsError !== "string") {
			throw new Error(`${path}.argumentsError 必须是字符串`);
		}
		block.argumentsError = native.argumentsError;
	}
}

/** 空 apiKey 时 Vertex 用空字符串走 ADC；其它适配器用占位值避免 SDK 拒绝。 */
export function resolveProviderApiKey(
	api: LlmChannelApi,
	apiKey: string,
): string {
	if (apiKey.length > 0) return apiKey;
	return api === "google-vertex" ? "" : "unused";
}

function compactEnv(
	env: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
	const compact: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) {
		if (value !== undefined) compact[key] = value;
	}
	return compact;
}

function syntheticAssistant(
	model: Model<LlmChannelApi>,
	continuation: LlmContinuation,
	timestamp: number,
): AssistantMessage {
	const content: AssistantMessage["content"] =
		continuation.native !== undefined && continuation.native.content.length > 0
			? replayNativeContent(continuation.native, [])
			: [];
	if (content.length === 0) {
		if (
			continuation.reasoning.length > 0 ||
			(continuation.reasoningSignature !== undefined &&
				continuation.reasoningSignature.length > 0)
		) {
			const block: ThinkingContent = {
				type: "thinking",
				thinking: continuation.reasoning,
				...(continuation.reasoningSignature === undefined
					? {}
					: { thinkingSignature: continuation.reasoningSignature }),
			};
			content.push(block);
		}
		if (continuation.text.length > 0) {
			content.push({ type: "text", text: continuation.text });
		}
	}
	return {
		role: "assistant",
		content,
		api: model.api,
		provider: model.provider,
		model: model.id,
		usage: zeroUsage(),
		stopReason: "stop",
		timestamp,
	};
}

function zeroUsage(): PiUsage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { ...ZERO_COST },
	};
}

export type { ObservedStreamUsage } from "./pi-usage.js";

/** 把 pi-ai 的回复转换成 core 结果，并保留渠道原生签名。 */
export function providerResultFromMessage(
	message: AssistantMessage,
	status: number | null,
	signal: AbortSignal | undefined,
	observed?: ObservedStreamUsage,
): LlmProviderResult {
	let text = "";
	let reasoning = "";
	const toolCalls: LlmToolCall[] = [];
	for (const block of message.content) {
		if (block.type === "text") text += block.text;
		else if (block.type === "thinking") reasoning += block.thinking;
		else if (block.type === "toolCall") {
			const native = nativeToolCallFields(block);
			toolCalls.push({
				id: block.id,
				name: block.name,
				arguments: block.arguments as JsonObject,
				...(native === undefined ? {} : { native }),
			});
		}
	}
	const native = nativeAssistantContent(message);
	const stopReason = mapStopReason(message.stopReason);
	const failed = stopReason === "error";
	const usage = resolveObservedProviderUsage(message.usage, observed);
	const reasoningSignature = extractReasoningSignature(native) ?? undefined;
	return {
		text,
		reasoning,
		toolCalls,
		finishReason: message.rawStopReason ?? message.stopReason,
		stopReason,
		model: message.responseModel ?? message.model,
		usage,
		raw: message,
		...(native === undefined ? {} : { native }),
		retryable:
			failed && !signal?.aborted && isRetryable(status, message.errorMessage),
		status,
		errorMessage: message.errorMessage ?? null,
		continuation:
			text.length > 0 || reasoning.length > 0
				? {
						text,
						reasoning,
						...(reasoningSignature === undefined ? {} : { reasoningSignature }),
						...(native === undefined ? {} : { native }),
					}
				: null,
	};
}

/**
 * 只在存在签名类字段时保留原生内容；没有签名的渠道不产生空的 native 对象。
 */
function nativeAssistantContent(
	message: AssistantMessage,
): LlmAssistantNative | undefined {
	let hasNative = false;
	const content: JsonObject[] = [];
	for (const block of message.content) {
		if (block.type === "text") {
			const part: JsonObject = { type: "text", text: block.text };
			if (block.textSignature !== undefined) {
				part.textSignature = block.textSignature;
				hasNative = true;
			}
			content.push(part);
			continue;
		}
		if (block.type === "thinking") {
			const part: JsonObject = { type: "thinking", thinking: block.thinking };
			if (block.thinkingSignature !== undefined) {
				part.thinkingSignature = block.thinkingSignature;
				hasNative = true;
			}
			if (block.redacted !== undefined) part.redacted = block.redacted;
			content.push(part);
			continue;
		}
		const part: JsonObject = {
			type: "toolCall",
			id: block.id,
			name: block.name,
			arguments: block.arguments as JsonObject,
		};
		const native = nativeToolCallFields(block);
		if (native !== undefined) {
			Object.assign(part, native);
			hasNative = true;
		}
		content.push(part);
	}
	return hasNative ? { content } : undefined;
}

function nativeToolCallFields(
	block: Pick<ToolCall, "thoughtSignature" | "namespace" | "argumentsError">,
): JsonObject | undefined {
	const native: JsonObject = {};
	if (block.thoughtSignature !== undefined) {
		native.thoughtSignature = block.thoughtSignature;
	}
	if (block.namespace !== undefined) native.namespace = block.namespace;
	if (block.argumentsError !== undefined) {
		native.argumentsError = block.argumentsError;
	}
	return Object.keys(native).length > 0 ? native : undefined;
}

function mapStopReason(reason: AssistantMessage["stopReason"]): LlmStopReason {
	switch (reason) {
		case "stop":
			return "stop";
		case "length":
			return "length";
		case "toolUse":
			return "toolUse";
		case "aborted":
			return "aborted";
		case "error":
		case "pending":
		case "deferred":
			return "error";
	}
}

function toProviderError(
	error: unknown,
	status: number | null,
	signal: AbortSignal | undefined,
): LlmProviderError {
	if (error instanceof LlmProviderError) return error;
	const message = error instanceof Error ? error.message : String(error);
	if (signal?.aborted) {
		return new LlmProviderError(message, {
			status,
			retryable: false,
			cause: error,
		});
	}
	return new LlmProviderError(message, {
		status,
		retryable: isRetryable(status, message),
		cause: error,
	});
}

const OPENAI_THINKING_KEYS = [
	"enable_thinking",
	"thinking",
	"reasoning",
	"chat_template_kwargs",
	"chat_template_args",
	"reasoning_effort",
] as const;

/** 官方 OpenAI / Azure OpenAI 端点严格校验未知字段，跳过 `enable_thinking` 透传。 */
export function isOfficialOpenAiBaseUrl(baseUrl: string): boolean {
	try {
		const host = new URL(baseUrl).hostname.toLowerCase();
		return host === "api.openai.com" || host.endsWith(".openai.azure.com");
	} catch {
		return false;
	}
}

/**
 * 为未自带思考控制字段的 OpenAI 兼容请求注入 `enable_thinking: false`，
 * 关闭混合思考模型（如 DeepSeek-V4.1-Flash / Qwen3）默认开启的长思考。
 */
export function applyDisableThinkingToOpenAiPayload(
	payload: unknown,
): Record<string, unknown> | undefined {
	if (!isJsonObject(payload)) return undefined;
	for (const key of OPENAI_THINKING_KEYS) {
		if (payload[key] !== undefined) return undefined;
	}
	return { ...payload, enable_thinking: false };
}

const STRICT_UNKNOWN_PARAM_RE =
	/unknown\s+(parameter|field|argument|property)|unrecognized\s+request\s+argument|extra\s+inputs\s+are\s+not\s+permitted|unexpected\s+(field|parameter|argument|keyword)|additional\s+properties\s+are\s+not\s+allowed/i;

const OPENAI_PROMPT_CACHE_KEY_MAX_LENGTH = 64;

/** 规范化提示词缓存路由键：去除首尾空白并确定性限长至 <= 64 字符（OpenAI 规范上限）。 */
export function normalizePromptCacheKey(
	raw: string | null | undefined,
): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (trimmed.length === 0) return undefined;
	if (trimmed.length <= OPENAI_PROMPT_CACHE_KEY_MAX_LENGTH) return trimmed;
	const suffix = hashDeterministicHex(trimmed, 16);
	return `${trimmed.slice(0, OPENAI_PROMPT_CACHE_KEY_MAX_LENGTH - suffix.length - 1)}-${suffix}`;
}

/** 为未自带 `prompt_cache_key` 的 OpenAI 兼容请求注入缓存路由键。 */
export function applyPromptCacheKeyToOpenAiPayload(
	payload: unknown,
	promptCacheKey: string,
): Record<string, unknown> | undefined {
	if (!isJsonObject(payload)) return undefined;
	if (payload.prompt_cache_key !== undefined) return undefined;
	return { ...payload, prompt_cache_key: promptCacheKey };
}

/** 判断 400/422 错误是否因厂商拒收未知参数 `prompt_cache_key` 引起。 */
export function isPromptCacheKeyRejectedError(
	status: number | null,
	message: string | null | undefined,
): boolean {
	if (status !== null && status !== 400 && status !== 422) return false;
	if (typeof message !== "string" || message.length === 0) return false;
	if (/prompt_cache_key/i.test(message)) return true;
	const isClientStatus =
		status === 400 || status === 422 || /\b(400|422)\b/.test(message);
	return isClientStatus && STRICT_UNKNOWN_PARAM_RE.test(message);
}

/** 判断 400/422 错误是否因厂商拒收未知参数 `enable_thinking` 引起。 */
export function isEnableThinkingRejectedError(
	status: number | null,
	message: string | null | undefined,
): boolean {
	if (status !== null && status !== 400 && status !== 422) return false;
	if (typeof message !== "string" || message.length === 0) return false;
	if (/enable_thinking/i.test(message)) return true;
	const isClientStatus =
		status === 400 || status === 422 || /\b(400|422)\b/.test(message);
	return isClientStatus && STRICT_UNKNOWN_PARAM_RE.test(message);
}

function isRetryable(
	status: number | null,
	message: string | undefined,
): boolean {
	if (status !== null) {
		if (status === 408 || status === 409 || status === 425) return true;
		if (status === 429 || status >= 500) return true;
	}
	if (message === undefined) return false;
	return /timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network error|rate limit|overloaded/i.test(
		message,
	);
}
