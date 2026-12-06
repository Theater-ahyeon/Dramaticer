import type {
	SkillAudienceDto,
	WorldsmithDraftView,
	WorldsmithSkillDraft,
} from "@dramaticer/protocol";
import { type ChangeEvent, useState } from "react";
import { api } from "../api";
import { TagListInput, errorText } from "./ui";

const AUDIENCE_LABEL: Readonly<Record<SkillAudienceDto, string>> = {
	writer: "写手用",
	auditor: "后台审计用",
	both: "写手与审计共用",
};

function splitList(raw: string): string[] {
	return raw
		.split(/[、,，\n]+/)
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

export function WorldsmithSkillTab({
	draft,
	disabled,
	onChange,
	onSkillImported,
	makeKey,
}: {
	readonly draft: WorldsmithDraftView;
	readonly disabled: boolean;
	readonly onChange: (next: WorldsmithDraftView) => void;
	readonly onSkillImported?: (skill: WorldsmithSkillDraft) => void;
	readonly makeKey: (prefix: string) => string;
}) {
	const [importing, setImporting] = useState(false);
	const [importError, setImportError] = useState<string | null>(null);

	const handleSkillFileChange = async (
		event: ChangeEvent<HTMLInputElement>,
	) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (!file) return;
		setImporting(true);
		setImportError(null);
		try {
			const text = await file.text();
			const { skill: parsed } = await api.parseSkillMarkdown({
				markdown: text,
				fallbackName: file.name,
			});
			const existingIndex = draft.skills.findIndex(
				(item) => item.id === parsed.id || item.name === parsed.name,
			);
			const nextSkills =
				existingIndex >= 0
					? draft.skills.map((item, idx) =>
							idx === existingIndex ? parsed : item,
						)
					: [...draft.skills, parsed];
			onChange({ ...draft, skills: nextSkills });
			onSkillImported?.(parsed);
		} catch (err) {
			setImportError(errorText(err));
		} finally {
			setImporting(false);
		}
	};

	const patchSkill = (
		index: number,
		patch: Partial<WorldsmithSkillDraft>,
	): void => {
		onChange({
			...draft,
			skills: draft.skills.map((item, i) =>
				i === index ? { ...item, ...patch } : item,
			),
		});
	};

	return (
		<>
			<div className="ws-section-head">
				<h3>故事技能与约束</h3>
				<div className="ws-topbar-actions">
					<label className="btn ghost ws-skill-file-label">
						导入 SKILL.md
						<input
							type="file"
							accept=".md,.markdown,text/markdown"
							disabled={disabled || importing}
							onChange={(e) => void handleSkillFileChange(e)}
						/>
					</label>
					<button
						type="button"
						className="btn ghost"
						disabled={disabled}
						onClick={() => {
							const next: WorldsmithSkillDraft = {
								id: makeKey("skill"),
								name: "新技能",
								description: "",
								audience: "writer",
								bannedWords: [],
								content: "",
								enabled: true,
							};
							onChange({ ...draft, skills: [...draft.skills, next] });
						}}
					>
						＋ 新增技能
					</button>
				</div>
			</div>
			<p className="ws-note">
				写手用技能会在写作上下文生效；后台审计用技能与禁用词仅用于后台检查与审计工具，不会注入写手模型的提示词。
			</p>
			{importError ? <p className="ws-warn-hint">{importError}</p> : null}
			{draft.skills.length === 0 ? (
				<p className="ws-note">
					尚未配置技能。可直接导入标准 SKILL.md 文件，或在对话中让向导生成。
				</p>
			) : (
				draft.skills.map((skill, index) => (
					<div key={skill.id} className="ws-card">
						<div className="ws-card-row">
							<div className="ws-topbar-actions">
								<strong>{skill.name || skill.id}</strong>
								<span
									className="ws-audience-pill"
									data-audience={skill.audience}
								>
									{AUDIENCE_LABEL[skill.audience]}
								</span>
							</div>
							<div className="ws-topbar-actions">
								<label>
									<input
										type="checkbox"
										checked={skill.enabled}
										disabled={disabled}
										onChange={(e) =>
											patchSkill(index, { enabled: e.target.checked })
										}
									/>{" "}
									启用
								</label>
								<button
									type="button"
									className="btn ghost"
									disabled={disabled}
									onClick={() =>
										onChange({
											...draft,
											skills: draft.skills.filter((_, i) => i !== index),
										})
									}
								>
									删除
								</button>
							</div>
						</div>
						<div className="ws-two-col">
							<label className="ws-field">
								<span>技能名称</span>
								<input
									value={skill.name}
									disabled={disabled}
									onChange={(e) => patchSkill(index, { name: e.target.value })}
								/>
							</label>
							<label className="ws-field">
								<span>受众归属</span>
								<select
									value={skill.audience}
									disabled={disabled}
									onChange={(e) =>
										patchSkill(index, {
											audience: e.target.value as SkillAudienceDto,
										})
									}
								>
									<option value="writer">写手用</option>
									<option value="auditor">后台审计用</option>
									<option value="both">写手与审计共用</option>
								</select>
							</label>
						</div>
						<label className="ws-field">
							<span>用途说明</span>
							<input
								value={skill.description}
								disabled={disabled}
								onChange={(e) =>
									patchSkill(index, { description: e.target.value })
								}
							/>
						</label>
						{/* biome-ignore lint/a11y/noLabelWithoutControl: TagListInput 内部渲染 input 控件 */}
						<label className="ws-field">
							<span>禁用词（仅审计侧生效，逗号或顿号分隔）</span>
							<TagListInput
								value={skill.bannedWords}
								disabled={disabled}
								placeholder="例如：系统提示, 突然觉醒"
								onCommit={(bannedWords) => patchSkill(index, { bannedWords })}
							/>
						</label>
						<label className="ws-field">
							<span>技能正文</span>
							<textarea
								value={skill.content}
								disabled={disabled}
								onChange={(e) => patchSkill(index, { content: e.target.value })}
							/>
						</label>
						{skill.name.trim().length === 0 ||
						skill.content.trim().length === 0 ? (
							<p className="ws-warn-hint">
								技能名称与技能正文均为必填，留空条目将在保存草案时被忽略。
							</p>
						) : null}
					</div>
				))
			)}
		</>
	);
}
