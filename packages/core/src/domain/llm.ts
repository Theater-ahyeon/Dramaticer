import { type JsonObject, isJsonObject } from "../json.js";
import type { LlmResponseFormat, LlmToolChoice } from "./llm-structured.js";

export const PROMPT_POST_PROCESSING_MODES = [
	"auto",
	"none",
	"merge_consecutive",
	"semi_strict",
	"strict",
	"single_user",
] as const;

export type PromptPostProcessingMode =
	(typeof PROMPT_POST_PROCESSING_MODES)[number];

export interface GenerationParams {
	readonly temperature?: number;
	readonly topP?: number;
	readonly topK?: number;
	readonly minP?: number;
	readonly topA?: number;
	readonly typicalP?: number;
	readonly frequencyPenalty?: number;
	readonly presencePenalty?: number;
	readonly repetitionPenalty?: number;
	readonly stopStrings?: readonly string[];
	readonly seed?: number;
	readonly logitBias?: Readonly<Record<string, number>>;
	readonly thinkingBudgetTokens?: number;
	readonly promptPostProcessing?: PromptPostProcessingMode;
	readonly assistantPrefill?: string;
}

export type LlmRole = "system" | "user" | "assistant";

/** 参与 G4 编译、前缀指纹与传输层多模态序列化的附件引用（content 仍保持纯 string）。 */
export interface CompiledAttachmentRef {
	readonly mediaId: string;
	readonly sha256: string;
	readonly mimeType: string;
	readonly filename: string;
}

/** 单张图像附件的保守估算 token 数（供 G4 预算与 Gemini/Anthropic 缓存断点计算共用）。 */
export const ESTIMATED_TOKENS_PER_IMAGE_ATTACHMENT = 768;

/** 估算消息附件列表对应的 token 开销。 */
export function estimateAttachmentTokens(
	attachments: readonly CompiledAttachmentRef[] | undefined,
): number {
	if (attachments === undefined || attachments.length === 0) return 0;
	let total = 0;
	for (const att of attachments) {
		total += att.mimeType.toLowerCase().startsWith("image/")
			? ESTIMATED_TOKENS_PER_IMAGE_ATTACHMENT
			: 64;
	}
	return total;
}

/** 非视觉模型或媒体不可读时的降级文本占位。 */
export function formatAttachmentPlaceholder(
	attachment: Pick<CompiledAttachmentRef, "filename" | "mediaId">,
): string {
	const name =
		attachment.filename.trim().length > 0
			? attachment.filename.trim()
			: attachment.mediaId;
	return `[附件: ${name}]`;
}

/** 按正文主导语言自适应生成续写指令，取代硬编码中文短语。 */
export function buildAdaptiveContinuationPrompt(contextText: string): string {
	let kana = 0;
	let hangul = 0;
	let cjk = 0;
	let latin = 0;
	for (let i = 0; i < contextText.length; i += 1) {
		const code = contextText.charCodeAt(i);
		if (
			(code >= 0x3040 && code <= 0x30ff) ||
			(code >= 0x31f0 && code <= 0x31ff)
		) {
			kana += 1;
		} else if (code >= 0xac00 && code <= 0xd7af) {
			hangul += 1;
		} else if (code >= 0x4e00 && code <= 0x9fff) {
			cjk += 1;
		} else if (
			(code >= 0x41 && code <= 0x5a) ||
			(code >= 0x61 && code <= 0x7a)
		) {
			latin += 1;
		}
	}
	if (kana > 0 && kana + cjk >= latin) {
		return "前の文章に続けて書いてください。すでに書いた部分は繰り返さず、途切れた箇所からそのまま続けてください。";
	}
	if (hangul > 0 && hangul >= latin) {
		return "앞의 내용에 이어서 작성하세요. 이미 쓴 부분은 반복하지 말고 끊긴 지점부터 바로 이어서 쓰세요.";
	}
	if (latin > 0 && cjk * 2 < latin) {
		return "Continue directly from where the text left off without repeating anything already written.";
	}
	return "接着上面的内容继续写，不要重复已经写过的部分，直接从断开的地方开始。";
}

export interface MappedProtocolGenerationParams {
	/** 直接合入上游 JSON 载荷（Gemini/Vertex 写入 config 对象，其余写入顶层）。 */
	readonly payloadPatch: Readonly<Record<string, unknown>>;
	/** 传给 pi-ai `samplingParams` 的采样参数。 */
	readonly samplingParams: Readonly<Record<string, unknown>>;
	/** 供 Anthropic/Gemini 适配器使用的显式思考预算。 */
	readonly thinkingBudgetTokens?: number;
	/** 协议不支持、已被剥离的 GenerationParams 参数名列表。 */
	readonly droppedParams: readonly string[];
}

const GEN_PARAM_FIELDS = [
	"topP",
	"topK",
	"minP",
	"topA",
	"typicalP",
	"frequencyPenalty",
	"presencePenalty",
	"repetitionPenalty",
	"stopStrings",
	"seed",
	"logitBias",
	"thinkingBudgetTokens",
] as const;

/** 按渠道协议白名单映射 GenerationParams，不支持的参数全部剥离并记入 droppedParams。 */
export function mapGenerationParamsForProtocol(
	api: string,
	baseUrl: string,
	params: GenerationParams,
): MappedProtocolGenerationParams {
	let isOfficialOpenAi = false;
	try {
		const h = new URL(baseUrl).hostname.toLowerCase();
		isOfficialOpenAi =
			h === "api.openai.com" || h.endsWith(".openai.azure.com");
	} catch {
		isOfficialOpenAi = false;
	}
	const payloadPatch: Record<string, unknown> = {};
	const samplingParams: Record<string, unknown> = {};
	const droppedParams: string[] = [];
	let thinkingBudgetTokens: number | undefined;

	const allow = (key: (typeof GEN_PARAM_FIELDS)[number]): boolean => {
		if (api === "openai-responses") {
			return key === "topP";
		}
		if (api === "openai-completions") {
			if (isOfficialOpenAi) {
				return (
					key === "topP" ||
					key === "frequencyPenalty" ||
					key === "presencePenalty" ||
					key === "stopStrings" ||
					key === "seed" ||
					key === "logitBias"
				);
			}
			return key !== "thinkingBudgetTokens";
		}
		if (api === "anthropic-messages") {
			return (
				key === "topP" ||
				key === "topK" ||
				key === "stopStrings" ||
				key === "thinkingBudgetTokens"
			);
		}
		if (api === "google-generative-ai" || api === "google-vertex") {
			return (
				key === "topP" ||
				key === "topK" ||
				key === "frequencyPenalty" ||
				key === "presencePenalty" ||
				key === "stopStrings" ||
				key === "seed" ||
				key === "thinkingBudgetTokens"
			);
		}
		return false;
	};

	for (const key of GEN_PARAM_FIELDS) {
		const value = params[key];
		if (value === undefined) continue;
		if (key === "stopStrings" && Array.isArray(value) && value.length === 0) {
			continue;
		}
		if (!allow(key)) {
			droppedParams.push(key);
			continue;
		}
		if (api === "openai-completions" || api === "openai-responses") {
			if (key === "topP") samplingParams.top_p = value;
			else if (key === "topK") samplingParams.top_k = value;
			else if (key === "minP") samplingParams.min_p = value;
			else if (key === "topA") samplingParams.top_a = value;
			else if (key === "typicalP") samplingParams.typical_p = value;
			else if (key === "frequencyPenalty")
				samplingParams.frequency_penalty = value;
			else if (key === "presencePenalty")
				samplingParams.presence_penalty = value;
			else if (key === "repetitionPenalty") {
				samplingParams.repetition_penalty = value;
			} else if (key === "stopStrings")
				samplingParams.stop = [...(value as readonly string[])];
			else if (key === "seed") samplingParams.seed = value;
			else if (key === "logitBias") samplingParams.logit_bias = value;
		} else if (api === "anthropic-messages") {
			if (key === "topP") payloadPatch.top_p = value;
			else if (key === "topK") payloadPatch.top_k = value;
			else if (key === "stopStrings") {
				payloadPatch.stop_sequences = [...(value as readonly string[])];
			} else if (key === "thinkingBudgetTokens") {
				thinkingBudgetTokens = value as number;
			}
		} else if (api === "google-generative-ai" || api === "google-vertex") {
			if (key === "topP") payloadPatch.topP = value;
			else if (key === "topK") payloadPatch.topK = value;
			else if (key === "frequencyPenalty")
				payloadPatch.frequencyPenalty = value;
			else if (key === "presencePenalty") payloadPatch.presencePenalty = value;
			else if (key === "stopStrings") {
				payloadPatch.stopSequences = [...(value as readonly string[])];
			} else if (key === "seed") payloadPatch.seed = value;
			else if (key === "thinkingBudgetTokens") {
				thinkingBudgetTokens = value as number;
			}
		}
	}
	return {
		payloadPatch,
		samplingParams,
		...(thinkingBudgetTokens === undefined ? {} : { thinkingBudgetTokens }),
		droppedParams,
	};
}

/**
 * 渠道返回的完整内容片段，包含文本签名、思考签名与工具调用签名。
 * 多轮工具调用必须原样回放，否则部分渠道会拒绝请求。
 */
export interface LlmAssistantNative {
	readonly content: readonly JsonObject[];
}

export interface LlmToolCall {
	readonly id: string;
	readonly name: string;
	readonly arguments: JsonObject;
	/** 渠道原生字段（thoughtSignature、namespace、argumentsError 等）；没有时省略。 */
	readonly native?: JsonObject;
}

/** 一条发给模型的消息。 */
export type LlmMessage =
	| {
			readonly role: LlmRole;
			readonly content: string;
			readonly attachments?: readonly CompiledAttachmentRef[];
			readonly toolCalls?: readonly LlmToolCall[];
			readonly native?: LlmAssistantNative;
	  }
	| {
			readonly role: "tool";
			readonly content: string;
			readonly toolCallId: string;
			readonly toolName: string;
			readonly isError?: boolean;
	  };

export const LLM_REASONING_LEVELS = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
] as const;

export type LlmReasoningLevel = (typeof LLM_REASONING_LEVELS)[number];

const REASONING_LEVELS: ReadonlySet<string> = new Set(LLM_REASONING_LEVELS);

export function isLlmReasoningLevel(
	value: unknown,
): value is LlmReasoningLevel {
	return typeof value === "string" && REASONING_LEVELS.has(value);
}

export type LlmStopReason = "stop" | "length" | "toolUse" | "error" | "aborted";

export type LlmTruncationReason = "length" | "unclosed_tag" | "abrupt_end";

/** 已经生成、等待接着写的内容。 */
export interface LlmContinuation {
	readonly text: string;
	readonly reasoning: string;
	/** 渠道返回的思考/推理签名（thoughtSignature / thinkingSignature），续写时原样回传。 */
	readonly reasoningSignature?: string;
	/** 完整的原生内容片段，存在时优先用于精确回放。 */
	readonly native?: LlmAssistantNative;
}

/** 从渠道原生内容块中提取首条推理签名（thinkingSignature / thoughtSignature）。 */
export function extractReasoningSignature(
	native: LlmAssistantNative | null | undefined,
): string | null {
	if (native === undefined || native === null) return null;
	for (const part of native.content) {
		if (
			typeof part.thinkingSignature === "string" &&
			part.thinkingSignature.length > 0
		) {
			return part.thinkingSignature;
		}
		if (
			typeof part.thoughtSignature === "string" &&
			part.thoughtSignature.length > 0
		) {
			return part.thoughtSignature;
		}
	}
	return null;
}

export const DEFAULT_OUTPUT_MAX_TOKENS_BY_REASONING: Readonly<
	Record<LlmReasoningLevel, number>
> = Object.freeze({
	off: 8_192,
	minimal: 16_384,
	low: 16_384,
	medium: 32_768,
	high: 32_768,
	xhigh: 32_768,
	max: 32_768,
});

/**
 * 按思考档位计算默认输出上限（关闭 8192 / 低思考 16384 / 高思考 32768），
 * 始终受模型声明上限裁剪。
 */
export function resolveAdaptiveMaxTokens(
	modelMaxTokens: number,
	reasoning?: LlmReasoningLevel | null,
): number {
	const target = DEFAULT_OUTPUT_MAX_TOKENS_BY_REASONING[reasoning ?? "off"];
	return Math.min(target, modelMaxTokens);
}

export interface LlmUsage {
	readonly promptTokens: number | null;
	readonly completionTokens: number | null;
	readonly totalTokens: number | null;
	readonly reasoningTokens: number | null;
	readonly cachedTokens: number | null;
}

/**
 * 显式三级前缀缓存断点索引（0-based 消息下标，指向 `CompiledTurnIR` 序列化的前部）：
 * - BP1：`coldPrefix` 末条消息
 * - BP2：`chapterArchives` 末条消息
 * - BP3：`historyBlocks` 末条消息（降级布局时置 null）
 */
export interface LlmCacheBreakpoints {
	readonly bp1MessageIndex: number | null;
	readonly bp2MessageIndex: number | null;
	readonly bp3MessageIndex: number | null;
}

/** 工具调用的传输方式：原生函数调用，或正文里的 `<tool>` 文本协议。 */
export const LLM_TOOL_TRANSPORTS = ["native", "text"] as const;

export type LlmToolTransport = (typeof LLM_TOOL_TRANSPORTS)[number];

/** 渠道缓存保鲜档位：关闭 / 标准（5 分钟）/ 长间隔（1 小时）。 */
export const CACHE_RETENTION_VALUES = ["none", "short", "long"] as const;

export type CacheRetention = (typeof CACHE_RETENTION_VALUES)[number];

export const DEFAULT_CACHE_RETENTION: CacheRetention = "short";

const CACHE_RETENTION_SET: ReadonlySet<string> = new Set(
	CACHE_RETENTION_VALUES,
);

export function isCacheRetention(value: unknown): value is CacheRetention {
	return typeof value === "string" && CACHE_RETENTION_SET.has(value);
}

export function assertCacheRetention(
	value: unknown,
	label = "缓存保鲜档位",
): CacheRetention {
	if (!isCacheRetention(value)) {
		throw new Error(
			`${label}只能是 ${CACHE_RETENTION_VALUES.join("、")}：${String(value)}`,
		);
	}
	return value;
}

export function isToolTransport(value: unknown): value is LlmToolTransport {
	return (
		typeof value === "string" &&
		(LLM_TOOL_TRANSPORTS as readonly string[]).includes(value)
	);
}

export function assertToolTransport(
	value: unknown,
	label = "工具传输方式",
): LlmToolTransport {
	if (!isToolTransport(value)) {
		throw new Error(`${label}只能是 native、text：${String(value)}`);
	}
	return value;
}

/** 按岗位区分的模型角色。 */
export const LLM_MODEL_ROLE_NAMES = [
	"writer",
	"settler",
	"planner",
	"judge",
] as const;

export interface LlmToolDefinition {
	readonly name: string;
	readonly description: string;
	/** JSON Schema 对象，描述工具参数的形状。 */
	readonly parameters: Record<string, unknown>;
}

export type LlmModelRole = (typeof LLM_MODEL_ROLE_NAMES)[number];

export interface LlmRequest extends GenerationParams {
	/** 传输层剥离且需要记录到 Trace 的参数名。 */
	readonly droppedParams?: readonly string[];
	readonly messages: readonly LlmMessage[];
	/** 提供给模型的工具；不设置时不发送工具定义。 */
	readonly tools?: readonly LlmToolDefinition[];
	/** 模型别名，由渠道配置解析；不设置时使用客户端的默认模型。 */
	readonly model?: string;
	readonly temperature?: number;
	readonly maxTokens?: number;
	/** 采样种子；仅 openai 兼容适配器写入请求体，评测用于区分同配置生成并进入缓存键。 */
	readonly seed?: number;
	/** 思考档位；不设置时使用渠道默认行为。 */
	readonly reasoning?: LlmReasoningLevel;
	/** 把已有内容交给模型接着写；聊天历史仍放在 messages 里。 */
	readonly continuation?: LlmContinuation;
	/** 前缀缓存三级断点索引；仅支持显式断点的适配器读取，不进入响应缓存键。 */
	readonly cacheBreakpoints?: LlmCacheBreakpoints | null;
	/** 可选提示词缓存路由键（如按 storyId + 角色构造）；仅支持该字段的渠道透传，不进入响应缓存键。 */
	readonly promptCacheKey?: string | null;
	readonly responseFormat?: LlmResponseFormat;
	readonly toolChoice?: LlmToolChoice;
	readonly signal?: AbortSignal;
}

/** 构造确定性提示词缓存路由键（供 OpenAI 兼容渠道按故事/角色保持缓存亲和）。 */
export function buildPromptCacheKey(
	scopeId: string,
	role: string,
): string | undefined {
	const trimmedScope = scopeId.trim();
	const trimmedRole = role.trim();
	if (trimmedScope.length === 0 || trimmedRole.length === 0) return undefined;
	return `dramaticer:${trimmedRole}:${trimmedScope}`;
}

export interface LlmResult {
	readonly text: string;
	readonly reasoning: string;
	readonly toolCalls: readonly LlmToolCall[];
	readonly finishReason: string | null;
	readonly stopReason: LlmStopReason;
	readonly model: string;
	/** 实际使用的渠道 id；缓存命中或没有发出请求时为 null。 */
	readonly channel: string | null;
	readonly usage: LlmUsage;
	readonly raw: unknown;
	/** 渠道返回的完整内容片段；没有签名类字段时省略。 */
	readonly native?: LlmAssistantNative;
	/** 命中本地缓存时为 true，此时没有发出网络请求。 */
	readonly cached: boolean;
	/** 实际发出的请求次数，包含重试与续写；缓存命中为 0。 */
	readonly attempts: number;
	/** 成功完成的模型回复数量，包含续写轮次。 */
	readonly rounds: number;
	readonly truncation: LlmTruncationReason | null;
	/** 还有内容可接着写时不为 null。 */
	readonly continuation: LlmContinuation | null;
	/** 渠道协议不支持并由传输层剥离的参数名。 */
	readonly droppedParams?: readonly string[];
}

export type LlmStreamEvent =
	| { readonly type: "text_delta"; readonly delta: string }
	| { readonly type: "thinking_delta"; readonly delta: string };

export interface LlmStream extends AsyncIterable<LlmStreamEvent> {
	result(): Promise<LlmResult>;
}

export interface LlmContinuationOptions {
	/** 首轮之后最多续写几次，默认 1；0 表示不续写。 */
	readonly maxRounds?: number;
	/** 哪些截断原因触发自动续写，默认只续写 stopReason 为 length 的情况。 */
	readonly continueOn?: readonly LlmTruncationReason[];
	/** 期望成对出现的标签名，用来检测未闭合的块。 */
	readonly expectedTags?: readonly string[];
	/** 句子结束字符集合，用于 abrupt_end 判定。 */
	readonly terminators?: string;
	/** 是否把没有以结束字符收尾的内容判为突然中断，默认 false。 */
	readonly detectAbruptEnd?: boolean;
	/** 命中长度/未闭合标签截断需要续写时，每轮额外授予的输出 token 上限；默认 0 表示严格共享首轮 maxTokens。 */
	readonly extraOutputTokensPerRound?: number;
}

export interface LlmCallOptions {
	readonly continuation?: LlmContinuationOptions;
	/** 单次调用（含通道重试与续写）允许发出的最大底层请求次数。 */
	readonly maxAttempts?: number;
}

/**
 * 结构化 JSON 输出不续写：模型接到半截 JSON 后通常从头重发整份内容，
 * 与已生成部分拼接后无法解析；被打断的结果也不进缓存，交给调用方重新请求。
 */
export const NO_CONTINUATION: LlmCallOptions = Object.freeze({
	continuation: { maxRounds: 0 },
});

/** 后台任务只依赖这个接口，测试可以注入假实现。 */
export interface LlmClient {
	complete(request: LlmRequest, options?: LlmCallOptions): Promise<LlmResult>;
}

export interface LlmStreamingClient extends LlmClient {
	stream(request: LlmRequest, options?: LlmCallOptions): LlmStream;
}

export interface EncodedUserImageAttachment {
	readonly data: string;
	readonly mimeType: string;
}

export interface EncodedUserContentResult {
	readonly text: string;
	readonly images: readonly EncodedUserImageAttachment[];
}

export function appendAttachmentPlaceholders(
	content: string,
	attachments: readonly CompiledAttachmentRef[] | undefined,
): string {
	if (attachments === undefined || attachments.length === 0) return content;
	const placeholders = attachments.map(formatAttachmentPlaceholder).join("\n");
	return content.length > 0 ? `${content}\n${placeholders}` : placeholders;
}

export function encodeUserAttachments(
	content: string,
	attachments: readonly CompiledAttachmentRef[] | undefined,
	options?: {
		readonly supportsVision?: boolean;
		readonly resolveMediaBlob?: (mediaId: string) => Uint8Array | null;
	},
): EncodedUserContentResult {
	if (attachments === undefined || attachments.length === 0) {
		return { text: content, images: [] };
	}
	const allowVision =
		options?.supportsVision !== false &&
		options?.resolveMediaBlob !== undefined;
	if (!allowVision) {
		return {
			text: appendAttachmentPlaceholders(content, attachments),
			images: [],
		};
	}
	const images: EncodedUserImageAttachment[] = [];
	const fallbackNotes: string[] = [];
	for (const att of attachments) {
		const isImage = att.mimeType.toLowerCase().startsWith("image/");
		const bytes = isImage
			? (options.resolveMediaBlob?.(att.mediaId) ?? null)
			: null;
		if (bytes !== null && bytes.byteLength > 0) {
			images.push({
				data: Buffer.from(bytes).toString("base64"),
				mimeType: att.mimeType,
			});
		} else {
			fallbackNotes.push(formatAttachmentPlaceholder(att));
		}
	}
	const text =
		fallbackNotes.length > 0
			? content.length > 0
				? `${content}\n${fallbackNotes.join("\n")}`
				: fallbackNotes.join("\n")
			: content;
	return { text, images };
}

export function parseRetryAfterMs(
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
	if (Number.isFinite(secs) && secs > 0)
		return Math.min(60_000, Math.round(secs * 1_000));
	const dateMs = Date.parse(raw);
	if (Number.isFinite(dateMs)) {
		const delta = dateMs - Date.now();
		if (delta > 0) return Math.min(60_000, delta);
	}
	return null;
}

export function resolveChannelKeyPool(
	primaryKey: string,
	apiKeyEnvs: readonly string[] | undefined,
	explicitKeys: readonly string[] | undefined,
	env: Readonly<Record<string, string>>,
): readonly string[] {
	const seen = new Set<string>();
	const pool: string[] = [];
	const add = (key: string | undefined): void => {
		const trimmed = key?.trim() ?? "";
		if (trimmed.length === 0 || seen.has(trimmed)) return;
		seen.add(trimmed);
		pool.push(trimmed);
	};
	add(primaryKey);
	for (const envName of apiKeyEnvs ?? []) {
		const name = envName.trim();
		if (name.length > 0) add(env[name]);
	}
	for (const key of explicitKeys ?? []) add(key);
	return pool.length > 0 ? pool : [primaryKey];
}

export function buildChannelTransportEnv(
	baseEnv: Readonly<Record<string, string | undefined>>,
	proxyUrl: string | undefined,
): Readonly<Record<string, string>> {
	const compact: Record<string, string> = {};
	for (const [key, value] of Object.entries(baseEnv)) {
		if (value !== undefined) compact[key] = value;
	}
	const trimmedProxy = proxyUrl?.trim() ?? "";
	if (trimmedProxy.length > 0) {
		let parsed: URL;
		try {
			parsed = new URL(trimmedProxy);
		} catch {
			throw new Error(`proxyUrl 不合法：${trimmedProxy}`);
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			throw new Error(`proxyUrl 只支持 http 或 https 协议：${trimmedProxy}`);
		}
		compact.HTTP_PROXY = trimmedProxy;
		compact.HTTPS_PROXY = trimmedProxy;
	}
	return compact;
}

export function buildChannelTransportHeaders(
	headers: Readonly<Record<string, string>> | undefined,
	authMode: "bearer" | "none" | undefined,
): Record<string, string | null> | undefined {
	const out: Record<string, string | null> = {};
	if (headers !== undefined) {
		for (const [k, v] of Object.entries(headers)) {
			if (k.trim().length > 0) out[k] = v;
		}
	}
	if (authMode === "none") out.authorization = null;
	return Object.keys(out).length > 0 ? out : undefined;
}

export function mergeProtocolRequestPayload(
	payload: unknown,
	api: string,
	patch: Readonly<Record<string, unknown>>,
	extraBody: JsonObject | undefined,
): unknown {
	if (!isJsonObject(payload)) return payload;
	const hasPatch = Object.keys(patch).length > 0;
	const hasExtra = extraBody !== undefined && Object.keys(extraBody).length > 0;
	const isResponses = api === "openai-responses";
	if (!hasPatch && !hasExtra && !isResponses) return payload;
	const clone: Record<string, unknown> = { ...payload };
	if (hasPatch) {
		if (api === "google-generative-ai" || api === "google-vertex") {
			const cfg = isJsonObject(clone.config) ? { ...clone.config } : {};
			Object.assign(cfg, patch);
			clone.config = cfg;
		} else {
			Object.assign(clone, patch);
		}
	}
	if (hasExtra) Object.assign(clone, extraBody);
	if (isResponses) {
		// openai-responses 严格无状态：绝不发送 previous_response_id。
		Reflect.deleteProperty(clone, "previous_response_id");
		if (clone.store === undefined) clone.store = false;
	}
	return clone;
}
export function inferHttpStatusFromError(
	status: number | null,
	message: string | null | undefined,
	error?: unknown,
): number | null {
	if (status !== null) return status;
	const candidate =
		typeof error === "object" && error !== null && "status" in error
			? (error as { status?: unknown }).status
			: undefined;
	if (
		typeof candidate === "number" &&
		Number.isInteger(candidate) &&
		candidate >= 100 &&
		candidate <= 599
	) {
		return candidate;
	}
	if (typeof message === "string" && message.length > 0) {
		const m =
			/^\s*([45]\d{2})\b/.exec(message) ??
			/\bstatus(?:\s*code)?[:=\s]+([45]\d{2})\b/i.exec(message) ??
			/\bAPI\s+error\s*\(([45]\d{2})\)/i.exec(message) ??
			/"(?:code|status)"\s*:\s*"?([45]\d{2})\b/i.exec(message) ??
			/\b(429)\b/.exec(message);
		if (m?.[1] !== undefined) return Number(m[1]);
	}
	return null;
}
export function isRetryableLlmFailure(
	status: number | null,
	message: string | undefined,
): boolean {
	if (
		status !== null &&
		(status === 408 ||
			status === 409 ||
			status === 425 ||
			status === 429 ||
			status >= 500)
	) {
		return true;
	}
	return (
		message !== undefined &&
		/timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|network error|rate limit|overloaded/i.test(
			message,
		)
	);
}

export interface NativeToolCallLike {
	readonly thoughtSignature?: string;
	readonly namespace?: string;
	readonly argumentsError?: string;
}

export type NativeAssistantBlockLike =
	| {
			readonly type: "text";
			readonly text: string;
			readonly textSignature?: string;
	  }
	| {
			readonly type: "thinking";
			readonly thinking: string;
			readonly thinkingSignature?: string;
			readonly redacted?: boolean;
	  }
	| ({
			readonly type: "toolCall";
			readonly id: string;
			readonly name: string;
			readonly arguments: Record<string, unknown>;
	  } & NativeToolCallLike);

export function extractNativeToolCallFields(
	block: NativeToolCallLike,
): JsonObject | undefined {
	const native: JsonObject = {
		...(block.thoughtSignature !== undefined
			? { thoughtSignature: block.thoughtSignature }
			: {}),
		...(block.namespace !== undefined ? { namespace: block.namespace } : {}),
		...(block.argumentsError !== undefined
			? { argumentsError: block.argumentsError }
			: {}),
	};
	return Object.keys(native).length > 0 ? native : undefined;
}

export function extractNativeAssistantContent(
	blocks: readonly NativeAssistantBlockLike[],
): LlmAssistantNative | undefined {
	let hasNative = false;
	const content: JsonObject[] = blocks.map((block) => {
		if (block.type === "text") {
			if (block.textSignature !== undefined) hasNative = true;
			return {
				type: "text",
				text: block.text,
				...(block.textSignature !== undefined
					? { textSignature: block.textSignature }
					: {}),
			};
		}
		if (block.type === "thinking") {
			if (block.thinkingSignature !== undefined) hasNative = true;
			return {
				type: "thinking",
				thinking: block.thinking,
				...(block.thinkingSignature !== undefined
					? { thinkingSignature: block.thinkingSignature }
					: {}),
				...(block.redacted !== undefined ? { redacted: block.redacted } : {}),
			};
		}
		const native = extractNativeToolCallFields(block);
		if (native !== undefined) hasNative = true;
		return {
			type: "toolCall",
			id: block.id,
			name: block.name,
			arguments: block.arguments as JsonObject,
			...(native ?? {}),
		};
	});
	return hasNative ? { content } : undefined;
}

export function mapProviderStopReason(reason: string): LlmStopReason {
	return reason === "stop" ||
		reason === "length" ||
		reason === "toolUse" ||
		reason === "aborted"
		? reason
		: "error";
}

export type ReplayedAssistantBlock =
	| { type: "text"; text: string; textSignature?: string }
	| {
			type: "thinking";
			thinking: string;
			thinkingSignature?: string;
			redacted?: boolean;
	  }
	| {
			type: "toolCall";
			id: string;
			name: string;
			arguments: JsonObject;
			thoughtSignature?: string;
			namespace?: string;
			argumentsError?: string;
	  };

function assertOptStr(
	obj: JsonObject,
	key: string,
	path: string,
): string | undefined {
	const v = obj[key];
	if (v === undefined) return undefined;
	if (typeof v !== "string") throw new Error(`${path}.${key} 必须是字符串`);
	return v;
}

function applyNativeToolCallAttrs(
	block: Extract<ReplayedAssistantBlock, { type: "toolCall" }>,
	native: JsonObject,
	path: string,
): void {
	const ts = assertOptStr(native, "thoughtSignature", path);
	if (ts !== undefined) block.thoughtSignature = ts;
	const ns = assertOptStr(native, "namespace", path);
	if (ns !== undefined) block.namespace = ns;
	const ae = assertOptStr(native, "argumentsError", path);
	if (ae !== undefined) block.argumentsError = ae;
}

export function buildToolCallBlock(
	call: LlmToolCall,
): Extract<ReplayedAssistantBlock, { type: "toolCall" }> {
	const block: Extract<ReplayedAssistantBlock, { type: "toolCall" }> = {
		type: "toolCall",
		id: call.id,
		name: call.name,
		arguments: call.arguments,
	};
	if (call.native !== undefined) {
		applyNativeToolCallAttrs(block, call.native, `toolCall ${call.id}.native`);
	}
	return block;
}

export function replayNativeAssistantBlocks(
	native: LlmAssistantNative,
	toolCalls: readonly LlmToolCall[],
): ReplayedAssistantBlock[] {
	const byId = new Map(toolCalls.map((call) => [call.id, call] as const));
	const content: ReplayedAssistantBlock[] = [];
	const replayed = new Set<string>();
	for (const [index, part] of native.content.entries()) {
		const path = `native.content[${index}]`;
		if (part.type === "toolCall") {
			if (typeof part.id !== "string" || part.id.length === 0) {
				throw new Error(`${path}.id 必须是非空字符串`);
			}
			if (!byId.has(part.id)) continue;
			if (replayed.has(part.id)) throw new Error(`${path}.id 重复：${part.id}`);
			replayed.add(part.id);
			if (typeof part.name !== "string" || part.name.length === 0) {
				throw new Error(`${path}.name 必须是非空字符串`);
			}
			if (!isJsonObject(part.arguments)) {
				throw new Error(`${path}.arguments 必须是 JSON 对象`);
			}
			const block: Extract<ReplayedAssistantBlock, { type: "toolCall" }> = {
				type: "toolCall",
				id: part.id,
				name: part.name,
				arguments: part.arguments,
			};
			applyNativeToolCallAttrs(block, part, path);
			content.push(block);
			continue;
		}
		if (part.type === "text") {
			if (typeof part.text !== "string") {
				throw new Error(`${path}.text 必须是字符串`);
			}
			const sig = assertOptStr(part, "textSignature", path);
			content.push(
				sig === undefined
					? { type: "text", text: part.text }
					: { type: "text", text: part.text, textSignature: sig },
			);
			continue;
		}
		if (part.type === "thinking") {
			if (typeof part.thinking !== "string") {
				throw new Error(`${path}.thinking 必须是字符串`);
			}
			const sig = assertOptStr(part, "thinkingSignature", path);
			if (part.redacted !== undefined && typeof part.redacted !== "boolean") {
				throw new Error(`${path}.redacted 必须是布尔值`);
			}
			content.push({
				type: "thinking",
				thinking: part.thinking,
				...(sig === undefined ? {} : { thinkingSignature: sig }),
				...(part.redacted === undefined ? {} : { redacted: part.redacted }),
			});
			continue;
		}
		throw new Error(`${path}.type 必须是 text、thinking 或 toolCall`);
	}
	for (const call of toolCalls) {
		if (!replayed.has(call.id)) content.push(buildToolCallBlock(call));
	}
	return content;
}
