import type {
	StagePanelPayload,
	StagePanelTone,
	StagePanelWidgetDefinition,
} from "@dramaticer/core";
import { useMemo, useState } from "react";
import { downloadTextFile } from "../../lib/story-export";
import {
	convertMvuSnapshotToStagePanel,
	sanitizePanelText,
} from "./mvu-to-panel-converter";
import {
	SAMPLE_MVU_SNAPSHOT,
	evaluateStagePanelPreview,
	validateStagePanelSpec,
} from "./panel-preview";
import "./panel-studio.css";

export interface PanelStudioProps {
	readonly initialPanel?: StagePanelPayload;
	readonly initialMvuSnapshot?: Record<string, unknown>;
	readonly onChange?: (panel: StagePanelPayload) => void;
	readonly onSave?: (panel: StagePanelPayload) => void;
}

type StudioWidgetPreset = "stat_bars" | "status_badges" | "kv_grid" | "list";

const WIDGET_PRESET_LABELS: Readonly<Record<StudioWidgetPreset, string>> = {
	stat_bars: "+ 数值条",
	status_badges: "+ 状态徽章",
	kv_grid: "+ 键值表",
	list: "+ 列表区",
};

const TONE_OPTIONS: readonly StagePanelTone[] = [
	"cinnabar",
	"ok",
	"warn",
	"bad",
	"slate",
];

function createPresetWidget(
	preset: StudioWidgetPreset,
	seq: number,
): StagePanelWidgetDefinition {
	const id = `${preset}-${seq}`;
	if (preset === "stat_bars") {
		return {
			id,
			kind: "stat_bars",
			title: `核心数值 ${seq}`,
			source: "ledger",
			path: ["mvu", "主角"],
			bars: [{ key: "hp", label: "生命", max: 100, tone: "cinnabar" }],
		};
	}
	if (preset === "status_badges") {
		return {
			id,
			kind: "kv_grid",
			title: `状态徽章 ${seq}`,
			source: "ledger",
			path: ["mvu", "主角"],
			fields: [{ key: "status", label: "状态" }],
			maxItems: 6,
		};
	}
	if (preset === "list") {
		return {
			id,
			kind: "inventory_list",
			title: `行囊与清单 ${seq}`,
			source: "ledger",
			path: ["mvu", "inventory"],
			maxItems: 12,
		};
	}
	return {
		id,
		kind: "kv_grid",
		title: `属性键值 ${seq}`,
		source: "ledger",
		path: ["mvu", "主角"],
		fields: [{ key: "location", label: "位置" }],
		maxItems: 8,
	};
}

function parseSnapshotText(text: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(text);
		if (
			typeof parsed === "object" &&
			parsed !== null &&
			!Array.isArray(parsed)
		) {
			return parsed as Record<string, unknown>;
		}
		return null;
	} catch {
		return null;
	}
}

export function PanelStudio({
	initialPanel,
	initialMvuSnapshot,
	onChange,
	onSave,
}: PanelStudioProps) {
	const defaultSnapshot = initialMvuSnapshot ?? SAMPLE_MVU_SNAPSHOT;
	const [mvuText, setMvuText] = useState(() =>
		JSON.stringify(defaultSnapshot, null, 2),
	);
	const [panel, setPanel] = useState<StagePanelPayload>(
		() =>
			initialPanel ??
			convertMvuSnapshotToStagePanel(defaultSnapshot, {
				title: "Luker 安全面板",
			}).panel,
	);
	const [selectedSectionIdx, setSelectedSectionIdx] = useState(0);
	const [selectedWidgetId, setSelectedWidgetId] = useState<string | null>(
		() => panel.sections[0]?.widgets[0]?.id ?? null,
	);
	const [importOpen, setImportOpen] = useState(false);
	const [importText, setImportText] = useState("");
	const [statusMsg, setStatusMsg] = useState<{
		readonly tone: "ok" | "bad";
		readonly text: string;
	} | null>(null);
	const [seq, setSeq] = useState(1);

	const parsedSnapshot = useMemo(
		() => parseSnapshotText(mvuText) ?? defaultSnapshot,
		[mvuText, defaultSnapshot],
	);

	const preview = useMemo(
		() => evaluateStagePanelPreview(panel, parsedSnapshot),
		[panel, parsedSnapshot],
	);

	const serializedJson = useMemo(() => JSON.stringify(panel, null, 2), [panel]);

	const commitPanel = (next: StagePanelPayload) => {
		setPanel(next);
		onChange?.(next);
	};

	const activeSection = panel.sections[selectedSectionIdx] ?? panel.sections[0];
	const activeWidgets = activeSection?.widgets ?? [];
	const selectedWidget =
		activeWidgets.find((w) => w.id === selectedWidgetId) ??
		activeWidgets[0] ??
		null;

	const updateActiveSectionWidgets = (
		updater: (
			widgets: readonly StagePanelWidgetDefinition[],
		) => readonly StagePanelWidgetDefinition[],
	) => {
		if (activeSection === undefined) return;
		const nextWidgets = updater(activeSection.widgets);
		if (nextWidgets.length === 0) {
			setStatusMsg({ tone: "bad", text: "分区至少保留 1 个组件" });
			return;
		}
		const nextSections = panel.sections.map((sec, idx) =>
			idx === selectedSectionIdx ? { ...sec, widgets: nextWidgets } : sec,
		);
		commitPanel({ ...panel, sections: nextSections });
	};

	const handleConvertFromMvu = () => {
		const snap = parseSnapshotText(mvuText);
		if (snap === null) {
			setStatusMsg({ tone: "bad", text: "MVU 快照不是合法 JSON 对象" });
			return;
		}
		const result = convertMvuSnapshotToStagePanel(snap, {
			panelId: panel.panelId,
			title: panel.title,
			placement: panel.placement ?? "dock",
		});
		commitPanel(result.panel);
		setSelectedSectionIdx(0);
		setSelectedWidgetId(result.panel.sections[0]?.widgets[0]?.id ?? null);
		setStatusMsg({
			tone: "ok",
			text: `0-LLM 转换完成：${result.stats.statBarsCount} 项数值条 · ${result.stats.badgeCount} 项徽章 · ${result.stats.listCount} 个列表（已净化 ${result.stats.sanitizedCount} 处不安全片段）`,
		});
	};

	const handleAddWidget = (preset: StudioWidgetPreset) => {
		const nextSeq = seq + 1;
		setSeq(nextSeq);
		const created = createPresetWidget(preset, nextSeq);
		updateActiveSectionWidgets((list) => [...list, created]);
		setSelectedWidgetId(created.id);
	};

	const handleMoveWidget = (widgetId: string, delta: -1 | 1) => {
		updateActiveSectionWidgets((list) => {
			const idx = list.findIndex((w) => w.id === widgetId);
			const nextIdx = idx + delta;
			if (idx < 0 || nextIdx < 0 || nextIdx >= list.length) return list;
			const copy = [...list];
			const [item] = copy.splice(idx, 1);
			if (item !== undefined) copy.splice(nextIdx, 0, item);
			return copy;
		});
	};

	const handleRemoveWidget = (widgetId: string) => {
		updateActiveSectionWidgets((list) => list.filter((w) => w.id !== widgetId));
	};

	const handlePatchWidget = (
		widgetId: string,
		patch: (w: StagePanelWidgetDefinition) => StagePanelWidgetDefinition,
	) => {
		updateActiveSectionWidgets((list) =>
			list.map((w) => (w.id === widgetId ? patch(w) : w)),
		);
	};

	const handleExportJson = () => {
		downloadTextFile(
			`${panel.panelId}.stage-panel.json`,
			serializedJson,
			"application/json;charset=utf-8",
		);
		setStatusMsg({ tone: "ok", text: "已导出 L1 声明式面板 JSON" });
	};

	const handleApplyImport = () => {
		try {
			const parsed: unknown = JSON.parse(importText);
			const validated = validateStagePanelSpec(parsed);
			if (!validated.ok) {
				setStatusMsg({ tone: "bad", text: validated.error });
				return;
			}
			commitPanel(validated.panel);
			setSelectedSectionIdx(0);
			setSelectedWidgetId(validated.panel.sections[0]?.widgets[0]?.id ?? null);
			setImportOpen(false);
			setStatusMsg({ tone: "ok", text: "已导入并校验 L1 安全面板配置" });
		} catch {
			setStatusMsg({ tone: "bad", text: "导入失败：JSON 语法无效" });
		}
	};

	return (
		<section className="pstudio-root" data-testid="panel-studio">
			<header className="pstudio-head">
				<div>
					<h2 className="pstudio-title">Luker 面板工坊</h2>
					<p className="pstudio-sub">
						L1 安全声明式舞台面板 · 零脚本 · 零 HTML · 0-LLM MVU 快照转换
					</p>
				</div>
				<div className="pstudio-actions">
					<button
						type="button"
						className="pstudio-btn pstudio-btn-primary"
						data-testid="panel-studio-convert-mvu"
						onClick={handleConvertFromMvu}
					>
						从 MVU 变量快照一键生成安全面板
					</button>
					<button
						type="button"
						className="pstudio-btn"
						data-testid="panel-studio-import-toggle"
						onClick={() => setImportOpen((v) => !v)}
					>
						导入 JSON
					</button>
					<button
						type="button"
						className="pstudio-btn"
						data-testid="panel-studio-export"
						onClick={handleExportJson}
					>
						导出 JSON
					</button>
					{onSave !== undefined ? (
						<button
							type="button"
							className="pstudio-btn"
							onClick={() => onSave(panel)}
						>
							保存面板
						</button>
					) : null}
				</div>
			</header>

			{statusMsg !== null ? (
				<output
					className={`pstudio-status ${statusMsg.tone === "ok" ? "pstudio-status-ok" : "pstudio-status-bad"}`}
				>
					{statusMsg.text}
				</output>
			) : null}

			{importOpen ? (
				<div className="pstudio-card">
					<h3 className="pstudio-card-title">导入声明式 stage-panel JSON</h3>
					<textarea
						className="pstudio-textarea"
						aria-label="导入面板 JSON"
						value={importText}
						onChange={(e) => setImportText(e.target.value)}
						placeholder="粘贴 L1 stage-panel JSON（支持 dramaticer.plugin 外壳或纯 payload）"
					/>
					<div className="pstudio-row">
						<button
							type="button"
							className="pstudio-btn pstudio-btn-primary pstudio-btn-sm"
							onClick={handleApplyImport}
						>
							校验并应用
						</button>
					</div>
				</div>
			) : null}

			<div className="pstudio-grid">
				<div className="pstudio-card">
					<h3 className="pstudio-card-title">1. MVU 变量快照输入（0-LLM）</h3>
					<textarea
						className="pstudio-textarea"
						aria-label="MVU 变量快照 JSON"
						value={mvuText}
						onChange={(e) => setMvuText(e.target.value)}
					/>

					<h3 className="pstudio-card-title">2. 组件编排与属性</h3>
					<div className="pstudio-row">
						<select
							className="pstudio-select"
							aria-label="当前分区"
							value={selectedSectionIdx}
							onChange={(e) => {
								const nextIdx = Number(e.target.value);
								setSelectedSectionIdx(nextIdx);
								setSelectedWidgetId(
									panel.sections[nextIdx]?.widgets[0]?.id ?? null,
								);
							}}
						>
							{panel.sections.map((sec, idx) => (
								<option key={sec.id} value={idx}>
									分区：{sec.title}（{sec.widgets.length} 组件）
								</option>
							))}
						</select>
					</div>

					<div className="pstudio-row">
						{(Object.keys(WIDGET_PRESET_LABELS) as StudioWidgetPreset[]).map(
							(preset) => (
								<button
									key={preset}
									type="button"
									className="pstudio-btn pstudio-btn-sm"
									onClick={() => handleAddWidget(preset)}
								>
									{WIDGET_PRESET_LABELS[preset]}
								</button>
							),
						)}
					</div>

					<div className="pstudio-widget-list">
						{activeWidgets.map((widget, idx) => (
							<div
								key={widget.id}
								className="pstudio-widget-item"
								data-selected={selectedWidget?.id === widget.id}
							>
								<button
									type="button"
									className="pstudio-btn pstudio-btn-sm"
									onClick={() => setSelectedWidgetId(widget.id)}
								>
									{widget.title} · {widget.kind}
								</button>
								<div className="pstudio-row">
									<button
										type="button"
										className="pstudio-btn pstudio-btn-sm"
										disabled={idx === 0}
										onClick={() => handleMoveWidget(widget.id, -1)}
									>
										上移
									</button>
									<button
										type="button"
										className="pstudio-btn pstudio-btn-sm"
										disabled={idx === activeWidgets.length - 1}
										onClick={() => handleMoveWidget(widget.id, 1)}
									>
										下移
									</button>
									<button
										type="button"
										className="pstudio-btn pstudio-btn-sm"
										onClick={() => handleRemoveWidget(widget.id)}
									>
										移除
									</button>
								</div>
							</div>
						))}
					</div>

					{selectedWidget !== null ? (
						<div className="pstudio-preview-sec">
							<label className="pstudio-sub">
								组件标题
								<input
									className="pstudio-input"
									value={selectedWidget.title}
									onChange={(e) => {
										const nextTitle = sanitizePanelText(
											e.target.value,
											selectedWidget.title,
										);
										handlePatchWidget(selectedWidget.id, (w) => ({
											...w,
											title: nextTitle,
										}));
									}}
								/>
							</label>
							{selectedWidget.kind === "stat_bars" &&
							selectedWidget.bars[0] !== undefined ? (
								<label className="pstudio-sub">
									主数值条色调
									<select
										className="pstudio-select"
										value={selectedWidget.bars[0].tone ?? "cinnabar"}
										onChange={(e) => {
											const tone = e.target.value as StagePanelTone;
											handlePatchWidget(selectedWidget.id, (w) =>
												w.kind === "stat_bars"
													? {
															...w,
															bars: w.bars.map((bar, i) =>
																i === 0 ? { ...bar, tone } : bar,
															),
														}
													: w,
											);
										}}
									>
										{TONE_OPTIONS.map((tone) => (
											<option key={tone} value={tone}>
												{tone}
											</option>
										))}
									</select>
								</label>
							) : null}
						</div>
					) : null}
				</div>

				<div className="pstudio-card" data-testid="panel-studio-preview">
					<h3 className="pstudio-card-title">实时预览 · {preview.title}</h3>
					{preview.sections.map((section) => (
						<div key={section.id} className="pstudio-preview-sec">
							<div className="pstudio-sub">{section.title}</div>
							{section.widgets.map((widget) => (
								<div key={widget.id}>
									<div className="pstudio-sub">{widget.title}</div>
									{widget.kind === "stat_bars" ? (
										<div className="pstudio-widget-list">
											{widget.items.map((bar) => {
												const pct = Math.max(
													0,
													Math.min(
														100,
														(bar.value / Math.max(1, bar.max)) * 100,
													),
												);
												return (
													<div key={bar.key} className="pstudio-bar-row">
														<div className="pstudio-bar-meta">
															<span>{bar.label}</span>
															<span>{bar.displayValue}</span>
														</div>
														<div className="pstudio-bar-track">
															<div
																className="pstudio-bar-fill"
																data-tone={bar.tone ?? "cinnabar"}
																style={{ width: `${pct}%` }}
															/>
														</div>
													</div>
												);
											})}
										</div>
									) : widget.kind === "kv_grid" ? (
										<div className="pstudio-kv-grid">
											{widget.items.map((item) => (
												<div key={item.label} className="pstudio-kv-chip">
													<span className="pstudio-kv-label">{item.label}</span>
													<span>{item.value}</span>
												</div>
											))}
										</div>
									) : widget.kind === "inventory_list" ? (
										<ul className="pstudio-list">
											{widget.items.map((item) => (
												<li key={item.id}>
													{item.name}
													{item.detail !== undefined
														? `（${item.detail}）`
														: ""}
												</li>
											))}
										</ul>
									) : widget.kind === "relation_list" ? (
										<ul className="pstudio-list">
											{widget.items.map((rel) => (
												<li key={`${rel.fromName}-${rel.toName}`}>
													{rel.toName}：{rel.label}
												</li>
											))}
										</ul>
									) : null}
								</div>
							))}
						</div>
					))}
					<details>
						<summary className="pstudio-sub">查看声明式 L1 JSON 输出</summary>
						<pre className="pstudio-json-pre">{serializedJson}</pre>
					</details>
				</div>
			</div>
		</section>
	);
}
