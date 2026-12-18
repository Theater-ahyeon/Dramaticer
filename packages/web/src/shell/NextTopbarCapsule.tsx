import type {
	ChannelsView,
	PersonaDto,
	StorySettings,
} from "@dramaticer/protocol";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { useOverlay } from "../lib/overlay-stack";
import { useToast } from "../lib/toast";
import { NEXT_TESTIDS } from "./testids";
import { useStoryPreset } from "./useStoryPreset";

export { NextTopbarCacheSlot } from "./NextTopbarCacheSlot";

export interface NextTopbarCapsuleProps {
	readonly storyId: string;
	readonly settings: StorySettings | null;
	readonly active?: boolean;
	readonly open?: boolean;
	readonly onOpenChange?: (open: boolean) => void;
	readonly renderTrigger?: boolean;
	readonly renderPopover?: boolean;
	readonly focusLimit?: boolean;
	readonly onBeforeOpen?: () => void;
	readonly onSettingsUpdated?: (next: StorySettings) => void;
}

function formatTemp(value: number | undefined): string {
	const num = typeof value === "number" && Number.isFinite(value) ? value : 0.8;
	return String(Number(num.toFixed(2)));
}

/** 顶栏聚合胶囊（严守单故事作用域）：仅修改当前故事的模型/采样/预设/人设，绝不篡改全局渠道配置。 */
export const NextTopbarCapsule = memo(function NextTopbarCapsule({
	storyId,
	settings,
	active = true,
	open: controlledOpen,
	onOpenChange,
	renderTrigger = true,
	renderPopover = true,
	focusLimit = false,
	onBeforeOpen,
	onSettingsUpdated,
}: NextTopbarCapsuleProps) {
	const toast = useToast();
	const [internalOpen, setInternalOpen] = useState(false);
	const isControlled = controlledOpen !== undefined;
	const ready = settings?.storyId === storyId;
	const open = ready && (isControlled ? controlledOpen : internalOpen);
	const [busy, setBusy] = useState(false);
	const [channels, setChannels] = useState<ChannelsView | null>(null);
	const preset = useStoryPreset(
		storyId,
		settings,
		active && renderPopover && open,
	);
	const [personas, setPersonas] = useState<readonly PersonaDto[]>([]);
	const [tempInput, setTempInput] = useState(() =>
		formatTemp(settings?.temperature),
	);
	const limitInput = useRef<HTMLInputElement>(null);
	useEffect(() => {
		if (active && open && renderPopover && focusLimit)
			limitInput.current?.focus();
	}, [active, open, renderPopover, focusLimit]);
	const [limitDraft, setLimitDraft] = useState<string | null>(null);
	const [follow, setFollow] = useState(
		settings?.followModelOutputLimit === true,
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
		if (!open || settings?.storyId !== storyId) return;
		setTempInput(formatTemp(settings.temperature));
		setLimitDraft(
			settings.adaptiveOutputLimit ? null : String(settings.maxTokens),
		);
		setFollow(settings.followModelOutputLimit === true);
	}, [
		open,
		storyId,
		settings?.storyId,
		settings?.temperature,
		settings?.maxTokens,
		settings?.followModelOutputLimit,
		settings?.adaptiveOutputLimit,
	]);

	useEffect(() => {
		if (!active || !renderPopover || !open) return;
		let cancelled = false;
		void Promise.allSettled([api.getChannels(), api.listPersonas()]).then(
			([chRes, perRes]) => {
				if (cancelled) return;
				if (chRes.status === "fulfilled") setChannels(chRes.value);
				if (perRes.status === "fulfilled") setPersonas(perRes.value.personas);
			},
		);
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
	const activeModelInfo = enabledModels.find(
		(m) => m.alias === activeModelAlias,
	);
	const outputCap = activeModelInfo?.maxTokens;
	const adaptive = settings?.adaptiveOutputLimit;
	const maxTokensInput = follow
		? String(outputCap ?? "")
		: (limitDraft ??
			String(
				adaptive
					? Math.min(adaptive, outputCap ?? adaptive)
					: (settings?.maxTokens ?? 4096),
			));
	const requested = Number(maxTokensInput);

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

	const handleSaveSampling = async () => {
		if (!storyId) return;
		const temperature = Number(tempInput);
		const maxTokens = Number(maxTokensInput);
		if (
			!tempInput.trim() ||
			!Number.isFinite(temperature) ||
			temperature < 0 ||
			temperature > 2
		) {
			toast("温度须在 0 到 2 之间");
			return;
		}
		if (!follow && (!Number.isSafeInteger(maxTokens) || maxTokens < 1)) {
			toast("最大输出须为正整数");
			return;
		}
		setBusy(true);
		try {
			const updated = await api.updateSettings(storyId, {
				temperature,
				...(follow
					? { followModelOutputLimit: true }
					: limitDraft !== null || settings?.followModelOutputLimit
						? { maxTokens }
						: {}),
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
		if (!storyId || !preset.selectedPresetId) return;
		setBusy(true);
		try {
			const applied = await preset.apply();
			onSettingsUpdated?.(applied.settings);
			toast(`已套用写作预设「${applied.name}」`);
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
					disabled={!ready}
					title={
						!ready
							? "故事设置尚未就绪"
							: [
									modelSummary,
									`温度 ${formatTemp(settings?.temperature)}`,
									personaSummary,
								].join(" · ")
					}
					data-testid={NEXT_TESTIDS.topbarCapsuleBtn}
					onClick={() => {
						if (!open) onBeforeOpen?.();
						setOpenState(!open);
					}}
				>
					模型与预设 ▾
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
							<strong>模型 · 采样与预设 · 人设（仅当前故事）</strong>
							<button
								type="button"
								className="next-btn next-btn-ghost"
								onClick={close}
							>
								关闭
							</button>
						</div>

						<label className="next-stack">
							<span className="next-muted">本故事写作模型</span>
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

						{activeModelInfo && activeModelInfo.channels.length > 0 ? (
							<div
								className="next-stack"
								data-testid={NEXT_TESTIDS.capsuleChannelReadonly}
							>
								<span className="next-muted">
									模型通道（只读）：{activeModelInfo.channels.join(" → ")}
								</span>
								<span className="next-muted">
									单故事配置不改动全局渠道；如需调整全局优先渠道，请前往「设置 →
									模型连接」。
								</span>
							</div>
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
								<span className="next-muted">最大输出（token）</span>
								<input
									type="number"
									ref={limitInput}
									min={1}
									step={1}
									className="next-input"
									disabled={busy}
									value={maxTokensInput}
									data-testid={NEXT_TESTIDS.capsuleMaxTokensInput}
									onChange={(e) => {
										setFollow(false);
										setLimitDraft(e.target.value);
									}}
								/>
							</label>
						</div>
						<label className="next-row">
							<input
								type="checkbox"
								checked={follow}
								disabled={busy}
								onChange={(e) => setFollow(e.target.checked)}
							/>
							跟随模型上限
						</label>
						{outputCap && Number.isSafeInteger(requested) && requested > 0 ? (
							<div className="next-row next-muted">
								<span>
									本轮最多请求 {Math.min(requested, outputCap)} token。
									{requested > outputCap
										? "已受模型上限约束，可在设置中调整写作主模型输出上限。"
										: follow
											? "切换模型时自动调整，手动填写可取消跟随。"
											: adaptive && limitDraft === null
												? "当前按思考档位自动设置。"
												: `模型上限为 ${outputCap}。`}
								</span>
							</div>
						) : null}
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
							{preset.retryButton}
							<div className="next-row">
								<select
									className="next-select"
									style={{ flex: 1, minWidth: 0 }}
									aria-label="写作预设"
									disabled={busy || !preset.available}
									value={preset.selectedPresetId}
									data-testid={NEXT_TESTIDS.capsulePresetSelect}
									onChange={(e) => preset.select(e.target.value)}
								>
									{preset.options}
								</select>
								<button
									type="button"
									className="next-btn next-btn-primary"
									disabled={busy || !preset.selectedPresetId}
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
