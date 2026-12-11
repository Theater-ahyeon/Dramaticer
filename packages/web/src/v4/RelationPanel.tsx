import type {
	JsonValue,
	RelationChange,
	RelationHistoryView,
	RelationPairHistory,
} from "@dramaticer/protocol";
import { useEffect, useId, useState } from "react";
import { api } from "../api";
import { localizeDisplayValue, localizeFieldName } from "./memory-localize";
import {
	TLink,
	emitStoryMutated,
	errorText,
	useHorizontalScrollAffordance,
	useToast,
} from "./ui";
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

function textValue(value: unknown): string {
	return typeof value === "string" ? value : "";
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
	field,
	value,
	busy,
	onPickLevel,
}: {
	readonly label: string;
	readonly field: "affectionInner" | "affectionOuter";
	readonly value: unknown;
	readonly busy: boolean;
	readonly onPickLevel: (
		field: "affectionInner" | "affectionOuter",
		level: (typeof AFFECTION_LABELS)[number],
	) => void;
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
						<button
							type="button"
							className="relation-step-btn"
							disabled={busy}
							aria-pressed={index === current}
							title={`将${label}好感设为「${level}」并锁定`}
							onClick={() => onPickLevel(field, level)}
						>
							<span>{index + 1}</span>
							<span>{level}</span>
						</button>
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
	onMutated,
}: {
	readonly storyId: string;
	readonly selected: RelationPairHistory;
	readonly onMutated: () => void;
}) {
	const titleId = useId();
	const toast = useToast();
	const inertia = selected.current.inertia;
	const [busy, setBusy] = useState(false);
	const [typeDraft, setTypeDraft] = useState(() =>
		textValue(selected.current.type),
	);
	const [stageDraft, setStageDraft] = useState(() =>
		textValue(selected.current.stage),
	);
	const [noteDraft, setNoteDraft] = useState(() =>
		textValue(selected.current.turningPoint),
	);
	const [inertiaDraft, setInertiaDraft] = useState(() =>
		typeof inertia === "number" && Number.isFinite(inertia)
			? String(inertia)
			: "",
	);
	const [editError, setEditError] = useState<string | null>(null);

	useEffect(() => {
		setTypeDraft(textValue(selected.current.type));
		setStageDraft(textValue(selected.current.stage));
		setNoteDraft(textValue(selected.current.turningPoint));
		setInertiaDraft(
			typeof selected.current.inertia === "number" &&
				Number.isFinite(selected.current.inertia)
				? String(selected.current.inertia)
				: "",
		);
		setEditError(null);
	}, [selected]);

	const writeField = async (
		field: string,
		value: JsonValue | null,
		successText: string,
	) => {
		setBusy(true);
		setEditError(null);
		try {
			await api.updateMemoryState(storyId, {
				path: ["relation", selected.from, selected.to, field],
				value,
			});
			toast(successText);
			onMutated();
			emitStoryMutated(storyId);
		} catch (error) {
			const msg = errorText(error);
			setEditError(msg);
			toast(msg);
		} finally {
			setBusy(false);
		}
	};

	const saveDetails = async () => {
		const trimmedType = typeDraft.trim();
		const trimmedStage = stageDraft.trim();
		const trimmedNote = noteDraft.trim();
		const trimmedInertia = inertiaDraft.trim();
		let parsedInertia: number | null = null;
		if (trimmedInertia !== "") {
			const num = Number(trimmedInertia);
			if (!Number.isFinite(num) || num < 0 || num > 1) {
				setEditError("变化惯性必须是 0 到 1 之间的数字");
				return;
			}
			parsedInertia = num;
		}
		const updates: Array<[string, JsonValue | null]> = [];
		if (trimmedType !== textValue(selected.current.type)) {
			updates.push(["type", trimmedType === "" ? null : trimmedType]);
		}
		if (trimmedStage !== textValue(selected.current.stage)) {
			updates.push(["stage", trimmedStage === "" ? null : trimmedStage]);
		}
		if (trimmedNote !== textValue(selected.current.turningPoint)) {
			updates.push(["turningPoint", trimmedNote === "" ? null : trimmedNote]);
		}
		const prevInertia =
			typeof selected.current.inertia === "number" &&
			Number.isFinite(selected.current.inertia)
				? selected.current.inertia
				: null;
		if (parsedInertia !== prevInertia) {
			updates.push(["inertia", parsedInertia]);
		}
		if (updates.length === 0) {
			toast("没有需要保存的改动");
			return;
		}
		setBusy(true);
		setEditError(null);
		try {
			for (const [field, value] of updates) {
				await api.updateMemoryState(storyId, {
					path: ["relation", selected.from, selected.to, field],
					value,
				});
			}
			toast(`已更新「${selected.from} → ${selected.to}」关系并锁定`);
			onMutated();
			emitStoryMutated(storyId);
		} catch (error) {
			const msg = errorText(error);
			setEditError(msg);
			toast(msg);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="relation-pair-view">
			<div className="relation-tracks">
				{TRACKS.map(([field, label]) => (
					<AffectionTrack
						key={field}
						label={label}
						field={field}
						value={selected.current[field]}
						busy={busy}
						onPickLevel={(targetField, level) =>
							void writeField(
								targetField,
								level,
								`已将${label}好感设为「${level}」并锁定`,
							)
						}
					/>
				))}
			</div>
			<p className="relation-inertia">
				变化惯性：{inertia === undefined ? "未记录" : formatValue(inertia)}
				<span>点击上方好感刻度或直接编辑下方关系属性，保存即锁定。</span>
			</p>
			<form
				className="relation-edit-form"
				aria-label="编辑当前关系属性"
				onSubmit={(event) => {
					event.preventDefault();
					void saveDetails();
				}}
			>
				<label>
					<span>关系类型</span>
					<input
						type="text"
						className="v4in"
						placeholder="例：搭档 / 宿敌 / 暗中戒备"
						value={typeDraft}
						disabled={busy}
						onChange={(event) => setTypeDraft(event.target.value)}
					/>
				</label>
				<label>
					<span>当前阶段 / 备注</span>
					<input
						type="text"
						className="v4in"
						placeholder="例：合作中暗存猜疑"
						value={stageDraft}
						disabled={busy}
						onChange={(event) => setStageDraft(event.target.value)}
					/>
				</label>
				<label>
					<span>转折说明</span>
					<input
						type="text"
						className="v4in"
						placeholder="例：共同经历熄灯试台风波"
						value={noteDraft}
						disabled={busy}
						onChange={(event) => setNoteDraft(event.target.value)}
					/>
				</label>
				<label>
					<span>变化惯性（0~1）</span>
					<input
						type="number"
						step="0.05"
						min="0"
						max="1"
						className="v4in"
						placeholder="留空不限"
						value={inertiaDraft}
						disabled={busy}
						onChange={(event) => setInertiaDraft(event.target.value)}
					/>
				</label>
				<div className="relation-edit-actions">
					<button type="submit" className="btn gold sm" disabled={busy}>
						{busy ? "保存中…" : "保存并锁定关系"}
					</button>
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy}
						onClick={() =>
							void writeField("affectionInner", null, "已解锁/重置内在好感覆盖")
						}
					>
						清除内在好感
					</button>
				</div>
				{editError === null ? null : (
					<p className="relation-edit-err" role="alert">
						{editError}
					</p>
				)}
			</form>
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

/** 人物对的关系演变与就地编辑；所有内容从现有楼层 diff 与当前快照派生（零 LLM）。 */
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
					<PairView
						storyId={storyId}
						selected={selected}
						onMutated={onReload}
					/>
				</div>
			)}
			{loading ? <span className="relation-loading">正在更新…</span> : null}
		</div>
	);
}

export default RelationPanel;
