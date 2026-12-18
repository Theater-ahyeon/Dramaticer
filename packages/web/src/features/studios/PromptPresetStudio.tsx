import type {
	PromptPostProcessingMode,
	WritingPresetDto,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { NEXT_TESTIDS } from "../../lib/testids";
import { PresetPromptEditor } from "./PresetPromptEditor";
import { StoryBindBar } from "./StoryBindBar";
import { StudioDeleteConfirm } from "./StudioDeleteConfirm";
import { StudioFileButton } from "./StudioFileButton";
import {
	type PresetDraft,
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
	const [editorSession, resetSession] = useState(0);
	const initialSelection = useRef(true);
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

	const loadPreset = useCallback(
		async (id: string) => {
			const detail = await api.getPreset(id);
			setDraft(
				parsePresetJson(
					detail.id,
					detail.name,
					detail.isDefault,
					detail.rawJson,
				),
			);
			setPresetOrigin([detail.id, detail.rawJson]);
			resetSession((n) => n + 1);
		},
		[api],
	);
	const selectPreset = useCallback(
		async (preset: WritingPresetDto) => {
			initialSelection.current = false;
			setBusy(true);
			setNotice(null);
			try {
				await loadPreset(preset.id);
			} catch (err) {
				setNotice({ text: readErrorMessage(err), error: true });
			} finally {
				setBusy(false);
			}
		},
		[loadPreset],
	);
	// 全局默认只决定初次打开的视图。迟到的列表刷新不能覆盖玩家已经开始的编辑。
	useEffect(() => {
		if (
			!initialSelection.current ||
			res.status !== "ready" ||
			res.stale ||
			res.fetching
		)
			return;
		initialSelection.current = false;
		const preferred = presets.find((item) => item.isDefault);
		if (preferred) void selectPreset(preferred);
	}, [res.status, res.stale, res.fetching, presets, selectPreset]);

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
			resetSession((n) => n + 1);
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
		initialSelection.current = false;
		setBusy(true);
		setNotice(null);
		try {
			const incoming = parseImportedPresets(await file.text(), file.name);
			let lastCreated: WritingPresetDto | null = null;
			for (const item of incoming) {
				lastCreated = await api.createPreset(item);
			}
			store.invalidate(STUDIO_RESOURCE_KEYS.presets, true);
			if (lastCreated) await loadPreset(lastCreated.id);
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
				text: `已应用到所选故事（导入 ${result.report.inHistory} 条写作条目）`,
			});
		} catch (err) {
			setNotice({ text: readErrorMessage(err), error: true });
		} finally {
			setBusy(false);
		}
	};

	return (
		<div
			className="studio-split preset-studio"
			data-testid="studio-presets"
			onChangeCapture={() => {
				initialSelection.current = false;
			}}
		>
			<section className="studio-card" aria-label="预设列表">
				<div className="studio-bar preset-library-head">
					<strong>写作预设库</strong>
					<select
						className="studio-select"
						aria-label="作用域筛选"
						data-testid="studio-scope-filter"
						value={scopeFilter}
						onChange={(e) => setScopeFilter(e.target.value)}
					>
						<option value="all">全部预设</option>
						<option value="default">仅全局默认</option>
					</select>
				</div>
				<div className="studio-bar preset-library-actions">
					<StudioFileButton
						testId={NEXT_TESTIDS.studioPresetsImportInput}
						title="可导入单个预设，或从 TauriTavern 的 settings/presets.json 提取当前写作预设和采样设置"
						disabled={busy}
						onFile={handleImport}
					/>
					<button
						type="button"
						className="studio-btn"
						disabled={busy}
						onClick={() => {
							setDraft(emptyPreset());
							setPresetOrigin(null);
							initialSelection.current = false;
							resetSession((n) => n + 1);
							setNotice(null);
						}}
					>
						新建预设
					</button>
				</div>
				<p className="studio-sub preset-import-help">
					可选单个预设，或从酒馆的 <code>settings/presets.json</code>{" "}
					读取当前写作设置。
				</p>
				<div className="studio-list">
					{res.error ? (
						<button
							className="studio-btn"
							type="button"
							onClick={() => store.invalidate(STUDIO_RESOURCE_KEYS.presets)}
						>
							重新读取预设
						</button>
					) : visiblePresets.length === 0 ? (
						<p className="studio-sub">
							{res.status === "loading"
								? "加载中…"
								: scopeFilter === "default"
									? "还没有默认预设"
									: "暂无预设"}
						</p>
					) : (
						visiblePresets.map((p) => (
							<button
								key={p.id}
								type="button"
								className="studio-item"
								data-active={draft.id === p.id ? "true" : undefined}
								disabled={busy}
								aria-pressed={draft.id === p.id}
								onClick={() => {
									if (p.id !== draft.id) void selectPreset(p);
								}}
							>
								<span className="studio-item-meta">
									<span className="studio-item-name">
										{p.isDefault ? "★ " : ""}
										{p.name}
									</span>
									<span className="studio-item-sub">
										{p.summary.promptCount ?? 0} 条提示词 · 温度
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
				<div className="studio-bar preset-name-bar">
					<input
						className="studio-input studio-bar-grow"
						aria-label="预设名称"
						placeholder="预设名称"
						disabled={busy}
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

				<div className="preset-binding">
					<StoryBindBar
						selectedStoryId={selectedStoryId}
						onSelectStoryId={setSelectedStoryId}
						canBind={
							draft.id !== null ||
							draft.prompts.some((p) => Boolean(p.content.trim()))
						}
						busy={busy}
						bindLabel="应用到所选故事"
						onBindToStory={() => void handleBindToStory()}
					/>
				</div>
				<details className="preset-sampling">
					<summary>
						<span>采样与输出</span>
						<span className="studio-sub">
							温度 {draft.sampling.temperature || "继承"} · 最大输出{" "}
							{draft.sampling.maxTokens || "继承"}
						</span>
					</summary>
					<fieldset disabled={busy} className="studio-grid-3">
						{SAMPLING_FIELDS.map((field) => {
							const val = draft.sampling[field.key];
							return (
								<label key={field.key} className="studio-field">
									<span>
										{field.label}{" "}
										<InheritanceBadge set={val.trim().length > 0} />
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
					</fieldset>
				</details>
				<PresetPromptEditor
					key={editorSession}
					prompts={draft.prompts}
					busy={busy}
					onChange={(prompts) => {
						setDraft((prev) => ({ ...prev, prompts }));
						setPresetOrigin(null);
					}}
				/>
			</section>
		</div>
	);
}
