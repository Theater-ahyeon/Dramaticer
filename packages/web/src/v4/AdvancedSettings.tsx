import type {
	ChannelsView,
	StoryPluginsView,
	StorySettings,
} from "@dramaticer/protocol";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";
import { AdvancedModelForm } from "./AdvancedModelForm";
import {
	type DeepNumberKey,
	type DirectorFormDraft,
	type DirectorNumberKey,
	type FormFieldError,
	type SettingsFormDraft,
	buildSettingsDraft,
	describeSettingsPath,
	getTurnModeChoices,
	parseSettingsDraft,
	settingsErrorsFromFailure,
} from "./settings-form";

function Field({
	label,
	children,
}: {
	readonly label: string;
	readonly children: ReactNode;
}) {
	return (
		// biome-ignore lint/a11y/noLabelWithoutControl: label 直接包住调用方传入的输入控件
		<label className="plan-field">
			<span>{label}</span>
			{children}
		</label>
	);
}

/** 本故事设置的「高级」分页：模型参数、历史块、导演参数与上下文模板。 */
export function AdvancedSettings({ storyId }: { readonly storyId: string }) {
	const [settings, setSettings] = useState<StorySettings | null>(null);
	const [channels, setChannels] = useState<ChannelsView | null>(null);
	const [plugins, setPlugins] = useState<StoryPluginsView | null>(null);
	const [draft, setDraft] = useState<SettingsFormDraft | null>(null);
	const [loadError, setLoadError] = useState<unknown>(null);
	const [settingsErrors, setSettingsErrors] = useState<
		readonly FormFieldError[]
	>([]);
	const [settingsBusy, setSettingsBusy] = useState(false);
	const [settingsSaved, setSettingsSaved] = useState(false);
	const requestRef = useRef(0);

	useEffect(() => {
		let active = true;
		requestRef.current += 1;
		setSettings(null);
		setChannels(null);
		setPlugins(null);
		setDraft(null);
		setLoadError(null);
		setSettingsErrors([]);
		setSettingsSaved(false);
		void (async () => {
			try {
				const [loadedSettings, loadedPlugins, loadedChannels] =
					await Promise.all([
						api.getSettings(storyId),
						api.getStoryPlugins(storyId).catch(() => null),
						api.getChannels(),
					]);
				if (!active) return;
				setSettings(loadedSettings);
				setChannels(loadedChannels);
				setPlugins(loadedPlugins);
				setDraft(buildSettingsDraft(loadedSettings));
			} catch (error) {
				if (active) setLoadError(error);
			}
		})();
		return () => {
			active = false;
		};
	}, [storyId]);

	const planModeEnabled =
		plugins?.plugins.some(
			(item) => item.id === "native.plan-mode" && item.enabled,
		) === true;
	const turnModeChoices = getTurnModeChoices(planModeEnabled);

	const reload = async (): Promise<void> => {
		const request = requestRef.current + 1;
		requestRef.current = request;
		const loadedSettings = await api.getSettings(storyId);
		if (requestRef.current !== request) return;
		setSettings(loadedSettings);
		setDraft(buildSettingsDraft(loadedSettings));
	};

	const updateDraft = (patch: Partial<SettingsFormDraft>): void => {
		setDraft((previous) =>
			previous === null ? previous : { ...previous, ...patch },
		);
		setSettingsSaved(false);
	};

	const updateDirector = (patch: Partial<DirectorFormDraft>): void => {
		setDraft((previous) =>
			previous === null
				? previous
				: { ...previous, director: { ...previous.director, ...patch } },
		);
		setSettingsSaved(false);
	};

	const setDirectorNumber = (key: DirectorNumberKey, value: string): void => {
		if (draft === null) return;
		updateDirector({ numbers: { ...draft.director.numbers, [key]: value } });
	};

	const setDeepNumber = (key: DeepNumberKey, value: string): void => {
		if (draft === null) return;
		updateDraft({ deep: { ...draft.deep, [key]: value } });
	};

	const saveSettings = (): void => {
		if (draft === null || settingsBusy) return;
		const parsed = parseSettingsDraft(draft);
		setSettingsErrors(parsed.errors);
		setSettingsSaved(false);
		if (parsed.errors.length > 0) return;
		setSettingsBusy(true);
		void api
			.updateSettings(storyId, parsed.update)
			.then(async () => {
				await reload();
				setSettingsSaved(true);
			})
			.catch((error: unknown) => {
				setSettingsErrors(settingsErrorsFromFailure(error));
			})
			.finally(() => {
				setSettingsBusy(false);
			});
	};

	return (
		<div className="settings-page">
			<header className="ledger-floor-head">
				<p className="ledger-meta">保存后下一轮生效。</p>
			</header>
			<ErrorNotice error={loadError} />
			{loadError !== null && settings === null ? (
				<button
					type="button"
					className="btn ghost sm"
					onClick={() => void reload().catch((error) => setLoadError(error))}
				>
					重试
				</button>
			) : settings === null || channels === null || draft === null ? (
				<p className="muted">正在读取故事设置…</p>
			) : (
				<>
					<AdvancedModelForm
						draft={draft}
						channels={channels}
						settingsBusy={settingsBusy}
						onUpdateDraft={updateDraft}
						onUpdateDirector={updateDirector}
						onSetDeepNumber={setDeepNumber}
						onSetDirectorNumber={setDirectorNumber}
					/>
					<section className="director-section" aria-label="实验">
						<header className="director-section-head">
							<h2>实验</h2>
							<span className="ledger-tag">只在你自己选择时生效</span>
						</header>
						<div className="settings-grid">
							<Field label="写法">
								<select
									value={
										!planModeEnabled && draft.turnMode === "plan"
											? "fast"
											: draft.turnMode
									}
									onChange={(event) =>
										updateDraft({
											turnMode: event.target
												.value as SettingsFormDraft["turnMode"],
										})
									}
									disabled={settingsBusy}
								>
									{turnModeChoices.map((choice) => (
										<option key={choice.value} value={choice.value}>
											{choice.label}
										</option>
									))}
								</select>
							</Field>
						</div>
						<p className="muted">
							默认快速，仅影响本故事且只在手动切换时生效；也可在故事页输入台底栏随时切换。
						</p>
					</section>
					{settingsErrors.length > 0 ? (
						<ul className="settings-errors" role="alert">
							{settingsErrors.map((error, index) => (
								<li key={`${error.path}-${index}`}>
									{error.path.length === 0
										? error.message
										: `${describeSettingsPath(error.path)}：${error.message}`}
								</li>
							))}
						</ul>
					) : null}
					<div className="plan-toolbar">
						<button
							type="button"
							className="btn gold"
							onClick={saveSettings}
							disabled={settingsBusy}
						>
							{settingsBusy ? "正在保存…" : "保存故事设置"}
						</button>
						<button
							type="button"
							className="btn"
							onClick={() => {
								setDraft(buildSettingsDraft(settings));
								setSettingsErrors([]);
								setSettingsSaved(false);
							}}
							disabled={settingsBusy}
						>
							重置表单
						</button>
						{settingsSaved ? <span className="ledger-tag">已保存</span> : null}
					</div>
				</>
			)}
		</div>
	);
}
