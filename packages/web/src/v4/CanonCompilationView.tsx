import type {
	CanonCompilationRecord,
	CanonCompiledEntityRecord,
	CanonEventRecord,
	CanonExtractionView,
	CanonStartingPage,
	CanonWorldIndex,
} from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { formatTokens } from "./ui";

const COMPILATION_STATUS_LABELS: Readonly<
	Record<CanonCompilationRecord["status"], string>
> = {
	idle: "未汇编",
	running: "汇编中",
	done: "已汇编",
	failed: "汇编失败",
};

const VOICE_LABELS = {
	speech: "说",
	thought: "想",
} as const;

const ENTITY_KIND_LABELS: Readonly<Record<string, string>> = {
	character: "人物",
	location: "地点",
	item: "物品",
	faction: "势力",
	lore: "常识",
	unknown: "未分类",
};

export function CanonCompilationSection({
	hasText,
	extractionStatus,
	compilation,
	compilationStatus,
	compiledEntitiesCount,
	mainEventsCount,
	busy,
	includeText,
	onIncludeTextChange,
	onCompile,
	onExportPackage,
}: {
	readonly hasText: boolean;
	readonly extractionStatus: string;
	readonly compilation: CanonCompilationRecord | null;
	readonly compilationStatus: CanonCompilationRecord["status"];
	readonly compiledEntitiesCount: number;
	readonly mainEventsCount: number;
	readonly busy: boolean;
	readonly includeText: boolean;
	readonly onIncludeTextChange: (checked: boolean) => void;
	readonly onCompile: () => void;
	readonly onExportPackage: () => void;
}) {
	return (
		<section className="page canon-compile" aria-label="全书汇编">
			<div className="canon-compile-head">
				<h2>全书汇编</h2>
				<span
					className="canon-status"
					data-status={compilationStatus}
					aria-live="polite"
				>
					{COMPILATION_STATUS_LABELS[compilationStatus]}
				</span>
				{compilation === null ? null : (
					<span className="label">
						{compilation.llmCalls} 次调用 · 模型字量{" "}
						{formatTokens(compilation.llmTokens)} ·{" "}
					</span>
				)}
				<span className="label">
					{compiledEntitiesCount} 个实体 · {mainEventsCount} 件主线事件
				</span>
			</div>
			<p className="muted">合并别名、排定时间线与关键转折，一次后台跑完。</p>
			{extractionStatus === "done" ? null : (
				<p className="muted">
					{hasText
						? "先抽取完所有章节，才能汇编成人物、世界索引与主线。"
						: "这本原著包不含原文，只能查看已有汇编结果。"}
				</p>
			)}
			<div className="canon-compile-buttons">
				<button
					type="button"
					className="btn gold sm"
					disabled={
						busy ||
						!hasText ||
						extractionStatus !== "done" ||
						compilationStatus === "running"
					}
					onClick={onCompile}
				>
					{compilationStatus === "done" || compilationStatus === "failed"
						? "重新汇编"
						: compilationStatus === "running"
							? "汇编中…"
							: "全书汇编"}
				</button>
				<label className="canon-export-check">
					<input
						type="checkbox"
						checked={includeText}
						disabled={!hasText}
						onChange={(event) => onIncludeTextChange(event.target.checked)}
					/>
					包含原文
				</label>
				<button
					type="button"
					className="btn sm"
					disabled={busy || compilationStatus !== "done"}
					onClick={onExportPackage}
				>
					导出原著包
				</button>
			</div>
			{hasText ? null : (
				<p className="muted">
					这本原著包不含原文，已经带汇编结果，不需要抽取与汇编。
				</p>
			)}
			{compilation?.lastError === null ||
			compilation?.lastError === undefined ? null : (
				<div className="v4err">{compilation.lastError}</div>
			)}
		</section>
	);
}

/** 汇编后的人物与世界索引：一行简介、合并后的别名与按章节切片的底色。 */
export function CanonEntityPages({
	entities,
	pages,
	worldIndex,
	chapterCount,
	previewChapter,
	onPreviewChapter,
	compiled,
}: {
	readonly entities: readonly CanonCompiledEntityRecord[];
	readonly pages: readonly CanonStartingPage[];
	readonly worldIndex: CanonWorldIndex | null;
	readonly chapterCount: number;
	readonly previewChapter: number;
	readonly onPreviewChapter: (value: number) => void;
	readonly compiled: boolean;
}) {
	const [chapterInput, setChapterInput] = useState(String(previewChapter));
	const [entityQuery, setEntityQuery] = useState("");
	const [onlyAppeared, setOnlyAppeared] = useState(false);
	useEffect(() => {
		setChapterInput(String(previewChapter));
	}, [previewChapter]);
	if (!compiled) {
		return <p className="v4empty">还没有完成全书汇编。</p>;
	}
	const maxChapter = Math.max(chapterCount, 1);
	const commitPreview = (raw: string) => {
		const parsed = Math.trunc(Number(raw));
		if (!Number.isFinite(parsed) || parsed < 1) {
			setChapterInput(String(previewChapter));
			return;
		}
		const clamped = Math.max(1, Math.min(maxChapter, parsed));
		setChapterInput(String(clamped));
		if (clamped !== previewChapter) onPreviewChapter(clamped);
	};
	const pageByName = new Map(pages.map((page) => [page.name, page]));
	const needle = entityQuery.trim().toLowerCase();
	const filteredEntities = entities.filter((entity) => {
		if (onlyAppeared && !pageByName.has(entity.name)) return false;
		if (needle === "") return true;
		return (
			entity.name.toLowerCase().includes(needle) ||
			entity.aliases.some((alias) => alias.toLowerCase().includes(needle)) ||
			entity.lead.toLowerCase().includes(needle)
		);
	});
	return (
		<div className="canon-entity-view">
			<div
				className="canon-preview"
				style={{
					display: "flex",
					flexWrap: "wrap",
					alignItems: "center",
					gap: 8,
				}}
			>
				<label>
					截至第
					<input
						type="number"
						aria-label="截至章节"
						min={1}
						max={maxChapter}
						value={chapterInput}
						onChange={(event) => {
							const raw = event.target.value;
							setChapterInput(raw);
							const parsed = Math.trunc(Number(raw));
							if (
								raw.trim() !== "" &&
								Number.isFinite(parsed) &&
								parsed >= 1 &&
								parsed <= maxChapter
							) {
								onPreviewChapter(parsed);
							}
						}}
						onBlur={() => commitPreview(chapterInput)}
					/>
					章
				</label>
				{maxChapter > 1 ? (
					<div style={{ display: "inline-flex", gap: 4 }}>
						<button
							type="button"
							className="btn ghost sm"
							disabled={previewChapter <= 1}
							onClick={() => onPreviewChapter(1)}
						>
							第 1 章
						</button>
						<button
							type="button"
							className="btn ghost sm"
							disabled={previewChapter >= maxChapter}
							onClick={() => onPreviewChapter(maxChapter)}
						>
							末章（{maxChapter}）
						</button>
					</div>
				) : null}
				<span className="label">只显示这一章之前的内容。</span>
			</div>
			<section className="page" aria-label="世界索引">
				<h3>世界索引</h3>
				{worldIndex === null ? (
					<p className="muted">这一章还没有已出场的实体。</p>
				) : (
					<pre className="canon-worldindex">{worldIndex.text}</pre>
				)}
			</section>
			{entities.length > 0 ? (
				<div
					style={{
						display: "flex",
						flexWrap: "wrap",
						alignItems: "center",
						gap: 8,
					}}
				>
					<input
						type="search"
						className="v4in"
						style={{ flex: "1 1 200px" }}
						aria-label="筛选人物与世界索引"
						placeholder="搜索人物、别名或简介…"
						value={entityQuery}
						onChange={(event) => setEntityQuery(event.target.value)}
					/>
					<button
						type="button"
						className="chip"
						aria-pressed={onlyAppeared}
						onClick={() => setOnlyAppeared((v) => !v)}
					>
						仅看已出场
					</button>
					<span className="muted">
						{filteredEntities.length === entities.length
							? `共 ${entities.length} 项`
							: `${filteredEntities.length} / ${entities.length} 项`}
					</span>
				</div>
			) : null}
			{entities.length > 0 && filteredEntities.length === 0 ? (
				<div
					className="muted"
					style={{ display: "flex", alignItems: "center", gap: 8 }}
				>
					<span>没有匹配的人物或世界条目。</span>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => {
							setEntityQuery("");
							setOnlyAppeared(false);
						}}
					>
						清空筛选
					</button>
				</div>
			) : (
				<ul className="canon-entities">
					{filteredEntities.map((entity) => {
						const page = pageByName.get(entity.name) ?? null;
						const entries = page?.entries ?? [];
						return (
							<li key={entity.name} className="page">
								<div className="canon-event-head">
									<b>{entity.name}</b>
									<span className="label">
										{ENTITY_KIND_LABELS[entity.kind] ?? entity.kind}
									</span>
									<span className="label">
										第 {entity.firstChapterOrdinal}–{entity.lastChapterOrdinal}{" "}
										章
									</span>
									{entity.aliases.length === 0 ? null : (
										<span className="label">
											别名：{entity.aliases.join("、")}
										</span>
									)}
								</div>
								<p>{entity.lead}</p>
								{page === null ? (
									<p className="muted">第 {previewChapter} 章时还没有出场。</p>
								) : entries.length === 0 ? (
									<p className="muted">这一章之前还没有底色条目。</p>
								) : (
									<ol className="canon-base">
										{entries.map((entry) => (
											<li key={`${entry.chapterOrdinal}-${entry.text}`}>
												<span className="label">
													第 {entry.chapterOrdinal} 章
												</span>
												<p>{entry.text}</p>
											</li>
										))}
									</ol>
								)}
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}

/** 汇编后的时间线：主线按 timelineOrder，插叙单列，关键转折带标记。 */
export function CanonTimeline({
	events,
	compiled,
	onJumpToChapter,
}: {
	readonly events: readonly CanonEventRecord[];
	readonly compiled: boolean;
	readonly onJumpToChapter?: (ordinal: number) => void;
}) {
	const [query, setQuery] = useState("");
	const [onlyTurningPoints, setOnlyTurningPoints] = useState(false);

	if (!compiled) {
		return <p className="v4empty">还没有完成全书汇编。</p>;
	}
	const needle = query.trim().toLowerCase();
	const matches = (event: CanonEventRecord) => {
		if (onlyTurningPoints && !event.isTurningPoint) return false;
		if (needle === "") return true;
		return (
			event.title.toLowerCase().includes(needle) ||
			event.summary.toLowerCase().includes(needle) ||
			event.participants.some((p) => p.toLowerCase().includes(needle)) ||
			(event.location?.toLowerCase().includes(needle) ?? false) ||
			String(event.chapterOrdinal) === needle
		);
	};
	const main = events
		.filter(
			(event) =>
				!event.isInterlude && event.timelineOrder !== null && matches(event),
		)
		.sort(
			(left, right) => (left.timelineOrder ?? 0) - (right.timelineOrder ?? 0),
		);
	const interludes = events.filter(
		(event) => event.isInterlude && matches(event),
	);
	return (
		<div className="canon-timeline">
			{events.length > 0 ? (
				<div
					style={{
						display: "flex",
						flexWrap: "wrap",
						alignItems: "center",
						gap: 8,
						marginBottom: 12,
					}}
				>
					<input
						type="search"
						className="v4in"
						style={{ flex: "1 1 200px" }}
						aria-label="筛选时间线事件"
						placeholder="搜索事件标题、概要、人物或章号…"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
					<button
						type="button"
						className="chip"
						aria-pressed={onlyTurningPoints}
						onClick={() => setOnlyTurningPoints((v) => !v)}
					>
						仅看关键转折
					</button>
				</div>
			) : null}
			{main.length === 0 && interludes.length === 0 && events.length > 0 ? (
				<div
					className="muted"
					style={{ display: "flex", alignItems: "center", gap: 8 }}
				>
					<span>没有匹配的时间线事件。</span>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => {
							setQuery("");
							setOnlyTurningPoints(false);
						}}
					>
						清空筛选
					</button>
				</div>
			) : null}
			<section aria-label="主时间线">
				<h3>主时间线</h3>
				{main.length === 0 ? (
					<p className="muted">暂无符合条件的主线事件。</p>
				) : (
					<ol className="canon-events">
						{main.map((event) => (
							<li key={event.id}>
								<div className="canon-event-head">
									<span className="num">{event.timelineOrder}</span>
									<b>{event.title}</b>
									{event.isTurningPoint ? (
										<span className="canon-badge">关键转折</span>
									) : null}
									{onJumpToChapter !== undefined ? (
										<button
											type="button"
											className="btn ghost sm"
											onClick={() => onJumpToChapter(event.chapterOrdinal)}
										>
											第 {event.chapterOrdinal} 章
										</button>
									) : (
										<span className="label">第 {event.chapterOrdinal} 章</span>
									)}
								</div>
								<p>{event.summary}</p>
								<p className="muted">
									{event.participants.join("、") || "—"}
									{event.location === null ? "" : ` · ${event.location}`}
									{event.timeText === null ? "" : ` · ${event.timeText}`}
								</p>
							</li>
						))}
					</ol>
				)}
			</section>
			{interludes.length === 0 ? null : (
				<section aria-label="插叙">
					<h3>插叙</h3>
					<ol className="canon-events">
						{interludes.map((event) => (
							<li key={event.id}>
								<div className="canon-event-head">
									<b>{event.title}</b>
									<span className="canon-badge">插叙</span>
									{onJumpToChapter !== undefined ? (
										<button
											type="button"
											className="btn ghost sm"
											onClick={() => onJumpToChapter(event.chapterOrdinal)}
										>
											第 {event.chapterOrdinal} 章
										</button>
									) : (
										<span className="label">第 {event.chapterOrdinal} 章</span>
									)}
								</div>
								<p>{event.summary}</p>
							</li>
						))}
					</ol>
				</section>
			)}
		</div>
	);
}

export function ChapterResults({
	events,
	voices,
	facts,
}: {
	readonly events: readonly CanonEventRecord[];
	readonly voices: CanonExtractionView["voices"];
	readonly facts: CanonExtractionView["facts"];
}) {
	if (events.length === 0 && voices.length === 0 && facts.length === 0) {
		return <p className="v4empty">这一章还没有抽取结果。</p>;
	}
	return (
		<div className="canon-results">
			<section aria-label="抽取的事件">
				<h3>事件</h3>
				{events.length === 0 ? (
					<p className="muted">无</p>
				) : (
					<ol className="canon-events">
						{events.map((event) => (
							<li key={event.id}>
								<div className="canon-event-head">
									<b>{event.title}</b>
									{event.isInterlude ? (
										<span className="canon-badge">插叙</span>
									) : null}
									<span className="label">第 {event.chapterOrdinal} 章</span>
								</div>
								<p>{event.summary}</p>
								<p className="muted">{event.digest}</p>
								<dl>
									<dt>人物</dt>
									<dd>{event.participants.join("、") || "—"}</dd>
									<dt>地点</dt>
									<dd>{event.location ?? "—"}</dd>
									<dt>时间</dt>
									<dd>{event.timeText ?? "—"}</dd>
									<dt>段落</dt>
									<dd className="num">
										{event.paragraphStart === event.paragraphEnd
											? `第 ${event.paragraphStart} 段`
											: `第 ${event.paragraphStart}–${event.paragraphEnd} 段`}
									</dd>
								</dl>
							</li>
						))}
					</ol>
				)}
			</section>
			<section aria-label="抽取的话术">
				<h3>话术</h3>
				{voices.length === 0 ? (
					<p className="muted">无</p>
				) : (
					<ul className="canon-voices">
						{voices.map((voice) => (
							<li key={voice.id}>
								<span className="canon-badge">{VOICE_LABELS[voice.kind]}</span>
								<b>{voice.character}</b> {voice.text}
							</li>
						))}
					</ul>
				)}
			</section>
			<section aria-label="抽出的实体增量">
				<h3>实体增量</h3>
				{facts.length === 0 ? (
					<p className="muted">无</p>
				) : (
					<ul className="canon-facts">
						{facts.map((fact) => (
							<li key={fact.id}>
								<div>
									<b>{fact.entityName}</b>
									<span className="label">
										{ENTITY_KIND_LABELS[fact.entityKind] ?? fact.entityKind}
									</span>
									{fact.aliases.length === 0 ? null : (
										<span className="label">
											别名：{fact.aliases.join("、")}
										</span>
									)}
									<span className="label">第 {fact.chapterOrdinal} 章</span>
								</div>
								<p>{fact.fact}</p>
							</li>
						))}
					</ul>
				)}
			</section>
		</div>
	);
}
