import { parseLocalizedLedgerValue } from "@dramaticer/core/ledger-labels";
import type {
	BackgroundHealthView,
	ChannelsView,
	ContextBreakdownResponse,
	ReplayMode,
	StoryDockView,
} from "@dramaticer/protocol";
import { Suspense, lazy, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { DockHealthBar } from "./DockHealthBar";
import { localizeDisplayValue, localizeFieldName } from "./memory-localize";
import {
	Editable,
	formatTokens,
	showValue,
	sp,
	useAct,
	useHorizontalScrollAffordance,
	useLoad,
} from "./ui";

const DirectionPanel = lazy(() =>
	import("./Direction").then((m) => ({ default: m.DirectionPanel })),
);
const StagePanelView = lazy(() =>
	import("./StagePanelView").then((m) => ({ default: m.StagePanelView })),
);

export type DockTab = "stage" | "dir" | "mem" | "ctx";

type ContextBreakdownItem = NonNullable<
	ContextBreakdownResponse["breakdown"]
>["categories"][number]["items"][number];

/** 这一条在哪个页面、哪一处能改；拿不到具体对象时回到它所属的分页。 */
function contextHref(base: string, item: ContextBreakdownItem): string {
	const source = item.source;
	switch (source.kind) {
		case "lore":
			return `${base}/lore?entry=${encodeURIComponent(source.id)}`;
		case "wiki":
			return `${base}/memory?tab=wiki&page=${encodeURIComponent(source.id)}`;
		case "state":
			return `${base}/memory?tab=state&focus=${encodeURIComponent(source.target)}`;
		case "summary":
			return `${base}/memory?tab=line&focus=${encodeURIComponent(source.id)}`;
		case "pref":
			return `${base}/memory?tab=rule&focus=${encodeURIComponent(source.id)}`;
		case "outline":
			return `${base}/outline?focus=${encodeURIComponent(source.id)}`;
		case "floor":
		case "scene":
			return `${base}/play?node=${encodeURIComponent(source.nodeId)}`;
		case "card":
			return `${base}/prefs?tab=adv`;
		case "extension":
			if (
				source.pluginId === "native.canon" &&
				source.meta?.eventId !== undefined
			) {
				return `${base}/memory?tab=canon&event=${String(source.meta.eventId)}`;
			}
			return `${base}/${item.page}${item.tab === null ? "" : `?tab=${item.tab}`}`;
		case "codex":
			return `${base}/lore?codex=${encodeURIComponent(source.section)}&focus=${encodeURIComponent(source.id)}`;
		default:
			return `${base}/${item.page}${item.tab === null ? "" : `?tab=${item.tab}`}`;
	}
}

const CTX_COLOR: Record<string, string> = {
	pref: "--ctx-pref",
	timeline: "--ctx-timeline",
	raw: "--ctx-raw",
	state: "--ctx-state",
	record: "--ctx-record",
	wiki: "--ctx-wiki",
	lore: "--ctx-lore",
	director: "--ctx-director",
	other: "--ctx-other",
};

/** 故事页右侧的停靠栏：导演、记忆、上下文三页。 */
export function Dock({
	storyId,
	tab,
	onTab,
	tick,
	visible = true,
	onChanged,
	onOpenContextFull,
	backgroundHealth,
	channels: externalChannels,
	externalDock,
	replayBusy = false,
	fallbackStartNodeId = null,
	onJumpToNode,
	onReplay,
	onSwitchBranch,
}: {
	readonly storyId: string;
	readonly tab: DockTab;
	readonly onTab: (tab: DockTab) => void;
	readonly tick: number;
	readonly visible?: boolean;
	readonly onChanged: () => void;
	readonly onOpenContextFull?: (nodeId: string | null) => void;
	readonly backgroundHealth?: BackgroundHealthView | null;
	readonly channels?: ChannelsView | null;
	readonly externalDock?: StoryDockView | null;
	readonly replayBusy?: boolean;
	readonly fallbackStartNodeId?: string | null;
	readonly onJumpToNode?: (nodeId: string) => void;
	readonly onReplay?: (mode: ReplayMode, startNodeId?: string) => void;
	readonly onSwitchBranch?: (branchHeadId: string) => void;
}) {
	const act = useAct();
	const tabsRef = useHorizontalScrollAffordance<HTMLDivElement>(tab);
	const memory = useLoad<StoryDockView | null>(
		() =>
			externalDock !== undefined
				? Promise.resolve(externalDock)
				: visible && tab === "mem"
					? api.get<StoryDockView>(sp(storyId, "/dock"))
					: Promise.resolve(null),
		[storyId, tick, visible, tab, externalDock],
	);
	const context = useLoad<ContextBreakdownResponse | null>(
		() =>
			visible && tab === "ctx"
				? api.get<ContextBreakdownResponse>(sp(storyId, "/context"))
				: Promise.resolve(null),
		[storyId, tick, visible, tab],
	);
	const fetchedChannels = useLoad<ChannelsView | null>(
		() =>
			externalChannels !== undefined
				? Promise.resolve(externalChannels)
				: api.getChannels().catch(() => null),
		[storyId, externalChannels],
	);
	const channelsData =
		externalChannels !== undefined ? externalChannels : fetchedChannels.data;
	const [category, setCategory] = useState<string | null>(null);
	const writerAlias = channelsData?.roles.writer ?? null;
	const writerModel =
		writerAlias === null
			? null
			: (channelsData?.models.find((m) => m.alias === writerAlias) ?? null);
	const writerChannel =
		writerModel === null
			? null
			: (channelsData?.channels.find((c) => c.id === writerModel.channels[0]) ??
				null);

	const categories = context.data?.breakdown?.categories ?? [];
	const catTotal = categories.reduce((sum, item) => sum + item.tokens, 0);
	const breakdown = context.data?.breakdown ?? null;
	const budgetPct =
		breakdown !== null && breakdown.budgetTokens > 0
			? Math.min(
					100,
					Math.round((breakdown.totalTokens / breakdown.budgetTokens) * 100),
				)
			: null;
	useEffect(() => {
		if (categories.length === 0) return;
		if (category === null || !categories.some((item) => item.id === category)) {
			setCategory(categories[0]?.id ?? null);
		}
	}, [category, categories]);

	const base = `/stories/${encodeURIComponent(storyId)}`;
	const active =
		categories.find((item) => item.id === category) ?? categories[0] ?? null;

	return (
		<aside className="dock" id="dock">
			<div className="tabs dock-tabs" role="tablist" ref={tabsRef}>
				{(
					[
						["stage", "舞台"],
						["dir", "导演"],
						["mem", "记忆"],
						["ctx", "上下文"],
					] as const
				).map(([id, label]) => (
					<button
						type="button"
						role="tab"
						key={id}
						aria-selected={tab === id}
						onClick={() => onTab(id)}
					>
						{label}
					</button>
				))}
			</div>
			<div className="dock-scroll">
				{tab === "stage" ? (
					<div className="sec">
						<Suspense fallback={<p className="muted">正在读取舞台…</p>}>
							<StagePanelView storyId={storyId} tick={tick} />
						</Suspense>
					</div>
				) : null}

				{tab === "dir" ? (
					<div className="sec">
						<Suspense fallback={<p className="muted">正在读取导演面板…</p>}>
							<DirectionPanel
								storyId={storyId}
								compact
								tick={tick}
								onChanged={onChanged}
							/>
						</Suspense>
					</div>
				) : null}

				{tab === "mem" ? (
					<div className="sec">
						{memory.error !== null ? (
							<div className="v4err">
								<span>{memory.error}</span>
								<button
									type="button"
									className="btn ghost sm"
									onClick={memory.reload}
								>
									重试
								</button>
							</div>
						) : memory.loading && memory.data === null ? (
							<p className="muted" style={{ fontSize: 13 }}>
								正在读取记忆…
							</p>
						) : null}
						<div className="label">
							<span>在场</span>
							<Link
								to={`${base}/memory`}
								className="btn ghost sm"
								style={{ textDecoration: "none" }}
							>
								打开记忆 ›
							</Link>
						</div>
						{(memory.data?.present ?? []).map((person) => (
							<div className="card who-card" key={person.name}>
								<h3>{person.name}</h3>
								<dl>
									{person.want === null ? null : (
										<>
											<dt>想要</dt>
											<dd>{person.want}</dd>
										</>
									)}
									{person.hides.length === 0 ? null : (
										<>
											<dt>瞒着</dt>
											<dd>{person.hides.join("；")}</dd>
										</>
									)}
									{person.now.map((item) => (
										<span key={item.target} style={{ display: "contents" }}>
											<dt>{localizeFieldName(item.item)}</dt>
											<Editable
												as="dd"
												value={showValue(localizeDisplayValue(item.value))}
												onCommit={(text) =>
													void act(
														() =>
															api.call("POST", sp(storyId, "/memory/state"), {
																path: item.path,
																value: parseLocalizedLedgerValue(
																	text,
																	item.path,
																	item.value,
																),
															}),
														() => {
															memory.reload();
															onChanged();
														},
													)
												}
											/>
										</span>
									))}
								</dl>
							</div>
						))}
						{memory.data !== null && memory.data.present.length === 0 ? (
							<p className="v4empty" style={{ padding: 0 }}>
								自动记录还没有记下这一场谁在场。
							</p>
						) : null}
						<div className="label">
							<span>秘密</span>
							<Link
								to={`${base}/memory?tab=secret`}
								className="btn ghost sm"
								style={{ textDecoration: "none" }}
							>
								管理 ›
							</Link>
						</div>
						<div className="rows">
							{(memory.data?.secrets ?? []).length === 0 &&
							memory.data !== null ? (
								<p className="muted" style={{ fontSize: 13 }}>
									暂无
								</p>
							) : (
								(memory.data?.secrets ?? []).map((secret) => (
									<Link
										key={secret.id}
										to={`${base}/memory?tab=secret`}
										className="dock-row-link"
									>
										<span>{secret.text}</span>
										<span>
											{secret.knowers.length > 0
												? `仅 ${secret.knowers.join("、")} 知情`
												: "尚无人知晓"}
										</span>
									</Link>
								))
							)}
						</div>
						<div className="label">
							<span>即将涉及</span>
						</div>
						<div className="rows">
							{(memory.data?.soon ?? []).length === 0 &&
							memory.data !== null ? (
								<p className="muted" style={{ fontSize: 13 }}>
									暂无
								</p>
							) : (
								(memory.data?.soon ?? []).map((person) => (
									<Link
										key={person.pageId}
										to={`${base}/memory?tab=wiki&page=${encodeURIComponent(person.pageId)}`}
										className="dock-row-link"
									>
										<span>{person.name}</span>
										<span>{person.floorsAgo} 楼没出场 ›</span>
									</Link>
								))
							)}
						</div>
					</div>
				) : null}

				{tab === "ctx" ? (
					<div className="sec">
						<div className="label">
							<span>本轮上下文</span>
							<span className="ctxhead-acts">
								{(context.data?.droppedCount ?? 0) > 0 ? (
									<span className="pill mute">
										未带入 {context.data?.droppedCount}
									</span>
								) : null}
								{breakdown === null ? null : (
									<span className="num">
										共 {formatTokens(breakdown.totalTokens)} 字量
										{budgetPct === null ? "" : ` · 占预算 ${budgetPct}%`}
									</span>
								)}
								{onOpenContextFull === undefined ? null : (
									<button
										type="button"
										className="btn ghost sm"
										disabled={
											context.data?.nodeId === null ||
											context.data?.nodeId === undefined
										}
										onClick={() =>
											onOpenContextFull(context.data?.nodeId ?? null)
										}
									>
										查看上下文全文
									</button>
								)}
							</span>
						</div>
						{context.error !== null ? (
							<div className="v4err">
								<span>{context.error}</span>
								<button
									type="button"
									className="btn ghost sm"
									onClick={context.reload}
								>
									重试
								</button>
							</div>
						) : context.loading && context.data === null ? (
							<p className="muted" style={{ fontSize: 13 }}>
								正在读取上下文…
							</p>
						) : context.data !== null && context.data.breakdown === null ? (
							<p className="v4empty" style={{ padding: 0 }}>
								暂无
							</p>
						) : null}
						<div className="ctx-model-badge">
							<span className="muted">当前正文模型</span>
							<Link
								to="/settings"
								className="pill"
								style={{ textDecoration: "none" }}
							>
								{writerModel
									? `${writerModel.id}${writerChannel ? ` · ${writerChannel.id}` : ""}`
									: "未设置模型"}
							</Link>
						</div>
						{categories.length === 0 ? null : (
							<div className="ctxbar">
								{categories.map((item) => {
									const pct =
										catTotal > 0
											? Math.round((item.tokens / catTotal) * 100)
											: 0;
									return (
										<button
											type="button"
											key={item.id}
											style={{
												flex: Math.max(item.tokens, 1),
												background: `var(${CTX_COLOR[item.id] ?? "--soft"})`,
											}}
											title={`${item.label}（${pct}%）`}
											aria-label={`${item.label} ${pct}%`}
											aria-pressed={item.id === active?.id}
											onClick={() => setCategory(item.id)}
										/>
									);
								})}
							</div>
						)}
						{categories.length === 0 ? null : (
							<div className="ctxlegend" aria-label="上下文分类图例">
								{categories.map((item) => {
									const pct =
										catTotal > 0
											? Math.round((item.tokens / catTotal) * 100)
											: 0;
									return (
										<button
											type="button"
											key={item.id}
											className="legenditem"
											data-active={item.id === active?.id || undefined}
											aria-pressed={item.id === active?.id}
											onClick={() => setCategory(item.id)}
										>
											<i
												style={{
													background: `var(${CTX_COLOR[item.id] ?? "--soft"})`,
												}}
											/>
											<span>{item.label}</span>
											<span className="num">
												{formatTokens(item.tokens)} · {pct}%
											</span>
										</button>
									);
								})}
							</div>
						)}
						<div className="rows ctxitems">
							{active === null ? null : (
								<>
									<div>
										<span>
											<b>{active.label}</b>
										</span>
									</div>
									{active.items.map((item, index) => (
										<div key={`${item.label}-${index}`}>
											<span>{item.label}</span>
											<span>
												<Link
													className="btn ghost sm"
													style={{ textDecoration: "none" }}
													to={contextHref(base, item)}
												>
													去修改 ›
												</Link>
											</span>
										</div>
									))}
								</>
							)}
						</div>
					</div>
				) : null}
			</div>
			{backgroundHealth !== undefined ? (
				<div className="dock-foot">
					<DockHealthBar
						health={backgroundHealth}
						replayBusy={replayBusy}
						fallbackStartNodeId={fallbackStartNodeId}
						onJumpToNode={onJumpToNode ?? (() => {})}
						onReplay={onReplay ?? (() => {})}
						onSwitchBranch={onSwitchBranch}
					/>
				</div>
			) : null}
		</aside>
	);
}
