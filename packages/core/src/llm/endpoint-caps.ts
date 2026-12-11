import { hashDeterministicHex } from "../domain/compiled-turn.js";
import { isJsonObject } from "../json.js";
import type { LlmChannelApi } from "./channel-types.js";

export interface EndpointCapsEntry {
	rejectsEnableThinking?: boolean;
	rejectsPromptCacheKey?: boolean;
	supportsJsonObject?: boolean;
	updatedAt?: number;
}

export interface EndpointCapsPersistence {
	load(): Record<string, EndpointCapsEntry>;
	save(caps: Record<string, EndpointCapsEntry>): void;
}

const ENDPOINT_PARAM_CAPS = new Map<string, EndpointCapsEntry>();
let activePersistence: EndpointCapsPersistence | null = null;
let saveScheduled = false;

export function endpointCapKey(api: LlmChannelApi, baseUrl: string): string {
	return `${api}\u0000${baseUrl.replace(/\/+$/, "").toLowerCase()}`;
}

function sanitizeEntry(entry: EndpointCapsEntry): EndpointCapsEntry {
	const out: EndpointCapsEntry = {};
	const boolKeys = [
		"rejectsEnableThinking",
		"rejectsPromptCacheKey",
		"supportsJsonObject",
	] as const;
	for (const k of boolKeys) {
		if (typeof entry[k] === "boolean") out[k] = entry[k];
	}
	if (typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt)) {
		out.updatedAt = entry.updatedAt;
	}
	return out;
}

function scheduleCapsSave(): void {
	if (activePersistence === null || saveScheduled) return;
	saveScheduled = true;
	queueMicrotask(() => {
		saveScheduled = false;
		if (activePersistence === null) return;
		const snapshot: Record<string, EndpointCapsEntry> = {};
		for (const [k, v] of ENDPOINT_PARAM_CAPS) snapshot[k] = sanitizeEntry(v);
		try {
			activePersistence.save(snapshot);
		} catch {}
	});
}

export function configureEndpointCapsPersistence(
	persistence: EndpointCapsPersistence | null,
): void {
	activePersistence = persistence;
	saveScheduled = false;
	if (persistence === null) return;
	try {
		const loaded = persistence.load();
		for (const [k, v] of Object.entries(loaded ?? {})) {
			if (v && typeof v === "object")
				ENDPOINT_PARAM_CAPS.set(k, sanitizeEntry(v));
		}
	} catch {}
}

export function getEndpointParamCaps(
	api: LlmChannelApi,
	baseUrl: string,
): EndpointCapsEntry | undefined {
	return ENDPOINT_PARAM_CAPS.get(endpointCapKey(api, baseUrl));
}

export function updateEndpointParamCaps(
	api: LlmChannelApi,
	baseUrl: string,
	patch: Omit<EndpointCapsEntry, "updatedAt">,
): void {
	const key = endpointCapKey(api, baseUrl);
	const current = ENDPOINT_PARAM_CAPS.get(key) ?? {};
	ENDPOINT_PARAM_CAPS.set(key, { ...current, ...patch, updatedAt: Date.now() });
	scheduleCapsSave();
}

export function clearEndpointParamCaps(): void {
	ENDPOINT_PARAM_CAPS.clear();
}

export function isOpenRouterBaseUrl(baseUrl: string | undefined): boolean {
	if (!baseUrl) return false;
	try {
		const h = new URL(baseUrl).hostname.toLowerCase();
		return h === "openrouter.ai" || h.endsWith(".openrouter.ai");
	} catch {
		return baseUrl.toLowerCase().includes("openrouter.ai");
	}
}

export function isOfficialOpenAiBaseUrl(baseUrl: string): boolean {
	try {
		const h = new URL(baseUrl).hostname.toLowerCase();
		return h === "api.openai.com" || h.endsWith(".openai.azure.com");
	} catch {
		return false;
	}
}

const OPENAI_THINKING_KEYS = [
	"enable_thinking",
	"thinking",
	"reasoning",
	"chat_template_kwargs",
	"chat_template_args",
	"reasoning_effort",
] as const;

export function applyDisableThinkingToOpenAiPayload(
	payload: unknown,
): Record<string, unknown> | undefined {
	return isJsonObject(payload) &&
		!OPENAI_THINKING_KEYS.some((key) => payload[key] !== undefined)
		? { ...payload, enable_thinking: false }
		: undefined;
}

const STRICT_UNKNOWN_PARAM_RE =
	/unknown\s+(parameter|field|argument|property)|unrecognized\s+request\s+argument|extra\s+inputs\s+are\s+not\s+permitted|unexpected\s+(field|parameter|argument|keyword)|additional\s+properties\s+are\s+not\s+allowed/i;
const OPENAI_PROMPT_CACHE_KEY_MAX_LENGTH = 64;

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

export function applyPromptCacheKeyToOpenAiPayload(
	payload: unknown,
	promptCacheKey: string,
): Record<string, unknown> | undefined {
	return isJsonObject(payload) && payload.prompt_cache_key === undefined
		? { ...payload, prompt_cache_key: promptCacheKey }
		: undefined;
}

export function applyJsonObjectResponseFormatToOpenAiPayload(
	payload: unknown,
): Record<string, unknown> | undefined {
	return isJsonObject(payload) && payload.response_format === undefined
		? { ...payload, response_format: { type: "json_object" } }
		: undefined;
}

function isOpenAiParamRejected(
	status: number | null,
	message: string | null | undefined,
	fieldPattern: RegExp,
): boolean {
	if (status !== null && status !== 400 && status !== 422) return false;
	if (typeof message !== "string" || message.length === 0) return false;
	if (fieldPattern.test(message)) return true;
	const isClient =
		status === 400 || status === 422 || /\b(400|422)\b/.test(message);
	return isClient && STRICT_UNKNOWN_PARAM_RE.test(message);
}

export const isPromptCacheKeyRejectedError = (
	status: number | null,
	message: string | null | undefined,
): boolean => isOpenAiParamRejected(status, message, /prompt_cache_key/i);

export const isEnableThinkingRejectedError = (
	status: number | null,
	message: string | null | undefined,
): boolean => isOpenAiParamRejected(status, message, /enable_thinking/i);

export const isJsonObjectRejectedError = (
	status: number | null,
	message: string | null | undefined,
): boolean =>
	isOpenAiParamRejected(status, message, /response_format|json_object/i);

export interface OpenAiFallbackAttemptFlags {
	readonly nextDisableThinking: boolean;
	readonly nextPromptCacheKey: boolean;
	readonly nextJsonObject: boolean;
	readonly rejectedParam: "thinking" | "promptCacheKey" | "jsonObject";
}

export function resolveOpenAiRejectedParamFallback(input: {
	readonly status: number | null;
	readonly message: string | null | undefined;
	readonly injectDisableThinking: boolean;
	readonly sentEnableThinking: boolean;
	readonly injectPromptCacheKey: boolean;
	readonly sentPromptCacheKey: boolean;
	readonly injectJsonObject: boolean;
	readonly sentJsonObject: boolean;
}): OpenAiFallbackAttemptFlags | null {
	const { status, message } = input;
	const msg = typeof message === "string" ? message : "";
	const hasKey = /prompt_cache_key/i.test(msg);
	const hasThink = /enable_thinking/i.test(msg);
	const hasJson = /response_format|json_object/i.test(msg);
	const base = {
		nextDisableThinking: input.injectDisableThinking,
		nextPromptCacheKey: input.injectPromptCacheKey,
		nextJsonObject: input.injectJsonObject,
	};
	if (
		input.injectJsonObject &&
		input.sentJsonObject &&
		(hasJson ||
			(!hasKey && !hasThink && isJsonObjectRejectedError(status, message)))
	) {
		return { ...base, nextJsonObject: false, rejectedParam: "jsonObject" };
	}
	if (
		input.injectPromptCacheKey &&
		input.sentPromptCacheKey &&
		(hasKey ||
			(!hasThink && !hasJson && isPromptCacheKeyRejectedError(status, message)))
	) {
		return {
			...base,
			nextPromptCacheKey: false,
			rejectedParam: "promptCacheKey",
		};
	}
	if (
		input.injectDisableThinking &&
		input.sentEnableThinking &&
		isEnableThinkingRejectedError(status, message)
	) {
		return { ...base, nextDisableThinking: false, rejectedParam: "thinking" };
	}
	return null;
}

const GEMINI_LEVEL_BASE = {
	off: null,
	low: "low",
	medium: "medium",
	high: "high",
	xhigh: null,
	max: null,
} as const;
const GEMINI_PRO_LEVELS = { ...GEMINI_LEVEL_BASE, minimal: null } as const;
const GEMINI_FLASH_LEVELS = {
	...GEMINI_LEVEL_BASE,
	minimal: "minimal",
} as const;

/** Gemini 3 / 4 模型拒绝 thinkingBudget: 0，须声明 thinkingLevelMap 走 thinkingLevel 协议。 */
export function resolveGoogleThinkingLevelMap(
	api: LlmChannelApi,
	modelId: string,
) {
	if (api !== "google-vertex" && api !== "google-generative-ai") {
		return undefined;
	}
	const id = modelId.toLowerCase();
	if (/gemini-3(?:\.\d+)?-flash|gemini-flash(?:-lite)?-latest/.test(id)) {
		return GEMINI_FLASH_LEVELS;
	}
	if (/gemini-3(?:\.\d+)?-pro|gemini-(?:[4-9]|[1-9]\d)|gemma-?4/.test(id)) {
		return GEMINI_PRO_LEVELS;
	}
	return undefined;
}
