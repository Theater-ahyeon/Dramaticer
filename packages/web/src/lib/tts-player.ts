import type { TtsVoiceConfig } from "@dramaticer/protocol";

export interface TtsPlaybackController {
	stop(): void;
}

/** 播放服务端返回的真实音频 Blob，并在结束、报错或中断时立即释放 ObjectURL。 */
export function playAudioBlob(blob: Blob, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			resolve();
			return;
		}
		if (typeof URL === "undefined" || typeof Audio === "undefined") {
			reject(new Error("当前环境不支持音频播放"));
			return;
		}
		const objectUrl = URL.createObjectURL(blob);
		const audio = new Audio(objectUrl);
		let settled = false;

		const cleanup = () => {
			signal?.removeEventListener("abort", onAbort);
			audio.onended = null;
			audio.onerror = null;
			URL.revokeObjectURL(objectUrl);
		};

		const onAbort = () => {
			if (settled) return;
			settled = true;
			audio.pause();
			cleanup();
			resolve();
		};

		audio.onended = () => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve();
		};

		audio.onerror = () => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(new Error("语音音频解码或播放失败"));
		};

		signal?.addEventListener("abort", onAbort, { once: true });
		const playResult = audio.play();
		if (playResult && typeof playResult.then === "function") {
			playResult.catch((err) => {
				if (settled) return;
				settled = true;
				cleanup();
				reject(err instanceof Error ? err : new Error(String(err)));
			});
		}
	});
}

/** 使用浏览器原生 `speechSynthesis` 朗读单段文本。 */
export function speakWithBrowserTts(
	text: string,
	config: TtsVoiceConfig,
	signal?: AbortSignal,
): Promise<void> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			resolve();
			return;
		}
		if (
			typeof window === "undefined" ||
			typeof window.speechSynthesis === "undefined" ||
			typeof SpeechSynthesisUtterance === "undefined"
		) {
			reject(new Error("当前浏览器不支持语音合成（speechSynthesis）"));
			return;
		}
		const synth = window.speechSynthesis;
		const utter = new SpeechSynthesisUtterance(text);
		utter.rate = config.rate;
		utter.pitch = config.pitch;
		if (config.lang) utter.lang = config.lang;
		if (config.voice) {
			const matched = synth
				.getVoices?.()
				.find((v) => v.name === config.voice || v.voiceURI === config.voice);
			if (matched) utter.voice = matched;
		}

		let settled = false;
		const cleanup = () => {
			signal?.removeEventListener("abort", onAbort);
			utter.onend = null;
			utter.onerror = null;
		};
		const onAbort = () => {
			if (settled) return;
			settled = true;
			synth.cancel();
			cleanup();
			resolve();
		};
		utter.onend = () => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve();
		};
		utter.onerror = () => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(new Error("浏览器语音朗读失败"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		synth.cancel();
		synth.speak(utter);
	});
}

export function stopAllBrowserTts(): void {
	if (
		typeof window !== "undefined" &&
		typeof window.speechSynthesis !== "undefined"
	) {
		window.speechSynthesis.cancel();
	}
}
