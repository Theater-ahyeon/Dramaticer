import {
	type JsonValue,
	type StoryStore,
	isJsonObject,
} from "@dramaticer/core";
import {
	DEFAULT_TTS_STORY_SETTINGS,
	DEFAULT_TTS_VOICE_CONFIG,
	type McpTtsBinding,
	TTS_MODES,
	TTS_RESPONSE_FORMATS,
	type TtsEndpointConfig,
	type TtsMode,
	type TtsResponseFormat,
	type TtsStorySettings,
	type TtsVoiceAssignment,
	type TtsVoiceConfig,
} from "@dramaticer/protocol";
import { assertSafeTtsEndpointUrl } from "./tts-endpoint.js";

export const VISUAL_STAGE_TTS_KV_KEY = "visual-stage.tts";

const API_KEY_REF_PATTERN = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/;

function clampNumber(
	value: unknown,
	fallback: number,
	min: number,
	max: number,
): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(min, Math.round(value * 100) / 100));
}

function readVoiceConfig(
	value: unknown,
	fallback: TtsVoiceConfig,
): TtsVoiceConfig {
	if (!isJsonObject(value)) return fallback;
	const voice = typeof value.voice === "string" ? value.voice.trim() : "";
	const lang =
		typeof value.lang === "string" && value.lang.trim().length > 0
			? value.lang.trim()
			: fallback.lang;
	return {
		voice,
		rate: clampNumber(value.rate, fallback.rate, 0.5, 2.0),
		pitch: clampNumber(value.pitch, fallback.pitch, 0.5, 2.0),
		...(lang === undefined ? {} : { lang }),
	};
}

function assertApiKeyRefSyntax(value: unknown, label: string): string {
	if (value === undefined || value === null) return "";
	if (typeof value !== "string") {
		throw new Error(`${label} 必须是字符串`);
	}
	const trimmed = value.trim();
	if (trimmed.length === 0) return "";
	if (!API_KEY_REF_PATTERN.test(trimmed)) {
		throw new Error(`${label} 必须写成 \${环境变量名} 的引用或留空`);
	}
	return trimmed;
}

function normalizeEndpointConfig(
	value: unknown,
	mode: TtsMode,
	strictUrl: boolean,
): TtsEndpointConfig {
	if (!isJsonObject(value)) {
		return DEFAULT_TTS_STORY_SETTINGS.endpoint;
	}
	const baseUrl = typeof value.baseUrl === "string" ? value.baseUrl.trim() : "";
	const model = typeof value.model === "string" ? value.model.trim() : "";
	const apiKeyRef = assertApiKeyRefSyntax(
		value.apiKeyRef,
		"tts.endpoint.apiKeyRef",
	);
	const rawFmt = value.responseFormat;
	const responseFormat: TtsResponseFormat =
		typeof rawFmt === "string" &&
		(TTS_RESPONSE_FORMATS as readonly string[]).includes(rawFmt)
			? (rawFmt as TtsResponseFormat)
			: "mp3";
	const allowLocalhost = value.allowLocalhost === true;

	if (strictUrl && (mode === "endpoint" || baseUrl.length > 0)) {
		assertSafeTtsEndpointUrl(baseUrl, { allowLocalhost });
	}
	return {
		baseUrl,
		model,
		apiKeyRef,
		responseFormat,
		allowLocalhost,
	};
}

function normalizeMcpBinding(value: unknown): McpTtsBinding | undefined {
	if (!isJsonObject(value)) return undefined;
	const serverId =
		typeof value.serverId === "string" ? value.serverId.trim() : "";
	const toolName =
		typeof value.toolName === "string" ? value.toolName.trim() : "";
	if (serverId.length === 0 || toolName.length === 0) {
		throw new Error("tts.mcp 必须包含 serverId 与 toolName");
	}
	return { serverId, toolName };
}

function normalizeCharacters(value: unknown): TtsVoiceAssignment[] {
	if (!Array.isArray(value)) return [];
	const out: TtsVoiceAssignment[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		if (!isJsonObject(item)) continue;
		const entityId =
			typeof item.entityId === "string" ? item.entityId.trim() : "";
		const characterName =
			typeof item.characterName === "string" ? item.characterName.trim() : "";
		if (entityId.length === 0 || characterName.length === 0) continue;
		if (seen.has(entityId)) continue;
		seen.add(entityId);
		out.push({
			entityId,
			characterName,
			config: readVoiceConfig(item.config, DEFAULT_TTS_VOICE_CONFIG),
		});
	}
	return out;
}

export function assertTtsStorySettings(
	value: unknown,
	options: {
		readonly validateEndpointUrl?: boolean;
		readonly label?: string;
	} = {},
): TtsStorySettings {
	const label = options.label ?? "TTS 设置";
	if (!isJsonObject(value)) {
		throw new Error(`${label}必须是对象`);
	}
	const rawMode = value.mode;
	let mode: TtsMode = "browser";
	if (rawMode !== undefined) {
		if (
			typeof rawMode !== "string" ||
			!(TTS_MODES as readonly string[]).includes(rawMode)
		) {
			throw new Error(`${label}的播放模式不支持：${String(rawMode)}`);
		}
		mode = rawMode as TtsMode;
	}
	const enabled = value.enabled === true;
	const narrator = readVoiceConfig(value.narrator, DEFAULT_TTS_VOICE_CONFIG);
	const characters = normalizeCharacters(value.characters);
	const endpoint = normalizeEndpointConfig(
		value.endpoint,
		mode,
		options.validateEndpointUrl ?? true,
	);
	const mcp = normalizeMcpBinding(value.mcp);
	if (mode === "mcp" && mcp === undefined) {
		throw new Error(`${label} 的 MCP 模式必须绑定服务器与工具`);
	}
	return {
		enabled,
		mode,
		narrator,
		characters,
		endpoint,
		...(mcp === undefined ? {} : { mcp }),
	};
}

export function readStoryTtsSettings(
	store: StoryStore,
	storyId: string,
): TtsStorySettings {
	const raw = store.getStoryValue(storyId, VISUAL_STAGE_TTS_KV_KEY);
	if (raw === null) return DEFAULT_TTS_STORY_SETTINGS;
	try {
		return assertTtsStorySettings(raw, { validateEndpointUrl: false });
	} catch {
		return DEFAULT_TTS_STORY_SETTINGS;
	}
}

export function writeStoryTtsSettings(
	store: StoryStore,
	storyId: string,
	value: unknown,
	options: { readonly serverPort?: number } = {},
): TtsStorySettings {
	const validated = assertTtsStorySettings(value, {
		validateEndpointUrl: true,
	});
	if (validated.mode === "endpoint" || validated.endpoint.baseUrl.length > 0) {
		assertSafeTtsEndpointUrl(validated.endpoint.baseUrl, {
			allowLocalhost: validated.endpoint.allowLocalhost,
			forbiddenPort: options.serverPort,
		});
	}
	store.setStoryValue(
		storyId,
		VISUAL_STAGE_TTS_KV_KEY,
		JSON.parse(JSON.stringify(validated)) as JsonValue,
	);
	return validated;
}

/** 导入 `.dramaticer.zip` 时清理不可信语音配置：强制默认关闭、禁止本机回环并清空密钥引用。 */
export function sanitizeTtsSettingsForImport(
	rawValue: unknown,
): TtsStorySettings {
	let parsed: TtsStorySettings;
	try {
		parsed = assertTtsStorySettings(rawValue, { validateEndpointUrl: false });
	} catch {
		return DEFAULT_TTS_STORY_SETTINGS;
	}
	return {
		...parsed,
		enabled: false,
		mcp: undefined,
		endpoint: {
			...parsed.endpoint,
			allowLocalhost: false,
			apiKeyRef: "",
		},
	};
}
