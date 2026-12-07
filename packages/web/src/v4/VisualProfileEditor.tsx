import type {
	StageExpressionsView,
	WritingEntry,
	WritingView,
} from "@dramaticer/protocol";
import { useRef, useState } from "react";
import { api } from "../api";
import { stageExpressionsApi } from "../api/stage-expressions-api";
import { StageExpressionPackSection } from "./StageExpressionPackSection";
import { VisualOutfitList } from "./VisualOutfitList";
import { VisualProfileList } from "./VisualProfileList";
import { VisualTagLibrary } from "./VisualTagLibrary";
import { Sw, errorText, sp, useLoad } from "./ui";
import { VisualField } from "./visual-profile-helpers";

export {
	buildExpressionImportRequest,
	encodeExpressionBytesToBase64,
	expressionEmotionLabel,
} from "./StageExpressionPackSection";

/** 设定页的视觉档案、服装、标签库、角色表情立绘、画面整理条目与导入。 */
export function VisualProfileEditor({
	storyId,
	initialExpressions = null,
}: {
	readonly storyId: string;
	readonly initialExpressions?: StageExpressionsView | null;
}) {
	const profilesLoad = useLoad(() => api.getVisualProfiles(storyId), [storyId]);
	const outfitsLoad = useLoad(
		() => api.getCharacterOutfits(storyId),
		[storyId],
	);
	const tagsLoad = useLoad(() => api.getStoryTagLibrary(storyId), [storyId]);
	const writingLoad = useLoad(
		() => api.get<WritingView>(sp(storyId, "/writing")),
		[storyId],
	);
	const expressionsLoad = useLoad(
		() => stageExpressionsApi.listStageExpressions(storyId),
		[storyId],
	);
	const [entryDraft, setEntryDraft] = useState<WritingEntry | null>(null);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [charactersFileName, setCharactersFileName] = useState<string | null>(
		null,
	);
	const [presetFileName, setPresetFileName] = useState<string | null>(null);
	const charactersInputRef = useRef<HTMLInputElement | null>(null);
	const presetInputRef = useRef<HTMLInputElement | null>(null);

	const reloadAll = (): void => {
		profilesLoad.reload();
		outfitsLoad.reload();
		tagsLoad.reload();
		writingLoad.reload();
		expressionsLoad.reload();
	};

	const run = async (
		work: () => Promise<unknown>,
		done: string,
	): Promise<boolean> => {
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			await work();
			setNotice(done);
			reloadAll();
			return true;
		} catch (value) {
			setError(errorText(value));
			return false;
		} finally {
			setBusy(false);
		}
	};

	const profiles = profilesLoad.data?.profiles ?? [];
	const outfits = outfitsLoad.data?.outfits ?? [];
	const allTags = tagsLoad.data?.entries ?? [];
	const storyTags = allTags.filter((entry) => entry.scope === "story");
	const globalTags = allTags.filter((entry) => entry.scope === "global");
	const allEntries = writingLoad.data?.entries ?? [];
	const organizerEntries = allEntries.filter(
		(entry) => entry.scope === "image_organizer",
	);
	const expressionsView = expressionsLoad.data ?? initialExpressions;

	const newOrganizerEntry = (): void => {
		setEntryDraft({
			id: `image-entry-${Date.now().toString(36)}`,
			name: "新整理条目",
			content: "",
			role: "system",
			placement: "after-history",
			depth: 0,
			order: allEntries.length,
			enabled: true,
			scope: "image_organizer",
		});
	};

	const saveOrganizerEntry = (): void => {
		if (entryDraft === null) return;
		const next = allEntries.some((entry) => entry.id === entryDraft.id)
			? allEntries.map((entry) =>
					entry.id === entryDraft.id ? entryDraft : entry,
				)
			: [...allEntries, entryDraft];
		void run(
			() => api.call("PUT", sp(storyId, "/writing/entries"), { entries: next }),
			`已保存画面整理条目：${entryDraft.name}`,
		).then((ok) => {
			if (ok) setEntryDraft(null);
		});
	};

	const importFile = async (file: File, kind: "characters" | "preset") => {
		setBusy(true);
		setError(null);
		setNotice(null);
		try {
			const data = JSON.parse(await file.text()) as unknown;
			const result = await api.importStoryImage(storyId, { kind, data });
			setNotice(
				kind === "characters"
					? `已导入 ${result.profiles} 个人物、${result.outfits} 套服装`
					: `已导入 ${result.tagEntries} 条标签、${result.writingEntries} 条画面整理条目`,
			);
			reloadAll();
		} catch (value) {
			setError(errorText(value));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="visual-profile-editor">
			<StageExpressionPackSection
				storyId={storyId}
				expressionsView={expressionsView}
				profileCharacters={profiles.map((item) => item.character)}
				busy={busy}
				onImported={reloadAll}
			/>

			<section className="director-section" aria-label="导入兼容文件">
				<header className="director-section-head">
					<h2>导入智绘姬</h2>
				</header>
				<p className="muted">支持角色/服装库与生图预设。</p>
				<div className="settings-grid">
					<VisualField label="智绘姬角色/服装 JSON">
						<div className="file-pick">
							<input
								ref={charactersInputRef}
								type="file"
								aria-label="智绘姬角色/服装 JSON"
								accept="application/json,.json"
								hidden
								disabled={busy}
								onChange={(event) => {
									const file = event.target.files?.[0];
									event.target.value = "";
									if (file !== undefined) {
										setCharactersFileName(file.name);
										void importFile(file, "characters");
									}
								}}
							/>
							<button
								type="button"
								className="btn sm"
								disabled={busy}
								onClick={() => charactersInputRef.current?.click()}
							>
								选择角色/服装 JSON
							</button>
							<span className="file-pick-name muted">
								{charactersFileName ?? "未选择文件"}
							</span>
						</div>
					</VisualField>
					<VisualField label="智绘姬生图预设 JSON">
						<div className="file-pick">
							<input
								ref={presetInputRef}
								type="file"
								aria-label="智绘姬生图预设 JSON"
								accept="application/json,.json"
								hidden
								disabled={busy}
								onChange={(event) => {
									const file = event.target.files?.[0];
									event.target.value = "";
									if (file !== undefined) {
										setPresetFileName(file.name);
										void importFile(file, "preset");
									}
								}}
							/>
							<button
								type="button"
								className="btn sm"
								disabled={busy}
								onClick={() => presetInputRef.current?.click()}
							>
								选择生图预设 JSON
							</button>
							<span className="file-pick-name muted">
								{presetFileName ?? "未选择文件"}
							</span>
						</div>
					</VisualField>
				</div>
				{notice === null ? null : <p className="ledger-tag">{notice}</p>}
				{error === null ? null : (
					<p className="v4err" role="alert">
						{error}
					</p>
				)}
			</section>

			<VisualProfileList
				storyId={storyId}
				profiles={profiles}
				busy={busy}
				run={run}
				onReload={reloadAll}
				onClearFeedback={() => {
					setNotice(null);
					setError(null);
				}}
			/>

			<VisualOutfitList
				storyId={storyId}
				defaultCharacter={profiles[0]?.character ?? ""}
				hasProfiles={profiles.length > 0}
				outfits={outfits}
				busy={busy}
				run={run}
			/>

			<VisualTagLibrary
				storyId={storyId}
				storyTags={storyTags}
				globalTagsCount={globalTags.length}
				busy={busy}
				run={run}
			/>

			<section className="director-section" aria-label="画面整理条目">
				<header className="director-section-head">
					<h2>画面整理条目</h2>
					<span className="ledger-tag">{organizerEntries.length} 条</span>
				</header>
				<p className="muted">只用于画面整理。</p>
				<div className="plan-toolbar">
					<button type="button" disabled={busy} onClick={newOrganizerEntry}>
						新增整理条目
					</button>
				</div>
				{organizerEntries.length === 0 ? (
					<p className="muted">还没有画面整理条目。</p>
				) : (
					<ul className="image-workflow-list">
						{organizerEntries.map((entry) => (
							<li
								className="image-workflow-card"
								key={entry.id}
								data-organizer={entry.name}
							>
								<div className="image-workflow-head">
									<strong>{entry.name}</strong>
									<Sw
										checked={entry.enabled}
										label={`启用整理条目 ${entry.name}`}
										onChange={(enabled) => {
											const next = allEntries.map((item) =>
												item.id === entry.id ? { ...item, enabled } : item,
											);
											void run(
												() =>
													api.call("PUT", sp(storyId, "/writing/entries"), {
														entries: next,
													}),
												enabled ? "已启用" : "已停用",
											);
										}}
									/>
								</div>
								<p className="ledger-meta">{entry.content}</p>
								<button
									type="button"
									className="btn sm"
									onClick={() => setEntryDraft(entry)}
								>
									编辑整理条目
								</button>
								{entryDraft?.id === entry.id ? (
									<div className="image-profile-editor">
										<VisualField label="标题">
											<input
												aria-label="整理条目标题"
												value={entryDraft.name}
												onChange={(event) =>
													setEntryDraft({
														...entryDraft,
														name: event.target.value,
													})
												}
											/>
										</VisualField>
										<VisualField label="内容">
											<textarea
												aria-label="整理条目内容"
												rows={4}
												value={entryDraft.content}
												onChange={(event) =>
													setEntryDraft({
														...entryDraft,
														content: event.target.value,
													})
												}
											/>
										</VisualField>
										<div className="plan-toolbar">
											<button
												type="button"
												disabled={busy}
												onClick={saveOrganizerEntry}
											>
												保存整理条目
											</button>
											<button type="button" onClick={() => setEntryDraft(null)}>
												取消
											</button>
										</div>
									</div>
								) : null}
							</li>
						))}
					</ul>
				)}
				{entryDraft !== null &&
				!organizerEntries.some((entry) => entry.id === entryDraft.id) ? (
					<div className="image-profile-editor">
						<VisualField label="标题">
							<input
								aria-label="新整理条目标题"
								value={entryDraft.name}
								onChange={(event) =>
									setEntryDraft({ ...entryDraft, name: event.target.value })
								}
							/>
						</VisualField>
						<VisualField label="内容">
							<textarea
								aria-label="新整理条目内容"
								rows={4}
								value={entryDraft.content}
								onChange={(event) =>
									setEntryDraft({
										...entryDraft,
										content: event.target.value,
									})
								}
							/>
						</VisualField>
						<div className="plan-toolbar">
							<button
								type="button"
								disabled={busy}
								onClick={saveOrganizerEntry}
							>
								保存整理条目
							</button>
							<button type="button" onClick={() => setEntryDraft(null)}>
								取消
							</button>
						</div>
					</div>
				) : null}
			</section>
		</div>
	);
}
