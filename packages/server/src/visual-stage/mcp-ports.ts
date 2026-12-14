import { type StoryStore, isJsonObject } from "@dramaticer/core";
import type {
	GeneratedMedia,
	MediaBackendTarget,
	MediaGenerationInput,
	MediaGenerationPort,
	SpeechSynthesisInput,
	SpeechSynthesisPort,
} from "@dramaticer/media-runtime";
import { type McpOperationOptions, callMcpServerTool } from "../mcp-client.js";
import type { McpPolicy } from "../mcp-policy.js";

const MAX_MEDIA_BASE64_BYTES = 32 * 1024 * 1024;

export interface McpMediaPortsOptions {
	readonly store: StoryStore;
	readonly policy: McpPolicy;
	readonly options?: McpOperationOptions;
	readonly speechBackend?: MediaBackendTarget;
}

function requireBackend(
	input: {
		readonly backend?: MediaBackendTarget;
	},
	fallback?: MediaBackendTarget,
): MediaBackendTarget {
	const backend = input.backend ?? fallback;
	if (backend === undefined) {
		throw new Error("MCP 媒体调用缺少服务器与工具绑定");
	}
	return backend;
}

function decodeMedia(value: unknown, label: string): GeneratedMedia {
	if (!isJsonObject(value)) throw new Error(`${label} 缺少结构化媒体结果`);
	const data = value.dataBase64;
	if (
		typeof data !== "string" ||
		data.length === 0 ||
		data.length > MAX_MEDIA_BASE64_BYTES ||
		!/^[A-Za-z0-9+/]+={0,2}$/.test(data)
	) {
		throw new Error(`${label} 的 Base64 内容不合法`);
	}
	const mediaType = value.mediaType;
	if (typeof mediaType !== "string" || mediaType.trim().length === 0) {
		throw new Error(`${label} 缺少媒体类型`);
	}
	return { bytes: new Uint8Array(Buffer.from(data, "base64")), mediaType };
}

function structuredMedia(
	result: {
		readonly isError?: boolean;
		readonly structuredContent?: unknown;
		readonly content: readonly {
			readonly type: string;
			readonly data?: string;
			readonly mimeType?: string;
		}[];
	},
	label: string,
): GeneratedMedia {
	if (result.isError === true) throw new Error(`${label} 返回工具错误`);
	if (result.structuredContent !== undefined) {
		return decodeMedia(result.structuredContent, label);
	}
	const item = result.content.find(
		(entry) => entry.type === "image" || entry.type === "audio",
	);
	if (item?.data === undefined || item.mimeType === undefined) {
		throw new Error(`${label} 未返回媒体内容`);
	}
	return {
		bytes: new Uint8Array(Buffer.from(item.data, "base64")),
		mediaType: item.mimeType,
	};
}

export function createMcpMediaPorts(configuration: McpMediaPortsOptions): {
	readonly media: MediaGenerationPort;
	readonly speech: SpeechSynthesisPort;
} {
	const { store, policy, options = {} } = configuration;
	return {
		media: {
			async generate(input: MediaGenerationInput): Promise<GeneratedMedia> {
				const backend = requireBackend(input);
				const result = await callMcpServerTool(
					store,
					backend.serverId,
					{
						toolName: backend.toolName,
						arguments: {
							prompt: input.prompt,
							negativePrompt: input.negativePrompt ?? "",
							seed: input.seed ?? null,
							width: input.width ?? null,
							height: input.height ?? null,
						},
					},
					policy,
					options,
				);
				return structuredMedia(
					result,
					`MCP 生图 ${backend.serverId}/${backend.toolName}`,
				);
			},
		},
		speech: {
			async synthesize(input: SpeechSynthesisInput): Promise<GeneratedMedia> {
				const backend = requireBackend(input, configuration.speechBackend);
				const result = await callMcpServerTool(
					store,
					backend.serverId,
					{
						toolName: backend.toolName,
						arguments: {
							text: input.text,
							voice: input.voice,
							rate: input.rate ?? 1,
							pitch: input.pitch ?? 1,
							lang: input.lang ?? "zh-CN",
							emotion: input.emotion ?? null,
						},
					},
					policy,
					options,
				);
				return structuredMedia(
					result,
					`MCP 配音 ${backend.serverId}/${backend.toolName}`,
				);
			},
		},
	};
}
