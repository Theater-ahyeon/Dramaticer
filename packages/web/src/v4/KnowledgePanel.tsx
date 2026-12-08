import type {
	KnowledgeFact,
	KnowledgeView,
	KnownFact,
	MistakenFact,
} from "@dramaticer/protocol";
import { useEffect, useId } from "react";
import "./KnowledgePanel.css";
import { TLink, useHorizontalScrollAffordance } from "./ui";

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
	learnedFloorNo,
	belief,
}: {
	readonly storyId: string;
	readonly who: string;
	readonly fact: KnowledgeFact;
	readonly learnedFloorNo?: number | null;
	readonly belief?: string;
}) {
	return (
		<li className="knowledge-row">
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
				{fact.locked ? <span>已锁定</span> : null}
				{fact.edited ? <span>已修改</span> : null}
			</div>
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
}: {
	readonly storyId: string;
	readonly who: string;
	readonly title: string;
	readonly description: string;
	readonly kind: "known" | "mistaken" | "unrecorded";
	readonly facts: readonly (KnowledgeFact | KnownFact | MistakenFact)[];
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
							learnedFloorNo={
								"learnedFloorNo" in fact ? fact.learnedFloorNo : null
							}
							belief={"belief" in fact ? fact.belief : undefined}
						/>
					))}
				</ul>
			)}
		</section>
	);
}

/** 以人物为中心浏览秘密投影；数据完全从已有记录派生（零 LLM）。 */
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
	const selected = data.selected;
	const cast = data.cast;
	return (
		<div className="knowledge-panel">
			<p className="knowledge-scope">
				仅汇总现有秘密与知情记录，不是人物的全部知识。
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
							选择人物，查看其认知边界。
						</p>
					) : (
						<div
							className="knowledge-view"
							role="tabpanel"
							id={`${panelId}-view`}
							aria-labelledby={`${panelId}-cast-${cast.findIndex((entry) => entry.who === selected.who)}`}
						>
							<FactGroup
								storyId={storyId}
								who={selected.who}
								title="知道"
								kind="known"
								description={`知情者名单中包含${selected.who}，或台账记录了得知经过；事件的知情者含在场推导。`}
								facts={selected.known}
							/>
							<FactGroup
								storyId={storyId}
								who={selected.who}
								title="误以为"
								kind="mistaken"
								description={`记录中${selected.who}持有与事实不同的认知。`}
								facts={selected.mistaken}
							/>
							<FactGroup
								storyId={storyId}
								who={selected.who}
								title="尚未记录"
								kind="unrecorded"
								description={`这些事实的知情者名单里没有${selected.who}。可能确实不知情，也可能转述或偷听没有记录下来。`}
								facts={selected.unrecorded}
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
