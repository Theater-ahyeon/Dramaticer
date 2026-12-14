import type { SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { AnthropicOptions } from "@earendil-works/pi-ai/api/anthropic-messages";
import type {
	LlmResponseFormat,
	LlmToolChoice,
} from "../domain/llm-structured.js";
import { type JsonObject, isJsonObject } from "../json.js";
import type { LlmChannelApi } from "./channel-types.js";

/** 按渠道协议注入 responseFormat；Anthropic 使用强制工具调用。 */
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

/** 强制工具选择的协议补丁；Anthropic 由专用 stream 选项处理。 */
export function buildForcedToolChoicePayloadPatch(
	api: LlmChannelApi,
	toolChoice: LlmToolChoice | undefined,
): JsonObject {
	if (
		toolChoice === undefined ||
		toolChoice === "auto" ||
		toolChoice === "none" ||
		api === "anthropic-messages"
	) {
		return {};
	}
	const functionCallingConfig = {
		mode: "ANY",
		...(toolChoice === "any"
			? {}
			: { allowedFunctionNames: [toolChoice.name] }),
	};
	if (api === "google-generative-ai" || api === "google-vertex") {
		return { toolConfig: { functionCallingConfig } };
	}
	return {
		tool_choice:
			toolChoice === "any"
				? "required"
				: { type: "function", name: toolChoice.name },
	};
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

/** Anthropic 强制工具选择时关闭 extended thinking。 */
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
