import type {
	TtsAttributedParagraph,
	TtsStorySettings,
	TtsVoiceConfig,
} from "@dramaticer/protocol";
import { api } from "../api";
import { errorText } from "./ui";

export interface TtsPlaybackState {
	readonly nodeId: string;
	readonly paragraphIndex: number;
	readonly status: "loading" | "playing";
}

export interface TtsPlaybackController {
	toggleParagraph(
		nodeId: string,
		paragraphIndex: number,
		text: string,
		speaker: TtsAttributedParagraph | null,
	): void;
	stop(): void;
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

export function createTtsPlaybackController(options: {
	readonly storyId: string;
	readonly getSettings: () => TtsStorySettings | null;
	readonly onStateChange: (state: TtsPlaybackState | null) => void;
	readonly onError: (message: string) => void;
}): TtsPlaybackController {
	let current: TtsPlaybackState | null = null;
	let activeAbort: AbortController | null = null;
	let activeAudio: HTMLAudioElement | null = null;
	let activeObjectUrl: string | null = null;
	let sessionSeq = 0;

	const setCurrent = (next: TtsPlaybackState | null) => {
		current = next;
		options.onStateChange(next);
	};

	const stop = () => {
		sessionSeq += 1;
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
		if (current !== null) {
			setCurrent(null);
		}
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
			stop();
			return;
		}

		stop();
		const runId = sessionSeq;
		const voiceConfig = resolveVoiceConfig(settings, speaker);

		if (settings.mode === "browser") {
			if (typeof window === "undefined" || !("speechSynthesis" in window)) {
				options.onError("当前浏览器不支持系统语音合成");
				return;
			}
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
			const finish = () => {
				if (sessionSeq === runId) {
					setCurrent(null);
				}
			};
			utterance.onend = finish;
			utterance.onerror = finish;
			setCurrent({ nodeId, paragraphIndex, status: "playing" });
			window.speechSynthesis.speak(utterance);
			return;
		}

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
				const finish = () => {
					if (sessionSeq === runId) {
						stop();
					}
				};
				audio.onended = finish;
				audio.onerror = () => {
					if (sessionSeq === runId) {
						stop();
						options.onError("语音音频播放失败");
					}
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

	return { toggleParagraph, stop };
}
