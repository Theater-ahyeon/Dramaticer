import { parseLocalizedLedgerValue } from "@dramaticer/core/ledger-labels";
import type {
	ApiOkResult,
	EntityRelationView,
	KnowledgeView,
	NotebookUpdateResponse,
	RelationHistoryView,
	StoryDockPresentActorView,
	StoryEntitiesView,
	StoryMemoryView,
	WorldCodexView,
} from "@dramaticer/protocol";

type Entity = StoryEntitiesView["entities"][number];
type MemoryStateItem = StoryMemoryView["state"][number];
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import "./EntityQuickCard.css";
import {
	type QuickCardStateField,
	matchesEntityIdentity,
	normalizeActorKey,
	projectActorKnowledge,
	projectEntityQuickState,
} from "./knowledge-projection";
import {
	localizeDisplayValue,
	localizeFieldName,
	localizeSegmentName,
} from "./memory-localize";
import {
	TLink,
	errorText,
	isImeComposing,
	showValue,
	sp,
	useToast,
} from "./ui";

export type { QuickCardStateField };

export interface EntityQuickCardTarget {
	readonly entity: Entity;
	readonly anchorRect: {
		readonly top: number;
		readonly bottom: number;
		readonly left: number;
		readonly width: number;
	};
}

export interface EntityQuickCardSnapshot {
	readonly memory: StoryMemoryView | null;
	readonly codex: WorldCodexView | null;
	readonly knowledge: KnowledgeView | null;
	readonly relationHistory: RelationHistoryView | null;
}

const QUICK_CARD_CACHE = new Map<string, EntityQuickCardSnapshot>();
const EMPTY_SNAP: EntityQuickCardSnapshot = {
	memory: null,
	codex: null,
	knowledge: null,
	relationHistory: null,
};

export function clearEntityQuickCardCache(storyId?: string): void {
	if (storyId === undefined) {
		QUICK_CARD_CACHE.clear();
		return;
	}
	for (const key of QUICK_CARD_CACHE.keys()) {
		if (key.startsWith(`${storyId}:`)) QUICK_CARD_CACHE.delete(key);
	}
}

const fmtVal = (i: MemoryStateItem) =>
	showValue(localizeDisplayValue(i.valueLabel ?? i.value));

export function buildQuickCardStateFields(
	entity: Entity,
	stateItems: readonly MemoryStateItem[],
): readonly QuickCardStateField[] {
	return projectEntityQuickState(entity, stateItems, fmtVal, localizeFieldName);
}

async function fetchQuickCardSnapshot(
	storyId: string,
	headNodeId: string | null,
	entity: Entity,
): Promise<EntityQuickCardSnapshot> {
	const nodeOpt = headNodeId ? { nodeId: headNodeId } : {};
	const [memR, codexR, knowR, relR] = await Promise.allSettled([
		api.get<StoryMemoryView>(sp(storyId, "/memory")),
		api.getCodex(storyId),
		api.getKnowledge(storyId, { who: entity.name, ...nodeOpt }),
		api.getRelationHistory(storyId, nodeOpt),
	]);
	const memory = memR.status === "fulfilled" ? memR.value : null;
	const codex = codexR.status === "fulfilled" ? codexR.value : null;
	const knowledge = knowR.status === "fulfilled" ? knowR.value : null;
	let relationHistory = relR.status === "fulfilled" ? relR.value : null;
	if (relationHistory !== null && relationHistory.selected === null) {
		const leads = new Set(
			(codex?.profiles ?? [])
				.filter((p) => p.roleInStory === "main")
				.map((p) => normalizeActorKey(p.name)),
		);
		const rels = relationHistory.pairs.filter(
			(p) =>
				matchesEntityIdentity(p.from, entity) ||
				matchesEntityIdentity(p.to, entity),
		);
		const pair =
			rels.find(
				(p) =>
					leads.has(normalizeActorKey(p.from)) ||
					leads.has(normalizeActorKey(p.to)),
			) ?? rels[0];
		if (pair !== undefined) {
			relationHistory =
				(await api
					.getRelationHistory(storyId, {
						from: pair.from,
						to: pair.to,
						...nodeOpt,
					})
					.catch(() => null)) ?? relationHistory;
		}
	}
	return { memory, codex, knowledge, relationHistory };
}

export function FloorContinuationBar({
	continuing,
	onContinue,
}: { readonly continuing: boolean; readonly onContinue: () => void }) {
	return (
		<div className="flr-continue-bar">
			<button
				type="button"
				className="flr-continue-btn"
				disabled={continuing}
				onClick={onContinue}
			>
				{continuing ? "正在续写…" : "回复未完 · 接着写完"}
			</button>
		</div>
	);
}

/** 正文实体点击浮卡：展示当前状态、认知边界、关系变迁并支持就地修改与锁定。 */
export function EntityQuickCard({
	storyId,
	headNodeId,
	target,
	dockPresent,
	proseLinksEnabled,
	initialSnapshot,
	onToggleProseLinks,
	onMutated,
	onClose,
}: {
	readonly storyId: string;
	readonly headNodeId: string | null;
	readonly target: EntityQuickCardTarget;
	readonly dockPresent: StoryDockPresentActorView | null;
	readonly proseLinksEnabled: boolean;
	readonly initialSnapshot?: EntityQuickCardSnapshot;
	readonly onToggleProseLinks: () => void;
	readonly onMutated: () => void;
	readonly onClose: () => void;
}) {
	const toast = useToast();
	const { entity, anchorRect } = target;
	const cacheKey = `${storyId}:${headNodeId ?? ""}:${entity.id}`;
	const [snap, setSnap] = useState<EntityQuickCardSnapshot>(
		() => initialSnapshot ?? QUICK_CARD_CACHE.get(cacheKey) ?? EMPTY_SNAP,
	);
	const [loading, setLoading] = useState(
		initialSnapshot === undefined && !QUICK_CARD_CACHE.has(cacheKey),
	);
	const [editKey, setEditKey] = useState<string | null>(null);
	const [draft, setDraft] = useState("");
	const [saving, setSaving] = useState(false);
	const [expandKnow, setExpandKnow] = useState(false);

	const loadCard = useCallback(
		async (force = false) => {
			if (initialSnapshot !== undefined && !force) return;
			if (!force && QUICK_CARD_CACHE.has(cacheKey)) {
				setSnap(QUICK_CARD_CACHE.get(cacheKey) ?? EMPTY_SNAP);
				setLoading(false);
				return;
			}
			setLoading(true);
			const next = await fetchQuickCardSnapshot(storyId, headNodeId, entity);
			if (QUICK_CARD_CACHE.size >= 40) {
				const oldest = QUICK_CARD_CACHE.keys().next().value;
				if (oldest !== undefined) QUICK_CARD_CACHE.delete(oldest);
			}
			QUICK_CARD_CACHE.set(cacheKey, next);
			setSnap(next);
			setLoading(false);
		},
		[cacheKey, entity, headNodeId, initialSnapshot, storyId],
	);

	useEffect(() => {
		setEditKey(null);
		setExpandKnow(false);
		void loadCard(false);
	}, [loadCard]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.defaultPrevented || e.key !== "Escape") return;
			e.preventDefault();
			if (editKey !== null && !saving) setEditKey(null);
			else onClose();
		};
		const onPtr = (e: PointerEvent) => {
			if (
				e.target instanceof Element &&
				e.target.closest(".entity-quick-card") !== null
			)
				return;
			onClose();
		};
		window.addEventListener("keydown", onKey);
		window.addEventListener("pointerdown", onPtr);
		return () => {
			window.removeEventListener("keydown", onKey);
			window.removeEventListener("pointerdown", onPtr);
		};
	}, [editKey, saving, onClose]);

	const stateFields = useMemo(
		() => buildQuickCardStateFields(entity, snap.memory?.state ?? []),
		[entity, snap.memory?.state],
	);
	const notebook = useMemo(
		() =>
			snap.memory?.notebook.find(
				(n) =>
					n.entityId === entity.id || matchesEntityIdentity(n.name, entity),
			) ?? null,
		[entity, snap.memory?.notebook],
	);
	const knowledgeProj = useMemo(
		() => projectActorKnowledge(snap.knowledge, entity.name),
		[entity.name, snap.knowledge],
	);
	const codexRels: readonly EntityRelationView[] = useMemo(
		() =>
			(snap.codex?.relations ?? []).filter(
				(r) =>
					r.sourceEntityId === entity.id ||
					r.targetEntityId === entity.id ||
					matchesEntityIdentity(r.sourceName, entity) ||
					matchesEntityIdentity(r.targetName, entity),
			),
		[entity, snap.codex?.relations],
	);

	const saveEdit = async (field: QuickCardStateField | null) => {
		const trimmed = draft.trim();
		if (trimmed === "" || saving) return;
		setSaving(true);
		try {
			if (field !== null) {
				await api.call<ApiOkResult>("POST", sp(storyId, "/memory/state"), {
					path: field.path,
					value: parseLocalizedLedgerValue(trimmed, field.path, field.value),
				});
				toast(`已更新并锁定「${entity.name} · ${field.label}」`);
			} else {
				await api.call<NotebookUpdateResponse>(
					"POST",
					sp(storyId, "/memory/notebook"),
					{ entityId: entity.id, section: "now", text: trimmed },
				);
				toast(`已更新并锁定「${entity.name} · 当前境况」`);
			}
			clearEntityQuickCardCache(storyId);
			setEditKey(null);
			await loadCard(true);
			onMutated();
		} catch (error) {
			toast(errorText(error));
		} finally {
			setSaving(false);
		}
	};

	const rows = [
		...stateFields.map((f) => ({
			key: f.key,
			label: f.label,
			val: f.displayText,
			empty: `点击补全${f.label}`,
			locked: f.locked,
			field: f as QuickCardStateField | null,
		})),
		...(notebook !== null || entity.kind === "location"
			? [
					{
						key: "__notebook_now",
						label: "当前境况",
						val: notebook?.now ?? "",
						empty: "点击记录当前境况",
						locked: notebook?.locked.includes("now") ?? false,
						field: null,
					},
				]
			: []),
	];
	const vw = typeof window === "undefined" ? 1024 : window.innerWidth;
	const vh = typeof window === "undefined" ? 768 : window.innerHeight;
	const left = Math.max(
		12,
		Math.min(anchorRect.left, vw - Math.min(360, vw - 24) - 12),
	);
	const top =
		anchorRect.bottom + 340 <= vh
			? Math.min(vh - 200, anchorRect.bottom + 8)
			: Math.max(12, anchorRect.top - 360);
	const known = knowledgeProj.knowledge?.known ?? [];
	const mistaken = knowledgeProj.knowledge?.mistaken ?? [];
	const visibleKnown = expandKnow ? known : known.slice(0, 3);
	const selectedRel = snap.relationHistory?.selected ?? null;

	return (
		<dialog
			open
			className="entity-quick-card"
			aria-label={`${entity.name} 就地速览卡`}
			style={{ top: `${Math.round(top)}px`, left: `${Math.round(left)}px` }}
		>
			<header className="entity-qc-head">
				<div className="entity-qc-title">
					<h3>{entity.name}</h3>
					<span className="pill teal">{localizeSegmentName(entity.kind)}</span>
					{entity.aliases.length > 0 && (
						<span className="entity-qc-aliases">
							别名：{entity.aliases.slice(0, 3).join("、")}
						</span>
					)}
				</div>
				<div className="entity-qc-head-acts">
					<button
						type="button"
						className="btn ghost sm"
						aria-pressed={proseLinksEnabled}
						title="切换正文实体高亮"
						onClick={onToggleProseLinks}
					>
						{proseLinksEnabled ? "高亮:开" : "高亮:关"}
					</button>
					<button
						type="button"
						className="btn ghost sm"
						aria-label="关闭实体浮卡"
						onClick={onClose}
					>
						×
					</button>
				</div>
			</header>
			<div className="entity-qc-body">
				<section className="entity-qc-sec" aria-label="此刻状态">
					<div className="entity-qc-sec-head">
						<h4>此刻状态（点击即改并锁定）</h4>
						{loading && <span className="muted">读取中…</span>}
					</div>
					<dl className="entity-qc-dl">
						{dockPresent?.want && (
							<div className="entity-qc-field">
								<dt>当前动机</dt>
								<dd>{dockPresent.want}</dd>
							</div>
						)}
						{rows.map((r) => (
							<div className="entity-qc-field" key={r.key}>
								<dt>{r.label}</dt>
								<dd>
									{editKey === r.key ? (
										<form
											className="entity-qc-inline-edit"
											onSubmit={(e) => {
												e.preventDefault();
												void saveEdit(r.field);
											}}
										>
											<input
												ref={(el) => {
													if (el && document.activeElement !== el) el.focus();
												}}
												type="text"
												className="v4in"
												aria-label={`修改${entity.name}的${r.label}`}
												value={draft}
												disabled={saving}
												onChange={(e) => setDraft(e.target.value)}
												onKeyDown={(e) => {
													if (!isImeComposing(e) && e.key === "Escape") {
														e.preventDefault();
														e.stopPropagation();
														setEditKey(null);
													}
												}}
											/>
											<button
												type="submit"
												className="btn gold sm"
												disabled={saving || draft.trim() === ""}
											>
												{saving ? "保存中" : "锁定"}
											</button>
										</form>
									) : (
										<button
											type="button"
											className={
												r.val === ""
													? "entity-qc-val-btn is-empty"
													: "entity-qc-val-btn"
											}
											onClick={() => {
												setEditKey(r.key);
												setDraft(r.val);
											}}
										>
											<span>{r.val || r.empty}</span>
											{r.locked && <span className="entity-qc-lock">已锁</span>}
										</button>
									)}
								</dd>
							</div>
						))}
					</dl>
				</section>
				{(entity.kind === "character" ||
					known.length > 0 ||
					mistaken.length > 0) && (
					<section className="entity-qc-sec" aria-label="认知边界">
						<div className="entity-qc-sec-head">
							<h4>TA 知道的 vs 误以为的</h4>
							{knowledgeProj.castEntry !== null && (
								<span className="muted">
									知 {knowledgeProj.castEntry.knownCount} · 误{" "}
									{knowledgeProj.castEntry.mistakenCount} · 未记{" "}
									{knowledgeProj.castEntry.unrecordedCount}
								</span>
							)}
						</div>
						{known.length === 0 && mistaken.length === 0 ? (
							<p className="muted" style={{ margin: 0 }}>
								暂无已记录的秘密与认知差。
							</p>
						) : (
							<ul className="entity-qc-know-list">
								{mistaken.slice(0, 3).map((f) => (
									<li
										key={`m-${f.id}`}
										className="entity-qc-know-item is-mistaken"
									>
										<strong>误以为：</strong>
										{f.belief}
									</li>
								))}
								{visibleKnown.map((f) => (
									<li key={`k-${f.id}`} className="entity-qc-know-item">
										<strong>知道：</strong>
										{f.text}
										{f.learnedFloorNo !== null
											? `（第 ${f.learnedFloorNo} 楼）`
											: ""}
									</li>
								))}
							</ul>
						)}
						{known.length > 3 && (
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => setExpandKnow((v) => !v)}
							>
								{expandKnow ? "收起部分" : `展开其余 ${known.length - 3} 条`}
							</button>
						)}
					</section>
				)}
				{(codexRels.length > 0 || selectedRel !== null) && (
					<section className="entity-qc-sec" aria-label="关系与变迁">
						<div className="entity-qc-sec-head">
							<h4>关系与最近变迁</h4>
						</div>
						<ul className="entity-qc-rel-list">
							{selectedRel !== null && (
								<li className="entity-qc-rel-item">
									<div>
										<strong>
											{selectedRel.from} → {selectedRel.to}
										</strong>{" "}
										· 内 {showValue(selectedRel.current.affectionInner)} / 外{" "}
										{showValue(selectedRel.current.affectionOuter)}
									</div>
									{selectedRel.changes.length > 0 && (
										<div className="entity-qc-rel-changes">
											{selectedRel.changes.slice(-2).map((ch) => (
												<span key={`${ch.nodeId}-${ch.field}-${ch.floorNo}`}>
													第 {ch.floorNo ?? "?"} 楼：{showValue(ch.from)} →{" "}
													{showValue(ch.to)}
													{ch.reason ? `（${ch.reason}）` : ""}
												</span>
											))}
										</div>
									)}
								</li>
							)}
							{codexRels.slice(0, 3).map((rel) => (
								<li key={rel.id} className="entity-qc-rel-item">
									<span>
										{rel.sourceName} · <strong>{rel.relationType}</strong> ·{" "}
										{rel.targetName}
									</span>
									{rel.note && <div className="muted">{rel.note}</div>}
								</li>
							))}
						</ul>
					</section>
				)}
			</div>
			<footer className="entity-qc-foot">
				<TLink
					className="btn ghost sm"
					to={`/stories/${encodeURIComponent(storyId)}/memory?tab=wiki`}
					onClick={onClose}
				>
					完整记忆档案 →
				</TLink>
				<button type="button" className="btn sm" onClick={onClose}>
					完成
				</button>
			</footer>
		</dialog>
	);
}
