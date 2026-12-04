import type {
	ContextTemplateRecord,
	StoryTemplateView,
} from "@dramaticer/protocol";
import { type ReactNode, useEffect, useState } from "react";
import { api } from "../api";
import { TemplateEditor } from "../components/settings/TemplateEditor";
import {
	type FormFieldError,
	settingsErrorsFromFailure,
} from "./settings-form";
import {
	type TemplateFormDraft,
	buildContextTemplate,
	templateDraftFrom,
	validateTemplateDraft,
} from "./template-form";

const DEFAULT_TEMPLATE_NAME = "内置默认模板";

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

export function AdvancedTemplateSection({
	storyId,
	templateId,
	templates,
	templateView,
	selectedTemplateId,
	templateDraft,
	settingsBusy,
	onTemplateIdChange,
	onTemplateDraftChange,
	onApplyTemplateChoice,
	onReload,
}: {
	readonly storyId: string;
	readonly templateId: string;
	readonly templates: readonly ContextTemplateRecord[];
	readonly templateView: StoryTemplateView | null;
	readonly selectedTemplateId: string | null;
	readonly templateDraft: TemplateFormDraft | null;
	readonly settingsBusy: boolean;
	readonly onTemplateIdChange: (value: string) => void;
	readonly onTemplateDraftChange: (next: TemplateFormDraft) => void;
	readonly onApplyTemplateChoice: () => void;
	readonly onReload: () => Promise<void>;
}) {
	const [copyName, setCopyName] = useState("");
	const [templateErrors, setTemplateErrors] = useState<
		readonly FormFieldError[]
	>([]);
	const [templateBusy, setTemplateBusy] = useState(false);
	const [templateSaved, setTemplateSaved] = useState(false);

	useEffect(() => {
		const record =
			templates.find((item) => item.id === selectedTemplateId) ?? null;
		setCopyName(`${record?.name ?? "默认模板"} 副本`);
	}, [selectedTemplateId, templates]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 仅在切换故事时清空保存提示，避免重载模板列表冲掉刚保存的提示
	useEffect(() => {
		setTemplateErrors([]);
		setTemplateSaved(false);
	}, [storyId]);

	const templateChoiceOptions = [
		{ value: "", label: DEFAULT_TEMPLATE_NAME },
		...templates.map((record) => ({ value: record.id, label: record.name })),
	];

	const updateTemplateDraft = (next: TemplateFormDraft): void => {
		onTemplateDraftChange(next);
		setTemplateSaved(false);
	};

	const saveTemplate = (): void => {
		if (templateDraft === null || selectedTemplateId === null || templateBusy) {
			return;
		}
		const errors = validateTemplateDraft(templateDraft);
		setTemplateErrors(errors);
		setTemplateSaved(false);
		if (errors.length > 0) return;
		setTemplateBusy(true);
		void api
			.updateTemplate(selectedTemplateId, {
				name: templateDraft.name,
				template: buildContextTemplate(templateDraft),
			})
			.then(async () => {
				await onReload();
				setTemplateSaved(true);
			})
			.catch((error: unknown) => {
				setTemplateErrors(settingsErrorsFromFailure(error));
			})
			.finally(() => {
				setTemplateBusy(false);
			});
	};

	const copyTemplate = (): void => {
		if (templateDraft === null || templateBusy) return;
		const name = copyName.trim();
		if (name.length === 0) {
			setTemplateErrors([{ path: "name", message: "新模板名称不能为空" }]);
			return;
		}
		const copy: TemplateFormDraft = { ...templateDraft, name };
		const errors = validateTemplateDraft(copy);
		setTemplateErrors(errors);
		if (errors.length > 0) return;
		setTemplateBusy(true);
		void api
			.createTemplate({ name, template: buildContextTemplate(copy) })
			.then(async (record) => {
				await api.updateSettings(storyId, { templateId: record.id });
				await onReload();
				setTemplateSaved(true);
			})
			.catch((error: unknown) => {
				setTemplateErrors(settingsErrorsFromFailure(error));
			})
			.finally(() => {
				setTemplateBusy(false);
			});
	};

	return (
		<section className="director-section" aria-label="上下文模板">
			<header className="director-section-head">
				<h2>上下文模板</h2>
				<span className="ledger-tag">
					{templateView?.source === "stored" ? "库里的模板" : "内置默认"}
				</span>
			</header>
			<div className="settings-grid">
				<Field label="故事使用的模板">
					<select
						value={templateId}
						onChange={(event) => onTemplateIdChange(event.target.value)}
						disabled={settingsBusy}
					>
						{templateChoiceOptions.map((choice) => (
							<option key={choice.value} value={choice.value}>
								{choice.label}
							</option>
						))}
					</select>
				</Field>
			</div>
			<div className="plan-toolbar">
				<button
					type="button"
					onClick={onApplyTemplateChoice}
					disabled={settingsBusy}
				>
					设为故事默认
				</button>
				<span className="muted">切换模板会立即重建下一回合的上下文。</span>
			</div>
			{templateDraft === null || templateView === null ? null : (
				<>
					<TemplateEditor
						draft={templateDraft}
						onChange={updateTemplateDraft}
						blockFormatSegment={templateView.blockFormatSegment}
						disabled={templateBusy}
					/>
					{templateErrors.length > 0 ? (
						<ul className="settings-errors" role="alert">
							{templateErrors.map((error, index) => (
								<li key={`${error.path}-${index}`}>
									{error.path.length === 0
										? error.message
										: `${error.path}：${error.message}`}
								</li>
							))}
						</ul>
					) : null}
					<div className="plan-field-row">
						<Field label="新模板名称（复制用）">
							<input
								type="text"
								value={copyName}
								onChange={(event) => setCopyName(event.target.value)}
								disabled={templateBusy}
							/>
						</Field>
					</div>
					<div className="plan-toolbar">
						<button
							type="button"
							onClick={saveTemplate}
							disabled={templateBusy || selectedTemplateId === null}
						>
							{templateBusy ? "正在保存…" : "保存模板"}
						</button>
						<button
							type="button"
							onClick={copyTemplate}
							disabled={templateBusy}
						>
							复制为新模板并设为默认
						</button>
						<button
							type="button"
							onClick={() =>
								updateTemplateDraft(
									templateDraftFrom(
										templateView.template,
										templates.find((record) => record.id === selectedTemplateId)
											?.name ?? DEFAULT_TEMPLATE_NAME,
									),
								)
							}
							disabled={templateBusy}
						>
							重置模板
						</button>
						{templateSaved ? <span className="ledger-tag">已保存</span> : null}
					</div>
					<p className="muted">内置模板不能直接保存，先复制。</p>
				</>
			)}
		</section>
	);
}
