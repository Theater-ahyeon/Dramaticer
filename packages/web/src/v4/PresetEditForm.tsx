import { useState } from "react";
import {
	PRESET_SAMPLING_SPECS,
	type ParsedPresetModel,
	type PresetEditorDraft,
	type PresetValidationResult,
} from "./preset-editor-model";

const PROMPT_FILTERS = [
	["all", "全部"],
	["enabled", "已启用"],
	["disabled", "已停用"],
] as const;

export interface PresetEditFormProps {
	readonly model: ParsedPresetModel;
	readonly draft: PresetEditorDraft;
	readonly validation: PresetValidationResult;
	readonly dirty: boolean;
	readonly saving: boolean;
	readonly saveError: string | null;
	readonly saveNotice: string | null;
	readonly onChange: (next: PresetEditorDraft) => void;
	readonly onReset: () => void;
	readonly onSave: () => void;
}

/** 预设可视化编辑表单：核心采样参数校验与全部提示词条目逐条启停。 */
export function PresetEditForm({
	model,
	draft,
	validation,
	dirty,
	saving,
	saveError,
	saveNotice,
	onChange,
	onReset,
	onSave,
}: PresetEditFormProps) {
	const [promptFilter, setPromptFilter] = useState<
		"all" | "enabled" | "disabled"
	>("all");
	const [promptQuery, setPromptQuery] = useState("");

	const enabledCount = model.prompts.filter(
		(entry) => draft.promptEnabled[entry.entryKey] === true,
	).length;
	const needle = promptQuery.trim().toLowerCase();
	const filteredPrompts = model.prompts.filter((entry) => {
		const isOn = draft.promptEnabled[entry.entryKey] === true;
		if (
			(promptFilter === "enabled" && !isOn) ||
			(promptFilter === "disabled" && isOn)
		) {
			return false;
		}
		return (
			needle === "" ||
			entry.name.toLowerCase().includes(needle) ||
			(entry.identifier?.toLowerCase().includes(needle) ?? false) ||
			entry.content.toLowerCase().includes(needle)
		);
	});

	return (
		<>
			{saveError !== null ? (
				<div className="v4err" role="alert">
					{saveError}
				</div>
			) : null}

			<section>
				<h3>基础与采样参数</h3>
				<label className="preset-field">
					<span>预设名称</span>
					<input
						type="text"
						className="v4in"
						aria-label="预设名称"
						value={draft.name}
						disabled={saving}
						onChange={(e) => onChange({ ...draft, name: e.target.value })}
					/>
					{validation.nameError !== null ? (
						<span className="preset-field-err" role="alert">
							{validation.nameError}
						</span>
					) : null}
				</label>
				<div className="preset-sampling-grid">
					{PRESET_SAMPLING_SPECS.map((spec) => {
						const err = validation.fieldErrors[spec.key];
						return (
							<label key={spec.key} className="preset-field">
								<span>
									{spec.label} <small className="muted">({spec.hint})</small>
								</span>
								<input
									type="number"
									className="v4in"
									aria-label={spec.label}
									min={spec.min}
									max={spec.max}
									step={spec.step}
									placeholder="沿用默认"
									value={draft.sampling[spec.key]}
									disabled={saving}
									onChange={(e) =>
										onChange({
											...draft,
											sampling: {
												...draft.sampling,
												[spec.key]: e.target.value,
											},
										})
									}
								/>
								{err !== undefined ? (
									<span className="preset-field-err" role="alert">
										{err}
									</span>
								) : null}
							</label>
						);
					})}
				</div>
			</section>

			<section>
				<div className="preset-prompts-head">
					<h3>
						提示词条目（共 {model.prompts.length} 条 · 启用 {enabledCount}）
					</h3>
					<div className="preset-filter-row">
						{PROMPT_FILTERS.map(([value, label]) => (
							<button
								key={value}
								type="button"
								className="chip"
								aria-pressed={promptFilter === value}
								onClick={() => setPromptFilter(value)}
							>
								{label}
							</button>
						))}
					</div>
				</div>
				{model.prompts.length > 0 ? (
					<input
						type="search"
						className="v4in"
						aria-label="筛选提示词条目"
						placeholder="按名称或正文关键词筛选…"
						value={promptQuery}
						onChange={(e) => setPromptQuery(e.target.value)}
					/>
				) : null}
				{model.prompts.length === 0 ? (
					<p className="muted">
						该预设不包含可编辑的提示词条目列表，可调整上方采样参数并保存。
					</p>
				) : filteredPrompts.length === 0 ? (
					<p className="muted">没有符合筛选条件的提示词条目。</p>
				) : (
					<ul className="preset-prompt-list" aria-label="预设提示词条目列表">
						{filteredPrompts.map((entry) => {
							const isOn = draft.promptEnabled[entry.entryKey] === true;
							const snippet = entry.content
								.replace(/\s+/g, " ")
								.trim()
								.slice(0, 72);
							return (
								<li
									key={entry.entryKey}
									className="preset-prompt-item"
									data-enabled={isOn ? "true" : "false"}
								>
									<div className="preset-prompt-row">
										<label className="preset-prompt-toggle">
											<input
												type="checkbox"
												checked={isOn}
												disabled={saving}
												aria-label={`启用提示词：${entry.name}`}
												onChange={(e) =>
													onChange({
														...draft,
														promptEnabled: {
															...draft.promptEnabled,
															[entry.entryKey]: e.target.checked,
														},
													})
												}
											/>
											<strong>{entry.name}</strong>
										</label>
										{entry.role !== null ? (
											<span className="pill mute">{entry.role}</span>
										) : null}
									</div>
									<details className="preset-prompt-detail">
										<summary className="muted">
											{snippet || "（空内容条目）"}
										</summary>
										<pre className="preset-prompt-pre">
											{entry.content || "（空）"}
										</pre>
									</details>
								</li>
							);
						})}
					</ul>
				)}
			</section>

			<footer className="preset-drawer-foot">
				{saveNotice !== null ? (
					<output className="preset-status" data-testid="preset-save-notice">
						{saveNotice}
					</output>
				) : (
					<span className="muted">
						{dirty ? "有未保存修改" : "无未保存修改"}
					</span>
				)}
				<div className="preset-drawer-head-ops">
					<button
						type="button"
						className="btn ghost sm"
						disabled={!dirty || saving}
						onClick={onReset}
					>
						重置
					</button>
					<button
						type="button"
						className="btn gold sm"
						disabled={!dirty || !validation.valid || saving}
						onClick={onSave}
					>
						{saving ? "保存中…" : "保存修改"}
					</button>
				</div>
			</footer>
		</>
	);
}
