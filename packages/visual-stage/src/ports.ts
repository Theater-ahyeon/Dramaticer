export interface MediaBackendTarget {
	readonly serverId: string;
	readonly toolName: string;
}

export interface MediaGenerationInput {
	readonly prompt: string;
	readonly negativePrompt?: string | null;
	readonly seed?: number | null;
	readonly width?: number | null;
	readonly height?: number | null;
	readonly backend?: MediaBackendTarget;
}

export interface GeneratedMedia {
	readonly bytes: Uint8Array;
	readonly mediaType: string;
	readonly fileName?: string;
}

/** 叙事媒体生成端口；具体传输与供应商由宿主实现。 */
export interface MediaGenerationPort {
	generate(input: MediaGenerationInput): Promise<GeneratedMedia>;
}

export interface SpeechSynthesisInput {
	readonly text: string;
	readonly voice: string;
	readonly rate?: number;
	readonly pitch?: number;
	readonly lang?: string;
	readonly emotion?: string | null;
	readonly backend?: MediaBackendTarget;
}

/** 连续有声剧使用的语音合成端口。 */
export interface SpeechSynthesisPort {
	synthesize(input: SpeechSynthesisInput): Promise<GeneratedMedia>;
}
