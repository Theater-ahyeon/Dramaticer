import type {
	SkillAudienceDto,
	StorySkillMutationResponse,
	StorySkillView,
	StorySkillsListResponse,
} from "@dramaticer/protocol";
import { type ChangeEvent, useState } from "react";
import { api } from "../api";
import { ErrorNotice } from "../components/ErrorNotice";
import { Sw, TagListInput, errorText, useLoad, useToast } from "./ui";
import "./w0-wiring.css";

const AUDIENCE_LABELS: Readonly<Record<SkillAudienceDto, string>> = {
	writer: "写手用",
	auditor: "后台审计用",
	both: "写手与审计共用",
};

export function canSaveStorySkill(draft: StorySkillView): boolean {
	return draft.name.trim() !== "" && draft.description.trim() !== "";
}

function emptySkill(): StorySkillView {
	return {
		id: "",
		version: "1.0.0",
		name: "",
		description: "",
		audience: "writer",
		bannedWords: [],
		content: "",
		source: "manual",
		enabled: true,
		installedAt: "",
		updatedAt: "",
	};
}

/** 本故事的 SKILL.md 列表与编辑器，直接使用已有故事技能接口。 */
export function StorySkillsSection({ storyId }: { readonly storyId: string }) {
	const toast = useToast();
	const list = useLoad<StorySkillsListResponse>(
		() => api.listStorySkills(storyId),
		[storyId],
	);
	const [draft, setDraft] = useState<StorySkillView | null>(null);
	const [busy, setBusy] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [importing, setImporting] = useState(false);

	const applyMutation = (result: StorySkillMutationResponse): void => {
		setDraft(result.skill);
		void list.reload();
	};

	const save = async (): Promise<void> => {
		if (draft === null || busy) return;
		setBusy(true);
		try {
			const payload = {
				name: draft.name.trim(),
				description: draft.description.trim(),
				audience: draft.audience,
				bannedWords: draft.bannedWords,
				content: draft.content,
				enabled: draft.enabled,
			};
			const result =
				draft.id === ""
					? await api.installStorySkill(storyId, payload)
					: await api.updateStorySkill(storyId, draft.id, payload);
			applyMutation(result);
			toast(draft.id === "" ? "技能已安装" : "技能已保存");
		} catch (error: unknown) {
			toast(errorText(error));
		} finally {
			setBusy(false);
		}
	};

	const remove = async (): Promise<void> => {
		if (draft === null || draft.id === "" || busy) return;
		setBusy(true);
		try {
			const result = await api.deleteStorySkill(storyId, draft.id);
			setDraft(null);
			setConfirmDelete(false);
			void list.reload();
			toast(result.deleted ? "技能已删除" : "技能不存在");
		} catch (error: unknown) {
			toast(errorText(error));
		} finally {
			setBusy(false);
		}
	};

	const toggleEnabled = async (enabled: boolean): Promise<void> => {
		if (draft === null || draft.id === "" || busy) return;
		setBusy(true);
		try {
			const result = await api.updateStorySkill(storyId, draft.id, { enabled });
			applyMutation(result);
			toast(enabled ? "技能已启用" : "技能已停用");
		} catch (error: unknown) {
			toast(errorText(error));
		} finally {
			setBusy(false);
		}
	};

	const importMarkdown = async (
		event: ChangeEvent<HTMLInputElement>,
	): Promise<void> => {
		const file = event.target.files?.[0];
		event.target.value = "";
		if (file === undefined || busy) return;
		setImporting(true);
		try {
			const result = await api.installStorySkill(storyId, {
				markdown: await file.text(),
			});
			applyMutation(result);
			toast("SKILL.md 已安装");
		} catch (error: unknown) {
			toast(errorText(error));
		} finally {
			setImporting(false);
		}
	};

	const skills = list.data?.skills ?? [];

	return (
		<section
			id="prefs-anchor-skills"
			className="director-section w0-story-skills"
			aria-labelledby="w0-story-skills-title"
			data-testid="story-skills-section"
		>
			<header className="director-section-head">
				<div>
					<h2 id="w0-story-skills-title">故事技能</h2>
					<p className="muted">
						管理本故事的 SKILL.md，可编辑写作要求、适用范围与停用词。
					</p>
				</div>
				<div className="w0-settings-actions">
					<label className="btn ghost sm w0-file-button">
						{importing ? "正在导入…" : "导入 SKILL.md"}
						<input
							type="file"
							accept=".md,.markdown,text/markdown"
							hidden
							disabled={busy || importing}
							onChange={(event) => void importMarkdown(event)}
						/>
					</label>
					<button
						type="button"
						className="btn sm"
						disabled={busy}
						onClick={() => {
							setDraft(emptySkill());
							setConfirmDelete(false);
						}}
					>
						新建技能
					</button>
				</div>
			</header>
			<ErrorNotice error={list.error} />
			<div className="w0-settings-stack w0-skills-layout">
				<div
					className="w0-settings-scroll w0-skills-list"
					aria-label="本故事技能列表"
				>
					{list.loading && list.data === null ? (
						<p className="muted">正在读取技能…</p>
					) : skills.length === 0 ? (
						<p className="muted">尚未安装技能。</p>
					) : (
						skills.map((skill) => (
							<button
								type="button"
								key={skill.id}
								className="w0-skill-list-item"
								aria-pressed={draft?.id === skill.id}
								disabled={busy}
								onClick={() => {
									setDraft(skill);
									setConfirmDelete(false);
								}}
							>
								<strong>{skill.name}</strong>
								<span className="muted">{skill.id}</span>
								<span className="ledger-tag">
									{skill.enabled ? "已启用" : "已停用"}
								</span>
							</button>
						))
					)}
				</div>
				{draft === null ? (
					<div className="w0-skill-empty muted">
						选择技能查看内容，或新建、导入 SKILL.md。
					</div>
				) : (
					<div className="w0-settings-stack w0-skill-editor">
						<div className="w0-form-grid">
							<label className="plan-field">
								<span>名称</span>
								<input
									className="v4in"
									value={draft.name}
									disabled={busy}
									onChange={(event) =>
										setDraft({ ...draft, name: event.target.value })
									}
								/>
							</label>
							<label className="plan-field">
								<span>适用范围</span>
								<select
									value={draft.audience}
									disabled={busy}
									onChange={(event) =>
										setDraft({
											...draft,
											audience: event.target.value as SkillAudienceDto,
										})
									}
								>
									{Object.entries(AUDIENCE_LABELS).map(([value, label]) => (
										<option key={value} value={value}>
											{label}
										</option>
									))}
								</select>
							</label>
						</div>
						<label className="plan-field">
							<span>说明（必填）</span>
							<input
								className="v4in"
								value={draft.description}
								disabled={busy}
								onChange={(event) =>
									setDraft({ ...draft, description: event.target.value })
								}
							/>
						</label>
						<div className="plan-field">
							<span>停用词</span>
							<TagListInput
								value={draft.bannedWords}
								ariaLabel="停用词"
								disabled={busy}
								onCommit={(bannedWords) => setDraft({ ...draft, bannedWords })}
							/>
						</div>
						<label className="plan-field">
							<span>SKILL.md 内容</span>
							<textarea
								className="v4in w0-skill-content"
								rows={16}
								value={draft.content}
								disabled={busy}
								onChange={(event) =>
									setDraft({ ...draft, content: event.target.value })
								}
							/>
						</label>
						<div className="w0-settings-actions">
							<Sw
								label="启用技能"
								checked={draft.enabled}
								disabled={busy}
								onChange={(enabled) => {
									if (draft.id === "") setDraft({ ...draft, enabled });
									else void toggleEnabled(enabled);
								}}
							/>
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy || draft.content === ""}
								onClick={() => setDraft({ ...draft, content: "" })}
							>
								清空内容
							</button>
							<button
								type="button"
								className="btn ghost sm"
								disabled={busy}
								onClick={() => setDraft(null)}
							>
								关闭编辑
							</button>
							<button
								type="button"
								className="btn gold sm"
								disabled={busy || !canSaveStorySkill(draft)}
								onClick={() => void save()}
							>
								{busy ? "正在保存…" : "保存技能"}
							</button>
						</div>
						{draft.id !== "" ? (
							<div className="w0-settings-actions">
								{confirmDelete ? (
									<>
										<span className="ledger-warning">删除后无法恢复</span>
										<button
											type="button"
											className="btn ghost sm"
											disabled={busy}
											onClick={() => setConfirmDelete(false)}
										>
											取消
										</button>
										<button
											type="button"
											className="btn danger sm"
											disabled={busy}
											onClick={() => void remove()}
										>
											确认删除
										</button>
									</>
								) : (
									<button
										type="button"
										className="btn ghost sm"
										disabled={busy}
										onClick={() => setConfirmDelete(true)}
									>
										删除技能
									</button>
								)}
							</div>
						) : null}
					</div>
				)}
			</div>
		</section>
	);
}
