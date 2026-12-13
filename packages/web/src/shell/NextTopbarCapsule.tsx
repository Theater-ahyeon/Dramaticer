import type {
	ChannelsView,
	PersonaDto,
	StorySettings,
	WritingPresetDto,
} from "@dramaticer/protocol";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { useOverlay } from "../lib/overlay-stack";
import { useToast } from "../lib/toast";
import {
	buildChannelsUpdatePayload,
	resolveChannelViewModels,
	toEditableChannels,
} from "./channels-helpers";
import { NEXT_TESTIDS } from "./testids";

export { NextTopbarCacheSlot } from "./NextTopbarCacheSlot";

export interface NextTopbarCapsuleProps {
	readonly storyId: string;
	readonly settings: StorySettings | null;
	readonly active?: boolean;
	readonly open?: boolean;
	readonly onOpenChange?: (open: boolean) => void;
	readonly renderTrigger?: boolean;
	readonly renderPopover?: boolean;
	readonly onBeforeOpen?: () => void;
	readonly onSettingsUpdated?: (next: StorySettings) => void;
}

function formatTemp(value: number | undefined): string {
	const num = typeof value === "number" && Number.isFinite(value) ? value : 0.8;
	return String(Number(num.toFixed(2)));
}

/** 顶栏聚合胶囊：模型与渠道 · 采样与预设 · 主角人设。 */
export const NextTopbarCapsule = memo(function NextTopbarCapsule({
	storyId,
	settings,
	active = true,
	open: controlledOpen,
	onOpenChange,
	renderTrigger = true,
	renderPopover = true,
	onBeforeOpen,
	onSettingsUpdated,
}: NextTopbarCapsuleProps) {
	const toast = useToast();
	const [internalOpen, setInternalOpen] = useState(false);
	const isControlled = controlledOpen !== undefined;
	const open = isControlled ? controlledOpen : internalOpen;
	const [busy, setBusy] = useState(false);
	const [channels, setChannels] = useState<ChannelsView | null>(null);
	const [presets, setPresets] = useState<readonly WritingPresetDto[]>([]);
	const [personas, setPersonas] = useState<readonly PersonaDto[]>([]);
	const [selectedPresetId, setSelectedPresetId] = useState("");
	const [tempInput, setTempInput] = useState(() =>
		formatTemp(settings?.temperature),
	);
	const [maxTokensInput, setMaxTokensInput] = useState(() =>
		String(settings?.maxTokens ?? 4096),
	);

	const setOpenState = useCallback(
		(next: boolean) => {
			if (!isControlled) setInternalOpen(next);
			onOpenChange?.(next);
		},
		[isControlled, onOpenChange],
	);

	const close = useCallback(() => setOpenState(false), [setOpenState]);

	useOverlay({
		id: "next-topbar-capsule",
		open: active && renderPopover && open,
		onClose: close,
		kind: "popover",
	});

	useEffect(() => {
		setTempInput(formatTemp(settings?.temperature));
		setMaxTokensInput(String(settings?.maxTokens ?? 4096));
	}, [settings?.temperature, settings?.maxTokens]);

	useEffect(() => {
		if (!active || !renderPopover || !open) return;
		let cancelled = false;
		void Promise.allSettled([
			api.getChannels(),
			api.listPresets(),
			api.listPersonas(),
		]).then(([chRes, preRes, perRes]) => {
			if (cancelled) return;
			if (chRes.status === "fulfilled") setChannels(chRes.value);
			if (preRes.status === "fulfilled") {
				setPresets(preRes.value.presets);
				setSelectedPresetId((prev) => {
					if (prev && preRes.value.presets.some((p) => p.id === prev)) {
						return prev;
					}
					const def =
						preRes.value.presets.find((p) => p.isDefault) ??
						preRes.value.presets[0];
					return def?.id ?? "";
				});
			}
			if (perRes.status === "fulfilled") setPersonas(perRes.value.personas);
		});
		return () => {
			cancelled = true;
		};
	}, [active, open, renderPopover]);

	const matchedPersona = useMemo(() => {
		const current = settings?.persona?.trim() ?? "";
		if (!current) return null;
		return personas.find((p) => p.description.trim() === current) ?? null;
	}, [personas, settings?.persona]);

	const enabledModels = useMemo(
		() => (channels?.models ?? []).filter((m) => m.enabled),
		[channels],
	);

	const activeModelAlias = settings?.model ?? channels?.roles.writer ?? null;
	const activeModelInfo = useMemo(
		() =>
			enabledModels.find((m) => m.alias === activeModelAlias) ??
			enabledModels[0] ??
			null,
		[enabledModels, activeModelAlias],
	);

	const modelSummary = settings?.model ?? channels?.roles.writer ?? "默认模型";
	const personaSummary = matchedPersona
		? matchedPersona.name
		: settings?.persona?.trim()
			? "自定义人设"
			: "默认人设";

	const handleModelChange = async (nextAlias: string) => {
		if (!storyId) return;
		setBusy(true);
		try {
			const updated = await api.updateSettings(storyId, {
				model: nextAlias.trim() || null,
			});
			onSettingsUpdated?.(updated);
			toast(
				nextAlias
					? `本故事模型已切换为「${nextAlias}」`
					: "已恢复跟随全局默认写作模型",
			);
		} catch (err) {
			toast(err instanceof Error ? err.message : "切换写作模型失败");
		} finally {
			setBusy(false);
		}
	};

	const handleChannelChange = async (nextChannelId: string) => {
		if (!channels || !activeModelInfo || !nextChannelId) return;
		setBusy(true);
		try {
			const resolved = resolveChannelViewModels(channels);
			const nextOrder = [
				nextChannelId,
				...resolved.fallbackOrder.filter((id) => id !== nextChannelId),
			];
			const payload = buildChannelsUpdatePayload({
				existing: channels,
				draftChannels: toEditableChannels(channels),
				primaryModelId: activeModelInfo.id,
				utilityModelId: resolved.utilityModelId || activeModelInfo.id,
				fallbackOrder: nextOrder,
			});
			const updated = await api.updateChannels(payload);
			setChannels(updated);
			toast(`已将优先渠道切换为「${nextChannelId}」`);
		} catch (err) {
			toast(err instanceof Error ? err.message : "切换渠道失败");
		} finally {
			setBusy(false);
		}
	};

	const handleSaveSampling = async () => {
		if (!storyId) return;
		const temperature = Number(tempInput);
		const maxTokens = Number.parseInt(maxTokensInput, 10);
		if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
			toast("温度须在 0 到 2 之间");
			return;
		}
		if (!Number.isInteger(maxTokens) || maxTokens < 1) {
			toast("最大输出须为正整数");
			return;
		}
		setBusy(true);
		try {
			const updated = await api.updateSettings(storyId, {
				temperature,
				maxTokens,
			});
			onSettingsUpdated?.(updated);
			toast("已保存本故事采样参数");
		} catch (err) {
			toast(err instanceof Error ? err.message : "保存采样参数失败");
		} finally {
			setBusy(false);
		}
	};

	const handleApplyPreset = async () => {
		if (!storyId || !selectedPresetId) return;
		setBusy(true);
		try {
			const detail = await api.getPreset(selectedPresetId);
			await api.applyStoryPreset(storyId, {
				preset: detail.rawJson,
				name: detail.name,
			});
			const refreshed = await api.getSettings(storyId);
			onSettingsUpdated?.(refreshed);
			toast(`已套用写作预设「${detail.name}」`);
		} catch (err) {
			toast(err instanceof Error ? err.message : "套用写作预设失败");
		} finally {
			setBusy(false);
		}
	};

	const handlePersonaChange = async (personaId: string) => {
		if (!storyId) return;
		const target = personas.find((p) => p.id === personaId) ?? null;
		const personaText = target ? target.description.trim() || null : null;
		setBusy(true);
		try {
			const updated = await api.updateSettings(storyId, {
				persona: personaText,
			});
			onSettingsUpdated?.(updated);
			toast(
				target ? `已切换主角人设为「${target.name}」` : "已清除本故事人设覆盖",
			);
		} catch (err) {
			toast(err instanceof Error ? err.message : "切换主角人设失败");
		} finally {
			setBusy(false);
		}
	};

	return (
		<>
			{renderTrigger ? (
				<button
					type="button"
					className={open ? "next-btn next-btn-primary" : "next-btn"}
					aria-haspopup="dialog"
					aria-expanded={open}
					data-testid={NEXT_TESTIDS.topbarCapsuleBtn}
					onClick={() => {
						if (!open) onBeforeOpen?.();
						setOpenState(!open);
					}}
				>
					{modelSummary} · 温度 {formatTemp(settings?.temperature)} ·{" "}
					{personaSummary} ▾
				</button>
			) : null}

			{renderPopover && open ? (
				<dialog
					open
					aria-label="故事运行配置"
					className="next-popover next-capsule-popover"
					data-overlay-open="1"
					data-testid={NEXT_TESTIDS.topbarCapsulePopover}
				>
					<div className="next-stack">
						<div
							className="next-row"
							style={{ justifyContent: "space-between" }}
						>
							<strong>模型 · 采样与预设 · 人设</strong>
							<button
								type="button"
								className="next-btn next-btn-ghost"
								onClick={close}
							>
								关闭
							</button>
						</div>

						<label className="next-stack">
							<span className="next-muted">写作模型</span>
							<select
								className="next-select"
								disabled={busy}
								value={settings?.model ?? ""}
								data-testid={NEXT_TESTIDS.capsuleModelSelect}
								onChange={(e) => void handleModelChange(e.target.value)}
							>
								<option value="">
									跟随全局默认（{channels?.roles.writer ?? "未配置"}）
								</option>
								{enabledModels.map((m) => (
									<option key={m.alias} value={m.alias}>
										{m.alias}（{m.id}）
									</option>
								))}
							</select>
						</label>

						{channels && channels.channels.length > 0 ? (
							<label className="next-stack">
								<span className="next-muted">优先渠道</span>
								<select
									className="next-select"
									disabled={busy || !activeModelInfo}
									value={activeModelInfo?.channels[0] ?? ""}
									data-testid={NEXT_TESTIDS.capsuleChannelSelect}
									onChange={(e) => void handleChannelChange(e.target.value)}
								>
									{channels.channels.map((ch) => (
										<option key={ch.id} value={ch.id}>
											{ch.id}（{ch.api}）
										</option>
									))}
								</select>
							</label>
						) : null}

						<div className="next-row">
							<label className="next-stack" style={{ flex: "1 1 110px" }}>
								<span className="next-muted">温度（0–2）</span>
								<input
									type="number"
									min={0}
									max={2}
									step={0.05}
									className="next-input"
									disabled={busy}
									value={tempInput}
									data-testid={NEXT_TESTIDS.capsuleTempInput}
									onChange={(e) => setTempInput(e.target.value)}
								/>
							</label>
							<label className="next-stack" style={{ flex: "1 1 110px" }}>
								<span className="next-muted">最大输出字元</span>
								<input
									type="number"
									min={64}
									max={32768}
									step={64}
									className="next-input"
									disabled={busy}
									value={maxTokensInput}
									data-testid={NEXT_TESTIDS.capsuleMaxTokensInput}
									onChange={(e) => setMaxTokensInput(e.target.value)}
								/>
							</label>
						</div>
						<button
							type="button"
							className="next-btn"
							disabled={busy}
							data-testid={NEXT_TESTIDS.capsuleSamplingSaveBtn}
							onClick={() => void handleSaveSampling()}
						>
							保存采样参数
						</button>

						<div className="next-stack">
							<span className="next-muted">写作预设</span>
							<div className="next-row">
								<select
									className="next-select"
									style={{ flex: 1 }}
									disabled={busy || presets.length === 0}
									value={selectedPresetId}
									data-testid={NEXT_TESTIDS.capsulePresetSelect}
									onChange={(e) => setSelectedPresetId(e.target.value)}
								>
									{presets.length === 0 ? (
										<option value="">暂无预设</option>
									) : (
										presets.map((p) => (
											<option key={p.id} value={p.id}>
												{p.isDefault ? "★ " : ""}
												{p.name}
											</option>
										))
									)}
								</select>
								<button
									type="button"
									className="next-btn next-btn-primary"
									disabled={busy || !selectedPresetId}
									data-testid={NEXT_TESTIDS.capsulePresetApplyBtn}
									onClick={() => void handleApplyPreset()}
								>
									套用预设
								</button>
							</div>
						</div>

						<label className="next-stack">
							<span className="next-muted">主角人设</span>
							<select
								className="next-select"
								disabled={busy}
								value={matchedPersona?.id ?? ""}
								data-testid={NEXT_TESTIDS.capsulePersonaSelect}
								onChange={(e) => void handlePersonaChange(e.target.value)}
							>
								<option value="">
									{settings?.persona?.trim()
										? "保留当前故事人设"
										: "未指定主角人设"}
								</option>
								{personas.map((p) => (
									<option key={p.id} value={p.id}>
										{p.name}
									</option>
								))}
							</select>
						</label>
					</div>
				</dialog>
			) : null}
		</>
	);
});
