import type {
	WorldsmithAxiomDraft,
	WorldsmithDraftView,
	WorldsmithSkillDraft,
} from "@dramaticer/protocol";
import { useState } from "react";
import { PersonaPicker } from "./PersonaPicker";
import {
	WorldsmithCodexTab,
	WorldsmithThreadsTab,
} from "./WorldsmithCodexTabs";
import { WorldsmithSkillTab } from "./WorldsmithSkillTab";

export type WorldsmithDraftTab =
	| "story"
	| "axioms"
	| "codex"
	| "threads"
	| "skills";

const DRAFT_TABS: readonly {
	readonly id: WorldsmithDraftTab;
	readonly label: string;
}[] = [
	{ id: "story", label: "故事" },
	{ id: "axioms", label: "世界法则" },
	{ id: "codex", label: "角色与关系" },
	{ id: "threads", label: "伏笔与文风" },
	{ id: "skills", label: "技能" },
];

function makeKey(prefix: string): string {
	return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function WorldsmithDraftPanel({
	draft,
	disabled,
	onChange,
	onSkillImported,
}: {
	readonly draft: WorldsmithDraftView;
	readonly disabled: boolean;
	readonly onChange: (next: WorldsmithDraftView) => void;
	readonly onSkillImported?: (skill: WorldsmithSkillDraft) => void;
}) {
	const [tab, setTab] = useState<WorldsmithDraftTab>("story");

	return (
		<section className="ws-pane ws-draft-pane" aria-label="世界草案编辑区">
			<div className="ws-pane-head">
				<h2>世界草案</h2>
				<span className="ws-subtitle">
					法则 {draft.worldAxioms.length} · 角色 {draft.entities.length} · 技能{" "}
					{draft.skills.length}
				</span>
			</div>

			<div className="ws-draft-tabs" role="tablist" aria-label="草案分页">
				{DRAFT_TABS.map((item) => (
					<button
						key={item.id}
						type="button"
						role="tab"
						className="ws-tab-btn"
						aria-selected={tab === item.id}
						onClick={() => setTab(item.id)}
					>
						{item.label}
					</button>
				))}
			</div>

			<div className="ws-draft-body">
				{tab === "story" ? (
					<>
						<label className="ws-field">
							<span>故事标题</span>
							<input
								value={draft.title}
								disabled={disabled}
								onChange={(e) => onChange({ ...draft, title: e.target.value })}
							/>
						</label>
						<label className="ws-field">
							<span>故事简介</span>
							<textarea
								value={draft.summary}
								disabled={disabled}
								placeholder="概括舞台背景、核心冲突与基调"
								onChange={(e) =>
									onChange({ ...draft, summary: e.target.value })
								}
							/>
						</label>
						<label className="ws-field">
							<span>主角（关联角色花名册）</span>
							<select
								value={draft.protagonistKey ?? ""}
								disabled={disabled}
								onChange={(e) =>
									onChange({
										...draft,
										protagonistKey: e.target.value || null,
									})
								}
							>
								<option value="">暂未指定</option>
								{draft.entities.map((entity) => (
									<option key={entity.key} value={entity.key}>
										{entity.name}
									</option>
								))}
							</select>
						</label>
						<PersonaPicker
							value={{
								personaId: draft.personaId,
								personaText: draft.personaText,
							}}
							disabled={disabled}
							onChange={(next) =>
								onChange({
									...draft,
									personaId: next.personaId,
									personaText: next.personaText,
								})
							}
						/>
						<label className="ws-field">
							<span>开场白</span>
							<textarea
								value={draft.openingGreeting}
								disabled={disabled}
								placeholder="定稿创建故事时将作为第 1 楼开场白写入"
								onChange={(e) =>
									onChange({ ...draft, openingGreeting: e.target.value })
								}
							/>
						</label>
					</>
				) : null}

				{tab === "axioms" ? (
					<>
						<div className="ws-section-head">
							<h3>世界法则</h3>
							<button
								type="button"
								className="btn ghost"
								disabled={disabled}
								onClick={() => {
									const next: WorldsmithAxiomDraft = {
										key: makeKey("axiom"),
										title: "新法则",
										content: "",
										enabled: true,
									};
									onChange({
										...draft,
										worldAxioms: [...draft.worldAxioms, next],
									});
								}}
							>
								＋ 添加法则
							</button>
						</div>
						{draft.worldAxioms.length === 0 ? (
							<p className="ws-note">
								还没有世界法则，可以在左侧对话共创或点击右上角手动添加。
							</p>
						) : (
							draft.worldAxioms.map((axiom, index) => (
								<div key={axiom.key} className="ws-card">
									<div className="ws-card-row">
										<label className="ws-field" style={{ flex: 1 }}>
											<span>标题</span>
											<input
												value={axiom.title}
												disabled={disabled}
												onChange={(e) =>
													onChange({
														...draft,
														worldAxioms: draft.worldAxioms.map((item, i) =>
															i === index
																? { ...item, title: e.target.value }
																: item,
														),
													})
												}
											/>
										</label>
										<label>
											<input
												type="checkbox"
												checked={axiom.enabled}
												disabled={disabled}
												onChange={(e) =>
													onChange({
														...draft,
														worldAxioms: draft.worldAxioms.map((item, i) =>
															i === index
																? { ...item, enabled: e.target.checked }
																: item,
														),
													})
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
													worldAxioms: draft.worldAxioms.filter(
														(_, i) => i !== index,
													),
												})
											}
										>
											删除
										</button>
									</div>
									<label className="ws-field">
										<span>内容</span>
										<textarea
											value={axiom.content}
											disabled={disabled}
											onChange={(e) =>
												onChange({
													...draft,
													worldAxioms: draft.worldAxioms.map((item, i) =>
														i === index
															? { ...item, content: e.target.value }
															: item,
													),
												})
											}
										/>
									</label>
									{axiom.title.trim().length === 0 ||
									axiom.content.trim().length === 0 ? (
										<p className="ws-warn-hint">
											标题与内容均为必填，留空条目将在保存草案时被忽略。
										</p>
									) : null}
								</div>
							))
						)}
					</>
				) : null}

				{tab === "codex" ? (
					<WorldsmithCodexTab
						draft={draft}
						disabled={disabled}
						onChange={onChange}
						makeKey={makeKey}
					/>
				) : null}

				{tab === "threads" ? (
					<WorldsmithThreadsTab
						draft={draft}
						disabled={disabled}
						onChange={onChange}
						makeKey={makeKey}
					/>
				) : null}

				{tab === "skills" ? (
					<WorldsmithSkillTab
						draft={draft}
						disabled={disabled}
						onChange={onChange}
						onSkillImported={onSkillImported}
						makeKey={makeKey}
					/>
				) : null}
			</div>
		</section>
	);
}
