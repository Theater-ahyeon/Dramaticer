import type { ChannelsView, PersonaDto } from "@dramaticer/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { personasApi } from "../api/personas-api";
import { useOverlayEscape } from "./overlay-stack";
import { buildWriterRoleUpdate } from "./play-header-model";
import type { Mode } from "./play-session-types";
import { getPlayTurnModeOptions } from "./turn-mode";
import { Seg, TLink, errorText, useToast } from "./ui";

export interface ActiveStoryPersonaInfo {
	readonly label: string;
	readonly activePersonaId: string | null;
	readonly isCustom: boolean;
}

/** 根据当前故事 `settings.persona` 与全局人设库解析展示名称与高亮状态。 */
export function resolveActiveStoryPersona(
	storyPersona: string | null | undefined,
	personas: readonly PersonaDto[],
	preferredId?: string | null,
): ActiveStoryPersonaInfo {
	const trimmed = storyPersona?.trim() ?? "";
	if (trimmed.length === 0) {
		return { label: "未指定人设", activePersonaId: null, isCustom: false };
	}
	if (preferredId !== null && preferredId !== undefined) {
		const preferred = personas.find(
			(item) => item.id === preferredId && item.description.trim() === trimmed,
		);
		if (preferred !== undefined) {
			return {
				label: preferred.name,
				activePersonaId: preferred.id,
				isCustom: false,
			};
		}
	}
	const matched = personas.find((item) => item.description.trim() === trimmed);
	if (matched !== undefined) {
		return {
			label: matched.name,
			activePersonaId: matched.id,
			isCustom: false,
		};
	}
	const normalized = trimmed.replace(/\s+/g, " ");
	const snippet = normalized.slice(0, 14);
	return {
		label: `自定义：${snippet}${normalized.length > 14 ? "…" : ""}`,
		activePersonaId: null,
		isCustom: true,
	};
}

/**
 * 故事顶栏统一回合配置浮层（[模型 · 写法 ▾]）：
 * 同浮层就地切换写作模型、写法（快速/规划/深度，守 I6 纯手动）与主角人设，绝不跳离故事正文。
 */
export function TurnConfigPopover({
	open,
	storyId,
	mode,
	planModeEnabled = false,
	busy,
	onClose,
	onChangeMode,
	onModelSwitched,
	onReloadStory,
}: {
	readonly open: boolean;
	readonly storyId: string;
	readonly mode: Mode;
	readonly planModeEnabled?: boolean;
	readonly busy: boolean;
	readonly onClose: () => void;
	readonly onChangeMode?: (next: Mode) => void;
	readonly onModelSwitched: (label: string) => void;
	readonly onReloadStory: () => void;
}) {
	const toast = useToast();
	const [channelsView, setChannelsView] = useState<ChannelsView | null>(null);
	const [modelsLoading, setModelsLoading] = useState(false);
	const [modelsError, setModelsError] = useState<string | null>(null);
	const [switchingAlias, setSwitchingAlias] = useState<string | null>(null);

	const [personas, setPersonas] = useState<readonly PersonaDto[] | null>(null);
	const [defaultPersonaId, setDefaultPersonaId] = useState<string | null>(null);
	const [storyPersona, setStoryPersona] = useState<string | null | undefined>(
		undefined,
	);
	const [preferredPersonaId, setPreferredPersonaId] = useState<string | null>(
		null,
	);
	const [personaLoading, setPersonaLoading] = useState(false);
	const [personaError, setPersonaError] = useState<string | null>(null);
	const [switchingPersonaId, setSwitchingPersonaId] = useState<string | null>(
		null,
	);
	const personaLoadSeqRef = useRef(0);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时清零局部人设状态
	useEffect(() => {
		personaLoadSeqRef.current += 1;
		setStoryPersona(undefined);
		setPreferredPersonaId(null);
		setPersonaError(null);
	}, [storyId]);

	const loadChannels = useCallback(() => {
		setModelsLoading(true);
		setModelsError(null);
		void api
			.getChannels()
			.then((view) => setChannelsView(view))
			.catch((error: unknown) => setModelsError(errorText(error)))
			.finally(() => setModelsLoading(false));
	}, []);

	const loadPersonas = useCallback(() => {
		const seq = ++personaLoadSeqRef.current;
		setPersonaLoading(true);
		setPersonaError(null);
		void Promise.all([personasApi.listPersonas(), api.getSettings(storyId)])
			.then(([listRes, settings]) => {
				if (personaLoadSeqRef.current !== seq) return;
				setPersonas(listRes.personas);
				setDefaultPersonaId(listRes.defaultPersonaId ?? null);
				setStoryPersona(settings.persona);
			})
			.catch((error: unknown) => {
				if (personaLoadSeqRef.current !== seq) return;
				setPersonaError(errorText(error));
			})
			.finally(() => {
				if (personaLoadSeqRef.current !== seq) return;
				setPersonaLoading(false);
			});
	}, [storyId]);

	useOverlayEscape("play-turn-config", open, onClose, "popover");

	useEffect(() => {
		if (!open) return;
		loadChannels();
		loadPersonas();
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as HTMLElement | null;
			if (
				target !== null &&
				target.closest(".head-status-wrap, .turn-config-pop") === null
			) {
				onClose();
			}
		};
		window.addEventListener("pointerdown", onPointerDown);
		return () => window.removeEventListener("pointerdown", onPointerDown);
	}, [open, loadChannels, loadPersonas, onClose]);

	if (!open) return null;

	const enabledModels = (channelsView?.models ?? []).filter((m) => m.enabled);
	const activePersonaInfo = resolveActiveStoryPersona(
		storyPersona,
		personas ?? [],
		preferredPersonaId,
	);
	const returnTo = encodeURIComponent(
		`/stories/${encodeURIComponent(storyId)}/play`,
	);

	const selectWriterModel = async (alias: string) => {
		if (channelsView === null || switchingAlias !== null) return;
		if (channelsView.roles.writer === alias) {
			onClose();
			return;
		}
		const request = buildWriterRoleUpdate(channelsView, alias);
		if (request === null) {
			toast("该模型当前不可用");
			return;
		}
		setSwitchingAlias(alias);
		try {
			const saved = await api.updateChannels(request);
			setChannelsView(saved);
			const chosen = saved.models.find((item) => item.alias === alias);
			onModelSwitched(chosen?.id ?? alias);
			onClose();
			toast(`正文模型已切换为 ${chosen?.id ?? alias}`);
		} catch (error) {
			toast(errorText(error));
		} finally {
			setSwitchingAlias(null);
		}
	};

	const selectStoryPersona = async (persona: PersonaDto | null) => {
		if (switchingPersonaId !== null) return;
		const nextPersonaText = persona === null ? null : persona.description;
		const currentTrimmed = storyPersona?.trim() ?? "";
		if (persona === null && currentTrimmed.length === 0) {
			onClose();
			return;
		}
		if (
			persona !== null &&
			currentTrimmed === persona.description.trim() &&
			(preferredPersonaId === null || preferredPersonaId === persona.id)
		) {
			onClose();
			return;
		}
		setSwitchingPersonaId(persona === null ? "__none__" : persona.id);
		try {
			const saved = await api.updateSettings(storyId, {
				persona: nextPersonaText,
			});
			setStoryPersona(saved.persona);
			setPreferredPersonaId(persona === null ? null : persona.id);
			onReloadStory();
			onClose();
			toast(
				persona === null
					? "已清空主角人设（下一楼生效）"
					: `主角人设已切换为「${persona.name}」（下一楼生效）`,
			);
		} catch (error) {
			toast(errorText(error));
		} finally {
			setSwitchingPersonaId(null);
		}
	};

	return (
		<section
			className="model-quick-pop turn-config-pop"
			data-testid="turn-config-popover"
			aria-label="本轮写法、模型与人设"
		>
			{onChangeMode !== undefined ? (
				<div className="turn-cfg-sec">
					<div className="model-quick-head">
						<strong>写法</strong>
						<span className="muted">手动切换</span>
					</div>
					<Seg<Mode>
						small
						label="写法"
						value={mode}
						onChange={(next) => {
							onChangeMode(next);
						}}
						options={getPlayTurnModeOptions(planModeEnabled)}
					/>
				</div>
			) : null}

			<div className="turn-cfg-sec">
				<div className="model-quick-head">
					<strong>正文写作模型</strong>
					{switchingAlias !== null ? (
						<span className="muted">切换中…</span>
					) : null}
				</div>
				{modelsLoading && channelsView === null ? (
					<p className="muted model-quick-empty">正在读取模型列表…</p>
				) : modelsError !== null ? (
					<div className="model-quick-err" role="alert">
						<span className="muted">{modelsError}</span>
						<button
							type="button"
							className="btn ghost sm"
							onClick={loadChannels}
						>
							重试
						</button>
					</div>
				) : enabledModels.length === 0 ? (
					<p className="muted model-quick-empty">
						还没有配置可用模型，请先前往模型设置。
					</p>
				) : (
					<div className="model-quick-list" aria-label="正文写作模型">
						{enabledModels.map((model) => {
							const isActive = channelsView?.roles.writer === model.alias;
							return (
								<button
									key={model.alias}
									type="button"
									aria-pressed={isActive}
									className={
										isActive ? "model-quick-item active" : "model-quick-item"
									}
									disabled={switchingAlias !== null || busy}
									onClick={() => void selectWriterModel(model.alias)}
								>
									<span className="model-quick-id">{model.id}</span>
									<span className="model-quick-meta">
										{model.alias !== model.id ? (
											<span>{model.alias}</span>
										) : null}
										{isActive ? <span aria-hidden="true">✓</span> : null}
									</span>
								</button>
							);
						})}
					</div>
				)}
				<div className="model-quick-foot">
					<TLink
						to={`/settings?returnTo=${returnTo}`}
						className="btn ghost sm"
						onClick={onClose}
					>
						管理模型渠道 →
					</TLink>
				</div>
			</div>

			<div className="turn-cfg-sec" data-testid="play-persona-switcher">
				<div className="model-quick-head">
					<strong>主角人设</strong>
					<span className="muted">
						{storyPersona === undefined && personaLoading
							? "读取中…"
							: activePersonaInfo.label}
					</span>
				</div>
				{personaLoading && personas === null ? (
					<p className="muted model-quick-empty">正在读取人设库…</p>
				) : personaError !== null ? (
					<div className="model-quick-err" role="alert">
						<span className="muted">{personaError}</span>
						<button
							type="button"
							className="btn ghost sm"
							onClick={loadPersonas}
						>
							重试
						</button>
					</div>
				) : (
					<div className="model-quick-list" aria-label="切换主角人设">
						<button
							type="button"
							aria-pressed={
								!activePersonaInfo.isCustom &&
								activePersonaInfo.activePersonaId === null
							}
							className={
								!activePersonaInfo.isCustom &&
								activePersonaInfo.activePersonaId === null
									? "model-quick-item active"
									: "model-quick-item"
							}
							disabled={switchingPersonaId !== null || busy}
							onClick={() => void selectStoryPersona(null)}
						>
							<span className="model-quick-id">不指定人设</span>
							{!activePersonaInfo.isCustom &&
							activePersonaInfo.activePersonaId === null ? (
								<span aria-hidden="true">✓</span>
							) : null}
						</button>
						{(personas ?? []).map((persona) => {
							const isActive = activePersonaInfo.activePersonaId === persona.id;
							return (
								<button
									key={persona.id}
									type="button"
									aria-pressed={isActive}
									className={
										isActive ? "model-quick-item active" : "model-quick-item"
									}
									disabled={switchingPersonaId !== null || busy}
									onClick={() => void selectStoryPersona(persona)}
								>
									<span className="model-quick-id">
										{persona.name}
										{defaultPersonaId === persona.id ? "（默认）" : ""}
									</span>
									{isActive ? <span aria-hidden="true">✓</span> : null}
								</button>
							);
						})}
					</div>
				)}
				<div className="model-quick-foot">
					<TLink
						to="/settings?section=personas"
						className="btn ghost sm"
						onClick={onClose}
					>
						管理人设库 →
					</TLink>
				</div>
			</div>
		</section>
	);
}
