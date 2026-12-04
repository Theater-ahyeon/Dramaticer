import type {
	ContextTemplateRecord,
	ImageWorkflowView,
	StorySettings,
	StoryTemplateView,
} from "@dramaticer/protocol";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";
import { AdvancedImageSection } from "./AdvancedImageSection";
import { AdvancedModelForm } from "./AdvancedModelForm";
import { AdvancedTemplateSection } from "./AdvancedTemplateSection";
import {
	type DeepNumberKey,
	type DirectorFormDraft,
	type DirectorNumberKey,
	type FormFieldError,
	type SettingsFormDraft,
	TURN_MODE_CHOICES,
	buildSettingsDraft,
	describeSettingsPath,
	parseSettingsDraft,
	settingsErrorsFromFailure,
} from "./settings-form";
import { type TemplateFormDraft, templateDraftFrom } from "./template-form";

const DEFAULT_TEMPLATE_NAME = "内置默认模板";

function normalizeDraft(
	settings: StorySettings,
	templateId: string,
): SettingsFormDraft {
	return buildSettingsDraft({
		...settings,
		templateId: templateId.length === 0 ? null : templateId,
	});
}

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
	const [draft, setDraft] = useState<SettingsFormDraft | null>(null);
	const [templates, setTemplates] = useState<readonly ContextTemplateRecord[]>(
		[],
	);
	const [imageWorkflows, setImageWorkflows] = useState<
		readonly ImageWorkflowView[]
	>([]);
	const [templateView, setTemplateView] = useState<StoryTemplateView | null>(
		null,
	);
	const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(
		null,
	);
	const [templateDraft, setTemplateDraft] = useState<TemplateFormDraft | null>(
		null,
	);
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
		setDraft(null);
		setTemplates([]);
		setTemplateView(null);
		setSelectedTemplateId(null);
		setTemplateDraft(null);
		setLoadError(null);
		setSettingsErrors([]);
		setSettingsSaved(false);
		void (async () => {
			try {
				const [loadedSettings, list, view, workflows] = await Promise.all([
					api.getSettings(storyId),
					api.listTemplates(),
					api.getStoryTemplate(storyId),
					api.getImageWorkflows(),
				]);
				if (!active) return;
				const templateId =
					view.source === "stored" ? (view.templateId ?? "") : "";
				const record = list.find((item) => item.id === templateId) ?? null;
				setSettings(loadedSettings);
				setDraft(normalizeDraft(loadedSettings, templateId));
				setTemplates(list);
				setTemplateView(view);
				setSelectedTemplateId(record?.id ?? null);
				setImageWorkflows(workflows.workflows);
				setTemplateDraft(
					templateDraftFrom(
						view.template,
						record?.name ?? DEFAULT_TEMPLATE_NAME,
					),
				);
			} catch (error) {
				if (active) setLoadError(error);
			}
		})();
		return () => {
			active = false;
		};
	}, [storyId]);

	const reload = async (): Promise<void> => {
		const request = requestRef.current + 1;
		requestRef.current = request;
		const [loadedSettings, list, view, workflows] = await Promise.all([
			api.getSettings(storyId),
			api.listTemplates(),
			api.getStoryTemplate(storyId),
			api.getImageWorkflows(),
		]);
		if (requestRef.current !== request) return;
		const templateId = view.source === "stored" ? (view.templateId ?? "") : "";
		const record = list.find((item) => item.id === templateId) ?? null;
		setSettings(loadedSettings);
		setDraft(normalizeDraft(loadedSettings, templateId));
		setTemplates(list);
		setTemplateView(view);
		setSelectedTemplateId(record?.id ?? null);
		setImageWorkflows(workflows.workflows);
		setTemplateDraft(
			templateDraftFrom(view.template, record?.name ?? DEFAULT_TEMPLATE_NAME),
		);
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

	const applyTemplateChoice = (): void => {
		if (draft === null || settingsBusy) return;
		setSettingsBusy(true);
		void api
			.updateSettings(storyId, {
				templateId: draft.templateId.length === 0 ? null : draft.templateId,
			})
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
			{settings === null || draft === null ? (
				<p className="muted">正在读取故事设置…</p>
			) : (
				<>
					<AdvancedModelForm
						draft={draft}
						settingsBusy={settingsBusy}
						onUpdateDraft={updateDraft}
						onUpdateDirector={updateDirector}
						onSetDeepNumber={setDeepNumber}
						onSetDirectorNumber={setDirectorNumber}
						imageSection={
							<AdvancedImageSection
								storyId={storyId}
								image={draft.image}
								imageWorkflows={imageWorkflows}
								settingsBusy={settingsBusy}
								onUpdateImage={(patch) =>
									updateDraft({ image: { ...draft.image, ...patch } })
								}
								onError={(error) =>
									setSettingsErrors(settingsErrorsFromFailure(error))
								}
							/>
						}
					/>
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
							onClick={saveSettings}
							disabled={settingsBusy}
						>
							{settingsBusy ? "正在保存…" : "保存故事设置"}
						</button>
						<button
							type="button"
							onClick={() => setDraft(buildSettingsDraft(settings))}
							disabled={settingsBusy}
						>
							重置表单
						</button>
						{settingsSaved ? <span className="ledger-tag">已保存</span> : null}
					</div>
					<AdvancedTemplateSection
						storyId={storyId}
						templateId={draft.templateId}
						templates={templates}
						templateView={templateView}
						selectedTemplateId={selectedTemplateId}
						templateDraft={templateDraft}
						settingsBusy={settingsBusy}
						onTemplateIdChange={(value) => updateDraft({ templateId: value })}
						onTemplateDraftChange={setTemplateDraft}
						onApplyTemplateChoice={applyTemplateChoice}
						onReload={reload}
					/>
					<section className="director-section" aria-label="实验">
						<header className="director-section-head">
							<h2>实验</h2>
							<span className="ledger-tag">只在你自己选择时生效</span>
						</header>
						<div className="settings-grid">
							<Field label="写法">
								<select
									value={draft.turnMode}
									onChange={(event) =>
										updateDraft({
											turnMode: event.target
												.value as SettingsFormDraft["turnMode"],
										})
									}
									disabled={settingsBusy}
								>
									{TURN_MODE_CHOICES.map((choice) => (
										<option key={choice.value} value={choice.value}>
											{choice.label}
										</option>
									))}
								</select>
							</Field>
						</div>
						<p className="muted">
							默认快速，仅影响本故事且只在手动切换时生效；也可在故事页输入台「⋯」里随时切换。
						</p>
					</section>
				</>
			)}
		</div>
	);
}
