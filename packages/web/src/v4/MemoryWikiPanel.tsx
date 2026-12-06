import type { NotebookHistoryView } from "@dramaticer/protocol";
import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { api } from "../api";
import {
	localizeMemoryParagraph,
	localizeSegmentName,
} from "./memory-localize";
import type {
	MemoryView,
	NotebookPage,
	NotebookVersionView,
	Page,
	ProblemRenderer,
	WriteMemoryFn,
} from "./memory-types";
import { Editable, TLink, errorText, isImeComposing, sp, useToast } from "./ui";

const NB_SOURCE: Readonly<Record<string, string>> = {
	init: "初版",
	compile: "场末整理",
	player: "你改的",
	rollback: "回滚",
};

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
	const names = pages
		.filter((page) => page.id !== self && page.name.length > 1)
		.map((page) => ({ id: page.id, name: page.name }))
		.sort((left, right) => right.name.length - left.name.length);
	const out: ReactNode[] = [];
	let rest = text;
	let guard = 0;
	while (rest.length > 0 && guard < 200) {
		guard += 1;
		let best: { index: number; id: string; name: string } | null = null;
		for (const item of names) {
			const index = rest.indexOf(item.name);
			if (index >= 0 && (best === null || index < best.index)) {
				best = { index, ...item };
			}
		}
		if (best === null) break;
		if (best.index > 0) out.push(rest.slice(0, best.index));
		const target = best.id;
		out.push(
			<a
				key={`${guard}-${target}`}
				href={`#${target}`}
				onClick={(event) => {
					event.preventDefault();
					event.stopPropagation();
					open(target);
				}}
			>
				{best.name}
			</a>,
		);
		rest = rest.slice(best.index + best.name.length);
	}
	if (rest.length > 0) out.push(rest);
	return out;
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
							{page.past.map((entry, index) => (
								<li key={`${entry.nodeId ?? ""}-${index}`}>
									<span className="num">
										{anchor(entry.fromFloor, entry.toFloor)}
									</span>{" "}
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
							))}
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

export function MemoryWikiPanel({
	storyId,
	data,
	page,
	pageId,
	pageParam,
	onSelectPage,
	onReload,
	onWrite,
	problem,
}: {
	readonly storyId: string;
	readonly data: MemoryView;
	readonly page: Page | null;
	readonly pageId: string | null;
	readonly pageParam: string | null;
	readonly onSelectPage: (id: string) => void;
	readonly onReload: () => void;
	readonly onWrite: WriteMemoryFn;
	readonly problem: ProblemRenderer;
}) {
	const toast = useToast();
	const [raw, setRaw] = useState<ReadonlySet<string>>(new Set());
	const [recomputing, setRecomputing] = useState(false);
	const [editMode, setEditMode] = useState(false);
	const [entityQuery, setEntityQuery] = useState("");
	const needle = entityQuery.trim().toLowerCase();
	const filteredPages =
		needle.length === 0
			? data.pages
			: data.pages.filter(
					(item) =>
						item.name.toLowerCase().includes(needle) ||
						localizeSegmentName(item.kind).toLowerCase().includes(needle),
				);
	let lastKind = "";

	return (
		<div className={editMode ? "wiki is-editing" : "wiki"}>
			<div className="plist-col">
				{data.pages.length > 6 ? (
					<input
						type="search"
						className="v4in plist-search"
						aria-label="筛选人物或设定"
						placeholder={`筛选 ${data.pages.length} 条记事…`}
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
									回到故事继续推进
								</TLink>
							</div>
						</div>
					) : filteredPages.length === 0 ? (
						<p className="muted" style={{ padding: "8px 10px", fontSize: 13 }}>
							没有匹配的条目
						</p>
					) : null}
					{filteredPages.map((item) => {
						const header =
							item.kind === lastKind ? null : (
								<span className="label">{localizeSegmentName(item.kind)}</span>
							);
						lastKind = item.kind;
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
						{page.kind === "character" || page.kind === "人物" ? (
							<img
								key={page.id}
								className="portrait"
								src={api.storyPortraitUrl(storyId, page.name)}
								alt={`${page.name}的立绘`}
								width={48}
								height={64}
								// 只有卡里带立绘的人物才有图，其余页面不占位。
								onError={(event) => {
									event.currentTarget.hidden = true;
								}}
							/>
						) : null}
						<h2>{page.name}</h2>
						<span className="pill teal">{localizeSegmentName(page.kind)}</span>
						{page.uptoFloor > 0 ? (
							<span className="pill mute">写到第 {page.uptoFloor} 楼</span>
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
					<LinkedText
						className="lead"
						text={page.lead}
						placeholder="（还没有简介，点这里写一句）"
						formatText={formatWikiLead}
						pages={data.pages}
						self={page.id}
						open={onSelectPage}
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
						<button
							type="button"
							className={page.leadLocked ? "lock" : "lock st-edit-ctrl"}
							aria-pressed={page.leadLocked}
							onClick={() =>
								void onWrite(
									`${page.id}|lead`,
									"/memory/edit",
									page.leadLocked
										? {
												kind: "wiki",
												target: `${page.id}|lead`,
												reset: true,
											}
										: {
												kind: "wiki",
												target: `${page.id}|lead`,
												value: { text: page.lead },
											},
								)
							}
						>
							{page.leadLocked ? "已锁定" : "锁定"}
						</button>
					</div>
					{problem(`${page.id}|lead`)}
					{(() => {
						const note = data.notebook.find((item) => item.name === page.name);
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
														open={onSelectPage}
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
														<span className="num">
															{statement.old &&
															statement.validUntilFloor !== null
																? `至第 ${statement.validUntilFloor} 楼`
																: statement.floorNo === null
																	? ""
																	: `第 ${statement.floorNo} 楼`}
														</span>
														{statement.source === "player" ? (
															<span className="pill gold src">你改的</span>
														) : (
															<span className="pill mute src st-edit-ctrl">
																自动
															</span>
														)}
														{statement.quote === null ? null : (
															<button
																type="button"
																className="btn ghost sm"
																onClick={() => {
																	const next = new Set(raw);
																	if (next.has(target)) next.delete(target);
																	else next.add(target);
																	setRaw(next);
																}}
															>
																原文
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
				</article>
			)}
		</div>
	);
}
