import {
	DEFAULT_TTS_STORY_SETTINGS,
	DEFAULT_TTS_VOICE_CONFIG,
	TTS_RESPONSE_FORMATS,
	type TtsCharacterCandidateView,
	type TtsMode,
	type TtsResponseFormat,
	type TtsStorySettings,
	type TtsVoiceAssignment,
	type TtsVoiceConfig,
} from "@dramaticer/protocol";
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";
import { Seg, Sw, errorText, useToast } from "./ui";

interface BrowserVoiceOption {
	readonly label: string;
	readonly value: string;
}

function readBrowserVoices(): BrowserVoiceOption[] {
	if (typeof window === "undefined" || !("speechSynthesis" in window)) {
		return [];
	}
	try {
		return window.speechSynthesis.getVoices().map((voice) => ({
			label: voice.lang ? `${voice.name} (${voice.lang})` : voice.name,
			value: voice.voiceURI || voice.name,
		}));
	} catch {
		return [];
	}
}

function VoiceRow({
	title,
	config,
	voices,
	mode,
	onChange,
	onPreview,
}: {
	readonly title: string;
	readonly config: TtsVoiceConfig;
	readonly voices: readonly BrowserVoiceOption[];
	readonly mode: TtsMode;
	readonly onChange: (next: TtsVoiceConfig) => void;
	readonly onPreview: () => void;
}) {
	const hasMatchingVoice =
		config.voice === "" || voices.some((item) => item.value === config.voice);
	return (
		<div className="tts-voice-row">
			<div className="tts-voice-main">
				<span className="tts-voice-name">{title}</span>
				{mode === "browser" && voices.length > 0 ? (
					<select
						aria-label={`${title}音色`}
						value={config.voice}
						onChange={(event) =>
							onChange({ ...config, voice: event.target.value })
						}
					>
						<option value="">系统默认</option>
						{!hasMatchingVoice ? (
							<option value={config.voice}>{config.voice}</option>
						) : null}
						{voices.map((voice) => (
							<option key={voice.value} value={voice.value}>
								{voice.label}
							</option>
						))}
					</select>
				) : (
					<input
						type="text"
						aria-label={`${title}音色`}
						placeholder={mode === "browser" ? "默认音色或音色名" : "音色编号"}
						value={config.voice}
						onChange={(event) =>
							onChange({ ...config, voice: event.target.value })
						}
					/>
				)}
			</div>
			<div className="tts-voice-ctrl">
				<label className="tts-num-field">
					<span>语速</span>
					<input
						type="number"
						min={0.5}
						max={2.0}
						step={0.1}
						aria-label={`${title}语速`}
						value={config.rate}
						onChange={(event) =>
							onChange({
								...config,
								rate: Number(event.target.value) || 1,
							})
						}
					/>
				</label>
				<label className="tts-num-field">
					<span>音调</span>
					<input
						type="number"
						min={0.5}
						max={2.0}
						step={0.1}
						aria-label={`${title}音调`}
						value={config.pitch}
						onChange={(event) =>
							onChange({
								...config,
								pitch: Number(event.target.value) || 1,
							})
						}
					/>
				</label>
				<button type="button" className="btn ghost sm" onClick={onPreview}>
					试听
				</button>
			</div>
		</div>
	);
}

export function TtsSettingsSection({
	storyId,
}: {
	readonly storyId: string;
}) {
	const toast = useToast();
	const [settings, setSettings] = useState<TtsStorySettings | null>(null);
	const [candidates, setCandidates] = useState<
		readonly TtsCharacterCandidateView[]
	>([]);
	const [voices, setVoices] = useState<readonly BrowserVoiceOption[]>(() =>
		readBrowserVoices(),
	);
	const [loadError, setLoadError] = useState<unknown>(null);
	const [saveError, setSaveError] = useState<unknown>(null);
	const [busy, setBusy] = useState(false);
	const [saved, setSaved] = useState(false);
	const revisionRef = useRef(0);
	const saveSeqRef = useRef(0);

	useEffect(() => {
		if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
		const syncVoices = () => setVoices(readBrowserVoices());
		syncVoices();
		window.speechSynthesis.addEventListener?.("voiceschanged", syncVoices);
		return () => {
			window.speechSynthesis.removeEventListener?.("voiceschanged", syncVoices);
		};
	}, []);

	useEffect(() => {
		let active = true;
		revisionRef.current = 0;
		saveSeqRef.current = 0;
		setLoadError(null);
		setSaveError(null);
		setSaved(false);
		void api
			.getStoryTts(storyId)
			.then((view) => {
				if (!active) return;
				setSettings(view.settings);
				setCandidates(view.characters);
			})
			.catch((error: unknown) => {
				if (active) setLoadError(error);
			});
		return () => {
			active = false;
		};
	}, [storyId]);

	const draft = settings ?? DEFAULT_TTS_STORY_SETTINGS;

	const updateDraft = (next: TtsStorySettings): number => {
		revisionRef.current += 1;
		setSettings(next);
		setSaved(false);
		return revisionRef.current;
	};

	const assignmentFor = (
		character: TtsCharacterCandidateView,
	): TtsVoiceConfig => {
		return (
			draft.characters.find((item) => item.entityId === character.entityId)
				?.config ?? DEFAULT_TTS_VOICE_CONFIG
		);
	};

	const updateCharacterVoice = (
		character: TtsCharacterCandidateView,
		config: TtsVoiceConfig,
	): void => {
		const rest = draft.characters.filter(
			(item) => item.entityId !== character.entityId,
		);
		const next: TtsVoiceAssignment = {
			entityId: character.entityId,
			characterName: character.name,
			config,
		};
		updateDraft({ ...draft, characters: [...rest, next] });
	};

	const previewVoice = (label: string, config: TtsVoiceConfig): void => {
		if (draft.mode === "browser") {
			if (typeof window === "undefined" || !("speechSynthesis" in window)) {
				toast("当前浏览器不支持系统语音合成");
				return;
			}
			window.speechSynthesis.cancel();
			const utterance = new SpeechSynthesisUtterance(`${label}试听朗读。`);
			utterance.lang = config.lang ?? "zh-CN";
			utterance.rate = config.rate;
			utterance.pitch = config.pitch;
			const matched = window.speechSynthesis
				.getVoices()
				.find(
					(voice) =>
						voice.voiceURI === config.voice || voice.name === config.voice,
				);
			if (matched !== undefined) utterance.voice = matched;
			window.speechSynthesis.speak(utterance);
			return;
		}
		void api
			.speakStoryTts(storyId, {
				text: `${label}试听朗读。`,
				voiceOverride: config,
			})
			.then((blob) => {
				const url = URL.createObjectURL(blob);
				const audio = new Audio(url);
				const cleanup = () => URL.revokeObjectURL(url);
				audio.onended = cleanup;
				audio.onerror = cleanup;
				void audio.play();
			})
			.catch((error: unknown) => {
				toast(errorText(error));
			});
	};

	const save = (
		overrideSettings?: TtsStorySettings,
		overrideRevision?: number,
	): void => {
		const nextSettings = overrideSettings ?? settings;
		if (nextSettings === null) return;
		const seq = saveSeqRef.current + 1;
		saveSeqRef.current = seq;
		const targetRev = overrideRevision ?? revisionRef.current;
		setBusy(true);
		setSaveError(null);
		setSaved(false);
		void api
			.saveStoryTts(storyId, { settings: nextSettings })
			.then((updated) => {
				setCandidates(updated.characters);
				// 只在保存期间没有更新的本地编辑时回写服务端结果，避免自动保存返回覆盖用户刚选好的音色。
				if (revisionRef.current === targetRev) {
					setSettings(updated.settings);
					setSaved(true);
					toast("朗读设置已保存");
				}
			})
			.catch((error: unknown) => {
				if (saveSeqRef.current === seq) {
					setSaveError(error);
				}
			})
			.finally(() => {
				if (saveSeqRef.current === seq) {
					setBusy(false);
				}
			});
	};

	return (
		<section
			className="director-section tts-settings-section"
			aria-label="逐段点击朗读"
			data-testid="tts-settings-section"
		>
			<header className="director-section-head">
				<h2>逐段点击朗读</h2>
				<span className="ledger-tag">
					{draft.enabled ? "已开启" : "默认关闭"}
				</span>
			</header>
			<ErrorNotice error={loadError} />
			{settings === null ? (
				loadError === null ? (
					<p className="muted">正在读取朗读设置…</p>
				) : null
			) : (
				<>
					<div className="dial">
						<div>
							<h3>逐段点击朗读（默认关闭）</h3>
							<p>
								开启后仅在故事正文每段旁显示点击朗读按钮，零主模型额外开销。
							</p>
						</div>
						<Sw
							label="逐段点击朗读"
							checked={draft.enabled}
							disabled={busy}
							onChange={(enabled) => {
								const next = { ...draft, enabled };
								const rev = updateDraft(next);
								save(next, rev);
							}}
						/>
					</div>

					<div className="dial">
						<div>
							<h3>朗读渠道</h3>
							<p>可选浏览器系统语音或兼容语音合成接口。</p>
						</div>
						<Seg
							label="朗读渠道"
							small
							value={draft.mode}
							options={[
								{ v: "browser", label: "浏览器语音" },
								{ v: "endpoint", label: "兼容语音接口" },
							]}
							onChange={(mode) => {
								updateDraft({ ...draft, mode });
							}}
						/>
					</div>

					{draft.mode === "endpoint" ? (
						<div className="tts-endpoint-grid">
							<label className="plan-field">
								<span>接口地址</span>
								<input
									type="text"
									placeholder="https://api.example.com/v1/audio/speech"
									value={draft.endpoint.baseUrl}
									onChange={(event) => {
										updateDraft({
											...draft,
											endpoint: {
												...draft.endpoint,
												baseUrl: event.target.value,
											},
										});
									}}
								/>
							</label>
							<label className="plan-field">
								<span>模型名</span>
								<input
									type="text"
									placeholder="tts-1"
									value={draft.endpoint.model}
									onChange={(event) => {
										updateDraft({
											...draft,
											endpoint: {
												...draft.endpoint,
												model: event.target.value,
											},
										});
									}}
								/>
							</label>
							<label className="plan-field">
								<span>密钥环境变量</span>
								<input
									type="text"
									placeholder="${TTS_API_KEY}"
									value={draft.endpoint.apiKeyRef}
									onChange={(event) => {
										updateDraft({
											...draft,
											endpoint: {
												...draft.endpoint,
												apiKeyRef: event.target.value,
											},
										});
									}}
								/>
							</label>
							<label className="plan-field">
								<span>音频格式</span>
								<select
									value={draft.endpoint.responseFormat}
									onChange={(event) => {
										updateDraft({
											...draft,
											endpoint: {
												...draft.endpoint,
												responseFormat: event.target.value as TtsResponseFormat,
											},
										});
									}}
								>
									{TTS_RESPONSE_FORMATS.map((fmt) => (
										<option key={fmt} value={fmt}>
											{fmt}
										</option>
									))}
								</select>
							</label>
							<label className="tts-checkbox">
								<input
									type="checkbox"
									checked={draft.endpoint.allowLocalhost}
									onChange={(event) => {
										updateDraft({
											...draft,
											endpoint: {
												...draft.endpoint,
												allowLocalhost: event.target.checked,
											},
										});
									}}
								/>
								<span>允许本机回环地址（如 127.0.0.1 / localhost）</span>
							</label>
						</div>
					) : null}

					<div className="tts-voice-list">
						<VoiceRow
							title="旁白（默认）"
							config={draft.narrator}
							voices={voices}
							mode={draft.mode}
							onChange={(narrator) => {
								updateDraft({ ...draft, narrator });
							}}
							onPreview={() => previewVoice("旁白", draft.narrator)}
						/>
						{candidates.map((char) => (
							<VoiceRow
								key={char.entityId}
								title={char.name}
								config={assignmentFor(char)}
								voices={voices}
								mode={draft.mode}
								onChange={(config) => updateCharacterVoice(char, config)}
								onPreview={() => previewVoice(char.name, assignmentFor(char))}
							/>
						))}
					</div>

					<ErrorNotice error={saveError} />
					<div className="plan-toolbar">
						<button type="button" onClick={() => save()} disabled={busy}>
							{busy ? "正在保存…" : "保存朗读设置"}
						</button>
						{saved ? <span className="ledger-tag">已保存</span> : null}
					</div>
				</>
			)}
		</section>
	);
}
