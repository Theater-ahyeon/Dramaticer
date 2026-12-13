import type {
	StagePanelView,
	StagePanelWidgetView,
	StoryStagePanelsResponse,
} from "@dramaticer/protocol";
import { memo, useEffect, useState } from "react";
import { api } from "../api";
import { collectStageHudHighlights } from "./next-aces-helpers";
import { NEXT_TESTIDS } from "./testids";

export interface NextStagePanelHudProps {
	readonly storyId: string;
	readonly headNodeId?: string | null;
	readonly enabled: boolean;
	readonly active?: boolean;
	readonly defaultExpanded?: boolean;
	readonly initialPanels?: readonly StagePanelView[];
}

function renderWidgetBody(w: StagePanelWidgetView) {
	if (w.kind === "stat_bars") {
		if (!w.items.length) return <span className="next-muted">暂无数值</span>;
		return (
			<div className="next-stack" style={{ gap: "4px" }}>
				{w.items.map((b) => {
					const pct =
						b.max > 0
							? Math.max(0, Math.min(100, Math.round((b.value / b.max) * 100)))
							: 0;
					return (
						<div key={b.key} className="next-stage-stat-row">
							<div
								className="next-row"
								style={{ justifyContent: "space-between" }}
							>
								<span>{b.label}</span>
								<span className="next-muted">{b.displayValue}</span>
							</div>
							<div className="next-stage-stat-track">
								<div
									className="next-stage-stat-fill"
									data-tone={b.tone ?? "accent"}
									style={{ width: `${pct}%` }}
								/>
							</div>
						</div>
					);
				})}
			</div>
		);
	}
	if (w.kind === "kv_grid") {
		if (!w.items.length) return <span className="next-muted">暂无记录</span>;
		return (
			<div className="next-stage-kv-grid">
				{w.items.map((kv, i) => (
					<div key={`${kv.label}-${i}`} className="next-stage-kv-item">
						<span className="next-muted">{kv.label}</span>
						<span>{kv.value}</span>
					</div>
				))}
			</div>
		);
	}
	if (w.kind === "entity_cards") {
		if (!w.items.length)
			return <span className="next-muted">暂无人物档案</span>;
		return (
			<div className="next-stack" style={{ gap: "6px" }}>
				{w.items.map((c) => (
					<div key={c.id} className="next-stage-subcard">
						<div
							className="next-row"
							style={{ justifyContent: "space-between" }}
						>
							<strong>{c.name}</strong>
							<span className="next-badge">{c.role}</span>
						</div>
						<div className="next-muted">{c.summary}</div>
						{c.dynamicNow ? (
							<div style={{ fontSize: "var(--t-xs)" }}>
								此刻：{c.dynamicNow}
							</div>
						) : null}
					</div>
				))}
			</div>
		);
	}
	if (w.kind === "inventory_list") {
		if (!w.items.length) return <span className="next-muted">暂无物品</span>;
		return (
			<div className="next-stack" style={{ gap: "4px" }}>
				{w.items.map((it) => (
					<div key={it.id} className="next-stage-subcard">
						<div
							className="next-row"
							style={{ justifyContent: "space-between" }}
						>
							<strong>{it.name}</strong>
							{it.holder ? (
								<span className="next-badge">{it.holder}</span>
							) : null}
						</div>
						{it.location || it.detail ? (
							<div className="next-muted">
								{[it.location, it.detail].filter(Boolean).join(" · ")}
							</div>
						) : null}
					</div>
				))}
			</div>
		);
	}
	if (!w.items.length) return <span className="next-muted">暂无关系记录</span>;
	return (
		<div className="next-stack" style={{ gap: "4px" }}>
			{w.items.map((r, i) => (
				<div
					key={`${r.fromName}-${r.toName}-${i}`}
					className="next-stage-subcard"
				>
					<div>
						{r.fromName} —({r.label})→ {r.toName}
					</div>
					{r.tension ? <div className="next-muted">{r.tension}</div> : null}
				</div>
			))}
		</div>
	);
}

/** W1-M3 原生舞台面板 HUD（Zero-iframe / 纯 Semantic Tokens / 固定摘要条高度防 CLS）。 */
export const NextStagePanelHud = memo(function NextStagePanelHud({
	storyId,
	headNodeId = null,
	enabled,
	active = true,
	defaultExpanded = false,
	initialPanels,
}: NextStagePanelHudProps) {
	const [expanded, setExpanded] = useState(defaultExpanded);
	const [panels, setPanels] = useState<readonly StagePanelView[]>(
		initialPanels ?? [],
	);
	const [serverEnabled, setServerEnabled] = useState(
		initialPanels !== undefined ? true : enabled,
	);

	useEffect(() => {
		if (initialPanels !== undefined) {
			setPanels(initialPanels);
			setServerEnabled(true);
			return;
		}
		if (!active || !enabled || !storyId) {
			setPanels([]);
			setServerEnabled(enabled);
			return;
		}
		let cancelled = false;
		api.getStoryStagePanel(storyId, headNodeId ?? undefined).then(
			(res: StoryStagePanelsResponse) => {
				if (cancelled) return;
				setServerEnabled(res.enabled);
				setPanels(res.enabled ? res.panels : []);
			},
			() => {
				if (!cancelled) setPanels([]);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [active, enabled, storyId, headNodeId, initialPanels]);

	if (!enabled || !serverEnabled) return null;

	const title = panels[0]?.title ?? "舞台面板";
	const highlights = collectStageHudHighlights(panels);

	return (
		<section
			className="next-stage-hud"
			aria-label={title}
			data-testid={NEXT_TESTIDS.stagePanelHud}
		>
			<div className="next-stage-hud-bar">
				<div className="next-stage-hud-summary">
					<span className="next-badge next-badge-accent">{title}</span>
					{highlights.length > 0 ? (
						highlights.map((text) => (
							<span key={text} className="next-badge">
								{text}
							</span>
						))
					) : (
						<span className="next-muted">当前局面待记录</span>
					)}
				</div>
				<button
					type="button"
					className="next-btn next-btn-ghost"
					aria-expanded={expanded}
					data-testid={NEXT_TESTIDS.stagePanelHudToggle}
					onClick={() => setExpanded((v) => !v)}
				>
					{expanded ? "收起面板" : "展开面板"}
				</button>
			</div>
			{expanded ? (
				<div
					className="next-stage-hud-body"
					data-testid={NEXT_TESTIDS.stagePanelHudBody}
				>
					{panels.length === 0 ? (
						<p className="next-muted" style={{ margin: 0 }}>
							暂无舞台面板内容
						</p>
					) : (
						panels.map((panel) => (
							<div key={panel.panelId} className="next-stack">
								{panel.sections.map((section) => (
									<div key={section.id} className="next-stack">
										<strong style={{ fontSize: "var(--t-sm)" }}>
											{section.title}
										</strong>
										<div className="next-stage-hud-grid">
											{section.widgets.map((w) => (
												<div key={w.id} className="next-stage-hud-widget">
													<div className="next-stage-hud-widget-title">
														{w.title}
													</div>
													{renderWidgetBody(w)}
												</div>
											))}
										</div>
									</div>
								))}
							</div>
						))
					)}
				</div>
			) : null}
		</section>
	);
});
