import type {
	KnowledgeFact,
	KnowledgeView,
	KnownFact,
	MistakenFact,
} from "@dramaticer/protocol";
import { useEffect, useId, useState } from "react";
import { api } from "../api";
import "./KnowledgePanel.css";
import { projectActorKnowledge } from "./knowledge-projection";
import {
	TLink,
	emitStoryMutated,
	errorText,
	isImeComposing,
	useHorizontalScrollAffordance,
	useToast,
} from "./ui";

type FactKind = "known" | "mistaken" | "unrecorded";

function sourceLink(storyId: string, fact: KnowledgeFact) {
	if (fact.nodeId === null) return null;
	return (
		<TLink
			className="knowledge-source"
			to={`/stories/${encodeURIComponent(storyId)}/play?node=${encodeURIComponent(fact.nodeId)}`}
		>
			{fact.floorNo === null ? "来源" : `第 ${fact.floorNo} 楼`}
		</TLink>
	);
}

function FactRow({
	storyId,
	who,
	fact,
	kind,
	learnedFloorNo,
	belief,
	onMutated,
}: {
	readonly storyId: string;
	readonly who: string;
	readonly fact: KnowledgeFact;
	readonly kind: FactKind;
	readonly learnedFloorNo?: number | null;
	readonly belief?: string;
	readonly onMutated: () => void;
}) {
	const toast = useToast();
	const [busy, setBusy] = useState(false);
	const [editingBelief, setEditingBelief] = useState(false);
	const [beliefDraft, setBeliefDraft] = useState(belief ?? "");
	const [rowError, setRowError] = useState<string | null>(null);

	useEffect(() => {
		setBeliefDraft(belief ?? "");
		setEditingBelief(false);
		setRowError(null);
	}, [belief]);

	const runMutation = async (
		work: () => Promise<unknown>,
		successText: string,
	) => {
		setBusy(true);
		setRowError(null);
		try {
			await work();
			toast(successText);
			onMutated();
			emitStoryMutated(storyId);
		} catch (error) {
			const msg = errorText(error);
			setRowError(msg);
			toast(msg);
		} finally {
			setBusy(false);
		}
	};

	const saveBelief = () => {
		const trimmed = beliefDraft.trim();
		if (trimmed.length === 0) {
			setRowError("请填写误解内容");
			return;
		}
		void runMutation(
			() =>
				api.updateKnowledge(storyId, {
					secretId: fact.id,
					who,
					belief: trimmed,
					locked: true,
				}),
			`已更新 ${who} 的认知并锁定`,
		).then(() => {
			setEditingBelief(false);
		});
	};

	return (
		<li className="knowledge-row" data-fact-id={fact.id}>
			<p className="knowledge-fact-text">{fact.text}</p>
			{belief === undefined ? null : (
				<p className="knowledge-belief">
					{who} 以为：{belief}
				</p>
			)}
			<div className="knowledge-meta">
				{sourceLink(storyId, fact)}
				{learnedFloorNo == null ? null : (
					<span>第 {learnedFloorNo} 楼得知</span>
				)}
				<span>知情者：{fact.knowers.join("、") || "未列"}</span>
				{fact.unlockWhen === null ? null : (
					<span>解锁条件：{fact.unlockWhen}</span>
				)}
				{fact.locked ? <span className="pill gold">已锁定</span> : null}
				{fact.edited ? <span className="pill mute">已修改</span> : null}
			</div>
			<div className="knowledge-actions">
				{kind === "known" ? (
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy}
						onClick={() =>
							void runMutation(
								() =>
									api.updateKnowledge(storyId, {
										secretId: fact.id,
										who,
										knows: false,
										locked: true,
									}),
								`已将「${who}」移出知情名单并锁定`,
							)
						}
					>
						设为不知情
					</button>
				) : (
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy}
						onClick={() =>
							void runMutation(
								() =>
									api.updateKnowledge(storyId, {
										secretId: fact.id,
										who,
										knows: true,
										locked: true,
									}),
								`已设为「${who}」知情并锁定`,
							)
						}
					>
						设为知情
					</button>
				)}
				<button
					type="button"
					className="btn ghost sm"
					disabled={busy}
					aria-expanded={editingBelief}
					onClick={() => {
						setBeliefDraft(belief ?? "");
						setRowError(null);
						setEditingBelief((v) => !v);
					}}
				>
					{kind === "mistaken" ? "改误解" : "标记误解"}
				</button>
				{kind === "mistaken" ? (
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy}
						onClick={() =>
							void runMutation(
								() =>
									api.updateKnowledge(storyId, {
										secretId: fact.id,
										who,
										belief: null,
										locked: true,
									}),
								`已清除「${who}」的误解记录并锁定`,
							)
						}
					>
						清除误解
					</button>
				) : null}
				<button
					type="button"
					className="btn ghost sm"
					disabled={busy}
					aria-pressed={fact.locked}
					onClick={() =>
						void runMutation(
							() =>
								api.updateKnowledge(storyId, {
									secretId: fact.id,
									locked: !fact.locked,
								}),
							fact.locked ? "已解锁，后台可继续更新" : "已锁定知情边界",
						)
					}
				>
					{fact.locked ? "解锁" : "锁定"}
				</button>
			</div>
			{editingBelief ? (
				<form
					className="knowledge-edit-form"
					onSubmit={(event) => {
						event.preventDefault();
						saveBelief();
					}}
				>
					<input
						type="text"
						className="v4in"
						aria-label={`${who} 以为`}
						placeholder={`填写 ${who} 以为的内容…`}
						value={beliefDraft}
						disabled={busy}
						onChange={(event) => setBeliefDraft(event.target.value)}
						onKeyDown={(event) => {
							if (isImeComposing(event)) return;
							if (event.key === "Escape") {
								event.preventDefault();
								setEditingBelief(false);
							}
						}}
					/>
					<button type="submit" className="btn gold sm" disabled={busy}>
						保存并锁定
					</button>
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy}
						onClick={() => setEditingBelief(false)}
					>
						取消
					</button>
				</form>
			) : null}
			{rowError === null ? null : (
				<p className="knowledge-row-err" role="alert">
					{rowError}
				</p>
			)}
		</li>
	);
}

function FactGroup({
	storyId,
	who,
	title,
	description,
	facts,
	kind,
	onMutated,
}: {
	readonly storyId: string;
	readonly who: string;
	readonly title: string;
	readonly description: string;
	readonly kind: FactKind;
	readonly facts: readonly (KnowledgeFact | KnownFact | MistakenFact)[];
	readonly onMutated: () => void;
}) {
	const headingId = useId();
	return (
		<section
			className={`knowledge-group knowledge-group-${kind}`}
			aria-labelledby={headingId}
		>
			<header className="knowledge-group-head">
				<h3 id={headingId}>
					{title}
					<span>{facts.length}</span>
				</h3>
				<p>{description}</p>
			</header>
			{facts.length === 0 ? (
				<p className="knowledge-empty">没有记录。</p>
			) : (
				<ul className="knowledge-facts">
					{facts.map((fact) => (
						<FactRow
							key={fact.id}
							storyId={storyId}
							who={who}
							fact={fact}
							kind={kind}
							learnedFloorNo={
								"learnedFloorNo" in fact ? fact.learnedFloorNo : null
							}
							belief={"belief" in fact ? fact.belief : undefined}
							onMutated={onMutated}
						/>
					))}
				</ul>
			)}
		</section>
	);
}

/** 以人物为中心浏览并就地修正/锁定秘密认知边界（零 LLM）。 */
export function KnowledgePanel({
	storyId,
	data,
	error,
	loading,
	onReload,
	onSelect,
}: {
	readonly storyId: string;
	readonly data: KnowledgeView | null;
	readonly error: string | null;
	readonly loading: boolean;
	readonly onReload: () => void;
	readonly onSelect: (who: string | null) => void;
}) {
	const panelId = useId();
	const listRef = useHorizontalScrollAffordance<HTMLDivElement>(
		`${data?.selected?.who ?? ""}:${data?.cast.length ?? 0}`,
	);
	const selectedWho = data?.selected?.who ?? null;
	useEffect(() => {
		if (selectedWho === null) return;
		listRef.current
			?.querySelector('[aria-selected="true"]')
			?.scrollIntoView({ block: "nearest", inline: "nearest" });
	}, [selectedWho, listRef]);

	if (error !== null) {
		return (
			<div className="knowledge-panel knowledge-error" role="alert">
				<span>{error}</span>
				<button type="button" className="btn ghost sm" onClick={onReload}>
					重试
				</button>
			</div>
		);
	}
	if (data === null) {
		return <p className="v4empty">正在读取知情范围…</p>;
	}
	const cast = data.cast;
	const projection =
		selectedWho === null
			? { who: "", castEntry: null, knowledge: null }
			: projectActorKnowledge(data, selectedWho);
	const selected = projection.knowledge ?? data.selected;
	return (
		<div className="knowledge-panel">
			<p className="knowledge-scope">
				仅汇总现有秘密与知情记录；支持直接切换知情状态、修改误解并锁定边界。
			</p>
			{cast.length === 0 ? (
				<p className="knowledge-empty knowledge-empty-cast">
					还没有可查看的人物。事件与秘密记录后，人物会出现在这里。
				</p>
			) : (
				<>
					<div
						className="knowledge-cast"
						role="tablist"
						aria-label="选择人物"
						ref={listRef}
					>
						{cast.map((entry, index) => (
							<button
								type="button"
								role="tab"
								key={entry.who}
								id={`${panelId}-cast-${index}`}
								aria-selected={entry.who === selectedWho}
								aria-label={`${entry.who}：知道 ${entry.knownCount}，误以为 ${entry.mistakenCount}，尚未记录 ${entry.unrecordedCount}`}
								tabIndex={
									entry.who === selectedWho ||
									(selectedWho === null && index === 0)
										? 0
										: -1
								}
								onClick={() => onSelect(entry.who)}
							>
								<span className="knowledge-name">{entry.who}</span>
								<span
									className="knowledge-counts"
									title={`知道 ${entry.knownCount} · 误以为 ${entry.mistakenCount} · 尚未记录 ${entry.unrecordedCount}`}
								>
									<span>知 {entry.knownCount}</span>
									<span>误 {entry.mistakenCount}</span>
									<span>未 {entry.unrecordedCount}</span>
								</span>
								<span className="knowledge-last">
									{entry.lastFloorNo === null
										? "暂无出场记录"
										: `最近出场 第 ${entry.lastFloorNo} 楼`}
								</span>
							</button>
						))}
					</div>
					{selected === null ? (
						<p className="knowledge-empty knowledge-prompt">
							选择人物，查看并编辑其认知边界。
						</p>
					) : (
						<div
							className="knowledge-view"
							role="tabpanel"
							id={`${panelId}-view`}
							aria-labelledby={`${panelId}-cast-${cast.findIndex((entry) => entry.who === selected.who)}`}
						>
							{projection.castEntry !== null ? (
								<p className="knowledge-scope">
									{projection.castEntry.who}：知道{" "}
									{projection.castEntry.knownCount} · 误以为{" "}
									{projection.castEntry.mistakenCount} · 尚未记录{" "}
									{projection.castEntry.unrecordedCount}
								</p>
							) : null}
							<FactGroup
								storyId={storyId}
								who={selected.who}
								title="知道"
								kind="known"
								description={`知情者名单中包含${selected.who}，或台账记录了得知经过；事件的知情者含在场推导。`}
								facts={selected.known}
								onMutated={onReload}
							/>
							<FactGroup
								storyId={storyId}
								who={selected.who}
								title="误以为"
								kind="mistaken"
								description={`记录中${selected.who}持有与事实不同的认知。`}
								facts={selected.mistaken}
								onMutated={onReload}
							/>
							<FactGroup
								storyId={storyId}
								who={selected.who}
								title="尚未记录"
								kind="unrecorded"
								description={`这些事实的知情者名单里没有${selected.who}。可能确实不知情，也可能转述或偷听没有记录下来。`}
								facts={selected.unrecorded}
								onMutated={onReload}
							/>
						</div>
					)}
				</>
			)}
			{loading ? <span className="knowledge-loading">正在更新…</span> : null}
		</div>
	);
}

export default KnowledgePanel;
