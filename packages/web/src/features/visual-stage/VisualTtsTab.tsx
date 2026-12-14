import {
	DEFAULT_TTS_STORY_SETTINGS,
	DEFAULT_TTS_VOICE_CONFIG,
	type StoryPathNode,
	TTS_RESPONSE_FORMATS,
	type TtsAttributedParagraph,
	type TtsCharacterCandidateView,
	type TtsMode,
	type TtsResponseFormat,
	type TtsStorySettings,
	type TtsVoiceConfig,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { ErrorNotice } from "../../components/ErrorNotice";
import { useToast } from "../../lib/toast";
import {
	playAudioBlob,
	speakWithBrowserTts,
	stopAllBrowserTts,
} from "../../lib/tts-player";
import { VisualTtsMcpSettings } from "./VisualTtsMcpSettings";

export interface VisualTtsTabProps {
	readonly storyId: string;
	readonly nodes: readonly StoryPathNode[];
	readonly headNodeId: string | null;
}

export function VisualTtsTab({
	storyId,
	nodes,
	headNodeId,
}: VisualTtsTabProps) {
	const toast = useToast();
	const assistantNodes = useMemo(
		() => nodes.filter((n) => n.role === "assistant"),
		[nodes],
	);
	const defaultNodeId =
		(headNodeId && assistantNodes.some((n) => n.id === headNodeId)
			? headNodeId
			: assistantNodes.at(-1)?.id) ?? "";

	const [settings, setSettings] = useState<TtsStorySettings>(
		DEFAULT_TTS_STORY_SETTINGS,
	);
	const [characters, setCharacters] = useState<
		readonly TtsCharacterCandidateView[]
	>([]);
	const [selectedEntityId, setSelectedEntityId] = useState("");
	const [charVoiceInput, setCharVoiceInput] = useState("");
	const [charRateInput, setCharRateInput] = useState("1");
	const [targetNodeId, setTargetNodeId] = useState(defaultNodeId);
	const [paragraphs, setParagraphs] = useState<
		readonly TtsAttributedParagraph[]
	>([]);
	const [loading, setLoading] = useState(true);
	const [saving, setSaving] = useState(false);
	const [attributing, setAttributing] = useState(false);
	const [playingIndex, setPlayingIndex] = useState<number | null>(null);
	const [error, setError] = useState<unknown>(null);
	const abortRef = useRef<AbortController | null>(null);

	useEffect(() => {
		if (!targetNodeId && defaultNodeId) {
			setTargetNodeId(defaultNodeId);
		}
	}, [defaultNodeId, targetNodeId]);

	useEffect(() => {
		return () => {
			abortRef.current?.abort();
			stopAllBrowserTts();
		};
	}, []);

	const loadTts = useCallback(async () => {
		if (!storyId) return;
		setLoading(true);
		setError(null);
		try {
			const res = await api.getStoryTts(storyId);
			setSettings(res.settings);
			setCharacters(res.characters);
			setSelectedEntityId((prev) =>
				prev && res.characters.some((c) => c.entityId === prev)
					? prev
					: (res.characters[0]?.entityId ?? ""),
			);
		} catch (err) {
			setError(err);
		} finally {
			setLoading(false);
		}
	}, [storyId]);

	useEffect(() => {
		void loadTts();
	}, [loadTts]);

	const handleSaveSettings = async () => {
		setSaving(true);
		setError(null);
		try {
			const res = await api.saveStoryTts(storyId, { settings });
			setSettings(res.settings);
			toast("已保存多角色配音配置");
		} catch (err) {
			setError(err);
		} finally {
			setSaving(false);
		}
	};

	const handleBindCharacterVoice = () => {
		const target = characters.find((c) => c.entityId === selectedEntityId);
		const voice = charVoiceInput.trim();
		if (!target || !voice) return;
		const rateNum = Number.parseFloat(charRateInput);
		const rate =
			Number.isFinite(rateNum) && rateNum >= 0.5 && rateNum <= 2 ? rateNum : 1;
		setSettings((prev) => {
			const rest = prev.characters.filter(
				(c) => c.entityId !== target.entityId,
			);
			return {
				...prev,
				characters: [
					...rest,
					{
						entityId: target.entityId,
						characterName: target.name,
						config: { ...DEFAULT_TTS_VOICE_CONFIG, voice, rate },
					},
				],
			};
		});
		setCharVoiceInput("");
	};

	const handleAttributeFloor = async () => {
		if (!targetNodeId) {
			setError(new Error("请先选择需要发言归因的助手楼层"));
			return;
		}
		setAttributing(true);
		setError(null);
		try {
			const view = await api.attributeStoryTts(storyId, {
				nodeId: targetNodeId,
			});
			setParagraphs(view.paragraphs);
			toast(`已完成段落归因（共 ${view.paragraphs.length} 段）`);
		} catch (err) {
			setError(err);
		} finally {
			setAttributing(false);
		}
	};

	const resolveVoiceForParagraph = (
		para: TtsAttributedParagraph,
	): TtsVoiceConfig => {
		if (para.speakerKind === "character") {
			const hit =
				(para.entityId
					? settings.characters.find((c) => c.entityId === para.entityId)
					: undefined) ??
				settings.characters.find((c) => c.characterName === para.speakerName);
			if (hit) return hit.config;
		}
		return settings.narrator;
	};

	const playSingleParagraph = async (
		para: TtsAttributedParagraph,
		signal: AbortSignal,
	) => {
		if (settings.mode === "endpoint" || settings.mode === "mcp") {
			const blob = await api.speakStoryTts(
				storyId,
				{
					text: para.text,
					speakerKind: para.speakerKind,
					speakerName: para.speakerName,
					entityId: para.entityId,
				},
				signal,
			);
			await playAudioBlob(blob, signal);
			return;
		}
		await speakWithBrowserTts(
			para.text,
			resolveVoiceForParagraph(para),
			signal,
		);
	};

	const handlePlayParagraphs = async (
		list: readonly TtsAttributedParagraph[],
	) => {
		if (list.length === 0) return;
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		setError(null);
		try {
			for (const para of list) {
				if (controller.signal.aborted) break;
				setPlayingIndex(para.paragraphIndex);
				await playSingleParagraph(para, controller.signal);
			}
		} catch (err) {
			if (!controller.signal.aborted) {
				setError(err);
			}
		} finally {
			if (abortRef.current === controller) {
				abortRef.current = null;
				setPlayingIndex(null);
			}
		}
	};

	const handleStop = () => {
		abortRef.current?.abort();
		abortRef.current = null;
		stopAllBrowserTts();
		setPlayingIndex(null);
	};

	return (
		<div className="next-stack" data-testid="visual-stage-tts-panel">
			<ErrorNotice error={error} />

			{loading ? (
				<p className="next-muted">正在读取配音配置…</p>
			) : (
				<>
					<div className="next-card next-stack" style={{ padding: "10px" }}>
						<div
							className="next-row"
							style={{ justifyContent: "space-between" }}
						>
							<label className="next-row" style={{ cursor: "pointer" }}>
								<input
									type="checkbox"
									checked={settings.enabled}
									data-testid="visual-tts-enabled-check"
									onChange={(e) =>
										setSettings((prev) => ({
											...prev,
											enabled: e.target.checked,
										}))
									}
								/>
								<strong>启用多角色语音合成（TTS）</strong>
							</label>
							<button
								type="button"
								className="next-btn next-btn-primary"
								disabled={saving}
								data-testid="visual-tts-save-btn"
								onClick={() => void handleSaveSettings()}
							>
								{saving ? "保存中…" : "保存配音配置"}
							</button>
						</div>

						<div className="next-row">
							<label className="vs-field-label" style={{ width: "180px" }}>
								合成模式
								<select
									className="next-select"
									value={settings.mode}
									data-testid="visual-tts-mode-select"
									onChange={(e) =>
										setSettings((prev) => ({
											...prev,
											mode: e.target.value as TtsMode,
										}))
									}
								>
									<option value="browser">浏览器本地合成</option>
									<option value="endpoint">兼容语音接口（服务端代理）</option>
									<option value="mcp">MCP 语音服务</option>
								</select>
							</label>
							<label className="vs-field-label" style={{ flex: "1 1 160px" }}>
								旁白默认音色 ID
								<input
									type="text"
									className="next-input"
									value={settings.narrator.voice}
									placeholder="如 narrator-zh"
									data-testid="visual-tts-narrator-voice"
									onChange={(e) =>
										setSettings((prev) => ({
											...prev,
											narrator: { ...prev.narrator, voice: e.target.value },
										}))
									}
								/>
							</label>
						</div>

						{settings.mode === "mcp" ? (
							<VisualTtsMcpSettings
								settings={settings}
								onChange={setSettings}
								onError={setError}
							/>
						) : settings.mode === "endpoint" ? (
							<div className="next-stack">
								<div className="next-row">
									<label
										className="vs-field-label"
										style={{ flex: "1 1 200px" }}
									>
										接口地址（/v1/audio/speech）
										<input
											type="text"
											className="next-input"
											value={settings.endpoint.baseUrl}
											placeholder="http://127.0.0.1:9880/v1/audio/speech"
											data-testid="visual-tts-endpoint-url"
											onChange={(e) =>
												setSettings((prev) => ({
													...prev,
													endpoint: {
														...prev.endpoint,
														baseUrl: e.target.value,
													},
												}))
											}
										/>
									</label>
									<label className="vs-field-label" style={{ width: "130px" }}>
										模型 / 格式
										<select
											className="next-select"
											value={settings.endpoint.responseFormat}
											onChange={(e) =>
												setSettings((prev) => ({
													...prev,
													endpoint: {
														...prev.endpoint,
														responseFormat: e.target.value as TtsResponseFormat,
													},
												}))
											}
										>
											{TTS_RESPONSE_FORMATS.map((fmt) => (
												<option key={fmt} value={fmt}>
													{fmt}
												</option>
											))}
										</select>
									</label>
								</div>
								<div className="next-row">
									<label
										className="vs-field-label"
										style={{ flex: "1 1 140px" }}
									>
										密钥引用（仅支持 {"${ENV_VAR}"}）
										<input
											type="text"
											className="next-input"
											value={settings.endpoint.apiKeyRef}
											placeholder="${TTS_API_KEY}"
											onChange={(e) =>
												setSettings((prev) => ({
													...prev,
													endpoint: {
														...prev.endpoint,
														apiKeyRef: e.target.value,
													},
												}))
											}
										/>
									</label>
									<label className="next-row" style={{ cursor: "pointer" }}>
										<input
											type="checkbox"
											checked={settings.endpoint.allowLocalhost}
											data-testid="visual-tts-allow-localhost"
											onChange={(e) =>
												setSettings((prev) => ({
													...prev,
													endpoint: {
														...prev.endpoint,
														allowLocalhost: e.target.checked,
													},
												}))
											}
										/>
										<span>允许访问本机回环地址</span>
									</label>
								</div>
							</div>
						) : null}

						<div className="next-stack" style={{ gap: "6px" }}>
							<strong>分角色音色映射</strong>
							<div className="next-row">
								<select
									className="next-select"
									style={{ flex: "1 1 140px" }}
									aria-label="选择配音角色"
									value={selectedEntityId}
									data-testid="visual-tts-char-select"
									onChange={(e) => setSelectedEntityId(e.target.value)}
								>
									{characters.length === 0 ? (
										<option value="">暂无已登记角色实体</option>
									) : (
										characters.map((ch) => (
											<option key={ch.entityId} value={ch.entityId}>
												{ch.name}
											</option>
										))
									)}
								</select>
								<input
									type="text"
									className="next-input"
									style={{ flex: "1 1 140px" }}
									placeholder="音色 ID（如 voice-linwan）"
									aria-label="角色音色 ID"
									value={charVoiceInput}
									data-testid="visual-tts-char-voice-input"
									onChange={(e) => setCharVoiceInput(e.target.value)}
								/>
								<input
									type="number"
									step="0.1"
									min="0.5"
									max="2"
									className="next-input"
									style={{ width: "80px" }}
									aria-label="语速倍率"
									value={charRateInput}
									onChange={(e) => setCharRateInput(e.target.value)}
								/>
								<button
									type="button"
									className="next-btn"
									disabled={!selectedEntityId || !charVoiceInput.trim()}
									data-testid="visual-tts-char-bind-btn"
									onClick={handleBindCharacterVoice}
								>
									绑定角色音色
								</button>
							</div>
							{settings.characters.map((item) => (
								<div
									key={item.entityId}
									className="next-row"
									style={{ justifyContent: "space-between" }}
								>
									<span>
										{item.characterName} → {item.config.voice}（语速{" "}
										{item.config.rate}×）
									</span>
									<button
										type="button"
										className="next-btn next-btn-ghost"
										onClick={() =>
											setSettings((prev) => ({
												...prev,
												characters: prev.characters.filter(
													(c) => c.entityId !== item.entityId,
												),
											}))
										}
									>
										移除
									</button>
								</div>
							))}
						</div>
					</div>

					<div className="next-card next-stack" style={{ padding: "10px" }}>
						<strong>分段发言归因与语音合成朗读</strong>
						<div className="next-row">
							<select
								className="next-select"
								style={{ flex: "1 1 200px" }}
								aria-label="选择朗读楼层"
								value={targetNodeId}
								onChange={(e) => setTargetNodeId(e.target.value)}
							>
								{assistantNodes.length === 0 ? (
									<option value="">暂无可用助手楼层</option>
								) : (
									assistantNodes.map((n, idx) => (
										<option key={n.id} value={n.id}>
											第 {idx + 1} 叙事楼 · {n.raw.slice(0, 24)}
										</option>
									))
								)}
							</select>
							<button
								type="button"
								className="next-btn"
								disabled={attributing || !targetNodeId}
								data-testid="visual-tts-attribute-btn"
								onClick={() => void handleAttributeFloor()}
							>
								{attributing ? "归因中…" : "分析发言归因"}
							</button>
							<button
								type="button"
								className="next-btn next-btn-primary"
								disabled={paragraphs.length === 0 || playingIndex !== null}
								data-testid="visual-tts-play-all-btn"
								onClick={() => void handlePlayParagraphs(paragraphs)}
							>
								顺序朗读本楼
							</button>
							{playingIndex !== null ? (
								<button
									type="button"
									className="next-btn"
									data-testid="visual-tts-stop-btn"
									onClick={handleStop}
								>
									停止朗读
								</button>
							) : null}
						</div>

						{paragraphs.length > 0 ? (
							<div className="next-stack" data-testid="visual-tts-paragraphs">
								{paragraphs.map((para) => (
									<div
										key={para.paragraphIndex}
										className="next-card next-row"
										style={{ justifyContent: "space-between", padding: "8px" }}
									>
										<div className="next-stack" style={{ flex: 1, gap: "2px" }}>
											<div className="next-row">
												<span className="next-badge">
													#{para.paragraphIndex} · {para.speakerName}
												</span>
												{para.isDialogue ? (
													<span className="next-badge next-badge-accent">
														对白
													</span>
												) : null}
												{playingIndex === para.paragraphIndex ? (
													<span className="next-badge vs-status-ok">
														正在朗读…
													</span>
												) : null}
											</div>
											<span>{para.text}</span>
										</div>
										<button
											type="button"
											className="next-btn"
											data-testid={`visual-tts-speak-seg-${para.paragraphIndex}`}
											onClick={() => void handlePlayParagraphs([para])}
										>
											朗读本段
										</button>
									</div>
								))}
							</div>
						) : (
							<p className="next-muted">
								点击「分析发言归因」自动识别旁白与角色对白分段，并按角色音色真实合成朗读。
							</p>
						)}
					</div>
				</>
			)}
		</div>
	);
}
