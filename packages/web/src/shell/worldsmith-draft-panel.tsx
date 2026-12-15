import type {
	WorldsmithAxiomDraft,
	WorldsmithDraftView,
	WorldsmithSkillDraft,
} from "@dramaticer/protocol";
import { useState } from "react";
import {
	CodexTab,
	type DraftTabProps,
	ThreadsTab,
} from "./worldsmith-codex-tabs";
import { SkillsTab } from "./worldsmith-skills-tab";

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

export function WorldsmithDraftPanel({
	draft,
	disabled,
	makeKey,
	onChange,
	onSkillImported,
}: DraftTabProps & {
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
					<StoryTab draft={draft} disabled={disabled} onChange={onChange} />
				) : null}
				{tab === "axioms" ? (
					<AxiomsTab
						draft={draft}
						disabled={disabled}
						makeKey={makeKey}
						onChange={onChange}
					/>
				) : null}
				{tab === "codex" ? (
					<CodexTab
						draft={draft}
						disabled={disabled}
						makeKey={makeKey}
						onChange={onChange}
					/>
				) : null}
				{tab === "threads" ? (
					<ThreadsTab
						draft={draft}
						disabled={disabled}
						makeKey={makeKey}
						onChange={onChange}
					/>
				) : null}
				{tab === "skills" ? (
					<SkillsTab
						draft={draft}
						disabled={disabled}
						makeKey={makeKey}
						onChange={onChange}
						onSkillImported={onSkillImported}
					/>
				) : null}
			</div>
		</section>
	);
}

function StoryTab({
	draft,
	disabled,
	onChange,
}: {
	readonly draft: WorldsmithDraftView;
	readonly disabled: boolean;
	readonly onChange: (next: WorldsmithDraftView) => void;
}) {
	return (
		<>
			<label className="ws-field">
				<span>故事标题</span>
				<input
					value={draft.title}
					disabled={disabled}
					onChange={(event) =>
						onChange({ ...draft, title: event.target.value })
					}
				/>
			</label>
			<label className="ws-field">
				<span>故事简介</span>
				<textarea
					value={draft.summary}
					disabled={disabled}
					placeholder="概括舞台背景、核心冲突与基调"
					onChange={(event) =>
						onChange({ ...draft, summary: event.target.value })
					}
				/>
			</label>
			<label className="ws-field">
				<span>主角</span>
				<select
					value={draft.protagonistKey ?? ""}
					disabled={disabled}
					onChange={(event) =>
						onChange({ ...draft, protagonistKey: event.target.value || null })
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
			<label className="ws-field">
				<span>开场白</span>
				<textarea
					value={draft.openingGreeting}
					disabled={disabled}
					placeholder="定稿创建故事时将作为第 1 楼开场白写入"
					onChange={(event) =>
						onChange({ ...draft, openingGreeting: event.target.value })
					}
				/>
			</label>
		</>
	);
}

function AxiomsTab({ draft, disabled, makeKey, onChange }: DraftTabProps) {
	return (
		<>
			<div className="ws-section-head">
				<h3>世界法则</h3>
				<button
					type="button"
					className="next-btn next-btn-ghost"
					disabled={disabled}
					onClick={() => {
						const next: WorldsmithAxiomDraft = {
							key: makeKey("axiom"),
							title: "新法则",
							content: "",
							enabled: true,
						};
						onChange({ ...draft, worldAxioms: [...draft.worldAxioms, next] });
					}}
				>
					＋ 添加法则
				</button>
			</div>
			{draft.worldAxioms.length === 0 ? (
				<p className="next-muted">
					还没有世界法则，可以在左侧对话共创或点击上方手动添加。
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
									onChange={(event) =>
										onChange({
											...draft,
											worldAxioms: draft.worldAxioms.map((item, i) =>
												i === index
													? { ...item, title: event.target.value }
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
									onChange={(event) =>
										onChange({
											...draft,
											worldAxioms: draft.worldAxioms.map((item, i) =>
												i === index
													? { ...item, enabled: event.target.checked }
													: item,
											),
										})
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
								onChange={(event) =>
									onChange({
										...draft,
										worldAxioms: draft.worldAxioms.map((item, i) =>
											i === index
												? { ...item, content: event.target.value }
												: item,
										),
									})
								}
							/>
						</label>
					</div>
				))
			)}
		</>
	);
}
