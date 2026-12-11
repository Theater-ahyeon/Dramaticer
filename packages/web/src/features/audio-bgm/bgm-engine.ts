/**
 * 轻量零依赖 BGM 与环境音引擎（Web Audio / `<audio>` 双适配）：
 * - 曲库管理与情绪标签匹配（calm / tense / mystery / rain / battle）
 * - 场景基调切换时平滑增益淡入淡出（crossfade）
 * - BGM 与 SFX 独立音量控制、静音与完整 dispose 生命周期
 */

export const BGM_MOOD_TAGS = [
	"calm",
	"tense",
	"mystery",
	"rain",
	"battle",
] as const;

export type BgmMoodTag = (typeof BGM_MOOD_TAGS)[number];

export const BGM_MOOD_LABELS: Readonly<Record<BgmMoodTag, string>> = {
	calm: "平静",
	tense: "紧张",
	mystery: "悬疑",
	rain: "雨夜",
	battle: "激战",
};

export interface BgmTrack {
	readonly id: string;
	readonly title: string;
	readonly url: string;
	readonly moodTags: readonly (BgmMoodTag | string)[];
	readonly loop?: boolean;
	readonly gain?: number;
}

export type BgmEngineStatus =
	| "idle"
	| "playing"
	| "crossfading"
	| "paused"
	| "disposed";

export interface BgmEngineState {
	readonly activeTrackId: string | null;
	readonly fadingOutTrackId: string | null;
	readonly sceneTone: string | null;
	readonly status: BgmEngineStatus;
	readonly bgmVolume: number;
	readonly sfxVolume: number;
	readonly muted: boolean;
	readonly crossfadeMs: number;
	readonly tracks: readonly BgmTrack[];
}

export interface BgmPlaybackHandle {
	setGain(gain: number): void;
	pause(): void;
	resume(): void;
	stop(): void;
}

export interface BgmAudioBackend {
	startLoop(url: string, initialGain: number, loop: boolean): BgmPlaybackHandle;
	playOneShot(url: string, gain: number): void;
	dispose?(): void;
}

export interface BgmEngineOptions {
	readonly initialTracks?: readonly BgmTrack[];
	readonly bgmVolume?: number;
	readonly sfxVolume?: number;
	readonly muted?: boolean;
	readonly crossfadeMs?: number;
	readonly backend?: BgmAudioBackend;
}

export interface BgmEngine {
	getState(): BgmEngineState;
	subscribe(listener: (state: BgmEngineState) => void): () => void;
	setTracks(tracks: readonly BgmTrack[]): void;
	addTrack(track: BgmTrack): void;
	removeTrack(trackId: string): void;
	matchTrackForTone(sceneTone: string): BgmTrack | null;
	playTrack(trackId: string): boolean;
	applySceneTone(sceneTone: string): BgmTrack | null;
	playSfx(url: string): boolean;
	setBgmVolume(volume: number): number;
	setSfxVolume(volume: number): number;
	setMuted(muted: boolean): boolean;
	setCrossfadeMs(ms: number): number;
	pause(): void;
	resume(): void;
	stop(): void;
	dispose(): void;
}

const MOOD_ALIASES: Readonly<Record<BgmMoodTag, readonly string[]>> = {
	calm: [
		"calm",
		"peace",
		"peaceful",
		"quiet",
		"daily",
		"平静",
		"舒缓",
		"日常",
		"安宁",
	],
	tense: [
		"tense",
		"tension",
		"danger",
		"crisis",
		"urgent",
		"紧张",
		"危机",
		"压迫",
	],
	mystery: [
		"mystery",
		"suspense",
		"eerie",
		"noir",
		"fog",
		"悬疑",
		"诡异",
		"调查",
		"迷雾",
	],
	rain: [
		"rain",
		"rainy",
		"storm",
		"ambient",
		"night",
		"雨",
		"雨夜",
		"阴雨",
		"雷雨",
	],
	battle: [
		"battle",
		"combat",
		"fight",
		"action",
		"climax",
		"激战",
		"战斗",
		"冲突",
		"交锋",
	],
};

export function clampVolume(value: number): number {
	if (!Number.isFinite(value)) return 0;
	if (value < 0) return 0;
	if (value > 1) return 1;
	return Math.round(value * 1000) / 1000;
}

function clampCrossfadeMs(ms: number): number {
	if (!Number.isFinite(ms) || ms < 0) return 0;
	return Math.min(10_000, Math.round(ms));
}

export function normalizeMoodTag(raw: string): string {
	const cleaned = raw.trim().toLowerCase();
	if (cleaned.length === 0) return "";
	for (const tag of BGM_MOOD_TAGS) {
		if (
			MOOD_ALIASES[tag].some(
				(alias) => cleaned === alias || cleaned.includes(alias),
			)
		) {
			return tag;
		}
	}
	return cleaned;
}

function createBrowserAudioBackend(): BgmAudioBackend {
	let audioCtx: AudioContext | null = null;
	const ensureAudioContext = (): AudioContext | null => {
		if (typeof window === "undefined") return null;
		const Ctor =
			window.AudioContext ??
			(window as unknown as { webkitAudioContext?: typeof AudioContext })
				.webkitAudioContext;
		if (typeof Ctor !== "function") return null;
		if (audioCtx === null) {
			try {
				audioCtx = new Ctor();
			} catch {
				return null;
			}
		}
		return audioCtx;
	};

	return {
		startLoop(
			url: string,
			initialGain: number,
			loop: boolean,
		): BgmPlaybackHandle {
			if (typeof Audio === "undefined") {
				return {
					setGain() {},
					pause() {},
					resume() {},
					stop() {},
				};
			}
			const element = new Audio(url);
			element.loop = loop;
			element.crossOrigin = "anonymous";
			let gainNode: GainNode | null = null;
			const ctx = ensureAudioContext();
			if (ctx !== null) {
				try {
					const source = ctx.createMediaElementSource(element);
					gainNode = ctx.createGain();
					gainNode.gain.value = clampVolume(initialGain);
					source.connect(gainNode);
					gainNode.connect(ctx.destination);
				} catch {
					gainNode = null;
				}
			}
			if (gainNode === null) {
				element.volume = clampVolume(initialGain);
			}
			void element.play().catch(() => {});

			return {
				setGain(gain: number) {
					const clamped = clampVolume(gain);
					if (gainNode !== null && ctx !== null) {
						gainNode.gain.setTargetAtTime(clamped, ctx.currentTime, 0.04);
					} else {
						element.volume = clamped;
					}
				},
				pause() {
					element.pause();
				},
				resume() {
					void element.play().catch(() => {});
				},
				stop() {
					element.pause();
					element.currentTime = 0;
					element.removeAttribute("src");
					if (gainNode !== null) {
						gainNode.disconnect();
					}
				},
			};
		},

		playOneShot(url: string, gain: number): void {
			if (typeof Audio === "undefined") return;
			const clamped = clampVolume(gain);
			if (clamped <= 0) return;
			const element = new Audio(url);
			element.volume = clamped;
			void element.play().catch(() => {});
		},

		dispose() {
			if (audioCtx !== null) {
				void audioCtx.close().catch(() => {});
				audioCtx = null;
			}
		},
	};
}

export function createBgmEngine(options: BgmEngineOptions = {}): BgmEngine {
	const backend = options.backend ?? createBrowserAudioBackend();
	const listeners = new Set<(state: BgmEngineState) => void>();
	let state: BgmEngineState = {
		activeTrackId: null,
		fadingOutTrackId: null,
		sceneTone: null,
		status: "idle",
		bgmVolume: clampVolume(options.bgmVolume ?? 0.65),
		sfxVolume: clampVolume(options.sfxVolume ?? 0.8),
		muted: options.muted ?? false,
		crossfadeMs: clampCrossfadeMs(options.crossfadeMs ?? 800),
		tracks: [...(options.initialTracks ?? [])],
	};

	let activeHandle: BgmPlaybackHandle | null = null;
	let activeTrackGain = 1;
	let fadingHandle: BgmPlaybackHandle | null = null;
	let fadeTimer: ReturnType<typeof setInterval> | null = null;

	const emit = () => {
		for (const listener of listeners) listener(state);
	};

	const setState = (patch: Partial<BgmEngineState>) => {
		state = { ...state, ...patch };
		emit();
	};

	const effectiveBgmGain = (trackGain = activeTrackGain): number =>
		state.muted ? 0 : clampVolume(state.bgmVolume * clampVolume(trackGain));

	const clearFade = () => {
		if (fadeTimer !== null) {
			clearInterval(fadeTimer);
			fadeTimer = null;
		}
		if (fadingHandle !== null) {
			fadingHandle.stop();
			fadingHandle = null;
		}
	};

	const matchTrackForTone = (sceneTone: string): BgmTrack | null => {
		const rawLower = sceneTone.trim().toLowerCase();
		if (rawLower.length === 0) return null;
		const canonical = normalizeMoodTag(rawLower);

		for (const track of state.tracks) {
			const normalizedTags = track.moodTags.map((t) => normalizeMoodTag(t));
			if (
				track.moodTags.some((t) => t.trim().toLowerCase() === rawLower) ||
				normalizedTags.includes(canonical)
			) {
				return track;
			}
		}
		return null;
	};

	const playTrack = (trackId: string): boolean => {
		if (state.status === "disposed") return false;
		const track = state.tracks.find((item) => item.id === trackId);
		if (track === undefined) return false;
		if (
			state.activeTrackId === track.id &&
			(state.status === "playing" || state.status === "crossfading")
		) {
			return true;
		}

		const nextTrackGain = clampVolume(track.gain ?? 1);
		const targetGain = effectiveBgmGain(nextTrackGain);
		const prevHandle = activeHandle;
		const prevTrackId = state.activeTrackId;
		const prevTrackGain = activeTrackGain;

		clearFade();

		const shouldCrossfade =
			prevHandle !== null && prevTrackId !== null && state.crossfadeMs > 0;

		const nextHandle = backend.startLoop(
			track.url,
			shouldCrossfade ? 0 : targetGain,
			track.loop ?? true,
		);
		activeHandle = nextHandle;
		activeTrackGain = nextTrackGain;

		if (!shouldCrossfade) {
			if (prevHandle !== null) prevHandle.stop();
			setState({
				activeTrackId: track.id,
				fadingOutTrackId: null,
				status: "playing",
			});
			return true;
		}

		fadingHandle = prevHandle;
		const steps = Math.max(4, Math.min(20, Math.round(state.crossfadeMs / 50)));
		const stepMs = Math.max(16, Math.round(state.crossfadeMs / steps));
		let step = 0;

		setState({
			activeTrackId: track.id,
			fadingOutTrackId: prevTrackId,
			status: "crossfading",
		});

		fadeTimer = setInterval(() => {
			step += 1;
			const ratio = Math.min(1, step / steps);
			const inGain = effectiveBgmGain(nextTrackGain) * ratio;
			const outGain = effectiveBgmGain(prevTrackGain) * (1 - ratio);
			activeHandle?.setGain(inGain);
			fadingHandle?.setGain(outGain);
			if (ratio >= 1) {
				clearFade();
				if (state.status === "crossfading") {
					setState({ fadingOutTrackId: null, status: "playing" });
				}
			}
		}, stepMs);

		return true;
	};

	return {
		getState() {
			return state;
		},

		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},

		setTracks(tracks) {
			if (state.status === "disposed") return;
			setState({ tracks: [...tracks] });
		},

		addTrack(track) {
			if (state.status === "disposed") return;
			const filtered = state.tracks.filter((item) => item.id !== track.id);
			setState({ tracks: [...filtered, track] });
		},

		removeTrack(trackId) {
			if (state.status === "disposed") return;
			const nextTracks = state.tracks.filter((item) => item.id !== trackId);
			if (state.activeTrackId === trackId) {
				clearFade();
				activeHandle?.stop();
				activeHandle = null;
				setState({
					tracks: nextTracks,
					activeTrackId: null,
					fadingOutTrackId: null,
					status: "idle",
				});
				return;
			}
			setState({ tracks: nextTracks });
		},

		matchTrackForTone,

		playTrack,

		applySceneTone(sceneTone) {
			if (state.status === "disposed") return null;
			const normalized = normalizeMoodTag(sceneTone);
			setState({ sceneTone: normalized || sceneTone.trim() });
			const matched = matchTrackForTone(sceneTone);
			if (matched !== null) {
				playTrack(matched.id);
			}
			return matched;
		},

		playSfx(url) {
			if (state.status === "disposed" || url.trim().length === 0) return false;
			if (state.muted || state.sfxVolume <= 0) return false;
			backend.playOneShot(url.trim(), state.sfxVolume);
			return true;
		},

		setBgmVolume(volume) {
			const clamped = clampVolume(volume);
			if (state.status === "disposed") return state.bgmVolume;
			setState({ bgmVolume: clamped });
			activeHandle?.setGain(effectiveBgmGain());
			return clamped;
		},

		setSfxVolume(volume) {
			const clamped = clampVolume(volume);
			if (state.status === "disposed") return state.sfxVolume;
			setState({ sfxVolume: clamped });
			return clamped;
		},

		setMuted(muted) {
			if (state.status === "disposed") return state.muted;
			setState({ muted });
			activeHandle?.setGain(effectiveBgmGain());
			return muted;
		},

		setCrossfadeMs(ms) {
			const clamped = clampCrossfadeMs(ms);
			if (state.status === "disposed") return state.crossfadeMs;
			setState({ crossfadeMs: clamped });
			return clamped;
		},

		pause() {
			if (state.status === "disposed" || activeHandle === null) return;
			clearFade();
			activeHandle.pause();
			setState({ fadingOutTrackId: null, status: "paused" });
		},

		resume() {
			if (state.status !== "paused" || activeHandle === null) return;
			activeHandle.resume();
			activeHandle.setGain(effectiveBgmGain());
			setState({ status: "playing" });
		},

		stop() {
			if (state.status === "disposed") return;
			clearFade();
			activeHandle?.stop();
			activeHandle = null;
			setState({
				activeTrackId: null,
				fadingOutTrackId: null,
				status: "idle",
			});
		},

		dispose() {
			if (state.status === "disposed") return;
			clearFade();
			activeHandle?.stop();
			activeHandle = null;
			backend.dispose?.();
			state = {
				...state,
				activeTrackId: null,
				fadingOutTrackId: null,
				status: "disposed",
			};
			emit();
			listeners.clear();
		},
	};
}
