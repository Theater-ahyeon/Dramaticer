import type {
	OpenThreadStatus,
	OpenThreadView,
	WorldAxiomView,
	WorldCodexView,
} from "@dramaticer/protocol";
import { useEffect, useState } from "react";
import { api } from "../api";
import { CodexProfilesTab } from "./CodexProfilesTab";
import { CodexRelationsTab, CodexSecretsTab } from "./CodexRelationsSecretsTab";
import { Sw, useAct, useToast } from "./ui";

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

	const [threadTitle, setThreadTitle] = useState("");
	const [threadStatus, setThreadStatus] = useState<OpenThreadStatus>("open");
	const [threadLocationId, setThreadLocationId] = useState("");
	const [threadEntityIds, setThreadEntityIds] = useState("");

	const startAxiomEdit = (axiom: WorldAxiomView) => {
		setEditingAxiomId(axiom.id);
		setAxiomTitle(axiom.title);
		setAxiomContent(axiom.content);
	};

	const saveAxiom = () => {
		if (axiomTitle.trim() === "" || axiomContent.trim() === "") return;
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
				setEditingAxiomId(null);
				setAxiomTitle("");
				setAxiomContent("");
				onReload();
				toast(id === null ? "已添加世界法则" : "已更新世界法则");
			},
		);
	};

	const createThread = () => {
		if (threadTitle.trim() === "") return;
		const matchedIds = splitList(threadEntityIds)
			.map(
				(name) =>
					codex.profiles.find(
						(p) => p.name === name || p.aliases.includes(name),
					)?.entityId,
			)
			.filter((id): id is string => id !== undefined);
		act(
			() =>
				api.createCodexThread(storyId, {
					title: threadTitle.trim(),
					status: threadStatus,
					entityIds: matchedIds,
					locationEntityId: threadLocationId === "" ? null : threadLocationId,
				}),
			() => {
				setThreadTitle("");
				setThreadEntityIds("");
				setThreadLocationId("");
				onReload();
				toast("已记下开放伏笔");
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
						分层喂给模型：世界法则与名录常驻前段，在场人物与关系按场景唤醒。
					</p>
				</div>
				<div
					role="tablist"
					aria-label="世界图谱分页"
					style={{ display: "flex", flexWrap: "wrap", gap: 8 }}
				>
					{CODEX_TABS.map((item) => (
						<button
							key={item.id}
							type="button"
							role="tab"
							className="chip"
							aria-selected={tab === item.id}
							aria-pressed={tab === item.id}
							onClick={() => setTab(item.id)}
						>
							{item.label}
						</button>
					))}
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
					<div className="rows" style={{ marginBottom: 14 }}>
						{codex.axioms.length === 0 ? (
							<p className="muted">
								还没有世界法则；把故事绝对成立的前提写在这里。
							</p>
						) : (
							codex.axioms.map((axiom) => (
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
					<div style={{ display: "grid", gap: 8 }}>
						<input
							type="text"
							placeholder="法则标题，例如：物理常识"
							aria-label="法则标题"
							value={axiomTitle}
							onChange={(event) => setAxiomTitle(event.target.value)}
						/>
						<textarea
							rows={3}
							placeholder="法则正文：所有人物与地点都必须遵守的底线前提"
							aria-label="法则内容"
							value={axiomContent}
							onChange={(event) => setAxiomContent(event.target.value)}
						/>
						<div style={{ display: "flex", gap: 8 }}>
							<button type="button" className="btn gold sm" onClick={saveAxiom}>
								{editingAxiomId === null ? "添加法则" : "保存修改"}
							</button>
							{editingAxiomId !== null ? (
								<button
									type="button"
									className="btn sm"
									onClick={() => {
										setEditingAxiomId(null);
										setAxiomTitle("");
										setAxiomContent("");
									}}
								>
									取消编辑
								</button>
							) : null}
						</div>
					</div>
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
					<div className="rows" style={{ marginBottom: 14 }}>
						{codex.threads.length === 0 ? (
							<p className="muted">还没有登记尚未收束的开放伏笔。</p>
						) : (
							codex.threads.map((thread) => (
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
										style={{ display: "flex", alignItems: "center", gap: 8 }}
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
					<div style={{ display: "grid", gap: 8 }}>
						<input
							type="text"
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
								{codex.profiles.map((p) => (
									<option key={p.entityId} value={p.entityId}>
										{p.name}
									</option>
								))}
							</select>
						</div>
						<input
							type="text"
							aria-label="关联角色名称"
							placeholder="关联角色名称（用顿号或逗号隔开，可选）"
							value={threadEntityIds}
							onChange={(event) => setThreadEntityIds(event.target.value)}
						/>
						<div>
							<button
								type="button"
								className="btn gold sm"
								onClick={createThread}
							>
								添加伏笔
							</button>
						</div>
					</div>
				</div>
			) : null}
		</section>
	);
}
