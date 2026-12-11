import type {
	CharacterVisualProfileRecord,
	NotebookHistoryView,
	WorldCodexView,
} from "@dramaticer/protocol";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { MemoryCodexStaticProfileCard } from "./MemorySubViews";
import { segmentTextWithEntities } from "./entity-matcher";
import {
	localizeMemoryParagraph,
	localizeSegmentName,
} from "./memory-localize";
import {
	type MemoryView,
	type NotebookPage,
	type NotebookVersionView,
	type Page,
	type ProblemRenderer,
	type Statement,
	type WriteMemoryFn,
	playFloorPath,
} from "./memory-types";
import { exportStoryWikiZipFile } from "./story-export";
import { Editable, TLink, errorText, isImeComposing, sp, useToast } from "./ui";

const NB_SOURCE: Readonly<Record<string, string>> = {
	init: "初版",
	compile: "场末整理",
	player: "你改的",
	rollback: "回滚",
};

const STATEMENT_ORIGIN_LABEL: Readonly<Record<string, string>> = {
	settler: "后台结算",
	model: "正文记录",
	events: "事件提取",
	npc_agenda: "角色暗线",
	reflection: "章末总结",
	import: "导入",
	card: "设定卡",
	director: "剧情推进",
};

const STATEMENT_EPISTEMIC_LABEL: Readonly<Record<string, string>> = {
	public: "公开事实",
	restricted: "局部知情",
	direct: "亲历",
	witnessed: "目击",
	hearsay: "转述",
	inferred: "推测",
};

/** 仅依据条目已有字段生成轻量只读来源/认知标签（零额外 LLM 调用）。 */
export function buildStatementMetaTags(
	statement: Pick<Statement, "source" | "origin" | "epistemic" | "confidence">,
): readonly string[] {
	const tags: string[] = [];
	const origin = statement.origin?.trim() ?? "";
	if (
		origin.length > 0 &&
		origin !== "player" &&
		statement.source !== "player"
	) {
		tags.push(STATEMENT_ORIGIN_LABEL[origin] ?? origin);
	}
	const epistemic = statement.epistemic?.trim() ?? "";
	if (epistemic.length > 0) {
		tags.push(STATEMENT_EPISTEMIC_LABEL[epistemic] ?? epistemic);
	}
	if (
		typeof statement.confidence === "number" &&
		Number.isFinite(statement.confidence) &&
		statement.confidence >= 0 &&
		statement.confidence <= 1
	) {
		tags.push(`置信 ${Math.round(statement.confidence * 100)}%`);
	}
	return tags;
}

function anchor(from: number | null, to: number | null): string {
	if (from === null && to === null) return "";
	if (from === to || to === null) return `[F${from}]`;
	if (from === null) return `[F${to}]`;
	return `[F${from}–F${to}]`;
}

/** 把句子里出现的其他页面名字换成可以点的链接。 */
function linkify(
	text: string,
	pages: readonly Page[],
	self: string,
	open: (id: string) => void,
): ReactNode[] {
	const segments = segmentTextWithEntities(text, pages, {
		excludeId: self,
		minLength: 2,
		maxMatches: 200,
	});
	return segments.map((seg, index) => {
		if (seg.kind === "text") return seg.text;
		const target = seg.match.entityId;
		return (
			<a
				key={`${index + 1}-${target}`}
				href={`#${target}`}
				onClick={(event) => {
					event.preventDefault();
					event.stopPropagation();
					open(target);
				}}
			>
				{seg.match.matchedText}
			</a>
		);
	});
}

/** 百科简介在展示时清掉卡模板的痕迹：作者注释、包裹标签与 Markdown 记号。存储值不动。 */
function formatWikiLead(text: string): string {
	let out = text.replace(/\{\{\/\/[\s\S]*?(?:\}\}|$)/g, "");
	out = out.replace(/<\/?(?:角色定位|rule|规则|设定|人物|角色)>/gi, "");
	out = out
		.split("\n")
		.filter((line) => !/^\s*<\/?[^<>]{1,30}>\s*$/.test(line))
		.map((line) => line.replace(/^\s*[-*]\s+/, "· "))
		.join("\n");
	out = out.replace(/\*\*(.+?)\*\*/g, "$1");
	return out.replace(/\n{3,}/g, "\n\n").trim();
}

function LinkedText({
	text,
	placeholder,
	className,
	pages,
	self,
	open,
	onCommit,
	formatText,
}: {
	readonly text: string;
	readonly placeholder?: string;
	readonly className?: string;
	readonly pages: readonly Page[];
	readonly self: string;
	readonly open: (id: string) => void;
	readonly onCommit: (text: string) => void;
	/** 只在展示时整理格式；编辑与提交仍用原文。 */
	readonly formatText?: (text: string) => string;
}) {
	const [editing, setEditing] = useState(false);
	const editRef = useRef<HTMLParagraphElement | null>(null);
	const cancelRef = useRef(false);

	useEffect(() => {
		if (editing) editRef.current?.focus();
	}, [editing]);

	if (!editing) {
		const isEmpty = text.trim() === "";
		const display = isEmpty
			? (placeholder ?? "")
			: formatText === undefined
				? text
				: formatText(text);
		return (
			<p
				className={
					isEmpty && className
						? `${className} muted`
						: isEmpty
							? "muted"
							: className
				}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: 可以聚焦后进入修改
				tabIndex={0}
				onClick={() => {
					if ((window.getSelection()?.toString() ?? "") !== "") return;
					setEditing(true);
				}}
				onKeyDown={(event) => {
					if (event.key === "Enter") setEditing(true);
				}}
				style={{ cursor: "text" }}
			>
				{isEmpty ? display : linkify(display, pages, self, open)}
			</p>
		);
	}
	return (
		<p
			ref={editRef}
			className={className}
			contentEditable
			suppressContentEditableWarning
			data-placeholder={placeholder}
			onBlur={(event) => {
				if (cancelRef.current) {
					cancelRef.current = false;
					setEditing(false);
					return;
				}
				const next = (event.currentTarget.textContent ?? "").trim();
				setEditing(false);
				if (next !== text.trim()) onCommit(next);
			}}
			// 键盘也能完成修改：回车提交，Esc 放弃。
			onKeyDown={(event) => {
				if (isImeComposing(event)) return;
				if (event.key === "Enter" && !event.shiftKey) {
					event.preventDefault();
					event.currentTarget.blur();
				}
				if (event.key === "Escape") {
					event.preventDefault();
					event.stopPropagation();
					cancelRef.current = true;
					event.currentTarget.textContent = text;
					event.currentTarget.blur();
				}
			}}
		>
			{text}
		</p>
	);
}

/** 记事页三节：底色、现在、经历。改过的节锁定，场末整理跳过；版本可回看与回滚。 */
function NotebookBlock({
	storyId,
	page,
	onChanged,
	duplicateBase = false,
	editMode = false,
}: {
	readonly storyId: string;
	readonly page: NotebookPage;
	readonly onChanged: () => void;
	readonly duplicateBase?: boolean;
	readonly editMode?: boolean;
}) {
	const toast = useToast();
	const [versions, setVersions] = useState<
		readonly NotebookVersionView[] | null
	>(null);
	const save = async (body: Record<string, unknown>) => {
		try {
			await api.call("POST", sp(storyId, "/memory/notebook"), {
				entityId: page.entityId,
				...body,
			});
			setVersions(null);
			onChanged();
			const msg =
				body.locked === false
					? "已解锁，后台可继续整理"
					: body.rollbackVersion !== undefined
						? "已恢复到该版本"
						: "已保存并锁定";
			toast(msg);
		} catch (error) {
			toast(errorText(error));
		}
	};
	const loadVersions = async () => {
		if (versions !== null) {
			setVersions(null);
			return;
		}
		try {
			const view = await api.get<NotebookHistoryView>(
				sp(
					storyId,
					`/memory/notebook/history?entity=${encodeURIComponent(page.entityId)}`,
				),
			);
			setVersions(view.versions);
		} catch (error) {
			toast(errorText(error));
		}
	};
	const rollback = async (versionId: number) => {
		try {
			await api.call("POST", sp(storyId, "/memory/notebook/rollback"), {
				versionId,
			});
			setVersions(null);
			onChanged();
			toast("已回到那一版");
		} catch (error) {
			toast(errorText(error));
		}
	};
	const lockButton = (section: string) => {
		const isLocked = page.locked.includes(section);
		return (
			<button
				type="button"
				className={isLocked ? "lock" : "lock st-edit-ctrl"}
				aria-pressed={isLocked}
				onClick={() => void save({ section, locked: !isLocked })}
			>
				{isLocked ? "已锁定" : "锁定"}
			</button>
		);
	};
	return (
		<section className="nb" aria-label="故事记事">
			<div className="nbsec">
				<div className="nbhead">
					<span className="label">现在</span>
					{lockButton("now")}
				</div>
				<Editable
					value={localizeMemoryParagraph(page.now)}
					placeholder="现在的处境"
					onCommit={(text) => void save({ section: "now", text })}
				/>
			</div>
			{editMode || !duplicateBase ? (
				<div className="nbsec">
					<div className="nbhead">
						<span className="label">底色</span>
						{lockButton("base")}
					</div>
					{duplicateBase ? (
						<Editable
							value=""
							placeholder="同上方「来自设定」，点此单独改写"
							onCommit={(text) => void save({ section: "base", text })}
						/>
					) : (
						<Editable
							value={localizeMemoryParagraph(page.base)}
							placeholder="开场前的设定"
							onCommit={(text) => void save({ section: "base", text })}
						/>
					)}
				</div>
			) : null}
			{editMode || page.past.length > 0 ? (
				<div className="nbsec">
					<div className="nbhead">
						<span className="label">经历</span>
						{lockButton("past")}
					</div>
					{page.past.length === 0 ? (
						<p className="muted">暂无</p>
					) : (
						<ul className="nbpast">
							{page.past.map((entry, index) => {
								const floorLabel = anchor(entry.fromFloor, entry.toFloor);
								const targetFloor = entry.fromFloor ?? entry.toFloor;
								return (
									<li key={`${entry.nodeId ?? ""}-${index}`}>
										{floorLabel === "" ? null : targetFloor !== null &&
											targetFloor > 0 ? (
											<>
												<TLink
													className="num mem-floor-link"
													to={playFloorPath(storyId, targetFloor)}
													title={`跳转到正文第 ${targetFloor} 楼`}
												>
													{floorLabel}
												</TLink>{" "}
											</>
										) : (
											<>
												<span className="num">{floorLabel}</span>{" "}
											</>
										)}
										<Editable
											as="span"
											value={localizeMemoryParagraph(entry.text)}
											onCommit={(text) =>
												void save({
													section: "past",
													past: page.past.map((item, at) =>
														at === index ? { ...item, text } : item,
													),
												})
											}
										/>
									</li>
								);
							})}
						</ul>
					)}
				</div>
			) : null}
			<button
				type="button"
				className="btn ghost sm"
				aria-expanded={versions !== null}
				onClick={() => void loadVersions()}
			>
				{versions === null ? "版本" : "收起版本"}
			</button>
			{versions === null ? null : versions.length === 0 ? (
				<p className="muted" style={{ marginTop: 6, fontSize: 12.5 }}>
					还没有历史版本。
				</p>
			) : (
				<ol className="nbversions">
					{versions.map((version, index) => (
						<li key={version.id}>
							<span className="pill mute">
								{NB_SOURCE[version.source] ?? version.source}
							</span>{" "}
							<span>
								{version.now
									? localizeMemoryParagraph(version.now)
									: "（现在为空）"}
							</span>{" "}
							{index === 0 ? null : (
								<button
									type="button"
									className="btn sm"
									onClick={() => void rollback(version.id)}
								>
									回到这一版
								</button>
							)}
						</li>
					))}
				</ol>
			)}
		</section>
	);
}

function localizeWikiStatementText(text: string): string {
	return localizeMemoryParagraph(text);
}

function kindSortRank(kind: string): number {
	if (kind === "character" || kind === "人物") return 0;
	if (kind === "location" || kind === "地点") return 1;
	if (kind === "organization" || kind === "势力" || kind === "组织") return 2;
	if (kind === "item" || kind === "物品") return 3;
	return 4;
}

export function MemoryWikiPanel({
	storyId,
	data,
	page,
	pageId,
	pageParam,
	codex = null,
	visualProfiles = null,
	onSelectPage,
	onReload,
	onReloadCodex,
	onSaveVisualProfile,
	onWrite,
	problem,
}: {
	readonly storyId: string;
	readonly data: MemoryView;
	readonly page: Page | null;
	readonly pageId: string | null;
	readonly pageParam: string | null;
	readonly codex?: WorldCodexView | null;
	readonly visualProfiles?: readonly CharacterVisualProfileRecord[] | null;
	readonly onSelectPage: (id: string) => void;
	readonly onReload: () => void;
	readonly onReloadCodex?: () => void;
	readonly onSaveVisualProfile?: (
		character: string,
		base: readonly string[],
		defaultOutfit: string,
	) => Promise<void>;
	readonly onWrite: WriteMemoryFn;
	readonly problem: ProblemRenderer;
}) {
	const toast = useToast();
	const [raw, setRaw] = useState<ReadonlySet<string>>(new Set());
	const [recomputing, setRecomputing] = useState(false);
	const [exportingObsidian, setExportingObsidian] = useState(false);
	const [editMode, setEditMode] = useState(false);
	const [entityQuery, setEntityQuery] = useState("");
	const [scopeOverride, setScopeOverride] = useState<"appeared" | "all" | null>(
		null,
	);
	const [confirmResetLeadId, setConfirmResetLeadId] = useState<string | null>(
		null,
	);
	const [editingVisualDna, setEditingVisualDna] = useState(false);
	const [visualBaseDraft, setVisualBaseDraft] = useState("");
	const [visualOutfitDraft, setVisualOutfitDraft] = useState("");
	const [savingVisual, setSavingVisual] = useState(false);

	const selectedPageId = page?.id ?? null;
	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换实体页时重置视觉 DNA 编辑态
	useEffect(() => {
		setEditingVisualDna(false);
	}, [selectedPageId]);

	const notebookNames = new Set(data.notebook.map((item) => item.name));
	const isAppeared = (item: Page): boolean =>
		item.uptoFloor > 0 || notebookNames.has(item.name);
	const appearedCount = data.pages.filter(isAppeared).length;
	const selectedUnappeared =
		pageParam !== null &&
		data.pages.some((item) => item.id === pageParam && !isAppeared(item));
	const effectiveScope: "appeared" | "all" =
		scopeOverride ??
		(appearedCount > 0 && !selectedUnappeared ? "appeared" : "all");

	const needle = entityQuery.trim().toLowerCase();
	const scopedPages =
		effectiveScope === "appeared" && needle.length === 0
			? data.pages.filter(isAppeared)
			: data.pages;
	const matchedPages =
		needle.length === 0
			? scopedPages
			: data.pages.filter(
					(item) =>
						item.name.toLowerCase().includes(needle) ||
						localizeSegmentName(item.kind).toLowerCase().includes(needle),
				);
	// 按 kind 稳定分组，避免原数组未按 kind 排序时出现重复分组标题。
	const filteredPages = [...matchedPages].sort((left, right) => {
		const rankDiff = kindSortRank(left.kind) - kindSortRank(right.kind);
		if (rankDiff !== 0) return rankDiff;
		const kindDiff = localizeSegmentName(left.kind).localeCompare(
			localizeSegmentName(right.kind),
			"zh-CN",
		);
		return kindDiff;
	});
	const handleOpenLinkedPage = (targetId: string) => {
		const target = data.pages.find((item) => item.id === targetId);
		if (target !== undefined && !isAppeared(target)) {
			setScopeOverride("all");
		}
		onSelectPage(targetId);
	};
	let lastKind = "";

	const handleExportObsidian = async () => {
		setExportingObsidian(true);
		try {
			await exportStoryWikiZipFile(storyId);
			toast("已导出 Obsidian 笔记压缩包");
		} catch (error) {
			toast(errorText(error));
		} finally {
			setExportingObsidian(false);
		}
	};

	return (
		<div className={editMode ? "wiki is-editing" : "wiki"}>
			<div className="plist-col">
				<div
					style={{
						display: "flex",
						flexWrap: "wrap",
						alignItems: "center",
						justifyContent: "space-between",
						gap: 6,
						marginBottom: 8,
					}}
				>
					<button
						type="button"
						className="btn ghost sm"
						disabled={exportingObsidian}
						title="将人物、地点、势力、物品、关系、线索与事件导出为带双链的 Obsidian Markdown ZIP"
						onClick={() => void handleExportObsidian()}
					>
						{exportingObsidian ? "导出中…" : "导出 Obsidian 笔记"}
					</button>
				</div>
				{data.pages.length > 0 ? (
					<>
						<div className="plist-scope" aria-label="档案范围">
							<button
								type="button"
								className="chip"
								aria-pressed={effectiveScope === "appeared"}
								onClick={() => setScopeOverride("appeared")}
							>
								已出场 {appearedCount}
							</button>
							<button
								type="button"
								className="chip"
								aria-pressed={effectiveScope === "all"}
								onClick={() => setScopeOverride("all")}
							>
								全部 {data.pages.length}
							</button>
						</div>
						<p className="muted plist-note">
							初始档案来自角色卡，随剧情自动更新
						</p>
					</>
				) : null}
				{data.pages.length > 6 ? (
					<input
						type="search"
						className="v4in plist-search"
						aria-label="筛选人物或设定"
						placeholder={`筛选 ${data.pages.length} 条档案…`}
						value={entityQuery}
						onChange={(event) => setEntityQuery(event.target.value)}
					/>
				) : null}
				<div className="plist">
					{data.pages.length === 0 ? (
						<div className="v4empty" style={{ display: "grid", gap: 8 }}>
							<p>
								还没有故事记事。推进几楼之后，人物、地点与事件档案会自动汇总在这里。
							</p>
							<div>
								<TLink
									className="btn sm"
									to={`/stories/${encodeURIComponent(storyId)}/play`}
								>
									回到故事
								</TLink>
							</div>
						</div>
					) : filteredPages.length === 0 ? (
						<div className="plist-empty">
							<p
								className="muted"
								style={{ padding: "8px 10px", fontSize: 13 }}
							>
								{needle.length > 0
									? "没有匹配的条目"
									: "当前故事还没有已出场档案"}
							</p>
							{needle.length === 0 && effectiveScope === "appeared" ? (
								<button
									type="button"
									className="btn ghost sm"
									onClick={() => setScopeOverride("all")}
								>
									查看全部 {data.pages.length} 条档案
								</button>
							) : null}
						</div>
					) : null}
					{filteredPages.map((item) => {
						const kindLabel = localizeSegmentName(item.kind);
						const header =
							kindLabel === lastKind ? null : (
								<span className="label">{kindLabel}</span>
							);
						lastKind = kindLabel;
						return (
							<Fragment key={item.id}>
								{header}
								<button
									type="button"
									aria-pressed={item.id === pageId}
									onClick={() => onSelectPage(item.id)}
								>
									<span>{item.name}</span>
									<small>
										{item.uptoFloor > 0 ? `第 ${item.uptoFloor} 楼` : ""}
									</small>
								</button>
							</Fragment>
						);
					})}
				</div>
			</div>
			{page === null ? null : (
				<article
					className={page.id === pageParam ? "page is-focus" : "page"}
					data-focus={page.id}
					data-selected-param={page.id === pageParam ? "true" : undefined}
				>
					<div className="page-head">
						{(page.kind === "character" || page.kind === "人物") &&
						(data.portraitNames ?? []).includes(page.name) ? (
							<img
								key={page.id}
								className="portrait"
								src={api.storyPortraitUrl(storyId, page.name)}
								alt={`${page.name}的立绘`}
								width={48}
								height={64}
								// 若磁盘媒体缺失则隐藏占位，常规无立绘角色不发请求。
								onError={(event) => {
									event.currentTarget.hidden = true;
								}}
							/>
						) : null}
						<h2>{page.name}</h2>
						<span className="pill teal">{localizeSegmentName(page.kind)}</span>
						{page.uptoFloor > 0 ? (
							<TLink
								className="pill mute mem-floor-link"
								to={playFloorPath(storyId, page.uptoFloor)}
								title={`跳转到正文第 ${page.uptoFloor} 楼`}
							>
								写到第 {page.uptoFloor} 楼
							</TLink>
						) : null}
						<div className="page-head-acts">
							<button
								type="button"
								className="btn ghost sm"
								aria-pressed={editMode}
								onClick={() => setEditMode((value) => !value)}
							>
								{editMode ? "完成编辑" : "编辑"}
							</button>
							<button
								type="button"
								className="btn ghost sm"
								disabled={recomputing}
								onClick={() => {
									setRecomputing(true);
									void api
										.call("POST", sp(storyId, "/memory/wiki/recompute"), {
											pageId: page.id,
										})
										.then(() => {
											onReload();
											toast("已从记录重新整理这一页；你锁定的句子保持不变");
										})
										.catch((error) => {
											toast(errorText(error));
										})
										.finally(() => setRecomputing(false));
								}}
							>
								{recomputing ? "整理中…" : "重新整理"}
							</button>
						</div>
					</div>
					<section
						aria-label="静态设定（不随剧情覆写）"
						data-testid="wiki-static-section"
					>
						<h3>静态设定（不随剧情覆写）</h3>
						<LinkedText
							className="lead"
							text={page.lead}
							placeholder="（还没有简介，点这里写一句）"
							formatText={formatWikiLead}
							pages={data.pages}
							self={page.id}
							open={handleOpenLinkedPage}
							onCommit={(text) =>
								void onWrite(
									`${page.id}|lead`,
									"/memory/edit",
									{
										kind: "wiki",
										target: `${page.id}|lead`,
										value: { text },
									},
									{
										path: "/memory/edit",
										body: {
											kind: "wiki",
											target: `${page.id}|lead`,
											reset: true,
										},
									},
								)
							}
						/>
						<div className="lead-meta">
							<span className="num">来自设定</span>
							{page.leadLocked ? (
								<>
									<button
										type="button"
										className="lock"
										aria-pressed="true"
										title="解除锁定（保留当前内容，允许后台继续更新）"
										onClick={() => {
											setConfirmResetLeadId(null);
											void onWrite(`${page.id}|lead`, "/memory/edit", {
												kind: "wiki",
												target: `${page.id}|lead`,
												locked: false,
											});
										}}
									>
										已锁定
									</button>
									{confirmResetLeadId === page.id ? (
										<span className="inline-confirm">
											<button
												type="button"
												className="btn ghost sm"
												onClick={() => setConfirmResetLeadId(null)}
											>
												取消
											</button>
											<button
												type="button"
												className="btn sm danger-text"
												onClick={() => {
													setConfirmResetLeadId(null);
													void onWrite(`${page.id}|lead`, "/memory/edit", {
														kind: "wiki",
														target: `${page.id}|lead`,
														reset: true,
													});
												}}
											>
												确认恢复默认
											</button>
										</span>
									) : (
										<button
											type="button"
											className="btn ghost sm"
											title="清除手动修改并恢复默认简介"
											onClick={() => setConfirmResetLeadId(page.id)}
										>
											恢复默认
										</button>
									)}
								</>
							) : (
								<button
									type="button"
									className="lock st-edit-ctrl"
									aria-pressed="false"
									onClick={() =>
										void onWrite(`${page.id}|lead`, "/memory/edit", {
											kind: "wiki",
											target: `${page.id}|lead`,
											value: { text: page.lead },
										})
									}
								>
									锁定
								</button>
							)}
						</div>
						{problem(`${page.id}|lead`)}
						{(() => {
							const codexProfile =
								codex?.profiles.find(
									(item) =>
										item.entityId === page.id ||
										item.name === page.name ||
										item.aliases.includes(page.name),
								) ?? null;
							return (
								<MemoryCodexStaticProfileCard
									storyId={storyId}
									entityName={page.name}
									entityKind={page.kind}
									profile={codexProfile}
									codexEnabled={codex?.worldCodexEnabled === true}
									onReloadCodex={onReloadCodex}
								/>
							);
						})()}
						{(() => {
							const visualRecord =
								visualProfiles?.find((item) => item.character === page.name) ??
								null;
							if (visualRecord === null) return null;
							return (
								<div
									className="mem-box mem-col"
									data-testid="wiki-visual-dna-card"
									style={{ marginTop: 10 }}
								>
									<div className="mem-between">
										<div className="mem-row">
											<strong>视觉 DNA</strong>
											{visualRecord.profile.locked ? (
												<span className="pill gold">已锁定</span>
											) : null}
										</div>
										{onSaveVisualProfile !== undefined ? (
											<button
												type="button"
												className="btn ghost sm"
												aria-expanded={editingVisualDna}
												onClick={() => {
													if (!editingVisualDna) {
														setVisualBaseDraft(
															visualRecord.profile.base.join(", "),
														);
														setVisualOutfitDraft(
															visualRecord.profile.defaultOutfit,
														);
													}
													setEditingVisualDna((v) => !v);
												}}
											>
												{editingVisualDna ? "收起" : "编辑视觉 DNA"}
											</button>
										) : null}
									</div>
									{!editingVisualDna ? (
										<div className="mem-col mem-xs">
											<p style={{ margin: 0 }}>
												<span className="muted">固定特征：</span>
												{visualRecord.profile.base.length > 0
													? visualRecord.profile.base.join(", ")
													: "未填写"}
											</p>
											{visualRecord.profile.defaultOutfit.trim() !== "" ? (
												<p style={{ margin: 0 }}>
													<span className="muted">默认服装：</span>
													{visualRecord.profile.defaultOutfit}
												</p>
											) : null}
										</div>
									) : (
										<form
											className="mem-col"
											onSubmit={(event) => {
												event.preventDefault();
												if (onSaveVisualProfile === undefined || savingVisual) {
													return;
												}
												const nextBase = visualBaseDraft
													.split(/[,，\n]+/)
													.map((item) => item.trim())
													.filter((item) => item.length > 0);
												setSavingVisual(true);
												void onSaveVisualProfile(
													page.name,
													nextBase,
													visualOutfitDraft.trim(),
												)
													.then(() => {
														setEditingVisualDna(false);
														toast("视觉 DNA 已保存并锁定");
													})
													.catch((error: unknown) => toast(errorText(error)))
													.finally(() => setSavingVisual(false));
											}}
										>
											<input
												type="text"
												className="v4in"
												aria-label="视觉固定特征标签"
												placeholder="固定特征标签（英文逗号隔开）"
												value={visualBaseDraft}
												onChange={(event) =>
													setVisualBaseDraft(event.target.value)
												}
											/>
											<input
												type="text"
												className="v4in"
												aria-label="默认服装"
												placeholder="默认服装"
												value={visualOutfitDraft}
												onChange={(event) =>
													setVisualOutfitDraft(event.target.value)
												}
											/>
											<div className="mem-row">
												<button
													type="submit"
													className="btn gold sm"
													disabled={savingVisual}
												>
													{savingVisual ? "保存中…" : "保存视觉 DNA"}
												</button>
											</div>
										</form>
									)}
								</div>
							);
						})()}
					</section>
					<section
						aria-label="当前演进（自动记录+玩家锁）"
						data-testid="wiki-dynamic-section"
					>
						<h3>当前演进（自动记录+玩家锁）</h3>
						{(() => {
							const note = data.notebook.find(
								(item) => item.name === page.name,
							);
							return (
								<>
									{note === undefined ? null : (
										<NotebookBlock
											key={note.versionId}
											storyId={storyId}
											page={note}
											onChanged={onReload}
											editMode={editMode}
											duplicateBase={
												note.base.trim() !== "" &&
												note.base.trim() === page.lead.trim()
											}
										/>
									)}
									{page.sections.map((section) => (
										<Fragment key={section.title}>
											<h3>
												{note !== undefined && section.title === "现在"
													? "状态与事实"
													: section.title}
											</h3>
											{section.statements.map((statement) => {
												const target = `${page.id}|${statement.id}`;
												return (
													<div
														className={statement.old ? "st old" : "st"}
														key={statement.id}
													>
														<LinkedText
															text={localizeWikiStatementText(statement.text)}
															pages={data.pages}
															self={page.id}
															open={handleOpenLinkedPage}
															onCommit={(text) =>
																void onWrite(
																	target,
																	"/memory/edit",
																	{ kind: "wiki", target, value: { text } },
																	{
																		path: "/memory/edit",
																		body: { kind: "wiki", target, reset: true },
																	},
																)
															}
														/>
														<div className="m">
															{(() => {
																const targetFloor =
																	statement.old &&
																	statement.validUntilFloor !== null
																		? statement.validUntilFloor
																		: statement.floorNo;
																const floorText =
																	statement.old &&
																	statement.validUntilFloor !== null
																		? `至第 ${statement.validUntilFloor} 楼`
																		: statement.floorNo === null
																			? ""
																			: `第 ${statement.floorNo} 楼`;
																if (floorText === "") return null;
																if (targetFloor !== null && targetFloor > 0) {
																	return (
																		<TLink
																			className="num mem-floor-link"
																			to={playFloorPath(storyId, targetFloor)}
																			title={`跳转到正文第 ${targetFloor} 楼`}
																		>
																			{floorText}
																		</TLink>
																	);
																}
																return <span className="num">{floorText}</span>;
															})()}
															{statement.source === "player" ? (
																<span className="pill gold src">你改的</span>
															) : (
																<span className="pill mute src st-edit-ctrl">
																	自动
																</span>
															)}
															{buildStatementMetaTags(statement).map((tag) => (
																<span key={tag} className="pill mute">
																	{tag}
																</span>
															))}
															{statement.quote === null ? null : (
																<button
																	type="button"
																	className="btn ghost sm"
																	aria-expanded={raw.has(target)}
																	onClick={() => {
																		const next = new Set(raw);
																		if (next.has(target)) next.delete(target);
																		else next.add(target);
																		setRaw(next);
																	}}
																>
																	{raw.has(target) ? "收起原文" : "原文"}
																</button>
															)}
															<span className="st-ops">
																<button
																	type="button"
																	className={
																		statement.locked
																			? "lock"
																			: "lock st-edit-ctrl"
																	}
																	aria-pressed={statement.locked}
																	onClick={() =>
																		void onWrite(target, "/memory/edit", {
																			kind: "wiki",
																			target,
																			locked: !statement.locked,
																		})
																	}
																>
																	{statement.locked ? "已锁定" : "锁定"}
																</button>
																<button
																	type="button"
																	className="btn ghost sm st-edit-ctrl"
																	onClick={() =>
																		void onWrite(
																			target,
																			"/memory/edit",
																			{ kind: "wiki", target, disabled: true },
																			{
																				path: "/memory/edit",
																				body: {
																					kind: "wiki",
																					target,
																					disabled: false,
																				},
																			},
																		)
																	}
																>
																	删掉
																</button>
															</span>
														</div>
														{statement.quote !== null && raw.has(target) ? (
															<div className="raw">{statement.quote}</div>
														) : null}
														{problem(target)}
													</div>
												);
											})}
										</Fragment>
									))}
								</>
							);
						})()}
					</section>
				</article>
			)}
		</div>
	);
}
