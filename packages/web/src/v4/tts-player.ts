import type {
	TtsAttributedParagraph,
	TtsStorySettings,
	TtsVoiceConfig,
} from "@dramaticer/protocol";
import { api } from "../api";
import { reducedMotion } from "./stage";
import { errorText } from "./ui";

export const TTS_AUTO_CONTINUE_KEY = "dramaticer.ttsAutoContinue";
export const TTS_AUTO_FLOORS_KEY = "dramaticer.ttsAutoContinueFloors";

export function loadTtsAutoContinue(): boolean {
	try {
		return localStorage.getItem(TTS_AUTO_CONTINUE_KEY) === "1";
	} catch {
		return false;
	}
}

export function saveTtsAutoContinue(enabled: boolean): void {
	try {
		localStorage.setItem(TTS_AUTO_CONTINUE_KEY, enabled ? "1" : "0");
	} catch {
		// 隐私模式下仅当次会话生效。
	}
}

export function loadTtsAutoContinueFloors(): boolean {
	try {
		return localStorage.getItem(TTS_AUTO_FLOORS_KEY) === "1";
	} catch {
		return false;
	}
}

export function saveTtsAutoContinueFloors(enabled: boolean): void {
	try {
		localStorage.setItem(TTS_AUTO_FLOORS_KEY, enabled ? "1" : "0");
	} catch {
		// 隐私模式下仅当次会话生效。
	}
}

export function scrollTtsParagraphIntoView(
	nodeId: string,
	paragraphIndex: number,
): void {
	if (typeof document === "undefined") return;
	document
		.getElementById(`floor-${nodeId}`)
		?.querySelector<HTMLElement>(
			`.prose-tts-row[data-paragraph-index="${paragraphIndex}"]`,
		)
		?.scrollIntoView({
			behavior: reducedMotion() ? "auto" : "smooth",
			block: "center",
		});
}

export type TtsPlaybackStatus = "loading" | "playing" | "paused";

export interface TtsPlaybackState {
	readonly nodeId: string;
	readonly paragraphIndex: number;
	readonly status: TtsPlaybackStatus;
}

export interface TtsEndedEvent {
	readonly nodeId: string;
	readonly paragraphIndex: number;
}

export interface FloorNodeTtsSnapshot {
	readonly activeParagraph: number | null;
	readonly status: TtsPlaybackStatus | null;
	readonly speakers: ReadonlyMap<number, TtsAttributedParagraph> | undefined;
}

export interface TtsMiniBarSnapshot {
	readonly nodeId: string;
	readonly floorNo: number | null;
	readonly paragraphIndex: number;
	readonly currentOrder: number;
	readonly totalParagraphs: number;
	readonly status: TtsPlaybackStatus;
	readonly speakerName: string;
	readonly autoContinue: boolean;
	readonly autoContinueFloors?: boolean;
	readonly hasPrev: boolean;
	readonly hasNext: boolean;
}

export const EMPTY_NODE_TTS_SNAPSHOT: FloorNodeTtsSnapshot = {
	activeParagraph: null,
	status: null,
	speakers: undefined,
};

export function areTtsMiniBarSnapshotsEqual(
	a: TtsMiniBarSnapshot | null,
	b: TtsMiniBarSnapshot | null,
): boolean {
	return (
		a === b ||
		(a !== null &&
			b !== null &&
			a.nodeId === b.nodeId &&
			a.floorNo === b.floorNo &&
			a.paragraphIndex === b.paragraphIndex &&
			a.currentOrder === b.currentOrder &&
			a.totalParagraphs === b.totalParagraphs &&
			a.status === b.status &&
			a.speakerName === b.speakerName &&
			a.autoContinue === b.autoContinue &&
			(a.autoContinueFloors ?? false) === (b.autoContinueFloors ?? false) &&
			a.hasPrev === b.hasPrev &&
			a.hasNext === b.hasNext)
	);
}

export function buildTtsMiniBarSnapshot(params: {
	readonly playback: TtsPlaybackState;
	readonly paragraphs: readonly { readonly paragraphIndex: number }[];
	readonly floorNo: number | null;
	readonly speakerName: string;
	readonly autoContinue: boolean;
	readonly autoContinueFloors?: boolean;
	readonly hasPrevFloor?: boolean;
	readonly hasNextFloor?: boolean;
}): TtsMiniBarSnapshot {
	const pos = params.paragraphs.findIndex(
		(p) => p.paragraphIndex === params.playback.paragraphIndex,
	);
	return {
		nodeId: params.playback.nodeId,
		floorNo: params.floorNo,
		paragraphIndex: params.playback.paragraphIndex,
		currentOrder: pos >= 0 ? pos + 1 : params.playback.paragraphIndex,
		totalParagraphs: params.paragraphs.length || params.playback.paragraphIndex,
		status: params.playback.status,
		speakerName: params.speakerName,
		autoContinue: params.autoContinue,
		autoContinueFloors: params.autoContinueFloors === true,
		hasPrev: pos > 0 || params.hasPrevFloor === true,
		hasNext:
			(pos >= 0 && pos < params.paragraphs.length - 1) ||
			params.hasNextFloor === true,
	};
}

export interface TtsPlaybackController {
	playParagraph(
		nodeId: string,
		paragraphIndex: number,
		text: string,
		speaker: TtsAttributedParagraph | null,
	): void;
	toggleParagraph(
		nodeId: string,
		paragraphIndex: number,
		text: string,
		speaker: TtsAttributedParagraph | null,
	): void;
	pause(): void;
	resume(): void;
	togglePause(): void;
	stop(): void;
	getState(): TtsPlaybackState | null;
}

function resolveVoiceConfig(
	settings: TtsStorySettings,
	speaker: TtsAttributedParagraph | null,
): TtsVoiceConfig {
	if (speaker === null || speaker.speakerKind !== "character") {
		return settings.narrator;
	}
	const byId =
		speaker.entityId !== null
			? settings.characters.find((item) => item.entityId === speaker.entityId)
			: undefined;
	const byName =
		byId ??
		settings.characters.find(
			(item) => item.characterName === speaker.speakerName,
		);
	return byName?.config ?? settings.narrator;
}

export interface TtsPlaybackControllerOptions {
	readonly storyId: string;
	readonly getSettings: () => TtsStorySettings | null;
	readonly onStateChange: (state: TtsPlaybackState | null) => void;
	readonly onEnded?: (ended: TtsEndedEvent) => void;
	readonly onError: (message: string) => void;
}

export function createTtsPlaybackController(
	options: TtsPlaybackControllerOptions,
): TtsPlaybackController {
	let current: TtsPlaybackState | null = null;
	let activeMode: TtsStorySettings["mode"] | null = null;
	let activeAbort: AbortController | null = null;
	let activeAudio: HTMLAudioElement | null = null;
	let activeObjectUrl: string | null = null;
	let sessionSeq = 0;

	const setCurrent = (next: TtsPlaybackState | null) => {
		current = next;
		options.onStateChange(next);
	};

	const cleanupMedia = () => {
		if (activeAbort !== null) {
			activeAbort.abort();
			activeAbort = null;
		}
		if (activeAudio !== null) {
			activeAudio.onended = null;
			activeAudio.onerror = null;
			activeAudio.pause();
			activeAudio = null;
		}
		if (activeObjectUrl !== null) {
			URL.revokeObjectURL(activeObjectUrl);
			activeObjectUrl = null;
		}
		if (typeof window !== "undefined" && "speechSynthesis" in window) {
			try {
				window.speechSynthesis.cancel();
			} catch {
				// 忽略无头浏览器清理异常。
			}
		}
		activeMode = null;
	};

	const stop = () => {
		sessionSeq += 1;
		cleanupMedia();
		if (current !== null) {
			setCurrent(null);
		}
	};

	const pause = () => {
		if (current === null || current.status !== "playing") return;
		if (activeMode === "browser") {
			if (typeof window !== "undefined" && "speechSynthesis" in window) {
				try {
					window.speechSynthesis.pause();
				} catch {
					// 忽略不支持 pause 的浏览器异常。
				}
			}
			setCurrent({ ...current, status: "paused" });
			return;
		}
		if (activeAudio !== null) {
			activeAudio.pause();
			setCurrent({ ...current, status: "paused" });
		}
	};

	const resume = () => {
		if (current === null || current.status !== "paused") return;
		const runId = sessionSeq;
		if (activeMode === "browser") {
			if (typeof window !== "undefined" && "speechSynthesis" in window) {
				try {
					window.speechSynthesis.resume();
				} catch {
					// 忽略不支持 resume 的浏览器异常。
				}
			}
			setCurrent({ ...current, status: "playing" });
			return;
		}
		if (activeAudio !== null) {
			setCurrent({ ...current, status: "playing" });
			void Promise.resolve(activeAudio.play()).catch((error: unknown) => {
				if (sessionSeq !== runId) return;
				stop();
				options.onError(errorText(error));
			});
		}
	};

	const togglePause = () => {
		if (current === null) return;
		if (current.status === "playing") pause();
		else if (current.status === "paused") resume();
	};

	const playParagraph = (
		nodeId: string,
		paragraphIndex: number,
		text: string,
		speaker: TtsAttributedParagraph | null,
	) => {
		const settings = options.getSettings();
		if (settings === null || !settings.enabled) return;

		sessionSeq += 1;
		cleanupMedia();
		const runId = sessionSeq;
		const voiceConfig = resolveVoiceConfig(settings, speaker);

		if (settings.mode === "browser") {
			if (typeof window === "undefined" || !("speechSynthesis" in window)) {
				setCurrent(null);
				options.onError("当前浏览器不支持系统语音合成");
				return;
			}
			activeMode = "browser";
			const utterance = new SpeechSynthesisUtterance(text);
			utterance.lang = voiceConfig.lang ?? "zh-CN";
			utterance.rate = voiceConfig.rate;
			utterance.pitch = voiceConfig.pitch;
			const matched = window.speechSynthesis
				.getVoices()
				.find(
					(voice) =>
						voice.voiceURI === voiceConfig.voice ||
						voice.name === voiceConfig.voice,
				);
			if (matched !== undefined) {
				utterance.voice = matched;
			}
			utterance.onend = () => {
				if (sessionSeq !== runId) return;
				activeMode = null;
				setCurrent(null);
				options.onEnded?.({ nodeId, paragraphIndex });
			};
			utterance.onerror = () => {
				if (sessionSeq !== runId) return;
				activeMode = null;
				setCurrent(null);
			};
			setCurrent({ nodeId, paragraphIndex, status: "playing" });
			window.speechSynthesis.speak(utterance);
			return;
		}

		activeMode = "endpoint";
		const controller = new AbortController();
		activeAbort = controller;
		setCurrent({ nodeId, paragraphIndex, status: "loading" });

		void api
			.speakStoryTts(
				options.storyId,
				{
					text,
					...(speaker === null
						? {}
						: {
								speakerKind: speaker.speakerKind,
								speakerName: speaker.speakerName,
								entityId: speaker.entityId,
							}),
					voiceOverride: voiceConfig,
				},
				controller.signal,
			)
			.then((blob) => {
				if (sessionSeq !== runId || controller.signal.aborted) return;
				const url = URL.createObjectURL(blob);
				activeObjectUrl = url;
				const audio = new Audio(url);
				activeAudio = audio;
				audio.onended = () => {
					if (sessionSeq !== runId) return;
					stop();
					options.onEnded?.({ nodeId, paragraphIndex });
				};
				audio.onerror = () => {
					if (sessionSeq !== runId) return;
					stop();
					options.onError("语音音频播放失败");
				};
				setCurrent({ nodeId, paragraphIndex, status: "playing" });
				return audio.play();
			})
			.catch((error: unknown) => {
				if (controller.signal.aborted || sessionSeq !== runId) return;
				stop();
				options.onError(errorText(error));
			});
	};

	const toggleParagraph = (
		nodeId: string,
		paragraphIndex: number,
		text: string,
		speaker: TtsAttributedParagraph | null,
	) => {
		const settings = options.getSettings();
		if (settings === null || !settings.enabled) return;

		if (
			current !== null &&
			current.nodeId === nodeId &&
			current.paragraphIndex === paragraphIndex
		) {
			if (current.status === "paused") {
				resume();
			} else {
				stop();
			}
			return;
		}

		playParagraph(nodeId, paragraphIndex, text, speaker);
	};

	return {
		playParagraph,
		toggleParagraph,
		pause,
		resume,
		togglePause,
		stop,
		getState: () => current,
	};
}
