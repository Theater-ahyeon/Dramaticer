import type {
	StagePanelView as StagePanelData,
	StagePanelWidgetView,
	StoryStagePanelsResponse,
} from "@dramaticer/protocol";
import { api } from "../api";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import { TLink, useLoad } from "./ui";

export function StagePanelView({
	storyId,
	tick,
	hideWhenEmpty = false,
}: {
	readonly storyId: string;
	readonly tick: number;
	readonly hideWhenEmpty?: boolean;
}) {
	const state = useLoad<StoryStagePanelsResponse>(
		() => api.getStoryStagePanel(storyId),
		[storyId, tick],
	);

	if (state.error !== null) {
		if (hideWhenEmpty) return null;
		return (
			<div className="sp-empty" role="alert">
				<p className="v4err" style={{ margin: "0 0 8px" }}>
					{state.error}
				</p>
				<button type="button" className="btn ghost sm" onClick={state.reload}>
					重试
				</button>
			</div>
		);
	}
	if (state.data === null) {
		return hideWhenEmpty ? null : (
			<div className="sp-empty muted">正在加载舞台面板…</div>
		);
	}
	return (
		<StagePanelContent
			response={state.data}
			storyId={storyId}
			hideWhenEmpty={hideWhenEmpty}
		/>
	);
}

export function StagePanelContent({
	response,
	storyId,
	hideWhenEmpty = false,
}: {
	readonly response: StoryStagePanelsResponse;
	readonly storyId?: string;
	readonly hideWhenEmpty?: boolean;
}) {
	const sandboxHost = useStorySandboxHost();
	if (!response.enabled) {
		if (hideWhenEmpty) return null;
		return (
			<div className="sp-empty muted" data-testid="stage-panel-disabled">
				<p style={{ margin: 0 }}>
					{sandboxHost.enabled
						? "当前故事已启用原卡交互界面，原卡专属面板请在分屏或弹窗中查看。"
						: "当前故事已关闭舞台面板，可在「故事设置 → 功能」中重新开启。"}
				</p>
				<div
					style={{
						marginTop: 8,
						display: "flex",
						flexWrap: "wrap",
						gap: 6,
					}}
				>
					{sandboxHost.enabled ? (
						<button
							type="button"
							className="btn gold sm"
							onClick={() => sandboxHost.openHost()}
						>
							打开原卡界面
						</button>
					) : null}
					{storyId ? (
						<TLink
							className="btn ghost sm"
							to={`/stories/${encodeURIComponent(storyId)}/prefs?tab=feat`}
						>
							前往功能设置
						</TLink>
					) : null}
				</div>
			</div>
		);
	}
	const nonEmptyPanels = response.panels.filter(
		(panel) => panel.sections.length > 0,
	);
	if (nonEmptyPanels.length === 0) {
		if (hideWhenEmpty) return null;
		return (
			<div className="sp-empty muted" data-testid="stage-panel-empty">
				暂无舞台面板数据，推进剧情或补充角色与物品信息后会在此呈现。
			</div>
		);
	}
	return (
		<div className="sp-root" data-testid="stage-panel-root">
			{nonEmptyPanels.map((panel) => (
				<PanelBlock key={panel.panelId} panel={panel} />
			))}
		</div>
	);
}

function PanelBlock({ panel }: { readonly panel: StagePanelData }) {
	return (
		<section className="sp-panel" aria-label={panel.title}>
			<header className="sp-panel-head">
				<span className="sp-panel-title">{panel.title}</span>
			</header>
			<div className="sp-sections">
				{panel.sections.map((section) => (
					<div className="sp-section" key={section.id}>
						<div className="sp-section-title">{section.title}</div>
						<div className="sp-widgets">
							{section.widgets.map((widget) => (
								<WidgetBlock key={widget.id} widget={widget} />
							))}
						</div>
					</div>
				))}
			</div>
		</section>
	);
}

function WidgetBlock({ widget }: { readonly widget: StagePanelWidgetView }) {
	switch (widget.kind) {
		case "stat_bars":
			return (
				<div className="sp-widget" data-widget-kind="stat_bars">
					<div className="sp-widget-title">{widget.title}</div>
					<div className="sp-bars">
						{widget.items.map((item) => {
							const ratio =
								item.max > 0
									? Math.min(100, Math.max(0, (item.value / item.max) * 100))
									: 0;
							return (
								<div className="sp-bar-row" key={item.key}>
									<div className="sp-bar-meta">
										<span>{item.label}</span>
										<span className="sp-bar-val">{item.displayValue}</span>
									</div>
									<div className="sp-bar-track">
										<div
											className="sp-bar-fill"
											data-tone={item.tone ?? "neutral"}
											style={{ width: `${ratio}%` }}
										/>
									</div>
								</div>
							);
						})}
					</div>
				</div>
			);

		case "kv_grid":
			return (
				<div className="sp-widget" data-widget-kind="kv_grid">
					<div className="sp-widget-title">{widget.title}</div>
					<div className="sp-kv-grid">
						{widget.items.map((item, idx) => (
							<div className="sp-kv-cell" key={`${item.label}-${idx}`}>
								<div className="sp-kv-label">{item.label}</div>
								<div className="sp-kv-val">{item.value}</div>
								{item.hint ? (
									<div className="sp-kv-hint muted">{item.hint}</div>
								) : null}
							</div>
						))}
					</div>
				</div>
			);

		case "entity_cards":
			return (
				<div className="sp-widget" data-widget-kind="entity_cards">
					<div className="sp-widget-title">{widget.title}</div>
					<div className="sp-cards">
						{widget.items.map((item) => (
							<article className="sp-card" key={item.id}>
								<div className="sp-card-top">
									<strong>{item.name}</strong>
									<span className="tag">{item.role}</span>
								</div>
								{item.summary ? (
									<p className="sp-card-sum">{item.summary}</p>
								) : null}
								{item.dynamicNow ? (
									<div className="sp-card-now">{item.dynamicNow}</div>
								) : null}
							</article>
						))}
					</div>
				</div>
			);

		case "inventory_list":
			return (
				<div className="sp-widget" data-widget-kind="inventory_list">
					<div className="sp-widget-title">{widget.title}</div>
					<ul className="sp-list">
						{widget.items.map((item) => (
							<li className="sp-list-item" key={item.id}>
								<div className="sp-list-main">
									<strong>{item.name}</strong>
									{item.holder ? (
										<span className="tag">{item.holder}</span>
									) : null}
									{item.location ? (
										<span className="muted sp-sub">{item.location}</span>
									) : null}
								</div>
								{item.detail ? (
									<div className="muted sp-detail">{item.detail}</div>
								) : null}
							</li>
						))}
					</ul>
				</div>
			);

		case "relation_list":
			return (
				<div className="sp-widget" data-widget-kind="relation_list">
					<div className="sp-widget-title">{widget.title}</div>
					<ul className="sp-list">
						{widget.items.map((item, idx) => (
							<li
								className="sp-list-item"
								key={`${item.fromName}-${item.toName}-${idx}`}
							>
								<div className="sp-list-main">
									<span>
										{item.fromName} → {item.toName}
									</span>
									<span className="tag">{item.label}</span>
								</div>
								{item.tension ? (
									<div className="muted sp-detail">{item.tension}</div>
								) : null}
							</li>
						))}
					</ul>
				</div>
			);
	}
}
