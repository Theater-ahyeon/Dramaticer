export const TTS_MODES = ["browser", "endpoint", "mcp"] as const;
export type TtsMode = (typeof TTS_MODES)[number];

export const TTS_SPEAKER_KINDS = ["narrator", "character"] as const;
export type TtsSpeakerKind = (typeof TTS_SPEAKER_KINDS)[number];

export const TTS_RESPONSE_FORMATS = ["mp3", "wav", "opus", "aac"] as const;
export type TtsResponseFormat = (typeof TTS_RESPONSE_FORMATS)[number];

export interface TtsVoiceConfig {
	/** 浏览器 speechSynthesis 音色名 / URI，或兼容端点 voice id。 */
	readonly voice: string;
	/** 语速倍率（0.5 ~ 2.0，默认 1）。 */
	readonly rate: number;
	/** 音调（0.5 ~ 2.0，默认 1；兼容端点可忽略）。 */
	readonly pitch: number;
	/** 可选语言标签（默认 "zh-CN"）。 */
	readonly lang?: string;
}

export interface TtsVoiceAssignment {
	readonly entityId: string;
	readonly characterName: string;
	readonly config: TtsVoiceConfig;
}

export interface TtsEndpointConfig {
	/** 如 http://127.0.0.1:9880/v1/audio/speech 或 https://api.example.com/v1/audio/speech */
	readonly baseUrl: string;
	readonly model: string;
	/** 仅允许空字符串或 ${ENV_VAR} 引用（I2/env-ref.ts），绝不明文返回或落盘密钥。 */
	readonly apiKeyRef: string;
	readonly responseFormat: TtsResponseFormat;
	/** 显式允许本机回环地址（localhost / 127.0.0.1 / [::1]），默认 false。 */
	readonly allowLocalhost: boolean;
}

export interface McpTtsBinding {
	readonly serverId: string;
	readonly toolName: string;
}

export interface TtsStorySettings {
	readonly enabled: boolean;
	readonly mode: TtsMode;
	readonly narrator: TtsVoiceConfig;
	readonly characters: readonly TtsVoiceAssignment[];
	readonly endpoint: TtsEndpointConfig;
	readonly mcp?: McpTtsBinding;
}

export const DEFAULT_TTS_VOICE_CONFIG: TtsVoiceConfig = {
	voice: "",
	rate: 1,
	pitch: 1,
	lang: "zh-CN",
};

export const DEFAULT_TTS_STORY_SETTINGS: TtsStorySettings = {
	enabled: false,
	mode: "browser",
	narrator: DEFAULT_TTS_VOICE_CONFIG,
	characters: [],
	endpoint: {
		baseUrl: "",
		model: "",
		apiKeyRef: "",
		responseFormat: "mp3",
		allowLocalhost: false,
	},
};

export interface TtsAttributedParagraph {
	/** 与 FloorProse.tsx 一致的 1-based 段落序号。 */
	readonly paragraphIndex: number;
	readonly text: string;
	readonly speakerKind: TtsSpeakerKind;
	/** 旁白为 "旁白"；角色为实体规范显示名。 */
	readonly speakerName: string;
	readonly entityId: string | null;
	readonly isDialogue: boolean;
}

export interface TtsCharacterCandidateView {
	readonly entityId: string;
	readonly name: string;
	readonly aliases: readonly string[];
}

export interface TtsStoryView {
	readonly storyId: string;
	readonly settings: TtsStorySettings;
	readonly characters: readonly TtsCharacterCandidateView[];
}

export interface TtsSettingsUpdateRequest {
	readonly settings: TtsStorySettings;
}

export interface TtsAttributeRequest {
	readonly nodeId?: string;
	readonly raw?: string;
}

export interface TtsFloorAttributionView {
	readonly storyId: string;
	readonly nodeId: string | null;
	readonly paragraphs: readonly TtsAttributedParagraph[];
}

export interface TtsSpeakRequest {
	readonly text: string;
	readonly speakerKind?: TtsSpeakerKind;
	readonly speakerName?: string;
	readonly entityId?: string | null;
	readonly voiceOverride?: Partial<TtsVoiceConfig>;
}
