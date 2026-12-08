import type {
	RelationChange,
	RelationHistoryView,
	RelationPairHistory,
} from "@dramaticer/protocol";
import { useEffect, useId } from "react";
import { localizeDisplayValue, localizeFieldName } from "./memory-localize";
import { TLink, useHorizontalScrollAffordance } from "./ui";
import "./RelationPanel.css";

const AFFECTION_LABELS = ["敌对", "冷淡", "平常", "亲近", "倾心"] as const;
const TRACKS = [
	["affectionInner", "内在"],
	["affectionOuter", "外在"],
] as const;

function formatValue(value: unknown): string {
	if (value === null) return "无";
	if (typeof value === "string") return String(localizeDisplayValue(value));
	return JSON.stringify(value) ?? "无";
}

function directionOf(change: RelationChange): string {
	if (change.to === null) return "删除";
	if (!TRACKS.some(([field]) => field === change.field)) return "变化";
	const from = AFFECTION_LABELS.findIndex((label) => label === change.from);
	const to = AFFECTION_LABELS.findIndex((label) => label === change.to);
	if (from < 0 || to < 0) return "变化";
	return to > from ? "升" : to < from ? "降" : "不变";
}

function AffectionTrack({
	label,
	value,
}: {
	readonly label: string;
	readonly value: unknown;
}) {
	const current = AFFECTION_LABELS.findIndex((level) => level === value);
	return (
		<section className="relation-track">
			<header>
				<h3>{label}</h3>
				<span>当前：{current < 0 ? "未记录" : AFFECTION_LABELS[current]}</span>
			</header>
			<ol aria-label={`${label}好感`}>
				{AFFECTION_LABELS.map((level, index) => (
					<li
						key={level}
						aria-label={`${label}好感：${level}`}
						aria-current={index === current ? "step" : undefined}
						data-active={index === current}
					>
						<span>{index + 1}</span>
						{level}
					</li>
				))}
			</ol>
		</section>
	);
}

function ChangeRow({
	storyId,
	change,
}: {
	readonly storyId: string;
	readonly change: RelationChange;
}) {
	return (
		<li className="relation-change" data-direction={directionOf(change)}>
			<div className="relation-change-head">
				<TLink
					className="relation-source"
					to={`/stories/${encodeURIComponent(storyId)}/play?node=${encodeURIComponent(change.nodeId)}`}
				>
					第 {change.floorNo ?? "—"} 楼
				</TLink>
				<span>{localizeFieldName(change.field)}</span>
				<span className="relation-direction">{directionOf(change)}</span>
			</div>
			<p className="relation-values">
				<span>{formatValue(change.from)}</span>
				<span aria-hidden="true"> → </span>
				<span>{change.to === null ? "移除" : formatValue(change.to)}</span>
			</p>
			{change.reason === null ? null : (
				<p className="relation-reason">转折说明：{change.reason}</p>
			)}
		</li>
	);
}

function PairView({
	storyId,
	selected,
}: {
	readonly storyId: string;
	readonly selected: RelationPairHistory;
}) {
	const titleId = useId();
	const inertia = selected.current.inertia;
	return (
		<div className="relation-pair-view">
			<div className="relation-tracks">
				{TRACKS.map(([field, label]) => (
					<AffectionTrack
						key={field}
						label={label}
						value={selected.current[field]}
					/>
				))}
			</div>
			<p className="relation-inertia">
				变化惯性：{inertia === undefined ? "未记录" : formatValue(inertia)}
				<span>记录的变化惯性，不作预测。</span>
			</p>
			<section className="relation-changes" aria-labelledby={titleId}>
				<h3 id={titleId}>变化记录</h3>
				{selected.changes.length === 0 ? (
					<p className="relation-empty">这个人物对还没有变化记录。</p>
				) : (
					<ul>
						{selected.changes.map((change, index) => (
							<ChangeRow
								key={`${change.nodeId}:${change.field}:${index}`}
								storyId={storyId}
								change={change}
							/>
						))}
					</ul>
				)}
			</section>
		</div>
	);
}

/** 人物对的关系演变；所有内容从现有楼层 diff 与当前快照派生（零 LLM）。 */
export function RelationPanel({
	storyId,
	data,
	error,
	loading,
	onReload,
	onSelect,
}: {
	readonly storyId: string;
	readonly data: RelationHistoryView | null;
	readonly error: string | null;
	readonly loading: boolean;
	readonly onReload: () => void;
	readonly onSelect: (pair: {
		readonly from: string;
		readonly to: string;
	}) => void;
}) {
	const panelId = useId();
	const listRef = useHorizontalScrollAffordance<HTMLDivElement>(
		`${data?.selected?.from ?? ""}:${data?.selected?.to ?? ""}:${data?.pairs.length ?? 0}`,
	);
	const selected = data?.selected ?? null;
	useEffect(() => {
		if (selected === null) return;
		listRef.current
			?.querySelector('[aria-selected="true"]')
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [selected, listRef]);

	if (error !== null) {
		return (
			<div className="relation-panel relation-error" role="alert">
				<span>{error}</span>
				<button type="button" className="btn ghost sm" onClick={onReload}>
					重试
				</button>
			</div>
		);
	}
	if (data === null) {
		return <p className="v4empty">正在读取关系演变…</p>;
	}
	if (data.pairs.length === 0) {
		return <p className="relation-empty">还没有可查看的人物对关系。</p>;
	}
	return (
		<div className="relation-panel">
			<div
				className="relation-pairs"
				role="tablist"
				aria-label="选择人物对"
				ref={listRef}
			>
				{data.pairs.map((pair, index) => {
					const active =
						pair.from === selected?.from && pair.to === selected?.to;
					const label = `${pair.from} → ${pair.to} · ${pair.changeCount} 次变化 · ${
						pair.lastFloorNo === null
							? "暂无变化楼层"
							: `最近第 ${pair.lastFloorNo} 楼`
					}`;
					return (
						<button
							type="button"
							role="tab"
							key={`${pair.from}:${pair.to}`}
							id={`${panelId}-pair-${index}`}
							aria-selected={active}
							aria-controls={`${panelId}-view`}
							aria-label={label}
							tabIndex={active || (selected === null && index === 0) ? 0 : -1}
							onClick={() => onSelect({ from: pair.from, to: pair.to })}
						>
							{label}
						</button>
					);
				})}
			</div>
			{selected === null ? (
				<p className="relation-empty">选择人物对，查看关系如何变化。</p>
			) : (
				<div
					className="relation-view"
					role="tabpanel"
					id={`${panelId}-view`}
					aria-labelledby={`${panelId}-pair-${data.pairs.findIndex(
						(pair) => pair.from === selected.from && pair.to === selected.to,
					)}`}
				>
					<PairView storyId={storyId} selected={selected} />
				</div>
			)}
			{loading ? <span className="relation-loading">正在更新…</span> : null}
		</div>
	);
}

export default RelationPanel;
