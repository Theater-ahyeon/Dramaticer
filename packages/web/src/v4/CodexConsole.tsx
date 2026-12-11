import type {
	OpenThreadStatus,
	OpenThreadView,
	WorldAxiomView,
	WorldCodexView,
} from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { Link, useInRouterContext } from "react-router-dom";
import { api } from "../api";
import { CodexProfilesTab } from "./CodexProfilesTab";
import { CodexRelationsTab, CodexSecretsTab } from "./CodexRelationsSecretsTab";
import { Sw, useAct, useHorizontalScrollAffordance, useToast } from "./ui";

export type CodexTab =
	| "axioms"
	| "profiles"
	| "relations"
	| "secrets"
	| "threads";

const THREAD_STATUS_LABEL: Readonly<Record<OpenThreadStatus, string>> = {
	open: "未解",
	advancing: "推进中",
	resolved: "已兑现",
	abandoned: "已搁置",
};

const CODEX_TABS: readonly { readonly id: CodexTab; readonly label: string }[] =
	[
		{ id: "axioms", label: "世界法则" },
		{ id: "profiles", label: "角色花名册" },
		{ id: "relations", label: "关系" },
		{ id: "secrets", label: "私密与误解" },
		{ id: "threads", label: "开放伏笔" },
	];

function splitList(raw: string): string[] {
	return raw
		.split(/[、,，\n]+/)
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

function sectionToTab(section: string | null): CodexTab | null {
	switch (section) {
		case "axiom":
		case "axioms":
			return "axioms";
		case "profile":
		case "profiles":
			return "profiles";
		case "relation":
		case "relations":
			return "relations";
		case "secret":
		case "secrets":
			return "secrets";
		case "thread":
		case "threads":
			return "threads";
		default:
			return null;
	}
}

export interface CodexConsoleProps {
	readonly storyId: string;
	readonly codex: WorldCodexView;
	readonly initialSection: string | null;
	readonly focusId?: string | null;
	readonly onReload: () => void;
	readonly onLoreChanged?: () => void;
}

/** 原生「世界图谱」控制台：世界法则、角色花名册、关系、私密与误解、开放伏笔。 */
export function CodexConsole({
	storyId,
	codex,
	initialSection,
	focusId = null,
	onReload,
	onLoreChanged,
}: CodexConsoleProps) {
	const act = useAct();
	const toast = useToast();
	const inRouter = useInRouterContext();
	const [tab, setTab] = useState<CodexTab>(
		() => sectionToTab(initialSection) ?? "axioms",
	);
	const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);

	useEffect(() => {
		const mapped = sectionToTab(initialSection);
		if (mapped !== null) setTab(mapped);
	}, [initialSection]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换分页后需等 DOM 挂载再定位焦点条目
	useEffect(() => {
		if (!focusId) return;
		const el = document.getElementById(`codex-${focusId}`);
		el?.scrollIntoView({ behavior: "smooth", block: "center" });
	}, [focusId, tab]);

	const [axiomTitle, setAxiomTitle] = useState("");
	const [axiomContent, setAxiomContent] = useState("");
	const [editingAxiomId, setEditingAxiomId] = useState<string | null>(null);
	const [axiomQuery, setAxiomQuery] = useState("");

	const [threadTitle, setThreadTitle] = useState("");
	const [threadStatus, setThreadStatus] = useState<OpenThreadStatus>("open");
	const [threadLocationId, setThreadLocationId] = useState("");
	const [threadEntityIds, setThreadEntityIds] = useState("");
	const [editingThreadId, setEditingThreadId] = useState<string | null>(null);
	const [threadQuery, setThreadQuery] = useState("");

	const secretsCount = codex.profiles.reduce(
		(total, profile) => total + profile.secrets.length,
		0,
	);
	const tabCounts: Readonly<Record<CodexTab, number>> = {
		axioms: codex.axioms.length,
		profiles: codex.profiles.length,
		relations: codex.relations.length,
		secrets: secretsCount,
		threads: codex.threads.length,
	};
	const tabListRef = useHorizontalScrollAffordance<HTMLDivElement>(
		`${tab}:${codex.axioms.length}:${codex.profiles.length}:${codex.relations.length}:${secretsCount}:${codex.threads.length}`,
	);
	const locationProfiles = codex.profiles.filter((p) => p.kind === "location");
	const missingLocationProfile =
		threadLocationId !== "" &&
		!locationProfiles.some((p) => p.entityId === threadLocationId)
			? (codex.profiles.find((p) => p.entityId === threadLocationId) ?? null)
			: null;

	const switchTab = (next: CodexTab) => {
		setTab(next);
		setConfirmDeleteKey(null);
	};

	const startAxiomEdit = (axiom: WorldAxiomView) => {
		setEditingAxiomId(axiom.id);
		setAxiomTitle(axiom.title);
		setAxiomContent(axiom.content);
	};

	const cancelAxiomEdit = () => {
		setEditingAxiomId(null);
		setAxiomTitle("");
		setAxiomContent("");
	};

	const saveAxiom = () => {
		if (axiomTitle.trim() === "") {
			toast("请填写法则标题");
			return;
		}
		if (axiomContent.trim() === "") {
			toast("请填写法则内容");
			return;
		}
		const id = editingAxiomId;
		act(
			() =>
				id === null
					? api.createCodexAxiom(storyId, {
							title: axiomTitle.trim(),
							content: axiomContent.trim(),
						})
					: api.updateCodexAxiom(storyId, id, {
							title: axiomTitle.trim(),
							content: axiomContent.trim(),
						}),
			() => {
				cancelAxiomEdit();
				onReload();
				toast(id === null ? "已添加世界法则" : "已更新世界法则");
			},
		);
	};

	const startThreadEdit = (thread: OpenThreadView) => {
		setEditingThreadId(thread.id);
		setThreadTitle(thread.title);
		setThreadStatus(thread.status);
		setThreadLocationId(thread.locationEntityId ?? "");
		setThreadEntityIds(thread.entityNames.join("、"));
	};

	const cancelThreadEdit = () => {
		setEditingThreadId(null);
		setThreadTitle("");
		setThreadStatus("open");
		setThreadLocationId("");
		setThreadEntityIds("");
	};

	const toggleThreadEntityName = (name: string) => {
		const current = splitList(threadEntityIds);
		const next = current.includes(name)
			? current.filter((item) => item !== name)
			: [...current, name];
		setThreadEntityIds(next.join("、"));
	};

	const saveThread = () => {
		if (threadTitle.trim() === "") {
			toast("请填写伏笔标题");
			return;
		}
		const names = splitList(threadEntityIds);
		const matchedIds: string[] = [];
		const unmatchedNames: string[] = [];
		for (const name of names) {
			const hit = codex.profiles.find(
				(p) => p.name === name || p.aliases.includes(name),
			);
			if (hit !== undefined) {
				if (!matchedIds.includes(hit.entityId)) matchedIds.push(hit.entityId);
			} else {
				unmatchedNames.push(name);
			}
		}
		const editId = editingThreadId;
		const existing =
			editId === null
				? null
				: (codex.threads.find((t) => t.id === editId) ?? null);
		act(
			() =>
				editId === null
					? api.createCodexThread(storyId, {
							title: threadTitle.trim(),
							status: threadStatus,
							entityIds: matchedIds,
							locationEntityId:
								threadLocationId === "" ? null : threadLocationId,
						})
					: api.updateCodexThread(storyId, editId, {
							title: threadTitle.trim(),
							status: threadStatus,
							entityIds: matchedIds,
							locationEntityId:
								threadLocationId === "" ? null : threadLocationId,
							sourceNodeId: existing?.sourceNodeId ?? null,
							resolvedNodeId: existing?.resolvedNodeId ?? null,
						}),
			() => {
				cancelThreadEdit();
				onReload();
				const baseMsg = editId === null ? "已添加开放伏笔" : "已更新开放伏笔";
				toast(
					unmatchedNames.length > 0
						? `${baseMsg}（未在花名册找到：${unmatchedNames.join("、")}）`
						: baseMsg,
				);
			},
		);
	};

	const updateThreadStatus = (
		thread: OpenThreadView,
		status: OpenThreadStatus,
	) => {
		act(
			() =>
				api.updateCodexThread(storyId, thread.id, {
					title: thread.title,
					status,
					entityIds: thread.entityIds,
					locationEntityId: thread.locationEntityId,
					sourceNodeId: thread.sourceNodeId,
					resolvedNodeId: thread.resolvedNodeId,
				}),
			() => {
				onReload();
				toast(`已更新伏笔状态：${THREAD_STATUS_LABEL[status]}`);
			},
		);
	};

	const axiomNeedle = axiomQuery.trim().toLowerCase();
	const filteredAxioms =
		axiomNeedle === ""
			? codex.axioms
			: codex.axioms.filter(
					(axiom) =>
						axiom.title.toLowerCase().includes(axiomNeedle) ||
						axiom.content.toLowerCase().includes(axiomNeedle),
				);

	const threadNeedle = threadQuery.trim().toLowerCase();
	const filteredThreads =
		threadNeedle === ""
			? codex.threads
			: codex.threads.filter(
					(thread) =>
						thread.title.toLowerCase().includes(threadNeedle) ||
						thread.entityNames.some((n) =>
							n.toLowerCase().includes(threadNeedle),
						) ||
						(thread.locationName?.toLowerCase().includes(threadNeedle) ??
							false) ||
						THREAD_STATUS_LABEL[thread.status].includes(threadNeedle),
				);

	return (
		<section
			className="codex-console"
			aria-label="世界图谱"
			style={{ marginBottom: 24 }}
		>
			<div
				style={{
					display: "flex",
					flexWrap: "wrap",
					justifyContent: "space-between",
					alignItems: "center",
					gap: 10,
					marginBottom: 12,
				}}
			>
				<div>
					<h2 style={{ margin: 0 }}>世界图谱</h2>
					<p className="muted" style={{ margin: "4px 0 0" }}>
						世界法则与角色名录会随剧情自动带入上下文。
						{inRouter ? (
							<>
								<Link
									to={`/stories/${storyId}/memory`}
									style={{ marginLeft: 8 }}
								>
									前往世界与记忆工作台 →
								</Link>
								<Link
									to={`/stories/${storyId}/outline`}
									style={{ marginLeft: 8 }}
								>
									前往走向 →
								</Link>
							</>
						) : (
							<>
								<a
									href={`/stories/${storyId}/memory`}
									style={{ marginLeft: 8 }}
								>
									前往世界与记忆工作台 →
								</a>
								<a
									href={`/stories/${storyId}/outline`}
									style={{ marginLeft: 8 }}
								>
									前往走向 →
								</a>
							</>
						)}
					</p>
				</div>
				<div
					ref={tabListRef}
					className="subtabs"
					role="tablist"
					aria-label="世界图谱分页"
					style={{ marginBottom: 0, maxWidth: "100%" }}
				>
					{CODEX_TABS.map((item) => {
						const count = tabCounts[item.id];
						return (
							<button
								key={item.id}
								type="button"
								role="tab"
								aria-selected={tab === item.id}
								onClick={() => switchTab(item.id)}
							>
								{item.label}
								{count > 0 ? ` · ${count}` : ""}
							</button>
						);
					})}
				</div>
			</div>

			{codex.pendingLoreMigrationCount > 0 ? (
				<div
					className="card"
					style={{
						padding: 12,
						marginBottom: 14,
						display: "flex",
						flexWrap: "wrap",
						justifyContent: "space-between",
						alignItems: "center",
						gap: 12,
					}}
				>
					<span>
						当前还有 {codex.pendingLoreMigrationCount}{" "}
						条既有世界书设定尚未归入世界图谱。
					</span>
					<button
						type="button"
						className="btn gold sm"
						onClick={() =>
							act(
								() => api.migrateCodexLore(storyId),
								() => {
									onReload();
									onLoreChanged?.();
									toast("已将既有设定迁入世界图谱");
								},
							)
						}
					>
						将既有设定迁入世界图谱
					</button>
				</div>
			) : null}

			{tab === "axioms" ? (
				<div>
					{codex.axioms.length > 0 ? (
						<div
							style={{
								display: "flex",
								alignItems: "center",
								gap: 8,
								marginBottom: 10,
							}}
						>
							<input
								type="search"
								className="v4in"
								aria-label="筛选世界法则"
								placeholder="搜索世界法则标题或内容…"
								value={axiomQuery}
								onChange={(event) => setAxiomQuery(event.target.value)}
							/>
							{axiomNeedle !== "" ? (
								<span className="muted" style={{ whiteSpace: "nowrap" }}>
									{filteredAxioms.length} / {codex.axioms.length}
								</span>
							) : null}
						</div>
					) : null}
					<div className="rows" style={{ marginBottom: 14 }}>
						{codex.axioms.length === 0 ? (
							<p className="muted">
								还没有世界法则；可以把故事的基础前提写在这里。
							</p>
						) : filteredAxioms.length === 0 ? (
							<div
								className="muted"
								style={{ display: "flex", alignItems: "center", gap: 8 }}
							>
								<span>没有匹配的世界法则。</span>
								<button
									type="button"
									className="btn ghost sm"
									onClick={() => setAxiomQuery("")}
								>
									清空筛选
								</button>
							</div>
						) : (
							filteredAxioms.map((axiom) => (
								<div key={axiom.id} id={`codex-${axiom.id}`}>
									<div>
										<strong>{axiom.title}</strong>
										<p
											style={{
												margin: "6px 0 0",
												whiteSpace: "pre-wrap",
												lineHeight: 1.65,
											}}
										>
											{axiom.content.startsWith(axiom.title)
												? axiom.content
														.slice(axiom.title.length)
														.replace(/^[\s:：—–-]+/, "") || axiom.content
												: axiom.content}
										</p>
									</div>
									<div
										style={{ display: "flex", alignItems: "center", gap: 8 }}
									>
										<Sw
											checked={axiom.enabled}
											label={`启用 ${axiom.title}`}
											onChange={(enabled) =>
												act(
													() =>
														api.updateCodexAxiom(storyId, axiom.id, {
															title: axiom.title,
															content: axiom.content,
															sortOrder: axiom.sortOrder,
															enabled,
														}),
													() => {
														onReload();
														toast(enabled ? "已启用" : "已停用");
													},
												)
											}
										/>
										<button
											type="button"
											className="btn sm"
											onClick={() => startAxiomEdit(axiom)}
										>
											编辑
										</button>
										{confirmDeleteKey === `axiom:${axiom.id}` ? (
											<>
												<button
													type="button"
													className="btn sm danger-text"
													onClick={() => {
														setConfirmDeleteKey(null);
														void act(
															() => api.deleteCodexAxiom(storyId, axiom.id),
															() => {
																onReload();
																toast("已删除世界法则");
															},
														);
													}}
												>
													确认删除
												</button>
												<button
													type="button"
													className="btn ghost sm"
													onClick={() => setConfirmDeleteKey(null)}
												>
													取消
												</button>
											</>
										) : (
											<button
												type="button"
												className="btn ghost sm"
												onClick={() => setConfirmDeleteKey(`axiom:${axiom.id}`)}
											>
												删除
											</button>
										)}
									</div>
								</div>
							))
						)}
					</div>
					<form
						style={{ display: "grid", gap: 8 }}
						onSubmit={(event) => {
							event.preventDefault();
							saveAxiom();
						}}
						onKeyDown={(event) => {
							if (event.key === "Escape" && editingAxiomId !== null) {
								event.stopPropagation();
								cancelAxiomEdit();
							}
						}}
					>
						<input
							type="text"
							className="v4in"
							placeholder="法则标题，例如：物理常识"
							aria-label="法则标题"
							value={axiomTitle}
							onChange={(event) => setAxiomTitle(event.target.value)}
						/>
						<textarea
							rows={3}
							className="v4in"
							placeholder="法则正文：所有人物与地点都必须遵守的基础前提"
							aria-label="法则内容"
							value={axiomContent}
							onChange={(event) => setAxiomContent(event.target.value)}
						/>
						<div style={{ display: "flex", gap: 8 }}>
							<button type="submit" className="btn gold sm">
								{editingAxiomId === null ? "添加法则" : "保存修改"}
							</button>
							{editingAxiomId !== null ? (
								<button
									type="button"
									className="btn ghost sm"
									onClick={cancelAxiomEdit}
								>
									取消编辑
								</button>
							) : null}
						</div>
					</form>
				</div>
			) : null}

			{tab === "profiles" ? (
				<CodexProfilesTab
					storyId={storyId}
					profiles={codex.profiles}
					onReload={onReload}
				/>
			) : null}

			{tab === "relations" ? (
				<CodexRelationsTab
					storyId={storyId}
					profiles={codex.profiles}
					relations={codex.relations}
					onReload={onReload}
					onSwitchToProfiles={() => setTab("profiles")}
				/>
			) : null}

			{tab === "secrets" ? (
				<CodexSecretsTab
					storyId={storyId}
					profiles={codex.profiles}
					onReload={onReload}
					onSwitchToProfiles={() => setTab("profiles")}
				/>
			) : null}

			{tab === "threads" ? (
				<div>
					{codex.threads.length > 0 ? (
						<div
							style={{
								display: "flex",
								alignItems: "center",
								gap: 8,
								marginBottom: 10,
							}}
						>
							<input
								type="search"
								className="v4in"
								aria-label="筛选开放伏笔"
								placeholder="搜索伏笔标题、关联角色或地点…"
								value={threadQuery}
								onChange={(event) => setThreadQuery(event.target.value)}
							/>
							{threadNeedle !== "" ? (
								<span className="muted" style={{ whiteSpace: "nowrap" }}>
									{filteredThreads.length} / {codex.threads.length}
								</span>
							) : null}
						</div>
					) : null}
					<div className="rows" style={{ marginBottom: 14 }}>
						{codex.threads.length === 0 ? (
							<p className="muted">还没有登记尚未收束的开放伏笔。</p>
						) : filteredThreads.length === 0 ? (
							<div
								className="muted"
								style={{ display: "flex", alignItems: "center", gap: 8 }}
							>
								<span>没有匹配的开放伏笔。</span>
								<button
									type="button"
									className="btn ghost sm"
									onClick={() => setThreadQuery("")}
								>
									清空筛选
								</button>
							</div>
						) : (
							filteredThreads.map((thread) => (
								<div key={thread.id} id={`codex-${thread.id}`}>
									<div>
										<strong>{thread.title}</strong>{" "}
										<span className="pill mute">
											{THREAD_STATUS_LABEL[thread.status]}
										</span>
										<p className="muted" style={{ margin: "4px 0 0" }}>
											{thread.entityNames.length > 0
												? `涉及：${thread.entityNames.join("、")}`
												: "未绑定特定人物"}
											{thread.locationName
												? ` · 地点：${thread.locationName}`
												: ""}
										</p>
									</div>
									<div
										style={{
											display: "flex",
											flexWrap: "wrap",
											alignItems: "center",
											gap: 8,
										}}
									>
										<select
											aria-label={`调整 ${thread.title} 状态`}
											value={thread.status}
											onChange={(event) =>
												updateThreadStatus(
													thread,
													event.target.value as OpenThreadStatus,
												)
											}
										>
											{(
												Object.keys(THREAD_STATUS_LABEL) as OpenThreadStatus[]
											).map((status) => (
												<option key={status} value={status}>
													{THREAD_STATUS_LABEL[status]}
												</option>
											))}
										</select>
										<button
											type="button"
											className="btn sm"
											onClick={() => startThreadEdit(thread)}
										>
											编辑
										</button>
										{confirmDeleteKey === `thread:${thread.id}` ? (
											<>
												<button
													type="button"
													className="btn sm danger-text"
													onClick={() => {
														setConfirmDeleteKey(null);
														void act(
															() => api.deleteCodexThread(storyId, thread.id),
															() => {
																onReload();
																toast("已删除伏笔");
															},
														);
													}}
												>
													确认删除
												</button>
												<button
													type="button"
													className="btn ghost sm"
													onClick={() => setConfirmDeleteKey(null)}
												>
													取消
												</button>
											</>
										) : (
											<button
												type="button"
												className="btn ghost sm"
												onClick={() =>
													setConfirmDeleteKey(`thread:${thread.id}`)
												}
											>
												删除
											</button>
										)}
									</div>
								</div>
							))
						)}
					</div>
					<form
						style={{ display: "grid", gap: 8 }}
						onSubmit={(event) => {
							event.preventDefault();
							saveThread();
						}}
						onKeyDown={(event) => {
							if (event.key === "Escape" && editingThreadId !== null) {
								event.stopPropagation();
								cancelThreadEdit();
							}
						}}
					>
						<input
							type="text"
							className="v4in"
							aria-label="伏笔标题"
							placeholder="伏笔内容，例如：钟楼密室里缺失的那把铜钥匙"
							value={threadTitle}
							onChange={(event) => setThreadTitle(event.target.value)}
						/>
						<div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
							<select
								aria-label="伏笔初始状态"
								value={threadStatus}
								onChange={(event) =>
									setThreadStatus(event.target.value as OpenThreadStatus)
								}
							>
								{(Object.keys(THREAD_STATUS_LABEL) as OpenThreadStatus[]).map(
									(status) => (
										<option key={status} value={status}>
											{THREAD_STATUS_LABEL[status]}
										</option>
									),
								)}
							</select>
							<select
								aria-label="相关地点"
								value={threadLocationId}
								onChange={(event) => setThreadLocationId(event.target.value)}
							>
								<option value="">不限定地点</option>
								{missingLocationProfile !== null ? (
									<option value={missingLocationProfile.entityId}>
										{missingLocationProfile.name}
									</option>
								) : null}
								{locationProfiles.length === 0 ? (
									<option value="" disabled>
										暂无地点条目（可在角色花名册新建地点）
									</option>
								) : (
									locationProfiles.map((p) => (
										<option key={p.entityId} value={p.entityId}>
											{p.name}
										</option>
									))
								)}
							</select>
						</div>
						<input
							type="text"
							className="v4in"
							aria-label="关联角色名称"
							placeholder="关联角色名称（用顿号或逗号隔开，可选）"
							value={threadEntityIds}
							onChange={(event) => setThreadEntityIds(event.target.value)}
						/>
						{codex.profiles.filter((p) => p.kind === "character").length > 0 ? (
							<div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
								{codex.profiles
									.filter((p) => p.kind === "character")
									.slice(0, 12)
									.map((p) => {
										const picked = splitList(threadEntityIds).includes(p.name);
										return (
											<button
												key={p.entityId}
												type="button"
												className="chip"
												aria-pressed={picked}
												onClick={() => toggleThreadEntityName(p.name)}
											>
												{p.name}
											</button>
										);
									})}
							</div>
						) : null}
						<div style={{ display: "flex", gap: 8 }}>
							<button type="submit" className="btn gold sm">
								{editingThreadId === null ? "添加伏笔" : "保存伏笔"}
							</button>
							{editingThreadId !== null ? (
								<button
									type="button"
									className="btn ghost sm"
									onClick={cancelThreadEdit}
								>
									取消编辑
								</button>
							) : null}
						</div>
					</form>
				</div>
			) : null}
		</section>
	);
}
