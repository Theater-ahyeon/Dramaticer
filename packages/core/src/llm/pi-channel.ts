import {
	type AssistantMessage,
	type ImageContent,
	type Model,
	type Context as PiContext,
	type Message as PiMessage,
	type Usage as PiUsage,
	type ProviderHeaders,
	type SimpleStreamOptions,
	type TextContent,
	normalizeContext,
} from "@earendil-works/pi-ai";
import {
	stream as anthropicStream,
	streamSimple as anthropicStreamSimple,
} from "@earendil-works/pi-ai/api/anthropic-messages";
import { streamSimple as googleStreamSimple } from "@earendil-works/pi-ai/api/google-generative-ai";
import { streamSimple as googleVertexStreamSimple } from "@earendil-works/pi-ai/api/google-vertex";
import { streamSimple as openAiStreamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { streamSimple as openAiResponsesStreamSimple } from "@earendil-works/pi-ai/api/openai-responses";
import {
	appendAttachmentPlaceholders,
	buildAdaptiveContinuationPrompt,
	buildChannelTransportEnv,
	buildChannelTransportHeaders,
	buildToolCallBlock,
	encodeUserAttachments,
	extractNativeAssistantContent,
	extractNativeToolCallFields,
	extractReasoningSignature,
	inferHttpStatusFromError,
	isRetryableLlmFailure,
	mapGenerationParamsForProtocol,
	mapProviderStopReason,
	mergeProtocolRequestPayload,
	parseRetryAfterMs,
	replayNativeAssistantBlocks,
	resolveChannelKeyPool,
} from "../domain/llm.js";
import { type JsonObject, isJsonObject } from "../json.js";
import {
	type ApplyBreakpointsOptions,
	type GeminiExplicitCacheHook,
	applyCacheBreakpointsToPayload,
	evaluateGeminiContextCacheEligibility,
	isOpenRouterAnthropic,
	prepareBreakpointMessages,
} from "./breakpoints.js";
import type { LlmChannelApi } from "./channels.js";
import {
	applyDisableThinkingToOpenAiPayload,
	applyPromptCacheKeyToOpenAiPayload,
	getEndpointParamCaps,
	isEnableThinkingRejectedError,
	isOfficialOpenAiBaseUrl,
	isOpenRouterBaseUrl,
	isPromptCacheKeyRejectedError,
	normalizePromptCacheKey,
	resolveGoogleThinkingLevelMap,
	resolveOpenAiRejectedParamFallback,
	updateEndpointParamCaps,
} from "./endpoint-caps.js";
import { createEventStream } from "./event-stream.js";
import {
	type ObservedStreamUsage,
	createObservedStreamUsage,
	recordObservedStreamUsage,
	resolveObservedProviderUsage,
} from "./pi-usage.js";
import {
	applyStructuredResponseFormatToPayload,
	buildAnthropicForcedToolOptions,
	isForcedAnthropicToolChoice,
} from "./structured-payload.js";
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
	type LlmToolChoice,
	type LlmToolDefinition,
} from "./types.js";

export {
	applyDisableThinkingToOpenAiPayload,
	applyPromptCacheKeyToOpenAiPayload,
	applyStructuredResponseFormatToPayload,
	isEnableThinkingRejectedError,
	isOfficialOpenAiBaseUrl,
	isPromptCacheKeyRejectedError,
	normalizePromptCacheKey,
};

const ZERO_COST = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	total: 0,
} as const;

export interface PiLlmProviderResult extends LlmProviderResult {
	readonly droppedParams?: readonly string[];
}

export interface PiLlmProviderStream extends LlmProviderStream {
	result(): Promise<PiLlmProviderResult>;
}

export interface BuildPiContextOptions {
	readonly supportsVision?: boolean;
	readonly resolveMediaBlob?: (mediaId: string) => Uint8Array | null;
}

export interface PiLlmChannelOptions extends LlmChannelLimits {
	readonly id: string;
	readonly api: LlmChannelApi;
	readonly baseUrl: string;
	readonly apiKey: string;
	readonly timeoutMs: number;
	readonly idleTimeoutMs?: number;
	/** Vertex、代理与多密钥轮询从这里读取环境变量；缺省用进程环境。 */
	readonly env?: Readonly<Record<string, string | undefined>>;
	/** 多密钥环境变量名列表（遭遇 429 自动轮换）。 */
	readonly apiKeyEnvs?: readonly string[];
	/** 显式多密钥列表（便于测试或直注，遭遇 429 自动轮换）。 */
	readonly apiKeys?: readonly string[];
	readonly authMode?: "bearer" | "none";
	/** 额外 HTTP 请求头；authMode=none 时不附带 Authorization。 */
	readonly headers?: Readonly<Record<string, string>>;
	/** 合并进上游请求体的 JSON 扩展字段。 */
	readonly extraBody?: JsonObject;
	/** 可选 HTTP/HTTPS 代理 URL。 */
	readonly proxyUrl?: string;
	/** 是否支持多模态视觉输入；false 时强制降级为 `[附件: <filename>]`。 */
	readonly supportsVision?: boolean;
	/** 可选媒体字节读取器；缺省或返回 null 时降级为文本占位。 */
	readonly resolveMediaBlob?: (mediaId: string) => Uint8Array | null;
	/** 缓存保留档位（Anthropic / Gemini 适配器生效）。 */
	readonly cacheRetention?: ApplyBreakpointsOptions["cacheRetention"];
	/** 检测到异常截断或未闭合标签时自动续拼。 */
	readonly autoContinueOnTruncation?: boolean;
	/** 可选载荷观察回调（测试或诊断用）。 */
	readonly onPayload?: (payload: unknown, api: LlmChannelApi) => void;
	/** 可选结构化/协议载荷改写钩子（返回新对象时替换发往上游的载荷）。 */
	readonly transformPayload?: (
		payload: JsonObject,
		api: LlmChannelApi,
	) => JsonObject | undefined;
	/** 可选 Gemini >32k 显式 ContextCache 生命周期钩子。 */
	readonly geminiCacheHook?: GeminiExplicitCacheHook;
	/** 可选自定义 fetch（测试或代理注入）。 */
	readonly fetch?: typeof globalThis.fetch;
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
	readonly idleTimeoutMs: number;
	readonly autoContinueOnTruncation: boolean;
	private readonly opts: PiLlmChannelOptions;
	private readonly env: Readonly<Record<string, string>>;
	private readonly keyPool: readonly string[];
	private keyIndex = 0;
	private readonly customHeaders: ProviderHeaders | undefined;
	private rejectsEnableThinking = false;
	private rejectsPromptCacheKey = false;
	private rejectsJsonObject = false;

	constructor(options: PiLlmChannelOptions) {
		this.opts = options;
		this.id = options.id;
		this.api = options.api;
		this.baseUrl = options.baseUrl;
		this.apiKey = options.apiKey;
		this.requestsPerMinute = options.requestsPerMinute;
		this.maxRetries = options.maxRetries;
		this.retryBaseDelayMs = options.retryBaseDelayMs;
		this.timeoutMs = options.timeoutMs;
		this.idleTimeoutMs = options.idleTimeoutMs ?? options.timeoutMs;
		this.autoContinueOnTruncation = options.autoContinueOnTruncation === true;
		this.env = buildChannelTransportEnv(
			options.env ?? process.env,
			options.proxyUrl,
		);
		this.keyPool = resolveChannelKeyPool(
			options.apiKey,
			options.apiKeyEnvs,
			options.apiKeys,
			this.env,
		);
		this.customHeaders = buildChannelTransportHeaders(
			options.headers,
			options.authMode,
		);
		const remembered = getEndpointParamCaps(this.api, this.baseUrl);
		if (remembered !== undefined) {
			this.rejectsEnableThinking = remembered.rejectsEnableThinking === true;
			this.rejectsPromptCacheKey = remembered.rejectsPromptCacheKey === true;
			this.rejectsJsonObject = remembered.supportsJsonObject === false;
		}
	}

	/** 当前轮询指向的密钥索引（诊断/测试只读）。 */
	get activeKeyIndex(): number {
		return this.keyIndex;
	}

	stream(request: LlmProviderRequest): PiLlmProviderStream {
		return createEventStream((emit) => this.run(request, emit));
	}

	private async run(
		request: LlmProviderRequest,
		emit: (event: LlmProviderStreamEvent) => void,
	): Promise<PiLlmProviderResult> {
		const isOpenAiCompat = this.api === "openai-completions";
		const wantsDisableThinking =
			isOpenAiCompat &&
			(request.model.reasoning === false || request.reasoning === "off") &&
			!this.rejectsEnableThinking &&
			!isOfficialOpenAiBaseUrl(this.baseUrl);
		const promptCacheKey = normalizePromptCacheKey(request.promptCacheKey);
		const wantsPromptCacheKey =
			isOpenAiCompat &&
			this.opts.cacheRetention !== "none" &&
			promptCacheKey !== undefined &&
			!this.rejectsPromptCacheKey;
		const wantsJsonObject =
			request.responseFormat !== undefined &&
			!(
				isOpenAiCompat &&
				request.responseFormat === "json_object" &&
				this.rejectsJsonObject
			);
		return this.runAttempt(
			request,
			emit,
			wantsDisableThinking,
			wantsPromptCacheKey,
			wantsJsonObject,
			promptCacheKey,
			0,
		);
	}

	private async runAttempt(
		request: LlmProviderRequest,
		emit: (event: LlmProviderStreamEvent) => void,
		injectDisableThinking: boolean,
		injectPromptCacheKey: boolean,
		injectJsonObject: boolean,
		promptCacheKey: string | undefined,
		rotatedKeysCount: number,
	): Promise<PiLlmProviderResult> {
		let status: number | null = null;
		let retryAfterMs: number | null = null;
		let sentEnableThinking = false;
		let sentPromptCacheKey = false;
		let sentJsonObject = false;
		let emittedDelta = false;
		const idleController = new AbortController();
		let idleTimedOut = false;
		let idleTimer: ReturnType<typeof setTimeout> | undefined;
		const resetIdleTimer = (): void => {
			if (idleTimer !== undefined) clearTimeout(idleTimer);
			if (this.idleTimeoutMs <= 0) return;
			idleTimer = setTimeout(() => {
				idleTimedOut = true;
				idleController.abort(
					new Error(`上游流式响应空闲超时（${this.idleTimeoutMs}ms）`),
				);
			}, this.idleTimeoutMs);
		};
		const effectiveSignal = request.signal
			? AbortSignal.any([request.signal, idleController.signal])
			: idleController.signal;

		const mappedParams = mapGenerationParamsForProtocol(
			this.api,
			this.baseUrl,
			request,
		);
		const droppedParams = [
			...new Set([
				...(request.droppedParams ?? []),
				...mappedParams.droppedParams,
			]),
		];
		const hasResolvedImage =
			this.opts.supportsVision !== false &&
			this.opts.resolveMediaBlob !== undefined &&
			request.messages.some(
				(m) =>
					m.role === "user" &&
					m.attachments?.some((att) =>
						att.mimeType.toLowerCase().startsWith("image/"),
					) === true,
			);
		let piModel: Model<LlmChannelApi>;
		try {
			piModel = this.buildModel(request.model, hasResolvedImage);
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
		const geminiEligibility = evaluateGeminiContextCacheEligibility({
			api: this.api,
			messages: prepared.messages,
			breakpoints: request.cacheBreakpoints,
			cacheRetention: this.opts.cacheRetention,
		});
		const geminiCachedContent =
			geminiEligibility.eligible &&
			geminiEligibility.prefixHash !== null &&
			this.opts.geminiCacheHook !== undefined
				? this.opts.geminiCacheHook.resolveCachedContent({
						api: this.api,
						baseUrl: this.baseUrl,
						modelId: request.model.id,
						prefixHash: geminiEligibility.prefixHash,
						prefixMessages: prepared.messages.slice(
							0,
							geminiEligibility.prefixMessageCount,
						),
						estimatedTokens: geminiEligibility.estimatedTokens,
					})
				: null;
		const context = normalizeContext(
			buildPiContext(
				prepared.messages,
				request.continuation,
				piModel,
				request.tools,
				{
					supportsVision: this.opts.supportsVision,
					resolveMediaBlob: this.opts.resolveMediaBlob,
				},
			),
		);
		const hasPayloadPatch =
			Object.keys(mappedParams.payloadPatch).length > 0 ||
			(this.opts.extraBody !== undefined &&
				Object.keys(this.opts.extraBody).length > 0) ||
			this.api === "openai-responses";
		const useOnPayload =
			prepared.plan !== null ||
			injectDisableThinking ||
			injectPromptCacheKey ||
			injectJsonObject ||
			geminiCachedContent !== null ||
			hasPayloadPatch ||
			this.opts.transformPayload !== undefined ||
			this.opts.onPayload !== undefined;
		const observedUsage = createObservedStreamUsage();
		const activeApiKey =
			this.keyPool[this.keyIndex % this.keyPool.length] ?? this.apiKey;
		const thinkingBudgets =
			mappedParams.thinkingBudgetTokens !== undefined
				? {
						minimal: mappedParams.thinkingBudgetTokens,
						low: mappedParams.thinkingBudgetTokens,
						medium: mappedParams.thinkingBudgetTokens,
						high: mappedParams.thinkingBudgetTokens,
					}
				: undefined;
		const options: SimpleStreamOptions = {
			apiKey: resolveProviderApiKey(this.api, activeApiKey),
			signal: effectiveSignal,
			temperature: request.temperature,
			maxTokens: request.maxTokens ?? request.model.maxTokens,
			...(Object.keys(mappedParams.samplingParams).length > 0
				? { samplingParams: { ...mappedParams.samplingParams } }
				: {}),
			reasoning: request.reasoning === "off" ? undefined : request.reasoning,
			...(thinkingBudgets === undefined ? {} : { thinkingBudgets }),
			...(this.opts.cacheRetention === undefined
				? {}
				: { cacheRetention: this.opts.cacheRetention }),
			...(injectPromptCacheKey && promptCacheKey !== undefined
				? { sessionId: promptCacheKey }
				: {}),
			...(request.toolChoice === "auto" || request.toolChoice === "none"
				? { toolChoice: request.toolChoice }
				: {}),
			...(this.customHeaders === undefined
				? {}
				: { headers: this.customHeaders }),
			...(this.opts.fetch === undefined ? {} : { fetch: this.opts.fetch }),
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
								{
									cacheRetention: this.opts.cacheRetention,
									openRouterAnthropic,
									geminiCachedContent,
								},
							);
							let next: unknown = mapped ?? payload;
							if (!injectPromptCacheKey && isJsonObject(next)) {
								if ("prompt_cache_key" in next) {
									const clone = { ...next };
									Reflect.deleteProperty(clone, "prompt_cache_key");
									next = clone;
								}
							} else if (injectPromptCacheKey && promptCacheKey !== undefined) {
								const patchedKey = applyPromptCacheKeyToOpenAiPayload(
									next,
									promptCacheKey,
								);
								if (patchedKey !== undefined) {
									sentPromptCacheKey = true;
									next = patchedKey;
								} else if (
									isJsonObject(next) &&
									next.prompt_cache_key !== undefined
								) {
									sentPromptCacheKey = true;
								}
							}
							if (injectDisableThinking) {
								const patched = applyDisableThinkingToOpenAiPayload(next);
								if (patched !== undefined) {
									sentEnableThinking = true;
									next = patched;
								}
							}
							if (injectJsonObject) {
								const patchedFmt = applyStructuredResponseFormatToPayload(
									next,
									this.api,
									request.responseFormat,
								);
								if (patchedFmt !== undefined) {
									sentJsonObject = true;
									next = patchedFmt;
								}
							}
							next = mergeProtocolRequestPayload(
								next,
								this.api,
								mappedParams.payloadPatch,
								this.opts.extraBody,
							);
							if (
								this.opts.transformPayload !== undefined &&
								isJsonObject(next)
							) {
								const transformed = this.opts.transformPayload(next, this.api);
								if (transformed !== undefined) next = transformed;
							}
							this.opts.onPayload?.(next, this.api);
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
		const tryRetryOnFailure = (
			errStatus: number | null,
			errMessage: string | null | undefined,
		): Promise<PiLlmProviderResult> | null => {
			if (emittedDelta || request.signal?.aborted) return null;
			if (
				errStatus === 429 &&
				this.keyPool.length > 1 &&
				rotatedKeysCount + 1 < this.keyPool.length
			) {
				this.keyIndex = (this.keyIndex + 1) % this.keyPool.length;
				return this.runAttempt(
					request,
					emit,
					injectDisableThinking,
					injectPromptCacheKey,
					injectJsonObject,
					promptCacheKey,
					rotatedKeysCount + 1,
				);
			}
			const fallback = this.resolveOpenAiParamFallback({
				status: errStatus,
				message: errMessage,
				injectDisableThinking,
				sentEnableThinking,
				injectPromptCacheKey,
				sentPromptCacheKey,
				injectJsonObject,
				sentJsonObject,
			});
			if (fallback !== null) {
				return this.runAttempt(
					request,
					emit,
					fallback.nextDisableThinking,
					fallback.nextPromptCacheKey,
					fallback.nextJsonObject,
					promptCacheKey,
					rotatedKeysCount,
				);
			}
			return null;
		};
		resetIdleTimer();
		try {
			const stream = this.openStream(
				piModel,
				context,
				options,
				request.toolChoice,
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
			const result: PiLlmProviderResult = {
				...baseResult,
				...(retryAfterMs === null ? {} : { retryAfterMs }),
				...(droppedParams.length === 0 ? {} : { droppedParams }),
			};
			if (idleTimedOut && !request.signal?.aborted) {
				throw new LlmProviderError(
					`上游流式响应空闲超时（${this.idleTimeoutMs}ms）`,
					{ status: status ?? 504, retryable: true, retryAfterMs },
				);
			}
			if (result.stopReason === "error") {
				const retry = tryRetryOnFailure(result.status, result.errorMessage);
				if (retry !== null) return retry;
			}
			return result;
		} catch (error) {
			if (idleTimer !== undefined) clearTimeout(idleTimer);
			if (idleTimedOut && !request.signal?.aborted) {
				throw new LlmProviderError(
					`上游流式响应空闲超时（${this.idleTimeoutMs}ms）`,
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
			const retry = tryRetryOnFailure(
				providerError.status,
				providerError.message,
			);
			if (retry !== null) return retry;
			throw providerError;
		}
	}

	private resolveOpenAiParamFallback(
		input: Parameters<typeof resolveOpenAiRejectedParamFallback>[0],
	) {
		const fallback = resolveOpenAiRejectedParamFallback(input);
		if (fallback === null) return null;
		const rejected = fallback.rejectedParam;
		if (rejected === "jsonObject") this.rejectsJsonObject = true;
		else if (rejected === "promptCacheKey") this.rejectsPromptCacheKey = true;
		else this.rejectsEnableThinking = true;
		updateEndpointParamCaps(this.api, this.baseUrl, {
			rejectsEnableThinking: this.rejectsEnableThinking,
			rejectsPromptCacheKey: this.rejectsPromptCacheKey,
			supportsJsonObject: !this.rejectsJsonObject,
		});
		return fallback;
	}

	private openStream(
		piModel: Model<LlmChannelApi>,
		context: ReturnType<typeof normalizeContext>,
		options: SimpleStreamOptions,
		toolChoice?: LlmToolChoice,
	) {
		if (this.api === "openai-completions") {
			return openAiStreamSimple(
				piModel as Model<"openai-completions">,
				context,
				options,
			);
		}
		if (this.api === "openai-responses") {
			return openAiResponsesStreamSimple(
				piModel as Model<"openai-responses">,
				context,
				options,
			);
		}
		if (this.api === "anthropic-messages") {
			if (isForcedAnthropicToolChoice(toolChoice)) {
				return anthropicStream(
					piModel as Model<"anthropic-messages">,
					context,
					buildAnthropicForcedToolOptions(options, toolChoice),
				);
			}
			return anthropicStreamSimple(
				piModel as Model<"anthropic-messages">,
				context,
				options,
			);
		}
		if (this.api === "google-generative-ai") {
			return googleStreamSimple(
				piModel as Model<"google-generative-ai">,
				context,
				options,
			);
		}
		return googleVertexStreamSimple(
			piModel as Model<"google-vertex">,
			context,
			options,
		);
	}

	private buildModel(
		info: LlmModelInfo,
		includeImageInput = false,
	): Model<LlmChannelApi> {
		const baseUrl =
			this.api === "anthropic-messages"
				? this.baseUrl.replace(/\/+$/, "").replace(/\/v1$/, "")
				: this.baseUrl;
		return {
			id: info.id,
			name: info.id,
			api: this.api,
			provider: isOpenRouterBaseUrl(this.baseUrl) ? "openrouter" : this.id,
			baseUrl,
			input: includeImageInput ? ["text", "image"] : ["text"],
			cost: ZERO_COST,
			reasoning: info.reasoning,
			thinkingLevelMap: resolveGoogleThinkingLevelMap(this.api, info.id),
			contextWindow: info.contextWindow,
			maxTokens: info.maxTokens,
		};
	}
}

/**
 * 把 core 消息转换成 pi-ai 的上下文。助手消息带 `native.content` 时原样回放，
 * 只保留仍在当前消息里的工具调用；用户消息带 `attachments` 时在传输层编码或降级。
 */
export function buildPiContext(
	messages: readonly LlmMessage[],
	continuation: LlmContinuation | undefined,
	model: Model<LlmChannelApi>,
	tools: readonly LlmToolDefinition[] | undefined,
	options?: BuildPiContextOptions,
): PiContext {
	const timestamp = Date.now();
	const converted: PiMessage[] = messages.map((message, index) => {
		const at = timestamp + index;
		if (message.role === "system") {
			return {
				role: "system",
				content: appendAttachmentPlaceholders(
					message.content,
					message.attachments,
				),
				timestamp: at,
			};
		}
		if (message.role === "user") {
			const encoded = encodeUserAttachments(
				message.content,
				message.attachments,
				options,
			);
			const content: string | (TextContent | ImageContent)[] =
				encoded.images.length === 0
					? encoded.text
					: [
							...(encoded.text.length > 0
								? [{ type: "text" as const, text: encoded.text }]
								: []),
							...encoded.images.map(
								(img): ImageContent => ({
									type: "image",
									data: img.data,
									mimeType: img.mimeType,
								}),
							),
						];
			return { role: "user", content, timestamp: at };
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
			content: assistantContentFromMessage({
				...message,
				content: appendAttachmentPlaceholders(
					message.content,
					message.attachments,
				),
			}),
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
			content: buildAdaptiveContinuationPrompt(continuation.text),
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
		return replayNativeAssistantBlocks(message.native, toolCalls);
	}
	const content: AssistantMessage["content"] = [];
	if (message.content.length > 0) {
		content.push({ type: "text", text: message.content });
	}
	for (const call of toolCalls) {
		content.push(buildToolCallBlock(call));
	}
	return content;
}

export function resolveProviderApiKey(
	api: LlmChannelApi,
	apiKey: string,
): string {
	if (apiKey.length > 0) return apiKey;
	return api === "google-vertex" ? "" : "unused";
}

function syntheticAssistant(
	model: Model<LlmChannelApi>,
	continuation: LlmContinuation,
	timestamp: number,
): AssistantMessage {
	const content: AssistantMessage["content"] =
		continuation.native !== undefined && continuation.native.content.length > 0
			? replayNativeAssistantBlocks(continuation.native, [])
			: [];
	if (content.length === 0) {
		if (
			continuation.reasoning.length > 0 ||
			(continuation.reasoningSignature !== undefined &&
				continuation.reasoningSignature.length > 0)
		) {
			content.push({
				type: "thinking",
				thinking: continuation.reasoning,
				...(continuation.reasoningSignature === undefined
					? {}
					: { thinkingSignature: continuation.reasoningSignature }),
			});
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
			const native = extractNativeToolCallFields(block);
			toolCalls.push({
				id: block.id,
				name: block.name,
				arguments: block.arguments as JsonObject,
				...(native === undefined ? {} : { native }),
			});
		}
	}
	const native = extractNativeAssistantContent(message.content);
	const stopReason = mapProviderStopReason(message.stopReason);
	const failed = stopReason === "error";
	const effectiveStatus = inferHttpStatusFromError(
		status,
		message.errorMessage,
	);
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
			failed &&
			!signal?.aborted &&
			isRetryableLlmFailure(effectiveStatus, message.errorMessage),
		status: effectiveStatus,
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

function toProviderError(
	error: unknown,
	status: number | null,
	signal: AbortSignal | undefined,
): LlmProviderError {
	if (error instanceof LlmProviderError) return error;
	const message = error instanceof Error ? error.message : String(error);
	const effectiveStatus = inferHttpStatusFromError(status, message, error);
	if (signal?.aborted) {
		return new LlmProviderError(message, {
			status: effectiveStatus,
			retryable: false,
			cause: error,
		});
	}
	return new LlmProviderError(message, {
		status: effectiveStatus,
		retryable: isRetryableLlmFailure(effectiveStatus, message),
		cause: error,
	});
}
