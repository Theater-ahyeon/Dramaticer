import type { TagLibraryEntry } from "@dramaticer/core";
import {
	TAG_LIBRARY_CATEGORIES,
	TAG_LIBRARY_CATEGORY_LABELS,
} from "@dramaticer/core/image-vocabulary";
import { useState } from "react";
import { api } from "../api";
import { Sw } from "./ui";
import {
	VisualField,
	type VisualRunFn,
	nowText,
	tagsToText,
	textToTags,
} from "./visual-profile-helpers";

export function VisualTagLibrary({
	storyId,
	storyTags,
	globalTagsCount,
	busy,
	run,
}: {
	readonly storyId: string;
	readonly storyTags: readonly TagLibraryEntry[];
	readonly globalTagsCount: number;
	readonly busy: boolean;
	readonly run: VisualRunFn;
}) {
	const [tagDraft, setTagDraft] = useState<TagLibraryEntry | null>(null);

	const newTag = (): void => {
		const now = nowText();
		setTagDraft({
			id: `tag-${Date.now().toString(36)}`,
			storyId,
			scope: "story",
			category: "action",
			name: "新标签",
			content: "",
			keywords: [],
			constant: false,
			enabled: true,
			priority: 0,
			createdAt: now,
			updatedAt: now,
		});
	};

	const saveTag = (): void => {
		if (tagDraft === null) return;
		const updated = { ...tagDraft, updatedAt: nowText() };
		const next = storyTags.some((entry) => entry.id === updated.id)
			? storyTags.map((entry) => (entry.id === updated.id ? updated : entry))
			: [...storyTags, updated];
		void run(
			() => api.saveStoryTagLibrary(storyId, next),
			`已保存标签：${updated.name}`,
		).then((ok) => {
			if (ok) setTagDraft(null);
		});
	};

	const toggleTag = (entry: TagLibraryEntry, enabled: boolean): void => {
		void run(
			() =>
				api.saveStoryTagLibrary(
					storyId,
					storyTags.map((item) =>
						item.id === entry.id ? { ...item, enabled } : item,
					),
				),
			enabled ? `已启用 ${entry.name}` : `已停用 ${entry.name}`,
		);
	};

	const deleteTag = (entry: TagLibraryEntry): void => {
		void run(
			() =>
				api.saveStoryTagLibrary(
					storyId,
					storyTags.filter((item) => item.id !== entry.id),
				),
			`已删除标签：${entry.name}`,
		).then((ok) => {
			if (ok) setTagDraft(null);
		});
	};

	return (
		<section className="director-section" aria-label="标签库">
			<header className="director-section-head">
				<h2>标签库</h2>
				<span className="ledger-tag">
					{storyTags.length} 条
					{globalTagsCount > 0 ? ` · 全局 ${globalTagsCount} 条` : ""}
				</span>
			</header>
			<div className="plan-toolbar">
				<button type="button" disabled={busy} onClick={newTag}>
					新增标签
				</button>
			</div>
			{storyTags.length === 0 ? (
				<p className="muted">还没有标签库条目。</p>
			) : (
				<ul className="image-workflow-list">
					{storyTags.map((entry) => (
						<li
							className="image-workflow-card"
							key={entry.id}
							data-tag={entry.name}
						>
							<div className="image-workflow-head">
								<strong>{entry.name}</strong>
								<span className="ledger-tag">
									{TAG_LIBRARY_CATEGORY_LABELS[entry.category]}
								</span>
								{entry.constant ? (
									<span className="ledger-tag">常驻</span>
								) : null}
								<Sw
									checked={entry.enabled}
									label={`启用标签 ${entry.name}`}
									onChange={(enabled) => toggleTag(entry, enabled)}
								/>
							</div>
							<p className="ledger-meta">{entry.content}</p>
							<p className="muted">
								触发词：{entry.keywords.join("、") || "无"} · 优先级：
								{entry.priority}
							</p>
							<button
								type="button"
								className="btn sm"
								onClick={() => setTagDraft(entry)}
							>
								编辑标签
							</button>
							{tagDraft?.id === entry.id ? (
								<div className="image-profile-editor">
									<div className="settings-grid">
										<VisualField label="分类">
											<select
												aria-label="标签分类"
												value={tagDraft.category}
												onChange={(event) =>
													setTagDraft({
														...tagDraft,
														category: event.target
															.value as TagLibraryEntry["category"],
													})
												}
											>
												{TAG_LIBRARY_CATEGORIES.map((category) => (
													<option key={category} value={category}>
														{TAG_LIBRARY_CATEGORY_LABELS[category]}
													</option>
												))}
											</select>
										</VisualField>
										<VisualField label="标题">
											<input
												aria-label="标签标题"
												value={tagDraft.name}
												onChange={(event) =>
													setTagDraft({
														...tagDraft,
														name: event.target.value,
													})
												}
											/>
										</VisualField>
										<VisualField label="标签内容">
											<textarea
												aria-label="标签内容"
												rows={3}
												value={tagDraft.content}
												onChange={(event) =>
													setTagDraft({
														...tagDraft,
														content: event.target.value,
													})
												}
											/>
										</VisualField>
										<VisualField label="触发词">
											<input
												aria-label="标签触发词"
												value={tagsToText(tagDraft.keywords)}
												onChange={(event) =>
													setTagDraft({
														...tagDraft,
														keywords: textToTags(event.target.value),
													})
												}
											/>
										</VisualField>
										<VisualField label="优先级">
											<input
												aria-label="标签优先级"
												type="number"
												value={tagDraft.priority}
												onChange={(event) =>
													setTagDraft({
														...tagDraft,
														priority: Math.trunc(
															Number(event.target.value) || 0,
														),
													})
												}
											/>
										</VisualField>
									</div>
									<div className="plan-toolbar">
										<span className="inline">
											<Sw
												checked={tagDraft.constant}
												label="常驻标签"
												onChange={(constant) =>
													setTagDraft({ ...tagDraft, constant })
												}
											/>
											常驻
										</span>
										<button type="button" disabled={busy} onClick={saveTag}>
											保存标签
										</button>
										<button
											type="button"
											disabled={busy}
											onClick={() => deleteTag(entry)}
										>
											删除标签
										</button>
										<button type="button" onClick={() => setTagDraft(null)}>
											取消
										</button>
									</div>
								</div>
							) : null}
						</li>
					))}
				</ul>
			)}
			{tagDraft !== null &&
			!storyTags.some((entry) => entry.id === tagDraft.id) ? (
				<div className="image-profile-editor">
					<div className="settings-grid">
						<VisualField label="分类">
							<select
								aria-label="新标签分类"
								value={tagDraft.category}
								onChange={(event) =>
									setTagDraft({
										...tagDraft,
										category: event.target.value as TagLibraryEntry["category"],
									})
								}
							>
								{TAG_LIBRARY_CATEGORIES.map((category) => (
									<option key={category} value={category}>
										{TAG_LIBRARY_CATEGORY_LABELS[category]}
									</option>
								))}
							</select>
						</VisualField>
						<VisualField label="标题">
							<input
								aria-label="新标签标题"
								value={tagDraft.name}
								onChange={(event) =>
									setTagDraft({ ...tagDraft, name: event.target.value })
								}
							/>
						</VisualField>
						<VisualField label="标签内容">
							<textarea
								aria-label="新标签内容"
								rows={3}
								value={tagDraft.content}
								onChange={(event) =>
									setTagDraft({ ...tagDraft, content: event.target.value })
								}
							/>
						</VisualField>
						<VisualField label="触发词">
							<input
								aria-label="新标签触发词"
								value={tagsToText(tagDraft.keywords)}
								onChange={(event) =>
									setTagDraft({
										...tagDraft,
										keywords: textToTags(event.target.value),
									})
								}
							/>
						</VisualField>
					</div>
					<div className="plan-toolbar">
						<button type="button" disabled={busy} onClick={saveTag}>
							保存标签
						</button>
						<button type="button" onClick={() => setTagDraft(null)}>
							取消
						</button>
					</div>
				</div>
			) : null}
		</section>
	);
}
