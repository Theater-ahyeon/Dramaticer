import {
	type CacheRetention,
	DEFAULT_CACHE_RETENTION,
	type LlmCacheBreakpoints,
	type LlmMessage,
} from "../domain/llm.js";
import { isJsonObject } from "../json.js";

export type { CacheRetention };
export { DEFAULT_CACHE_RETENTION };

export const LLM_CHANNEL_APIS = [
	"openai-completions",
	"anthropic-messages",
	"google-generative-ai",
	"google-vertex",
] as const;

export type LlmChannelApi = (typeof LLM_CHANNEL_APIS)[number];

const CHANNEL_API_SET: ReadonlySet<string> = new Set(LLM_CHANNEL_APIS);

export function isLlmChannelApi(value: unknown): value is LlmChannelApi {
	return typeof value === "string" && CHANNEL_API_SET.has(value);
}

export type ChannelCacheMode = "anthropic" | "gemini" | "none";

/** 判断渠道适配器是否启用显式断点 / 冷热系统提示词隔离；OpenAI 兼容渠道保持零侵入。 */
export function resolveChannelCacheMode(api: LlmChannelApi): ChannelCacheMode {
	if (api === "anthropic-messages") return "anthropic";
	if (api === "google-generative-ai" || api === "google-vertex") {
		return "gemini";
	}
	return "none";
}

export interface BreakpointPartitionPlan {
	readonly hasBp1: boolean;
	readonly hasBp2: boolean;
	readonly hasBp3: boolean;
	readonly coldSystemTexts: readonly string[];
	readonly archiveSystemTexts: readonly string[];
	readonly coldNonSysCount: number;
	readonly archiveNonSysCount: number;
	readonly historyNonSysCount: number;
}

export interface PreparedBreakpointMessages {
	readonly messages: readonly LlmMessage[];
	readonly plan: BreakpointPartitionPlan | null;
}

export interface GeminiExplicitCacheRef {
	readonly name: string;
	readonly cachedContentsCount?: number;
}

export interface ApplyBreakpointsOptions {
	readonly cacheRetention?: CacheRetention;
	readonly geminiCachedContent?: GeminiExplicitCacheRef | null;
}

function isNonEmptyMessage(msg: LlmMessage): boolean {
	if (msg.role === "tool") return true;
	if (msg.content.trim().length > 0) return true;
	if (msg.role === "assistant") {
		if ((msg.toolCalls?.length ?? 0) > 0) return true;
		if ((msg.native?.content.length ?? 0) > 0) return true;
	}
	return false;
}

/**
 * 隔离易变的 `hotSuffix` 与历史内嵌 `system` 消息（如 `SceneAnchorBlock`），
 * 防止 `pi-ai` 的 `collapseSystemMessages` 将其提升至首条 system 导致冷前缀每轮失效，
 * 并为 Anthropic / Gemini 记录 BP1 / BP2 / BP3 在序列化消息中的精确位置。
 * `openai-completions` 仍不注入任何 `cache_control`（`plan: null`），但同样保护历史/热后缀 `system` 不被上提。
 */
export function prepareBreakpointMessages(
	messages: readonly LlmMessage[],
	breakpoints: LlmCacheBreakpoints | null | undefined,
	api: LlmChannelApi,
): PreparedBreakpointMessages {
	const mode = resolveChannelCacheMode(api);
	if (breakpoints === undefined || breakpoints === null) {
		return { messages, plan: null };
	}

	const len = messages.length;
	const coldEnd =
		breakpoints.bp1MessageIndex !== null &&
		breakpoints.bp1MessageIndex >= 0 &&
		breakpoints.bp1MessageIndex < len
			? breakpoints.bp1MessageIndex
			: -1;
	const archiveEnd =
		breakpoints.bp2MessageIndex !== null &&
		breakpoints.bp2MessageIndex > coldEnd &&
		breakpoints.bp2MessageIndex < len
			? breakpoints.bp2MessageIndex
			: coldEnd;
	const historyEnd =
		breakpoints.bp3MessageIndex !== null &&
		breakpoints.bp3MessageIndex > archiveEnd &&
		breakpoints.bp3MessageIndex < len
			? breakpoints.bp3MessageIndex
			: archiveEnd;

	if (mode === "none") {
		const rewrittenNone: LlmMessage[] = [];
		for (let i = 0; i < len; i += 1) {
			const msg = messages[i];
			if (msg === undefined) continue;
			if (i <= archiveEnd) {
				rewrittenNone.push(msg);
				continue;
			}
			if (i <= historyEnd) {
				rewrittenNone.push(
					msg.role === "system" ? { role: "user", content: msg.content } : msg,
				);
				continue;
			}
			if (msg.role === "system") {
				if (msg.content.trim().length > 0) {
					rewrittenNone.push({ role: "user", content: msg.content });
				}
			} else {
				rewrittenNone.push(msg);
			}
		}
		return { messages: rewrittenNone, plan: null };
	}

	const coldSystemTexts: string[] = [];
	const archiveSystemTexts: string[] = [];
	let coldNonSysCount = 0;
	let archiveNonSysCount = 0;
	let historyNonSysCount = 0;

	const rewritten: LlmMessage[] = [];
	for (let i = 0; i < len; i += 1) {
		const msg = messages[i];
		if (msg === undefined) continue;
		if (i <= coldEnd) {
			if (msg.role === "system") {
				if (msg.content.trim().length > 0) coldSystemTexts.push(msg.content);
				rewritten.push(msg);
			} else {
				if (isNonEmptyMessage(msg)) coldNonSysCount += 1;
				rewritten.push(msg);
			}
			continue;
		}
		if (i <= archiveEnd) {
			if (msg.role === "system") {
				if (msg.content.trim().length > 0) {
					archiveSystemTexts.push(msg.content);
				}
				rewritten.push(msg);
			} else {
				if (isNonEmptyMessage(msg)) archiveNonSysCount += 1;
				rewritten.push(msg);
			}
			continue;
		}
		if (i <= historyEnd) {
			if (msg.role === "system") {
				// 避免 history 内的异常 system 被 collapseSystemMessages 提到冷前缀
				if (msg.content.trim().length > 0) historyNonSysCount += 1;
				rewritten.push({ role: "user", content: msg.content });
			} else {
				if (isNonEmptyMessage(msg)) historyNonSysCount += 1;
				rewritten.push(msg);
			}
			continue;
		}
		// hotSuffix（> prefixEnd）：全部 system 转为 user，防止 pi-ai collapseSystemMessages 污染冷前缀
		if (msg.role === "system") {
			if (msg.content.trim().length > 0) {
				rewritten.push({ role: "user", content: msg.content });
			}
		} else {
			rewritten.push(msg);
		}
	}

	return {
		messages: rewritten,
		plan: {
			hasBp1: breakpoints.bp1MessageIndex !== null && coldEnd >= 0,
			hasBp2: breakpoints.bp2MessageIndex !== null && archiveEnd > coldEnd,
			hasBp3: breakpoints.bp3MessageIndex !== null && historyEnd > archiveEnd,
			coldSystemTexts,
			archiveSystemTexts,
			coldNonSysCount,
			archiveNonSysCount,
			historyNonSysCount,
		},
	};
}

interface CacheControlMarker {
	readonly type: "ephemeral";
	readonly ttl?: "1h";
}

function stripMessageCacheControl(msg: Record<string, unknown>): void {
	if (Array.isArray(msg.content)) {
		for (const block of msg.content) {
			if (isJsonObject(block) && "cache_control" in block) {
				Reflect.deleteProperty(block, "cache_control");
			}
		}
	}
}

const CACHEABLE_BLOCK_TYPES = new Set([
	"text",
	"image",
	"tool_result",
	"tool_addition",
	"tool_removal",
]);

function attachAnthropicMessageCacheControl(
	msg: Record<string, unknown>,
	cacheControl: CacheControlMarker,
): boolean {
	if (typeof msg.content === "string") {
		if (msg.content.trim().length === 0) return false;
		msg.content = [
			{
				type: "text",
				text: msg.content,
				cache_control: { ...cacheControl },
			},
		];
		return true;
	}
	if (Array.isArray(msg.content)) {
		for (let i = msg.content.length - 1; i >= 0; i -= 1) {
			const block = msg.content[i];
			if (
				isJsonObject(block) &&
				typeof block.type === "string" &&
				CACHEABLE_BLOCK_TYPES.has(block.type)
			) {
				(block as Record<string, unknown>).cache_control = { ...cacheControl };
				return true;
			}
		}
	}
	return false;
}

function countAnthropicBreakpoints(params: Record<string, unknown>): number {
	let count = 0;
	if (Array.isArray(params.system)) {
		for (const block of params.system) {
			if (isJsonObject(block) && block.cache_control !== undefined) count += 1;
		}
	}
	if (Array.isArray(params.tools)) {
		for (const tool of params.tools) {
			if (isJsonObject(tool) && tool.cache_control !== undefined) count += 1;
		}
	}
	if (Array.isArray(params.messages)) {
		for (const msg of params.messages) {
			if (!isJsonObject(msg) || !Array.isArray(msg.content)) continue;
			for (const block of msg.content) {
				if (isJsonObject(block) && block.cache_control !== undefined)
					count += 1;
			}
		}
	}
	return count;
}

/**
 * 在 `pi-ai` `onPayload` 阶段把 BP1 / BP2 / BP3 精确映射为渠道原生载荷：
 * - `anthropic-messages`：重排 `params.system`（coldPrefix BP1 + chapterArchives BP2），
 *   清除 `pi-ai` 自动落在易变尾消息上的 `cache_control`，并将 BP3 落在 `historyBlocks` 末尾，
 *   确保总 `cache_control` 块数 <= 4；
 * - `google-generative-ai` / `google-vertex`：保持冷前缀（`systemInstruction` + 前导 `contents`）
 *   与易变 `hotSuffix` 隔离，绝不注入非法 `cache_control` JSON 键，并支持可选 `cachedContent`；
 * - `openai-completions`：零侵入原样返回 `undefined`。
 */
export function applyCacheBreakpointsToPayload(
	payload: unknown,
	api: LlmChannelApi,
	plan: BreakpointPartitionPlan | null,
	options: ApplyBreakpointsOptions = {},
): unknown {
	const mode = resolveChannelCacheMode(api);
	if (mode === "none" || plan === null || !isJsonObject(payload)) {
		return undefined;
	}
	const retention = options.cacheRetention ?? DEFAULT_CACHE_RETENTION;
	if (mode === "gemini") {
		const params = payload as Record<string, unknown>;
		if (isJsonObject(params.config)) {
			const config = params.config as Record<string, unknown>;
			if ("cache_control" in config) {
				Reflect.deleteProperty(config, "cache_control");
			}
			const ref = options.geminiCachedContent;
			if (retention !== "none" && ref !== undefined && ref !== null) {
				config.cachedContent = ref.name;
				Reflect.deleteProperty(config, "systemInstruction");
				Reflect.deleteProperty(config, "tools");
				Reflect.deleteProperty(config, "toolConfig");
				if (
					Array.isArray(params.contents) &&
					ref.cachedContentsCount !== undefined &&
					ref.cachedContentsCount > 0
				) {
					params.contents = params.contents.slice(ref.cachedContentsCount);
				}
			}
		}
		if (Array.isArray(params.contents)) {
			for (const item of params.contents) {
				if (isJsonObject(item) && "cache_control" in item) {
					Reflect.deleteProperty(item, "cache_control");
				}
			}
		}
		return params;
	}

	const params = payload as Record<string, unknown>;
	const cacheControl: CacheControlMarker | null =
		retention === "none"
			? null
			: retention === "long"
				? { type: "ephemeral", ttl: "1h" }
				: { type: "ephemeral" };

	// 1. 清除 pi-ai 自动落在 messages[last] 上的 cache_control
	if (Array.isArray(params.messages)) {
		for (const msg of params.messages) {
			if (isJsonObject(msg)) stripMessageCacheControl(msg);
		}
	}

	// 2. 重建 params.system：拆出 coldPrefix (BP1) 与 chapterArchives (BP2)
	const existingSystem = Array.isArray(params.system) ? params.system : [];
	const nextSystem: Record<string, unknown>[] = [];
	const firstSys = existingSystem[0];
	if (
		isJsonObject(firstSys) &&
		typeof firstSys.text === "string" &&
		firstSys.text.startsWith("You are Claude Code")
	) {
		nextSystem.push({ type: "text", text: firstSys.text });
	}
	const coldText = plan.coldSystemTexts.join("\n\n");
	const archiveText = plan.archiveSystemTexts.join("\n\n");
	if (coldText.length > 0) {
		nextSystem.push({
			type: "text",
			text: coldText,
			...(cacheControl !== null && plan.hasBp1 && plan.coldNonSysCount === 0
				? { cache_control: { ...cacheControl } }
				: {}),
		});
	}
	if (archiveText.length > 0) {
		nextSystem.push({
			type: "text",
			text: archiveText,
			...(cacheControl !== null && plan.hasBp2 && plan.archiveNonSysCount === 0
				? { cache_control: { ...cacheControl } }
				: {}),
		});
	}
	if (nextSystem.length > 0) {
		params.system = nextSystem;
	} else {
		Reflect.deleteProperty(params, "system");
	}

	// 3. 在 params.messages 上精准挂载非 system BP1 / BP2 与 history 末尾 BP3
	if (cacheControl !== null && Array.isArray(params.messages)) {
		const msgs = params.messages;
		if (plan.hasBp1 && plan.coldNonSysCount > 0) {
			const idx = plan.coldNonSysCount - 1;
			if (isJsonObject(msgs[idx])) {
				attachAnthropicMessageCacheControl(msgs[idx], cacheControl);
			}
		}
		if (plan.hasBp2 && plan.archiveNonSysCount > 0) {
			const idx = plan.coldNonSysCount + plan.archiveNonSysCount - 1;
			if (isJsonObject(msgs[idx])) {
				attachAnthropicMessageCacheControl(msgs[idx], cacheControl);
			}
		}
		if (plan.hasBp3 && plan.historyNonSysCount > 0) {
			const idx =
				plan.coldNonSysCount +
				plan.archiveNonSysCount +
				plan.historyNonSysCount -
				1;
			if (isJsonObject(msgs[idx])) {
				attachAnthropicMessageCacheControl(msgs[idx], cacheControl);
			}
		}
	}

	// 4. 同步工具的 TTL 并守住 Anthropic 单请求最多 4 个 cache_control 块的协议上限
	if (Array.isArray(params.tools)) {
		for (const tool of params.tools) {
			if (!isJsonObject(tool)) continue;
			if (cacheControl === null) {
				if ("cache_control" in tool) {
					Reflect.deleteProperty(tool, "cache_control");
				}
			} else if (tool.cache_control !== undefined) {
				(tool as Record<string, unknown>).cache_control = { ...cacheControl };
			}
		}
	}
	if (countAnthropicBreakpoints(params) > 4 && Array.isArray(params.tools)) {
		for (const tool of params.tools) {
			if (isJsonObject(tool) && "cache_control" in tool) {
				Reflect.deleteProperty(tool, "cache_control");
			}
		}
	}

	return params;
}
