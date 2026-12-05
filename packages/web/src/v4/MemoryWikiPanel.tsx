import {
	translateLedgerDisplayValue,
	translateLedgerField,
	translateLedgerSegment,
} from "@dramaticer/core/ledger-labels";
import type { NotebookHistoryView } from "@dramaticer/protocol";
import { Fragment, type ReactNode, useState } from "react";
import { api } from "../api";
import type {
	MemoryView,
	NotebookPage,
	NotebookVersionView,
	Page,
	ProblemRenderer,
	WriteMemoryFn,
} from "./memory-types";
import { Editable, errorText, sp, useToast } from "./ui";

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
	className,
	pages,
	self,
	open,
	onCommit,
	formatText,
}: {
	readonly text: string;
	readonly className?: string;
	readonly pages: readonly Page[];
	readonly self: string;
	readonly open: (id: string) => void;
	readonly onCommit: (text: string) => void;
	/** 只在展示时整理格式；编辑与提交仍用原文。 */
	readonly formatText?: (text: string) => string;
}) {
	const [editing, setEditing] = useState(false);
	if (!editing) {
		const display = formatText === undefined ? text : formatText(text);
		return (
			<p
				className={className}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: 可以聚焦后进入修改
				tabIndex={0}
				onClick={() => setEditing(true)}
				onKeyDown={(event) => {
					if (event.key === "Enter") setEditing(true);
				}}
				style={{ cursor: "text" }}
			>
				{linkify(display, pages, self, open)}
			</p>
		);
	}
	return (
		<p
			className={className}
			contentEditable
			suppressContentEditableWarning
			ref={(element) => element?.focus()}
			onBlur={(event) => {
				const next = (event.currentTarget.textContent ?? "").trim();
				setEditing(false);
				if (next !== text.trim()) onCommit(next);
			}}
			// 键盘也能完成修改：回车提交，Esc 放弃。
			onKeyDown={(event) => {
				if (event.nativeEvent.isComposing) return;
				if (event.key === "Enter" && !event.shiftKey) {
					event.preventDefault();
					event.currentTarget.blur();
				}
				if (event.key === "Escape") {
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
}: {
	readonly storyId: string;
	readonly page: NotebookPage;
	readonly onChanged: () => void;
	readonly duplicateBase?: boolean;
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
			toast("已保存并锁定");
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
	const lockButton = (section: string) => (
		<button
			type="button"
			className="lock"
			aria-pressed={page.locked.includes(section)}
			onClick={() =>
				void save({ section, locked: !page.locked.includes(section) })
			}
		>
			{page.locked.includes(section) ? "已锁定" : "锁定"}
		</button>
	);
	return (
		<section className="nb" aria-label="故事记事">
			<div className="nbsec">
				<div className="nbhead">
					<span className="label">现在</span>
					{lockButton("now")}
				</div>
				<Editable
					value={page.now}
					placeholder="现在的处境"
					onCommit={(text) => void save({ section: "now", text })}
				/>
			</div>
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
						value={page.base}
						placeholder="开场前的设定"
						onCommit={(text) => void save({ section: "base", text })}
					/>
				)}
			</div>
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
									value={entry.text}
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
			<button
				type="button"
				className="btn ghost sm"
				aria-expanded={versions !== null}
				onClick={() => void loadVersions()}
			>
				版本
			</button>
			{versions === null ? null : (
				<ol className="nbversions">
					{versions.map((version, index) => (
						<li key={version.id}>
							<span className="pill mute">
								{NB_SOURCE[version.source] ?? version.source}
							</span>{" "}
							<span>{version.now || "（现在为空）"}</span>{" "}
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
	const sep = text.indexOf("：");
	if (sep <= 0) return text;
	const key = text.slice(0, sep).trim();
	const val = text.slice(sep + 1).trim();
	const mappedKey = translateLedgerField(key);
	const mappedVal = String(translateLedgerDisplayValue(val));
	return `${mappedKey}：${mappedVal}`;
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
	let lastKind = "";

	return (
		<div className="wiki">
			<div className="plist">
				{data.pages.length === 0 ? (
					<p className="v4empty">还没有页面。写几楼之后会出现。</p>
				) : null}
				{data.pages.map((item) => {
					const header =
						item.kind === lastKind ? null : (
							<span className="label">{item.kind}</span>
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
			{page === null ? null : (
				<article
					className={page.id === pageParam ? "page is-focus" : "page"}
					data-focus={page.id}
				>
					<div
						style={{
							display: "flex",
							flexWrap: "wrap",
							alignItems: "center",
							gap: 10,
						}}
					>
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
						<h2>{page.name}</h2>
						<span className="pill teal">
							{translateLedgerSegment(page.kind)}
						</span>
						{page.uptoFloor > 0 ? (
							<span className="pill mute">写到第 {page.uptoFloor} 楼</span>
						) : null}
						<button
							type="button"
							className="btn sm"
							onClick={() => {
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
									});
							}}
						>
							重新整理
						</button>
					</div>
					<LinkedText
						className="lead"
						text={page.lead || "（还没有简介，点这里写一句）"}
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
					<div
						style={{
							display: "flex",
							alignItems: "center",
							gap: 10,
							marginTop: 8,
						}}
					>
						<span className="num">来自设定</span>
						<button
							type="button"
							className="lock"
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
						return note === undefined ? null : (
							<NotebookBlock
								key={note.versionId}
								storyId={storyId}
								page={note}
								onChanged={onReload}
								duplicateBase={
									note.base.trim() !== "" &&
									note.base.trim() === page.lead.trim()
								}
							/>
						);
					})()}
					{page.sections.map((section) => (
						<Fragment key={section.title}>
							<h3>{section.title}</h3>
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
												{statement.old && statement.validUntilFloor !== null
													? `至第 ${statement.validUntilFloor} 楼`
													: statement.floorNo === null
														? ""
														: `第 ${statement.floorNo} 楼`}
											</span>
											<span
												className={`pill ${statement.source === "player" ? "gold" : "mute"} src`}
											>
												{statement.source === "player" ? "你改的" : "自动"}
											</span>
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
											<button
												type="button"
												className="lock"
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
												className="btn ghost sm"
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
				</article>
			)}
		</div>
	);
}
