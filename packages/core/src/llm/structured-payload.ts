import type { SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { AnthropicOptions } from "@earendil-works/pi-ai/api/anthropic-messages";
import type {
	LlmResponseFormat,
	LlmToolChoice,
} from "../domain/llm-structured.js";
import { isJsonObject } from "../json.js";
import type { LlmChannelApi } from "./channel-types.js";

/**
 * 为结构化输出请求按渠道协议将 `responseFormat` 注入到 `pi-ai` 载荷中：
 * - `openai-completions`: `response_format` (`json_object` / `json_schema`)
 * - `openai-responses`: `text.format` (`json_object` / `json_schema`)
 * - `google-generative-ai` / `google-vertex`: `config.responseMimeType` + `config.responseSchema`
 * - `anthropic-messages`: 返回 `undefined`（Anthropic 结构化输出改由强制 `tool_choice` 经 `stream()` 完成）
 */
export function applyStructuredResponseFormatToPayload(
	payload: unknown,
	api: LlmChannelApi,
	responseFormat: LlmResponseFormat | undefined,
): Record<string, unknown> | undefined {
	if (responseFormat === undefined || !isJsonObject(payload)) return undefined;

	if (api === "openai-completions") {
		if (payload.response_format !== undefined) return undefined;
		if (responseFormat === "json_object") {
			return { ...payload, response_format: { type: "json_object" } };
		}
		return {
			...payload,
			response_format: {
				type: "json_schema",
				json_schema: {
					name: responseFormat.name,
					schema: responseFormat.schema,
					...(responseFormat.strict === undefined
						? {}
						: { strict: responseFormat.strict }),
					...(responseFormat.description === undefined
						? {}
						: { description: responseFormat.description }),
				},
			},
		};
	}

	if (api === "openai-responses") {
		const existingText = isJsonObject(payload.text) ? payload.text : {};
		if (existingText.format !== undefined) return undefined;
		const format =
			responseFormat === "json_object"
				? { type: "json_object" }
				: {
						type: "json_schema",
						name: responseFormat.name,
						schema: responseFormat.schema,
						...(responseFormat.strict === undefined
							? {}
							: { strict: responseFormat.strict }),
						...(responseFormat.description === undefined
							? {}
							: { description: responseFormat.description }),
					};
		return {
			...payload,
			text: {
				...existingText,
				format,
			},
		};
	}

	if (api === "google-generative-ai" || api === "google-vertex") {
		const existingConfig = isJsonObject(payload.config) ? payload.config : {};
		if (responseFormat === "json_object") {
			if (existingConfig.responseMimeType !== undefined) return undefined;
			return {
				...payload,
				config: {
					...existingConfig,
					responseMimeType: "application/json",
				},
			};
		}
		if (existingConfig.responseSchema !== undefined) return undefined;
		return {
			...payload,
			config: {
				...existingConfig,
				responseMimeType: "application/json",
				responseSchema: responseFormat.schema,
			},
		};
	}

	return undefined;
}

export type ForcedAnthropicToolChoice =
	| "any"
	| { readonly type: "tool"; readonly name: string };

/** 判断是否为需要走 Anthropic `stream()` 的强制工具选择（`streamSimple` 仅支持 `auto | none`）。 */
export function isForcedAnthropicToolChoice(
	toolChoice: LlmToolChoice | undefined,
): toolChoice is ForcedAnthropicToolChoice {
	if (toolChoice === "any") return true;
	return (
		typeof toolChoice === "object" &&
		toolChoice !== null &&
		toolChoice.type === "tool" &&
		typeof toolChoice.name === "string" &&
		toolChoice.name.length > 0
	);
}

/**
 * 将 `SimpleStreamOptions` 转换为 Anthropic `stream()` 专用的强制 `tool_choice` 选项：
 * Anthropic 禁止在强制 `tool_choice` 下同时启用 extended thinking，因此显式设置 `thinkingEnabled: false`。
 */
export function buildAnthropicForcedToolOptions(
	options: SimpleStreamOptions,
	toolChoice: ForcedAnthropicToolChoice,
): AnthropicOptions {
	const { reasoning: _r, thinkingBudgets: _tb, ...base } = options;
	return {
		...base,
		thinkingEnabled: false,
		toolChoice:
			typeof toolChoice === "string"
				? toolChoice
				: { type: "tool", name: toolChoice.name },
	};
}
