import type {
	PromptPostProcessingMode,
	WritingPresetDto,
} from "@dramaticer/protocol";
import { useCallback, useMemo, useState } from "react";
import { NEXT_TESTIDS } from "../../lib/testids";
import { StoryBindBar } from "./StoryBindBar";
import { StudioDeleteConfirm } from "./StudioDeleteConfirm";
import {
	type PresetDraft,
	type PromptItem,
	SAMPLING_FIELDS,
	type SamplingDraft,
	emptyPreset,
	parsePresetJson,
	serializePresetJson,
} from "./preset-codec";
import { parseImportedPresets } from "./studio-import-parsers";
import {
	STUDIO_RESOURCE_KEYS,
	readErrorMessage,
	useStudioDeps,
	useStudioResource,
} from "./studio-store";

function InheritanceBadge({ set }: { readonly set: boolean }) {
	return (
		<span
			className={set ? "studio-badge studio-badge-accent" : "studio-badge"}
			title={set ? "由当前预设显式覆盖" : "留空时继承全局默认参数"}
		>
			{set ? "预设覆盖" : "默认继承"}
		</span>
	);
}

/** 预设与采样工作室：Prompt Manager（增删改 + 上下移与拖拽排序）与完整采样参数编辑。 */
export function PromptPresetStudio() {
	const { api, store } = useStudioDeps();
	const fetcher = useCallback(() => api.listPresets(), [api]);
	const res = useStudioResource(STUDIO_RESOURCE_KEYS.presets, fetcher);
	const presets = res.data?.presets ?? [];

	const [selectedStoryId, setSelectedStoryId] = useState("");
	const [scopeFilter, setScopeFilter] = useState("all");
	const [draft, setDraft] = useState<PresetDraft>(emptyPreset);
	const [presetOrigin, setPresetOrigin] = useState<[string, string] | null>(
		null,
	);
	const [activePromptId, setActivePromptId] = useState<string | null>("main");
	const [dragId, setDragId] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<{
		text: string;
		error?: boolean;
	} | null>(null);

	const visiblePresets = useMemo(
		() =>
			scopeFilter === "default" ? presets.filter((p) => p.isDefault) : presets,
		[presets, scopeFilter],
	);

	const activePrompt =
		draft.prompts.find((p) => p.identifier === activePromptId) ??
		draft.prompts[0] ??
		null;

	const selectPreset = async (preset: WritingPresetDto) => {
		setBusy(true);
		setNotice(null);
		try {
			const detail = await api.getPreset(preset.id);
			const next = parsePresetJson(
				detail.id,
				detail.name,
				detail.isDefault,
				detail.rawJson,
			);
			setDraft(next);
			setPresetOrigin([detail.id, detail.rawJson]);
			setActivePromptId(next.prompts[0]?.identifier ?? null);
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const movePrompt = (fromIndex: number, toIndex: number) => {
		if (
			fromIndex === toIndex ||
			toIndex < 0 ||
			toIndex >= draft.prompts.length
		) {
			return;
		}
		setDraft((prev) => {
			const next = [...prev.prompts];
			const [moved] = next.splice(fromIndex, 1);
			if (moved) next.splice(toIndex, 0, moved);
			return { ...prev, prompts: next };
		});
		setPresetOrigin(null);
	};

	const patchPrompt = (patch: Partial<PromptItem>) => {
		if (!activePrompt) return;
		setDraft((prev) => ({
			...prev,
			prompts: prev.prompts.map((p) =>
				p.identifier === activePrompt.identifier ? { ...p, ...patch } : p,
			),
		}));
		setPresetOrigin(null);
	};

	const patchSampling = (patch: Partial<SamplingDraft>) => {
		setDraft((prev) => ({ ...prev, sampling: { ...prev.sampling, ...patch } }));
		setPresetOrigin(null);
	};

	const handleSave = async () => {
		if (!draft.name.trim()) {
			setNotice({ text: "请填写预设名称", error: true });
			return;
		}
		setBusy(true);
		setNotice(null);
		try {
			const rawJson = serializePresetJson(draft);
			const saved =
				draft.id === null
					? await api.createPreset({
							name: draft.name.trim(),
							rawJson,
							isDefault: draft.isDefault,
						})
					: await api.updatePreset(draft.id, {
							name: draft.name.trim(),
							rawJson,
							isDefault: draft.isDefault,
						});
			setDraft((prev) => ({
				...prev,
				id: saved.id,
				isDefault: saved.isDefault,
			}));
			setPresetOrigin([saved.id, rawJson]);
			store.invalidate(STUDIO_RESOURCE_KEYS.presets, true);
			setNotice({ text: `已保存预设「${saved.name}」` });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleSetDefault = async () => {
		if (!draft.id) return;
		setBusy(true);
		try {
			const updated = await api.setDefaultPreset(draft.id, !draft.isDefault);
			setDraft((prev) => ({ ...prev, isDefault: updated.isDefault }));
			store.invalidate(STUDIO_RESOURCE_KEYS.presets, true);
			setNotice({
				text: updated.isDefault ? "已设为全局默认预设" : "已取消默认预设",
			});
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleDelete = async () => {
		if (!draft.id) return;
		setBusy(true);
		try {
			await api.deletePreset(draft.id);
			setDraft(emptyPreset());
			setPresetOrigin(null);
			store.invalidate(STUDIO_RESOURCE_KEYS.presets, true);
			setNotice({ text: "预设已删除" });
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleImport = async (file: File | null) => {
		if (!file) return;
		setBusy(true);
		setNotice(null);
		try {
			const incoming = parseImportedPresets(await file.text(), file.name);
			let lastCreated: WritingPresetDto | null = null;
			for (const item of incoming) {
				lastCreated = await api.createPreset(item);
			}
			store.invalidate(STUDIO_RESOURCE_KEYS.presets, true);
			if (lastCreated) {
				const detail = await api.getPreset(lastCreated.id);
				const next = parsePresetJson(
					detail.id,
					detail.name,
					detail.isDefault,
					detail.rawJson,
				);
				setDraft(next);
				setPresetOrigin([detail.id, detail.rawJson]);
				setActivePromptId(next.prompts[0]?.identifier ?? null);
			}
			setNotice({ text: `已导入 ${incoming.length} 个写作预设` });
		} catch (err) {
			setNotice({ text: `导入失败：${readErrorMessage(err)}`, error: true });
		} finally {
			setBusy(false);
		}
	};

	const handleBindToStory = async () => {
		if (!selectedStoryId) return;
		setBusy(true);
		setNotice(null);
		try {
			const name = draft.name.trim() || "未命名预设";
			const rawJson =
				presetOrigin?.[1] ?? serializePresetJson({ ...draft, name });
			const result = await api.applyStoryPreset(selectedStoryId, {
				preset: rawJson,
				name,
				presetLibraryId: presetOrigin?.[0] ?? null,
			});
			setNotice({
				text: `已绑定并应用到当前故事（导入 ${result.report.inHistory} 条写作条目）`,
			});
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="studio-split" data-testid="studio-presets">
			<section className="studio-card" aria-label="预设列表">
				<div className="studio-bar">
					<strong className="studio-bar-grow">写作预设库</strong>
					<label className="studio-btn">
						导入 JSON
						<input
							type="file"
							accept="application/json,.json"
							hidden
							disabled={busy}
							data-testid={NEXT_TESTIDS.studioPresetsImportInput}
							onChange={(e) => {
								const file = e.target.files?.[0] ?? null;
								e.target.value = "";
								void handleImport(file);
							}}
						/>
					</label>
					<button
						type="button"
						className="studio-btn studio-btn-primary"
						onClick={() => {
							setDraft(emptyPreset());
							setPresetOrigin(null);
							setActivePromptId("main");
							setNotice(null);
						}}
					>
						新建预设
					</button>
				</div>
				<div className="studio-list">
					{visiblePresets.length === 0 ? (
						<p className="studio-sub">
							{res.status === "loading" ? "加载中…" : "暂无预设"}
						</p>
					) : (
						visiblePresets.map((p) => (
							<button
								key={p.id}
								type="button"
								className="studio-item"
								data-active={draft.id === p.id ? "true" : undefined}
								onClick={() => void selectPreset(p)}
							>
								<span className="studio-item-meta">
									<span className="studio-item-name">
										{p.isDefault ? "★ " : ""}
										{p.name}
									</span>
									<span className="studio-item-sub">
										{p.summary.promptCount ?? 0} 条提示词 · T=
										{p.summary.temperature ?? "继承"}
									</span>
								</span>
							</button>
						))
					)}
				</div>
			</section>

			<section className="studio-card" aria-label="预设与采样编辑">
				{notice ? (
					<output
						className={
							notice.error ? "studio-notice studio-notice-err" : "studio-notice"
						}
					>
						{notice.text}
					</output>
				) : null}
				<StoryBindBar
					selectedStoryId={selectedStoryId}
					onSelectStoryId={setSelectedStoryId}
					scopeFilter={scopeFilter}
					scopeOptions={[
						{ value: "all", label: "全部预设" },
						{ value: "default", label: "仅全局默认" },
					]}
					onScopeFilterChange={setScopeFilter}
					canBind={draft.prompts.length > 0 || draft.id !== null}
					busy={busy}
					onBindToStory={() => void handleBindToStory()}
				/>
				<div className="studio-bar">
					<input
						className="studio-input studio-bar-grow"
						aria-label="预设名称"
						placeholder="预设名称"
						value={draft.name}
						onChange={(e) => {
							setDraft((d) => ({ ...d, name: e.target.value }));
							setPresetOrigin(null);
						}}
					/>
					{draft.id ? (
						<>
							<button
								type="button"
								className="studio-btn"
								disabled={busy}
								onClick={() => void handleSetDefault()}
							>
								{draft.isDefault ? "取消默认" : "设为默认"}
							</button>
							<StudioDeleteConfirm
								targetId={draft.id}
								targetLabel={draft.name}
								disabled={busy}
								triggerTestId={NEXT_TESTIDS.studioPresetsDeleteBtn}
								confirmTestId={NEXT_TESTIDS.studioPresetsDeleteConfirm}
								cancelTestId={NEXT_TESTIDS.studioPresetsDeleteCancel}
								onConfirm={handleDelete}
							/>
						</>
					) : null}
					<button
						type="button"
						className="studio-btn studio-btn-primary"
						disabled={busy}
						onClick={() => void handleSave()}
					>
						保存预设
					</button>
				</div>

				<div className="studio-bar">
					<strong className="studio-bar-grow">
						提示词编排（Prompt Manager · 支持上下移动与拖拽）
					</strong>
					<button
						type="button"
						className="studio-btn"
						onClick={() => {
							const id = `prompt-${Date.now()}`;
							const nextItem: PromptItem = {
								identifier: id,
								name: `新提示词 ${draft.prompts.length + 1}`,
								role: "system",
								content: "",
								enabled: true,
							};
							setDraft((prev) => ({
								...prev,
								prompts: [...prev.prompts, nextItem],
							}));
							setPresetOrigin(null);
							setActivePromptId(id);
						}}
					>
						+ 添加条目
					</button>
				</div>

				<div className="studio-sublist">
					{draft.prompts.map((item, idx) => (
						<div
							key={item.identifier}
							className="studio-row"
							draggable
							onDragStart={() => setDragId(item.identifier)}
							onDragOver={(e) => e.preventDefault()}
							onDrop={() => {
								if (!dragId) return;
								const from = draft.prompts.findIndex(
									(p) => p.identifier === dragId,
								);
								movePrompt(from, idx);
								setDragId(null);
							}}
						>
							<input
								type="checkbox"
								aria-label={`启用 ${item.name}`}
								checked={item.enabled}
								onChange={(e) => {
									setDraft((prev) => ({
										...prev,
										prompts: prev.prompts.map((p) =>
											p.identifier === item.identifier
												? { ...p, enabled: e.target.checked }
												: p,
										),
									}));
									setPresetOrigin(null);
								}}
							/>
							<button
								type="button"
								className="studio-item studio-bar-grow"
								data-active={
									activePrompt?.identifier === item.identifier
										? "true"
										: undefined
								}
								onClick={() => setActivePromptId(item.identifier)}
							>
								<span className="studio-item-meta">
									<span className="studio-item-name">{item.name}</span>
									<span className="studio-item-sub">
										{item.role} · {item.identifier}
									</span>
								</span>
							</button>
							<button
								type="button"
								className="studio-btn"
								aria-label={`上移 ${item.name}`}
								disabled={idx === 0}
								onClick={() => movePrompt(idx, idx - 1)}
							>
								↑
							</button>
							<button
								type="button"
								className="studio-btn"
								aria-label={`下移 ${item.name}`}
								disabled={idx === draft.prompts.length - 1}
								onClick={() => movePrompt(idx, idx + 1)}
							>
								↓
							</button>
							<StudioDeleteConfirm
								targetId={item.identifier}
								targetLabel={item.name}
								triggerTestId={NEXT_TESTIDS.studioPresetsPromptDeleteBtn}
								confirmTestId={NEXT_TESTIDS.studioPresetsPromptDeleteConfirm}
								cancelTestId={NEXT_TESTIDS.studioPresetsPromptDeleteCancel}
								onConfirm={() => {
									setDraft((prev) => ({
										...prev,
										prompts: prev.prompts.filter(
											(p) => p.identifier !== item.identifier,
										),
									}));
									setPresetOrigin(null);
								}}
							/>
						</div>
					))}
				</div>

				{activePrompt ? (
					<div className="studio-grid" style={{ marginTop: "var(--s-3)" }}>
						<label className="studio-field">
							条目名称
							<input
								className="studio-input"
								value={activePrompt.name}
								onChange={(e) => patchPrompt({ name: e.target.value })}
							/>
						</label>
						<label className="studio-field">
							消息角色
							<select
								className="studio-select"
								value={activePrompt.role}
								onChange={(e) =>
									patchPrompt({
										role: e.target.value as PromptItem["role"],
									})
								}
							>
								<option value="system">system</option>
								<option value="user">user</option>
								<option value="assistant">assistant</option>
							</select>
						</label>
						<label className="studio-field studio-field-full">
							提示词内容
							<textarea
								className="studio-textarea"
								value={activePrompt.content}
								onChange={(e) => patchPrompt({ content: e.target.value })}
							/>
						</label>
					</div>
				) : null}

				<h3
					style={{ margin: "var(--s-4) 0 var(--s-2)", fontSize: "var(--t-md)" }}
				>
					采样与后处理参数
				</h3>
				<div className="studio-grid-3">
					{SAMPLING_FIELDS.map((field) => {
						const val = draft.sampling[field.key];
						return (
							<label key={field.key} className="studio-field">
								<span>
									{field.label} <InheritanceBadge set={val.trim().length > 0} />
								</span>
								<input
									type="number"
									step={field.step}
									className="studio-input"
									placeholder="继承默认"
									value={val}
									onChange={(e) =>
										patchSampling({ [field.key]: e.target.value })
									}
								/>
							</label>
						);
					})}
					<label className="studio-field">
						<span>
							后处理策略{" "}
							<InheritanceBadge
								set={draft.sampling.promptPostProcessing !== ""}
							/>
						</span>
						<select
							className="studio-select"
							value={draft.sampling.promptPostProcessing}
							onChange={(e) =>
								patchSampling({
									promptPostProcessing: e.target.value as
										| PromptPostProcessingMode
										| "",
								})
							}
						>
							<option value="">默认继承</option>
							<option value="auto">auto</option>
							<option value="none">none</option>
							<option value="merge_consecutive">merge_consecutive</option>
							<option value="semi_strict">semi_strict</option>
							<option value="strict">strict</option>
							<option value="single_user">single_user</option>
						</select>
					</label>
					<label className="studio-field studio-field-full">
						<span>
							助手预填（Assistant Prefill）{" "}
							<InheritanceBadge
								set={draft.sampling.assistantPrefill.length > 0}
							/>
						</span>
						<input
							className="studio-input"
							value={draft.sampling.assistantPrefill}
							onChange={(e) =>
								patchSampling({ assistantPrefill: e.target.value })
							}
						/>
					</label>
				</div>
			</section>
		</div>
	);
}
