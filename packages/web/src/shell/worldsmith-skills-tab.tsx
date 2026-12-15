import type {
	SkillAudienceDto,
	WorldsmithSkillDraft,
} from "@dramaticer/protocol";
import { type ChangeEvent, useState } from "react";
import { api } from "../api";
import { errorText } from "../lib/ui-helpers";
import { NEXT_TESTIDS } from "./testids";
import type { DraftTabProps } from "./worldsmith-codex-tabs";
import { TagListInput } from "./worldsmith-tag-input";

const AUDIENCE_LABEL: Readonly<Record<SkillAudienceDto, string>> = {
	writer: "写手用",
	auditor: "后台审计用",
	both: "写手与审计共用",
};

export function SkillsTab({
	draft,
	disabled,
	makeKey,
	onChange,
	onSkillImported,
}: DraftTabProps & {
	readonly onSkillImported?: (skill: WorldsmithSkillDraft) => void;
}) {
	const [importing, setImporting] = useState(false);
	const [importError, setImportError] = useState<string | null>(null);

	const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (file === undefined) return;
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

	const patchSkill = (index: number, patch: Partial<WorldsmithSkillDraft>) => {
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
					<label className="next-btn next-btn-ghost ws-skill-file-label">
						导入 SKILL.md
						<input
							type="file"
							accept=".md,.markdown,text/markdown"
							disabled={disabled || importing}
							data-testid={NEXT_TESTIDS.worldsmithSkillFileInput}
							onChange={(event) => void handleFile(event)}
						/>
					</label>
					<button
						type="button"
						className="next-btn next-btn-ghost"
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
			<p className="next-muted">
				写手用技能会在写作上下文生效；后台审计用技能与禁用词仅用于后台检查与审计工具。
			</p>
			{importError === null ? null : (
				<p className="ws-warn-hint">{importError}</p>
			)}
			{draft.skills.length === 0 ? (
				<p className="next-muted">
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
										onChange={(event) =>
											patchSkill(index, { enabled: event.target.checked })
										}
									/>{" "}
									启用
								</label>
								<button
									type="button"
									className="next-btn next-btn-ghost"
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
									onChange={(event) =>
										patchSkill(index, { name: event.target.value })
									}
								/>
							</label>
							<label className="ws-field">
								<span>受众归属</span>
								<select
									value={skill.audience}
									disabled={disabled}
									onChange={(event) =>
										patchSkill(index, {
											audience: event.target.value as SkillAudienceDto,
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
								onChange={(event) =>
									patchSkill(index, { description: event.target.value })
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
								onChange={(event) =>
									patchSkill(index, { content: event.target.value })
								}
							/>
						</label>
					</div>
				))
			)}
		</>
	);
}
