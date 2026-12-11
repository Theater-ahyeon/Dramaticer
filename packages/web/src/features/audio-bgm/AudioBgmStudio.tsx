import { useEffect, useMemo, useState } from "react";
import {
	BGM_MOOD_LABELS,
	BGM_MOOD_TAGS,
	type BgmEngine,
	type BgmEngineState,
	type BgmMoodTag,
	type BgmTrack,
	createBgmEngine,
} from "./bgm-engine";
import "./audio-bgm.css";

export const TTS_ENGINES = [
	"edge-tts",
	"gpt-sovits",
	"fish-speech",
	"elevenlabs",
	"openai-compatible",
] as const;

export type TtsEngineKind = (typeof TTS_ENGINES)[number];

export interface TtsEngineDescriptor {
	readonly id: TtsEngineKind;
	readonly label: string;
	readonly defaultEndpoint: string;
	readonly defaultVoiceId: string;
	readonly summary: string;
}

export const TTS_ENGINE_DESCRIPTORS: Readonly<
	Record<TtsEngineKind, TtsEngineDescriptor>
> = {
	"edge-tts": {
		id: "edge-tts",
		label: "Edge TTS",
		defaultEndpoint: "http://127.0.0.1:5050/v1/audio/speech",
		defaultVoiceId: "zh-CN-XiaoxiaoNeural",
		summary: "免密钥轻量语音，适合快速朗读旁白与对白。",
	},
	"gpt-sovits": {
		id: "gpt-sovits",
		label: "GPT-SoVITS",
		defaultEndpoint: "http://127.0.0.1:9880/tts",
		defaultVoiceId: "default-ref",
		summary: "本地自建参考音色克隆，支持按角色指定音色。",
	},
	"fish-speech": {
		id: "fish-speech",
		label: "Fish Speech",
		defaultEndpoint: "http://127.0.0.1:8080/v1/tts",
		defaultVoiceId: "fish-narrator",
		summary: "自然语调与情感起伏表现更贴近剧场朗读。",
	},
	elevenlabs: {
		id: "elevenlabs",
		label: "ElevenLabs",
		defaultEndpoint: "https://api.elevenlabs.io/v1/text-to-speech",
		defaultVoiceId: "21m00Tcm4TlvDq8ikWAM",
		summary: "多语种棚级语音合成，通过环境变量引用密钥。",
	},
	"openai-compatible": {
		id: "openai-compatible",
		label: "OpenAI 兼容端点",
		defaultEndpoint: "https://api.openai.com/v1/audio/speech",
		defaultVoiceId: "alloy",
		summary: "兼容所有 `/v1/audio/speech` 协议的云端或本地服务。",
	},
};

export interface CharacterVoiceBinding {
	readonly characterId: string;
	readonly characterName: string;
	readonly voiceId: string;
	readonly speed: number;
}

export interface MultiEngineTtsConfig {
	readonly enabled: boolean;
	readonly engine: TtsEngineKind;
	readonly endpoint: string;
	readonly apiKeyRef: string;
	readonly voiceId: string;
	readonly speed: number;
	readonly characterBindings: readonly CharacterVoiceBinding[];
}

export const DEFAULT_MULTI_ENGINE_TTS_CONFIG: MultiEngineTtsConfig = {
	enabled: false,
	engine: "edge-tts",
	endpoint: TTS_ENGINE_DESCRIPTORS["edge-tts"].defaultEndpoint,
	apiKeyRef: "",
	voiceId: TTS_ENGINE_DESCRIPTORS["edge-tts"].defaultVoiceId,
	speed: 1,
	characterBindings: [],
};

export interface AudioBgmStudioProps {
	readonly initialTtsConfig?: MultiEngineTtsConfig;
	readonly initialTracks?: readonly BgmTrack[];
	readonly engine?: BgmEngine;
	readonly onTtsConfigChange?: (config: MultiEngineTtsConfig) => void;
	readonly onTestTts?: (
		config: MultiEngineTtsConfig,
		sampleText: string,
	) => void;
}

const DEFAULT_BGM_TRACKS: readonly BgmTrack[] = [
	{
		id: "bgm-harbor-calm",
		title: "雾港夜灯（平静）",
		url: "/audio/calm-harbor.mp3",
		moodTags: ["calm"],
	},
	{
		id: "bgm-rain-alley",
		title: "旧街雨声（雨夜 / 悬疑）",
		url: "/audio/rain-mystery.mp3",
		moodTags: ["rain", "mystery"],
	},
	{
		id: "bgm-blade-tense",
		title: "潮汐暗涌（紧张 / 激战）",
		url: "/audio/tense-battle.mp3",
		moodTags: ["tense", "battle"],
	},
];

export function AudioBgmStudio({
	initialTtsConfig = DEFAULT_MULTI_ENGINE_TTS_CONFIG,
	initialTracks = DEFAULT_BGM_TRACKS,
	engine: providedEngine,
	onTtsConfigChange,
	onTestTts,
}: AudioBgmStudioProps) {
	const [tts, setTts] = useState<MultiEngineTtsConfig>(initialTtsConfig);
	const [newCharName, setNewCharName] = useState("");
	const [newCharVoice, setNewCharVoice] = useState("");
	const [testNotice, setTestNotice] = useState<string | null>(null);

	const ownsEngine = providedEngine === undefined;
	const engine = useMemo(
		() => providedEngine ?? createBgmEngine({ initialTracks }),
		[providedEngine, initialTracks],
	);
	const [bgmState, setBgmState] = useState<BgmEngineState>(() =>
		engine.getState(),
	);

	const [trackTitle, setTrackTitle] = useState("");
	const [trackUrl, setTrackUrl] = useState("");
	const [trackMood, setTrackMood] = useState<BgmMoodTag>("calm");

	useEffect(() => {
		setBgmState(engine.getState());
		const unsubscribe = engine.subscribe(setBgmState);
		return () => {
			unsubscribe();
			if (ownsEngine) {
				engine.dispose();
			}
		};
	}, [engine, ownsEngine]);

	const updateTts = (next: MultiEngineTtsConfig) => {
		setTts(next);
		onTtsConfigChange?.(next);
	};

	const handleEngineSelect = (nextEngine: TtsEngineKind) => {
		const meta = TTS_ENGINE_DESCRIPTORS[nextEngine];
		updateTts({
			...tts,
			engine: nextEngine,
			endpoint: meta.defaultEndpoint,
			voiceId: meta.defaultVoiceId,
		});
	};

	const handleAddBinding = () => {
		const name = newCharName.trim();
		const voice = newCharVoice.trim();
		if (name.length === 0 || voice.length === 0) return;
		const id = `char-${Date.now()}-${tts.characterBindings.length}`;
		updateTts({
			...tts,
			characterBindings: [
				...tts.characterBindings,
				{
					characterId: id,
					characterName: name,
					voiceId: voice,
					speed: tts.speed,
				},
			],
		});
		setNewCharName("");
		setNewCharVoice("");
	};

	const handleRemoveBinding = (characterId: string) => {
		updateTts({
			...tts,
			characterBindings: tts.characterBindings.filter(
				(item) => item.characterId !== characterId,
			),
		});
	};

	const handleTestPlayback = () => {
		const sample = "灯塔的光束扫过湿漉漉的石阶，远处传来潮声。";
		if (onTestTts !== undefined) {
			onTestTts(tts, sample);
		} else if (
			typeof window !== "undefined" &&
			typeof window.speechSynthesis !== "undefined" &&
			typeof SpeechSynthesisUtterance !== "undefined"
		) {
			const utter = new SpeechSynthesisUtterance(sample);
			utter.rate = tts.speed;
			window.speechSynthesis.cancel();
			window.speechSynthesis.speak(utter);
		}
		setTestNotice(
			`已触发 ${TTS_ENGINE_DESCRIPTORS[tts.engine].label} 试听（音色：${tts.voiceId || "默认"}，语速 ${tts.speed.toFixed(2)}×）`,
		);
	};

	const handleAddTrack = () => {
		const title = trackTitle.trim();
		const url = trackUrl.trim();
		if (title.length === 0 || url.length === 0) return;
		engine.addTrack({
			id: `bgm-${Date.now()}-${bgmState.tracks.length}`,
			title,
			url,
			moodTags: [trackMood],
		});
		setTrackTitle("");
		setTrackUrl("");
	};

	const currentMeta = TTS_ENGINE_DESCRIPTORS[tts.engine];

	return (
		<section className="audiobgm-root" data-testid="audio-bgm-studio">
			<div className="audiobgm-card" data-testid="tts-engine-section">
				<header className="audiobgm-head">
					<div>
						<h2 className="audiobgm-title">多引擎语音朗读（TTS）</h2>
						<p className="audiobgm-sub">{currentMeta.summary}</p>
					</div>
					<label className="audiobgm-row">
						<input
							type="checkbox"
							checked={tts.enabled}
							onChange={(e) => updateTts({ ...tts, enabled: e.target.checked })}
						/>
						<span className="audiobgm-sub">启用语音</span>
					</label>
				</header>

				<fieldset className="audiobgm-engines" aria-label="语音引擎选择">
					{TTS_ENGINES.map((engineId) => (
						<button
							key={engineId}
							type="button"
							className="audiobgm-chip"
							data-testid={`tts-engine-${engineId}`}
							aria-pressed={tts.engine === engineId}
							onClick={() => handleEngineSelect(engineId)}
						>
							{TTS_ENGINE_DESCRIPTORS[engineId].label}
						</button>
					))}
				</fieldset>

				<label className="audiobgm-field">
					服务端点（Endpoint）
					<input
						className="audiobgm-input"
						value={tts.endpoint}
						onChange={(e) => updateTts({ ...tts, endpoint: e.target.value })}
						placeholder={currentMeta.defaultEndpoint}
					/>
				</label>

				<div className="audiobgm-row">
					<label className="audiobgm-field" style={{ flex: "1 1 160px" }}>
						默认音色 ID
						<input
							className="audiobgm-input"
							value={tts.voiceId}
							onChange={(e) => updateTts({ ...tts, voiceId: e.target.value })}
						/>
					</label>
					<label className="audiobgm-field" style={{ flex: "1 1 160px" }}>
						密钥环境变量引用（如 {"${TTS_API_KEY}"}）
						<input
							className="audiobgm-input"
							value={tts.apiKeyRef}
							onChange={(e) => updateTts({ ...tts, apiKeyRef: e.target.value })}
							placeholder="${TTS_API_KEY}"
						/>
					</label>
				</div>

				<label className="audiobgm-field">
					语速：{tts.speed.toFixed(2)}×
					<input
						type="range"
						min={0.5}
						max={2}
						step={0.05}
						value={tts.speed}
						onChange={(e) =>
							updateTts({ ...tts, speed: Number(e.target.value) })
						}
					/>
				</label>

				<div className="audiobgm-list">
					<div className="audiobgm-sub">角色音色绑定（按角色覆盖默认音色）</div>
					{tts.characterBindings.map((binding) => (
						<div key={binding.characterId} className="audiobgm-track">
							<span>
								{binding.characterName} → {binding.voiceId}（
								{binding.speed.toFixed(1)}×）
							</span>
							<button
								type="button"
								className="audiobgm-btn"
								onClick={() => handleRemoveBinding(binding.characterId)}
							>
								移除
							</button>
						</div>
					))}
					<div className="audiobgm-row">
						<input
							className="audiobgm-input"
							style={{ flex: "1 1 110px" }}
							aria-label="角色名"
							placeholder="角色名（如 林晚）"
							value={newCharName}
							onChange={(e) => setNewCharName(e.target.value)}
						/>
						<input
							className="audiobgm-input"
							style={{ flex: "1 1 120px" }}
							aria-label="角色音色 ID"
							placeholder="音色 ID"
							value={newCharVoice}
							onChange={(e) => setNewCharVoice(e.target.value)}
						/>
						<button
							type="button"
							className="audiobgm-btn"
							onClick={handleAddBinding}
						>
							绑定音色
						</button>
					</div>
				</div>

				<div className="audiobgm-row">
					<button
						type="button"
						className="audiobgm-btn audiobgm-btn-primary"
						data-testid="tts-test-playback"
						onClick={handleTestPlayback}
					>
						试听当前配置
					</button>
				</div>

				{testNotice !== null ? (
					<output className="audiobgm-status">{testNotice}</output>
				) : null}
			</div>

			<div className="audiobgm-card" data-testid="bgm-manager-section">
				<header className="audiobgm-head">
					<div>
						<h2 className="audiobgm-title">背景音乐与氛围（BGM / SFX）</h2>
						<p className="audiobgm-sub">
							状态：{bgmState.status}
							{bgmState.sceneTone ? ` · 当前基调 ${bgmState.sceneTone}` : ""}
						</p>
					</div>
					<button
						type="button"
						className="audiobgm-btn"
						data-testid="bgm-mute-toggle"
						onClick={() => engine.setMuted(!bgmState.muted)}
					>
						{bgmState.muted ? "取消静音" : "全部静音"}
					</button>
				</header>

				<div className="audiobgm-row">
					<label className="audiobgm-field" style={{ flex: "1 1 140px" }}>
						BGM 音量：{Math.round(bgmState.bgmVolume * 100)}%
						<input
							type="range"
							min={0}
							max={1}
							step={0.05}
							value={bgmState.bgmVolume}
							onChange={(e) => engine.setBgmVolume(Number(e.target.value))}
						/>
					</label>
					<label className="audiobgm-field" style={{ flex: "1 1 140px" }}>
						SFX 音量：{Math.round(bgmState.sfxVolume * 100)}%
						<input
							type="range"
							min={0}
							max={1}
							step={0.05}
							value={bgmState.sfxVolume}
							onChange={(e) => engine.setSfxVolume(Number(e.target.value))}
						/>
					</label>
				</div>

				<label className="audiobgm-field">
					切歌淡入淡出时长：{bgmState.crossfadeMs} ms
					<input
						type="range"
						min={0}
						max={3000}
						step={100}
						value={bgmState.crossfadeMs}
						onChange={(e) => engine.setCrossfadeMs(Number(e.target.value))}
					/>
				</label>

				<div>
					<div className="audiobgm-sub">按场景基调一键匹配切歌</div>
					<div className="audiobgm-engines">
						{BGM_MOOD_TAGS.map((tag) => (
							<button
								key={tag}
								type="button"
								className="audiobgm-chip"
								data-active={bgmState.sceneTone === tag ? "true" : "false"}
								onClick={() => engine.applySceneTone(tag)}
							>
								{BGM_MOOD_LABELS[tag]}（{tag}）
							</button>
						))}
					</div>
				</div>

				<div className="audiobgm-list">
					{bgmState.tracks.map((track) => {
						const playing = bgmState.activeTrackId === track.id;
						return (
							<div
								key={track.id}
								className="audiobgm-track"
								data-playing={playing ? "true" : "false"}
							>
								<div>
									<div>{track.title}</div>
									<div className="audiobgm-sub">
										标签：{track.moodTags.join(" / ")}
									</div>
								</div>
								<div className="audiobgm-row">
									<button
										type="button"
										className="audiobgm-btn"
										onClick={() =>
											playing ? engine.stop() : engine.playTrack(track.id)
										}
									>
										{playing ? "停止" : "播放"}
									</button>
									<button
										type="button"
										className="audiobgm-btn"
										onClick={() => engine.removeTrack(track.id)}
									>
										删除
									</button>
								</div>
							</div>
						);
					})}
				</div>

				<div className="audiobgm-row">
					<input
						className="audiobgm-input"
						style={{ flex: "1 1 120px" }}
						aria-label="曲目名称"
						placeholder="曲目名称"
						value={trackTitle}
						onChange={(e) => setTrackTitle(e.target.value)}
					/>
					<input
						className="audiobgm-input"
						style={{ flex: "1 1 150px" }}
						aria-label="音频地址"
						placeholder="/audio/custom.mp3"
						value={trackUrl}
						onChange={(e) => setTrackUrl(e.target.value)}
					/>
					<select
						className="audiobgm-input"
						style={{ flex: "0 0 100px" }}
						aria-label="情绪标签"
						value={trackMood}
						onChange={(e) => setTrackMood(e.target.value as BgmMoodTag)}
					>
						{BGM_MOOD_TAGS.map((tag) => (
							<option key={tag} value={tag}>
								{BGM_MOOD_LABELS[tag]}
							</option>
						))}
					</select>
					<button
						type="button"
						className="audiobgm-btn"
						onClick={handleAddTrack}
					>
						添加曲目
					</button>
				</div>
			</div>
		</section>
	);
}
