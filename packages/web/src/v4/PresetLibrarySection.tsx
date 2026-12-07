import type {
	WritingPresetDetailDto,
	WritingPresetDto,
	WritingPresetSummary,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { api } from "../api";
import {
	PresetDetailDrawer,
	type PresetDrawerMode,
} from "./PresetDetailDrawer";
import "./PresetLibrary.css";
import { formatBytes } from "./format-bytes";
import {
	buildPresetPreviewText,
	pickComparePresetPair,
} from "./preset-editor-model";
import { downloadTextFile, sanitizeExportFileStem } from "./story-export";
import { errorText } from "./ui";

/** 将预设摘要格式化为单行简明元数据，供设置页与新建故事弹窗共用。 */
export function formatPresetSummary(summary: WritingPresetSummary): string {
	const parts: string[] = [];
	if (summary.promptCount !== null) {
		parts.push(
			summary.enabledPromptCount !== null
				? `${summary.promptCount} 条提示词（启用 ${summary.enabledPromptCount}）`
				: `${summary.promptCount} 条提示词`,
		);
	}
	if (summary.regexCount !== null && summary.regexCount > 0) {
		parts.push(`${summary.regexCount} 条正则`);
	}
	if (summary.temperature !== null) {
		parts.push(`温度 ${summary.temperature}`);
	}
	if (summary.maxTokens !== null) {
		parts.push(`最大输出 ${summary.maxTokens}`);
	}
	parts.push(formatBytes(summary.sizeBytes));
	return parts.join(" · ");
}

function stripJsonExtension(filename: string): string {
	return filename.replace(/\.json$/i, "").trim();
}

/** 生成单条写作预设的导出文件名（`<name>.json`）。 */
export function presetExportFileName(name: string): string {
	const stem = sanitizeExportFileStem(stripJsonExtension(name), "preset");
	return `${stem}.json`;
}

/** 全局设置中的写作预设库管理：导入 .json、导出 .json、可视化编辑、双预设对比、重命名、删除、默认预设。 */
export function PresetLibrarySection({
	initialPresets,
}: {
	readonly initialPresets?: readonly WritingPresetDto[];
} = {}) {
	const fileInputId = useId();
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [presets, setPresets] = useState<readonly WritingPresetDto[] | null>(
		initialPresets ?? null,
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [status, setStatus] = useState<string | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [renameDraft, setRenameDraft] = useState("");
	const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
	const [previewId, setPreviewId] = useState<string | null>(null);
	const [previewCache, setPreviewCache] = useState<
		Readonly<Record<string, WritingPresetDetailDto>>
	>({});
	const [loadingDetailIds, setLoadingDetailIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const loadingDetailRef = useRef<Set<string>>(new Set());
	const [exportingId, setExportingId] = useState<string | null>(null);
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [drawerMode, setDrawerMode] = useState<PresetDrawerMode>("edit");
	const [drawerPresetId, setDrawerPresetId] = useState<string | null>(null);
	const [compareLeftId, setCompareLeftId] = useState<string | null>(null);
	const [compareRightId, setCompareRightId] = useState<string | null>(null);

	const loadPresets = useCallback(async () => {
		setError(null);
		try {
			const res = await api.listPresets();
			setPresets(res.presets);
		} catch (err) {
			setError(errorText(err));
		}
	}, []);

	useEffect(() => {
		if (initialPresets !== undefined) return;
		void loadPresets();
	}, [loadPresets, initialPresets]);

	const handleImportFiles = async (files: readonly File[]) => {
		if (files.length === 0) return;
		setBusy(true);
		setError(null);
		setStatus(null);
		try {
			let importedCount = 0;
			let lastName = "";
			for (const file of files) {
				if (!/\.json$/i.test(file.name)) {
					throw new Error(`「${file.name}」不是 .json 预设文件`);
				}
				const rawJson = await file.text();
				const fallbackName = stripJsonExtension(file.name) || "未命名预设";
				const created = await api.createPreset({
					name: fallbackName,
					rawJson,
				});
				importedCount += 1;
				lastName = created.name;
			}
			await loadPresets();
			setStatus(
				importedCount === 1
					? `已导入预设「${lastName}」`
					: `已导入 ${importedCount} 个预设`,
			);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const startRename = (preset: WritingPresetDto) => {
		setError(null);
		setStatus(null);
		setConfirmDeleteId(null);
		setRenamingId(preset.id);
		setRenameDraft(preset.name);
	};

	const submitRename = async (presetId: string) => {
		const trimmed = renameDraft.trim();
		if (trimmed.length === 0) {
			setError("预设名称不能为空");
			return;
		}
		setBusy(true);
		setError(null);
		setStatus(null);
		try {
			const updated = await api.updatePreset(presetId, { name: trimmed });
			setPresets((prev) =>
				prev === null
					? prev
					: prev.map((item) => (item.id === updated.id ? updated : item)),
			);
			setRenamingId(null);
			setStatus(`已重命名为「${updated.name}」`);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const toggleDefault = async (preset: WritingPresetDto) => {
		setBusy(true);
		setError(null);
		setStatus(null);
		try {
			const nextDefault = !preset.isDefault;
			const updated = await api.setDefaultPreset(preset.id, nextDefault);
			await loadPresets();
			setStatus(
				updated.isDefault
					? `已将「${updated.name}」设为新建故事默认预设`
					: `已取消「${updated.name}」的默认预设状态`,
			);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const requestPresetDetail = useCallback((presetId: string) => {
		if (loadingDetailRef.current.has(presetId)) return;
		loadingDetailRef.current.add(presetId);
		setLoadingDetailIds(new Set(loadingDetailRef.current));
		void api
			.getPreset(presetId)
			.then((detail) => {
				setPreviewCache((prev) => ({ ...prev, [presetId]: detail }));
			})
			.catch((err: unknown) => {
				setError(errorText(err));
			})
			.finally(() => {
				loadingDetailRef.current.delete(presetId);
				setLoadingDetailIds(new Set(loadingDetailRef.current));
			});
	}, []);

	const openEditDrawer = (preset: WritingPresetDto) => {
		setError(null);
		setDrawerPresetId(preset.id);
		const other = (presets ?? []).find((item) => item.id !== preset.id);
		setCompareLeftId(preset.id);
		setCompareRightId(other?.id ?? null);
		setDrawerMode("edit");
		setDrawerOpen(true);
		if (previewCache[preset.id] === undefined) requestPresetDetail(preset.id);
	};

	const openCompareDrawer = () => {
		const list = presets ?? [];
		if (list.length < 2) return;
		const [left, right] = pickComparePresetPair(
			list,
			compareLeftId,
			compareRightId,
		);
		setError(null);
		setDrawerPresetId((prev) => prev ?? left);
		setCompareLeftId(left);
		setCompareRightId(right);
		setDrawerMode("compare");
		setDrawerOpen(true);
		for (const id of [left, right]) {
			if (id !== null && previewCache[id] === undefined)
				requestPresetDetail(id);
		}
	};

	const savePresetFromDrawer = async (
		presetId: string,
		patch: { readonly name: string; readonly rawJson: string },
	): Promise<WritingPresetDetailDto | null> => {
		const updated = await api.updatePreset(presetId, patch);
		const detail: WritingPresetDetailDto = {
			...updated,
			rawJson: patch.rawJson,
		};
		setPresets((prev) =>
			prev === null
				? prev
				: prev.map((item) => (item.id === updated.id ? updated : item)),
		);
		setPreviewCache((prev) => ({ ...prev, [presetId]: detail }));
		setStatus(`已保存预设「${updated.name}」`);
		return detail;
	};

	const confirmDelete = async (preset: WritingPresetDto) => {
		setBusy(true);
		setError(null);
		setStatus(null);
		try {
			await api.deletePreset(preset.id);
			setPresets((prev) =>
				prev === null ? prev : prev.filter((item) => item.id !== preset.id),
			);
			setConfirmDeleteId(null);
			if (previewId === preset.id) setPreviewId(null);
			if (renamingId === preset.id) setRenamingId(null);
			if (drawerPresetId === preset.id) {
				setDrawerPresetId(null);
				if (drawerMode === "edit") setDrawerOpen(false);
			}
			if (compareLeftId === preset.id) setCompareLeftId(null);
			if (compareRightId === preset.id) setCompareRightId(null);
			setStatus(`已删除预设「${preset.name}」`);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setBusy(false);
		}
	};

	const exportPreset = async (preset: WritingPresetDto) => {
		setExportingId(preset.id);
		setError(null);
		setStatus(null);
		try {
			const cached = previewCache[preset.id];
			const detail = cached ?? (await api.getPreset(preset.id));
			if (cached === undefined) {
				setPreviewCache((prev) => ({ ...prev, [preset.id]: detail }));
			}
			downloadTextFile(
				presetExportFileName(preset.name),
				detail.rawJson,
				"application/json;charset=utf-8",
			);
			setStatus(`已导出预设「${preset.name}」`);
		} catch (err) {
			setError(errorText(err));
		} finally {
			setExportingId((current) => (current === preset.id ? null : current));
		}
	};

	const togglePreview = (preset: WritingPresetDto) => {
		if (previewId === preset.id) {
			setPreviewId(null);
			return;
		}
		setPreviewId(preset.id);
		if (previewCache[preset.id] === undefined) requestPresetDetail(preset.id);
	};

	return (
		<div className="preset-lib" data-testid="preset-library-section">
			<div className="preset-lib-head">
				<h2>预设库</h2>
				<div className="preset-lib-actions">
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy || (presets?.length ?? 0) < 2}
						title={
							(presets?.length ?? 0) < 2
								? "至少需要 2 套预设才能对比差异"
								: "对比两套预设的参数与提示词差异"
						}
						onClick={openCompareDrawer}
					>
						对比预设
					</button>
					<button
						type="button"
						className="btn gold sm"
						disabled={busy}
						onClick={() => fileInputRef.current?.click()}
					>
						{busy ? "处理中…" : "导入预设（.json）"}
					</button>
					<input
						id={fileInputId}
						ref={fileInputRef}
						type="file"
						accept=".json,application/json"
						multiple
						hidden
						aria-label="导入预设文件"
						onChange={(event) => {
							const files = [...(event.target.files ?? [])];
							event.target.value = "";
							void handleImportFiles(files);
						}}
					/>
				</div>
			</div>

			<p className="muted">
				保存跨故事复用的提示词预设（.json）。设为默认后，新建故事时会自动预选；每个故事仍保留独立副本。
			</p>

			{status !== null ? (
				<output className="preset-status">{status}</output>
			) : null}

			{error !== null ? (
				<div className="v4err" role="alert">
					<span>{error}</span>
					{presets === null ? (
						<button
							type="button"
							className="btn ghost sm"
							style={{ marginInlineStart: 8 }}
							onClick={() => void loadPresets()}
						>
							重试
						</button>
					) : null}
				</div>
			) : null}

			{presets === null && error === null ? (
				<p className="muted">读取中…</p>
			) : null}

			{presets !== null && presets.length === 0 ? (
				<p className="muted">
					暂无已保存的预设。点击「导入预设（.json）」添加。
				</p>
			) : null}

			{presets !== null && presets.length > 0 ? (
				<ul className="preset-list">
					{presets.map((preset) => {
						const isRenaming = renamingId === preset.id;
						const isDeleting = confirmDeleteId === preset.id;
						const isPreviewOpen = previewId === preset.id;
						const detail = previewCache[preset.id];
						return (
							<li
								key={preset.id}
								className="preset-card"
								data-default={preset.isDefault ? "true" : undefined}
								data-testid="preset-library-item"
							>
								<div className="preset-card-top">
									<div className="preset-card-title">
										<strong>{preset.name}</strong>
										{preset.isDefault ? (
											<span className="preset-badge">默认</span>
										) : null}
									</div>
									<div className="preset-card-ops">
										<button
											type="button"
											className="btn sm"
											aria-label={`查看或编辑：${preset.name}`}
											disabled={busy}
											onClick={() => openEditDrawer(preset)}
										>
											查看 / 编辑
										</button>
										<button
											type="button"
											className={preset.isDefault ? "btn sm" : "btn ghost sm"}
											aria-label={
												preset.isDefault
													? `取消默认：${preset.name}`
													: `设为默认：${preset.name}`
											}
											disabled={busy}
											onClick={() => void toggleDefault(preset)}
										>
											{preset.isDefault ? "取消默认" : "设为默认"}
										</button>
										<button
											type="button"
											className="btn ghost sm"
											aria-expanded={isPreviewOpen}
											aria-label={`摘要预览：${preset.name}`}
											disabled={busy}
											onClick={() => togglePreview(preset)}
										>
											{isPreviewOpen ? "收起预览" : "预览"}
										</button>
										<button
											type="button"
											className="btn ghost sm"
											aria-label={`导出：${preset.name}`}
											disabled={busy || exportingId === preset.id}
											onClick={() => void exportPreset(preset)}
										>
											{exportingId === preset.id ? "导出中…" : "导出"}
										</button>
										<button
											type="button"
											className="btn ghost sm"
											aria-label={`重命名：${preset.name}`}
											disabled={busy}
											onClick={() => startRename(preset)}
										>
											重命名
										</button>
										{isDeleting ? (
											<>
												<button
													type="button"
													className="btn sm danger-text"
													aria-label={`确认删除：${preset.name}`}
													disabled={busy}
													onClick={() => void confirmDelete(preset)}
												>
													确认删除
												</button>
												<button
													type="button"
													className="btn ghost sm"
													aria-label={`取消删除：${preset.name}`}
													disabled={busy}
													onClick={() => setConfirmDeleteId(null)}
												>
													取消
												</button>
											</>
										) : (
											<button
												type="button"
												className="btn ghost sm"
												aria-label={`删除：${preset.name}`}
												disabled={busy}
												onClick={() => {
													setRenamingId(null);
													setConfirmDeleteId(preset.id);
												}}
											>
												删除
											</button>
										)}
									</div>
								</div>

								<p className="preset-meta">
									{formatPresetSummary(preset.summary)}
								</p>

								{isRenaming ? (
									<div className="preset-rename-row">
										<input
											type="text"
											aria-label={`重命名 ${preset.name}`}
											value={renameDraft}
											disabled={busy}
											onChange={(event) => {
												setRenameDraft(event.target.value);
												if (error !== null) setError(null);
											}}
											onKeyDown={(event) => {
												if (
													event.key === "Enter" &&
													!event.nativeEvent.isComposing &&
													event.keyCode !== 229
												) {
													event.preventDefault();
													void submitRename(preset.id);
												} else if (event.key === "Escape") {
													event.preventDefault();
													setRenamingId(null);
												}
											}}
										/>
										<button
											type="button"
											className="btn gold sm"
											disabled={busy}
											onClick={() => void submitRename(preset.id)}
										>
											保存
										</button>
										<button
											type="button"
											className="btn ghost sm"
											disabled={busy}
											onClick={() => setRenamingId(null)}
										>
											取消
										</button>
									</div>
								) : null}

								{isPreviewOpen ? (
									loadingDetailIds.has(preset.id) && detail === undefined ? (
										<p className="muted">正在读取预设详情…</p>
									) : detail !== undefined ? (
										<pre className="preset-preview">
											{buildPresetPreviewText(detail.rawJson)}
										</pre>
									) : null
								) : null}
							</li>
						);
					})}
				</ul>
			) : null}

			<PresetDetailDrawer
				open={drawerOpen}
				mode={drawerMode}
				presets={presets ?? []}
				activePresetId={drawerPresetId}
				compareLeftId={compareLeftId}
				compareRightId={compareRightId}
				detailCache={previewCache}
				loadingIds={loadingDetailIds}
				onRequestDetail={requestPresetDetail}
				onModeChange={(nextMode) => {
					setDrawerMode(nextMode);
					if (nextMode === "compare") {
						const [left, right] = pickComparePresetPair(
							presets ?? [],
							compareLeftId ?? drawerPresetId,
							compareRightId,
						);
						setCompareLeftId(left);
						setCompareRightId(right);
					}
				}}
				onCompareChange={(leftId, rightId) => {
					setCompareLeftId(leftId || null);
					setCompareRightId(rightId || null);
				}}
				onSave={savePresetFromDrawer}
				onClose={() => setDrawerOpen(false)}
			/>
		</div>
	);
}
