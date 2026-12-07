import type { EntityKind } from "@dramaticer/core";
import type { CodexRoleInStory, EntityProfileView } from "@dramaticer/protocol";
import { useState } from "react";
import { useInRouterContext } from "react-router-dom";
import { api } from "../api";
import { TLink, useAct, useToast } from "./ui";

const ROLE_LABEL: Readonly<Record<CodexRoleInStory, string>> = {
	protagonist: "主角",
	main: "主要角色",
	supporting: "配角",
	background: "背景人物",
};

const ENTITY_KIND_LABEL: Readonly<Record<EntityKind, string>> = {
	character: "人物",
	location: "地点",
	item: "物品",
	faction: "势力",
	lore: "常识",
	unknown: "未分类",
};

function splitList(raw: string): string[] {
	return raw
		.split(/[、,，\n]+/)
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

export function CodexProfilesTab({
	storyId,
	profiles,
	onReload,
}: {
	readonly storyId: string;
	readonly profiles: readonly EntityProfileView[];
	readonly onReload: () => void;
}) {
	const act = useAct();
	const toast = useToast();
	const inRouter = useInRouterContext();
	const [newName, setNewName] = useState("");
	const [newKind, setNewKind] = useState<EntityKind>("character");
	const [newRole, setNewRole] = useState<CodexRoleInStory>("supporting");
	const [newAliases, setNewAliases] = useState("");
	const [newSummary, setNewSummary] = useState("");
	const [newPublic, setNewPublic] = useState("");
	const [newDeep, setNewDeep] = useState("");
	const [editingId, setEditingId] = useState<string | null>(null);
	const [draftRole, setDraftRole] = useState<CodexRoleInStory>("supporting");
	const [draftSummary, setDraftSummary] = useState("");
	const [draftPublic, setDraftPublic] = useState("");
	const [draftDeep, setDraftDeep] = useState("");
	const [draftHabits, setDraftHabits] = useState("");
	const [query, setQuery] = useState("");
	const [kindFilter, setKindFilter] = useState<EntityKind | "all">("all");

	const availableKinds = (
		Object.keys(ENTITY_KIND_LABEL) as EntityKind[]
	).filter((kind) => profiles.some((p) => p.kind === kind));
	const needle = query.trim().toLowerCase();
	const filteredProfiles = profiles.filter((profile) => {
		if (kindFilter !== "all" && profile.kind !== kindFilter) return false;
		if (needle === "") return true;
		return (
			profile.name.toLowerCase().includes(needle) ||
			profile.aliases.some((alias) => alias.toLowerCase().includes(needle)) ||
			profile.summary.toLowerCase().includes(needle) ||
			profile.publicProfile.toLowerCase().includes(needle)
		);
	});

	const openEditor = (profile: EntityProfileView) => {
		if (editingId === profile.entityId) {
			setEditingId(null);
			return;
		}
		setEditingId(profile.entityId);
		setDraftRole(profile.roleInStory);
		setDraftSummary(profile.summary);
		setDraftPublic(profile.publicProfile);
		setDraftDeep(profile.deepProfile);
		setDraftHabits(profile.habits.join("、"));
	};

	const createEntity = () => {
		if (newName.trim() === "") {
			toast("请填写条目名称");
			return;
		}
		act(
			() =>
				api.createCodexEntity(storyId, {
					name: newName.trim(),
					kind: newKind,
					roleInStory: newRole,
					aliases: splitList(newAliases),
					summary: newSummary.trim(),
					publicProfile: newPublic.trim(),
					deepProfile: newDeep.trim(),
				}),
			() => {
				setNewName("");
				setNewAliases("");
				setNewSummary("");
				setNewPublic("");
				setNewDeep("");
				onReload();
				toast("已录入世界图谱");
			},
		);
	};

	const saveProfile = (profile: EntityProfileView) => {
		act(
			() =>
				api.updateCodexEntityProfile(storyId, profile.entityId, {
					roleInStory: draftRole,
					summary: draftSummary.trim(),
					publicProfile: draftPublic.trim(),
					deepProfile: draftDeep.trim(),
					secrets: profile.secrets,
					habits: splitList(draftHabits),
				}),
			() => {
				setEditingId(null);
				onReload();
				toast(`已保存 ${profile.name} 的档案`);
			},
		);
	};

	return (
		<div>
			{profiles.length > 0 ? (
				<div style={{ display: "grid", gap: 8, marginBottom: 12 }}>
					<div style={{ display: "flex", alignItems: "center", gap: 8 }}>
						<input
							type="search"
							className="v4in"
							aria-label="筛选角色花名册"
							placeholder="搜索名称、别名或简介…"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
						/>
						<span className="muted" style={{ whiteSpace: "nowrap" }}>
							{filteredProfiles.length === profiles.length
								? `共 ${profiles.length} 条`
								: `${filteredProfiles.length} / ${profiles.length} 条`}
						</span>
					</div>
					{availableKinds.length > 1 ? (
						<div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
							<button
								type="button"
								className="chip"
								aria-pressed={kindFilter === "all"}
								onClick={() => setKindFilter("all")}
							>
								全部 ({profiles.length})
							</button>
							{availableKinds.map((kind) => {
								const count = profiles.filter((p) => p.kind === kind).length;
								return (
									<button
										key={kind}
										type="button"
										className="chip"
										aria-pressed={kindFilter === kind}
										onClick={() => setKindFilter(kind)}
									>
										{ENTITY_KIND_LABEL[kind]} ({count})
									</button>
								);
							})}
						</div>
					) : null}
				</div>
			) : null}
			<div className="rows" style={{ marginBottom: 14 }}>
				{profiles.length === 0 ? (
					<p className="muted">还没有人物或地点档案。</p>
				) : filteredProfiles.length === 0 ? (
					<div
						className="muted"
						style={{ display: "flex", alignItems: "center", gap: 8 }}
					>
						<span>没有匹配的档案条目。</span>
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => {
								setQuery("");
								setKindFilter("all");
							}}
						>
							清空筛选
						</button>
					</div>
				) : (
					filteredProfiles.map((profile) => (
						<div
							key={profile.entityId}
							id={`codex-${profile.entityId}`}
							style={{ display: "block" }}
						>
							<div
								style={{
									display: "flex",
									justifyContent: "space-between",
									alignItems: "center",
									gap: 8,
								}}
							>
								<div>
									<strong>{profile.name}</strong>{" "}
									<span className="pill mute">
										{ENTITY_KIND_LABEL[profile.kind]}
									</span>{" "}
									<span className="pill gold">
										{ROLE_LABEL[profile.roleInStory]}
									</span>{" "}
									{profile.isFallback ? (
										<span className="pill mute">沿用原卡</span>
									) : null}
									<p className="muted" style={{ margin: "4px 0 0" }}>
										{profile.summary ||
											profile.publicProfile ||
											"暂无一句话简介"}
									</p>
								</div>
								<div
									style={{
										display: "flex",
										flexWrap: "wrap",
										alignItems: "center",
										gap: 6,
									}}
								>
									{inRouter ? (
										<TLink
											className="btn ghost sm"
											to={`/stories/${encodeURIComponent(storyId)}/memory?tab=wiki&page=${encodeURIComponent(profile.entityId)}`}
											aria-label={`查看 ${profile.name} 的记忆`}
										>
											查看记忆
										</TLink>
									) : (
										<a
											className="btn ghost sm"
											href={`/stories/${encodeURIComponent(storyId)}/memory?tab=wiki&page=${encodeURIComponent(profile.entityId)}`}
											aria-label={`查看 ${profile.name} 的记忆`}
										>
											查看记忆
										</a>
									)}
									<button
										type="button"
										className="btn sm"
										aria-expanded={editingId === profile.entityId}
										onClick={() => openEditor(profile)}
									>
										{editingId === profile.entityId ? "收起" : "编辑档案"}
									</button>
								</div>
							</div>
							{editingId === profile.entityId ? (
								<form
									style={{ display: "grid", gap: 8, marginTop: 10 }}
									onSubmit={(event) => {
										event.preventDefault();
										saveProfile(profile);
									}}
									onKeyDown={(event) => {
										if (event.key === "Escape") {
											event.stopPropagation();
											setEditingId(null);
										}
									}}
								>
									<label>
										角色定位
										<select
											aria-label={`${profile.name} 角色定位`}
											value={draftRole}
											onChange={(event) =>
												setDraftRole(event.target.value as CodexRoleInStory)
											}
										>
											{(Object.keys(ROLE_LABEL) as CodexRoleInStory[]).map(
												(role) => (
													<option key={role} value={role}>
														{ROLE_LABEL[role]}
													</option>
												),
											)}
										</select>
									</label>
									<input
										type="text"
										className="v4in"
										aria-label="一句话简介"
										placeholder="一句话简介（用于全局名录）"
										value={draftSummary}
										onChange={(event) => setDraftSummary(event.target.value)}
									/>
									<textarea
										rows={2}
										className="v4in"
										aria-label="公开设定"
										placeholder="公开外观与常识设定（在场时带入）"
										value={draftPublic}
										onChange={(event) => setDraftPublic(event.target.value)}
									/>
									<textarea
										rows={2}
										className="v4in"
										aria-label="深层档案"
										placeholder="深层来历与动机（提及或按需查阅时带入）"
										value={draftDeep}
										onChange={(event) => setDraftDeep(event.target.value)}
									/>
									<input
										type="text"
										className="v4in"
										aria-label="日常习惯"
										placeholder="日常习惯或口癖，用顿号隔开"
										value={draftHabits}
										onChange={(event) => setDraftHabits(event.target.value)}
									/>
									<div style={{ display: "flex", gap: 8 }}>
										<button type="submit" className="btn gold sm">
											保存档案
										</button>
										<button
											type="button"
											className="btn ghost sm"
											onClick={() => setEditingId(null)}
										>
											取消
										</button>
									</div>
								</form>
							) : null}
						</div>
					))
				)}
			</div>
			<form
				style={{ display: "grid", gap: 8 }}
				onSubmit={(event) => {
					event.preventDefault();
					createEntity();
				}}
			>
				<h3>新增人物或设定条目</h3>
				<div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
					<input
						type="text"
						className="v4in"
						aria-label="条目名称"
						placeholder="名称"
						value={newName}
						onChange={(event) => setNewName(event.target.value)}
					/>
					<select
						aria-label="条目类型"
						value={newKind}
						onChange={(event) => setNewKind(event.target.value as EntityKind)}
					>
						{(Object.keys(ENTITY_KIND_LABEL) as EntityKind[]).map((kind) => (
							<option key={kind} value={kind}>
								{ENTITY_KIND_LABEL[kind]}
							</option>
						))}
					</select>
					<select
						aria-label="故事定位"
						value={newRole}
						onChange={(event) =>
							setNewRole(event.target.value as CodexRoleInStory)
						}
					>
						{(Object.keys(ROLE_LABEL) as CodexRoleInStory[]).map((role) => (
							<option key={role} value={role}>
								{ROLE_LABEL[role]}
							</option>
						))}
					</select>
				</div>
				<input
					type="text"
					className="v4in"
					aria-label="别名"
					placeholder="别名（用顿号或逗号隔开）"
					value={newAliases}
					onChange={(event) => setNewAliases(event.target.value)}
				/>
				<input
					type="text"
					className="v4in"
					aria-label="新建一句话简介"
					placeholder="一句话简介"
					value={newSummary}
					onChange={(event) => setNewSummary(event.target.value)}
				/>
				<textarea
					rows={2}
					className="v4in"
					aria-label="新建公开设定"
					placeholder="公开设定"
					value={newPublic}
					onChange={(event) => setNewPublic(event.target.value)}
				/>
				<textarea
					rows={2}
					className="v4in"
					aria-label="新建深层档案"
					placeholder="深层档案"
					value={newDeep}
					onChange={(event) => setNewDeep(event.target.value)}
				/>
				<div>
					<button type="submit" className="btn gold sm">
						新建条目
					</button>
				</div>
			</form>
		</div>
	);
}
