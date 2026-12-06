import type {
	CodexSecretDto,
	EntityProfileView,
	EntityRelationView,
} from "@dramaticer/protocol";
import { useState } from "react";
import { api } from "../api";
import { useAct, useToast } from "./ui";

function splitList(raw: string): string[] {
	return raw
		.split(/[、,，\n]+/)
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

function formatBeliefLines(beliefs: Readonly<Record<string, string>>): string {
	return Object.entries(beliefs)
		.map(([actor, belief]) => `${actor}：${belief}`)
		.join("\n");
}

function parseBeliefLines(raw: string): {
	readonly beliefs: Record<string, string>;
	readonly invalidLines: readonly string[];
} {
	const out: Record<string, string> = {};
	const invalidLines: string[] = [];
	for (const line of raw.split(/[\n；;]+/)) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		const sep = trimmed.search(/[：:]/);
		if (sep <= 0) {
			invalidLines.push(trimmed);
			continue;
		}
		const actor = trimmed.slice(0, sep).trim();
		const belief = trimmed.slice(sep + 1).trim();
		if (actor.length > 0 && belief.length > 0) {
			out[actor] = belief;
		} else {
			invalidLines.push(trimmed);
		}
	}
	return { beliefs: out, invalidLines };
}

export function CodexRelationsTab({
	storyId,
	profiles,
	relations,
	onReload,
	onSwitchToProfiles,
}: {
	readonly storyId: string;
	readonly profiles: readonly EntityProfileView[];
	readonly relations: readonly EntityRelationView[];
	readonly onReload: () => void;
	readonly onSwitchToProfiles: () => void;
}) {
	const act = useAct();
	const toast = useToast();
	const [relSource, setRelSource] = useState("");
	const [relType, setRelType] = useState("");
	const [relTarget, setRelTarget] = useState("");
	const [relNote, setRelNote] = useState("");
	const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
	const [query, setQuery] = useState("");

	const effectiveSource =
		(relSource && profiles.some((p) => p.entityId === relSource)
			? relSource
			: profiles[0]?.entityId) ?? "";
	const effectiveTarget =
		(relTarget && profiles.some((p) => p.entityId === relTarget)
			? relTarget
			: profiles.find((p) => p.entityId !== effectiveSource)?.entityId) ?? "";

	const needle = query.trim().toLowerCase();
	const filteredRelations =
		needle === ""
			? relations
			: relations.filter(
					(rel) =>
						rel.sourceName.toLowerCase().includes(needle) ||
						rel.targetName.toLowerCase().includes(needle) ||
						rel.relationType.toLowerCase().includes(needle) ||
						rel.note.toLowerCase().includes(needle),
				);

	const handleSourceChange = (nextSource: string) => {
		setRelSource(nextSource);
		if (nextSource === effectiveTarget) {
			const alt =
				profiles.find((p) => p.entityId !== nextSource)?.entityId ?? "";
			setRelTarget(alt);
		}
	};

	const swapEndpoints = () => {
		if (effectiveSource === "" || effectiveTarget === "") return;
		setRelSource(effectiveTarget);
		setRelTarget(effectiveSource);
	};

	const createRelation = () => {
		if (
			effectiveSource === "" ||
			effectiveTarget === "" ||
			relType.trim() === ""
		) {
			toast("请先选择起点、终点并填写关系类型");
			return;
		}
		if (effectiveSource === effectiveTarget) {
			toast("关系的起点与终点不能是同一条目");
			return;
		}
		act(
			() =>
				api.createCodexRelation(storyId, {
					sourceEntityId: effectiveSource,
					relationType: relType.trim(),
					targetEntityId: effectiveTarget,
					note: relNote.trim(),
				}),
			() => {
				setRelType("");
				setRelNote("");
				onReload();
				toast("已添加角色关系");
			},
		);
	};

	return (
		<div>
			{relations.length > 0 ? (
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
						aria-label="筛选关系"
						placeholder="搜索人物、关系类型或说明…"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
					<span className="muted" style={{ whiteSpace: "nowrap" }}>
						{filteredRelations.length === relations.length
							? `共 ${relations.length} 条`
							: `${filteredRelations.length} / ${relations.length} 条`}
					</span>
				</div>
			) : null}
			<div className="rows" style={{ marginBottom: 14 }}>
				{relations.length === 0 ? (
					<p className="muted">还没有登记人物或地点之间的关系。</p>
				) : filteredRelations.length === 0 ? (
					<div
						className="muted"
						style={{ display: "flex", alignItems: "center", gap: 8 }}
					>
						<span>没有匹配的关系条目。</span>
						<button
							type="button"
							className="btn ghost sm"
							onClick={() => setQuery("")}
						>
							清空筛选
						</button>
					</div>
				) : (
					filteredRelations.map((rel) => (
						<div key={rel.id} id={`codex-${rel.id}`}>
							<div>
								<strong>{rel.sourceName}</strong>{" "}
								<span className="pill mute">{rel.relationType}</span>{" "}
								<strong>{rel.targetName}</strong>
								{rel.note ? (
									<p className="muted" style={{ margin: "4px 0 0" }}>
										{rel.note}
									</p>
								) : null}
							</div>
							{confirmDeleteId === rel.id ? (
								<div style={{ display: "flex", gap: 6 }}>
									<button
										type="button"
										className="btn sm danger-text"
										onClick={() => {
											setConfirmDeleteId(null);
											void act(
												() => api.deleteCodexRelation(storyId, rel.id),
												() => {
													onReload();
													toast("已删除关系");
												},
											);
										}}
									>
										确认删除
									</button>
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => setConfirmDeleteId(null)}
									>
										取消
									</button>
								</div>
							) : (
								<button
									type="button"
									className="btn ghost sm"
									onClick={() => setConfirmDeleteId(rel.id)}
								>
									删除
								</button>
							)}
						</div>
					))
				)}
			</div>
			{profiles.length < 2 ? (
				<div
					className="card"
					style={{
						padding: 12,
						display: "flex",
						flexWrap: "wrap",
						alignItems: "center",
						justifyContent: "space-between",
						gap: 10,
					}}
				>
					<span className="muted">
						{profiles.length === 0
							? "还没有人物或地点档案，先去「角色花名册」添加条目后再建立关系。"
							: "目前只有 1 个角色档案，再添加 1 个角色或地点即可建立关系。"}
					</span>
					<button type="button" className="btn sm" onClick={onSwitchToProfiles}>
						前往角色花名册 →
					</button>
				</div>
			) : (
				<form
					style={{ display: "grid", gap: 8 }}
					onSubmit={(event) => {
						event.preventDefault();
						createRelation();
					}}
				>
					<div
						style={{
							display: "flex",
							flexWrap: "wrap",
							alignItems: "center",
							gap: 8,
						}}
					>
						<select
							aria-label="关系起点"
							value={effectiveSource}
							onChange={(event) => handleSourceChange(event.target.value)}
						>
							{profiles.map((p) => (
								<option key={p.entityId} value={p.entityId}>
									{p.name}
								</option>
							))}
						</select>
						<input
							type="text"
							className="v4in"
							aria-label="关系类型"
							placeholder="关系（如：师徒、宿敌、位于）"
							value={relType}
							onChange={(event) => setRelType(event.target.value)}
						/>
						<select
							aria-label="关系终点"
							value={effectiveTarget}
							onChange={(event) => setRelTarget(event.target.value)}
						>
							{profiles.map((p) => (
								<option key={p.entityId} value={p.entityId}>
									{p.name}
								</option>
							))}
						</select>
						<button
							type="button"
							className="btn ghost sm"
							title="对调起点与终点"
							onClick={swapEndpoints}
						>
							对调
						</button>
					</div>
					<input
						type="text"
						className="v4in"
						aria-label="关系说明"
						placeholder="补充说明（可选）"
						value={relNote}
						onChange={(event) => setRelNote(event.target.value)}
					/>
					{effectiveSource !== "" && effectiveSource === effectiveTarget ? (
						<p className="v4err" style={{ margin: 0 }}>
							关系的起点与终点不能是同一条目。
						</p>
					) : null}
					<div>
						<button type="submit" className="btn gold sm">
							添加关系
						</button>
					</div>
				</form>
			)}
		</div>
	);
}

export function CodexSecretsTab({
	storyId,
	profiles,
	onReload,
	onSwitchToProfiles,
}: {
	readonly storyId: string;
	readonly profiles: readonly EntityProfileView[];
	readonly onReload: () => void;
	readonly onSwitchToProfiles: () => void;
}) {
	const act = useAct();
	const toast = useToast();
	const [ownerId, setOwnerId] = useState("");
	const [fact, setFact] = useState("");
	const [knowers, setKnowers] = useState("");
	const [beliefs, setBeliefs] = useState("");
	const [unlockWhen, setUnlockWhen] = useState("");
	const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const [editingKey, setEditingKey] = useState<string | null>(null);
	const [editFact, setEditFact] = useState("");
	const [editKnowers, setEditKnowers] = useState("");
	const [editBeliefs, setEditBeliefs] = useState("");
	const [editUnlockWhen, setEditUnlockWhen] = useState("");

	const secretEntries = profiles.flatMap((owner) =>
		owner.secrets.map((secret) => ({ owner, secret })),
	);
	const needle = query.trim().toLowerCase();
	const filteredSecretEntries =
		needle === ""
			? secretEntries
			: secretEntries.filter(
					({ owner, secret }) =>
						owner.name.toLowerCase().includes(needle) ||
						secret.fact.toLowerCase().includes(needle) ||
						secret.knownBy.some((k) => k.toLowerCase().includes(needle)) ||
						Object.entries(secret.mistakenBeliefs).some(
							([a, b]) =>
								a.toLowerCase().includes(needle) ||
								b.toLowerCase().includes(needle),
						) ||
						(secret.unlockWhen?.toLowerCase().includes(needle) ?? false),
				);

	const effectiveOwnerId =
		(ownerId && profiles.some((p) => p.entityId === ownerId)
			? ownerId
			: profiles[0]?.entityId) ?? "";

	const toggleKnowerName = (name: string) => {
		const current = splitList(knowers);
		const next = current.includes(name)
			? current.filter((item) => item !== name)
			: [...current, name];
		setKnowers(next.join("、"));
	};

	const startEditSecret = (
		owner: EntityProfileView,
		secret: CodexSecretDto,
	) => {
		const key = `${owner.entityId}-${secret.id}`;
		setEditingKey(key);
		setEditFact(secret.fact);
		setEditKnowers(secret.knownBy.join("、"));
		setEditBeliefs(formatBeliefLines(secret.mistakenBeliefs));
		setEditUnlockWhen(secret.unlockWhen ?? "");
		setConfirmDeleteKey(null);
	};

	const saveEditedSecret = (owner: EntityProfileView, secretId: string) => {
		if (editFact.trim() === "") {
			toast("请填写秘密事实");
			return;
		}
		const parsedBeliefs = parseBeliefLines(editBeliefs);
		if (parsedBeliefs.invalidLines.length > 0) {
			toast("局部认知请按「角色名：认知内容」格式每行填写一条");
			return;
		}
		const updatedSecret: CodexSecretDto = {
			id: secretId,
			fact: editFact.trim(),
			knownBy: splitList(editKnowers),
			mistakenBeliefs: parsedBeliefs.beliefs,
			...(editUnlockWhen.trim() === ""
				? {}
				: { unlockWhen: editUnlockWhen.trim() }),
		};
		act(
			() =>
				api.updateCodexEntityProfile(storyId, owner.entityId, {
					roleInStory: owner.roleInStory,
					summary: owner.summary,
					publicProfile: owner.publicProfile,
					deepProfile: owner.deepProfile,
					secrets: owner.secrets.map((s) =>
						s.id === secretId ? updatedSecret : s,
					),
					habits: owner.habits,
				}),
			() => {
				setEditingKey(null);
				onReload();
				toast("已更新这条秘密");
			},
		);
	};

	const addSecret = () => {
		const owner =
			profiles.find((p) => p.entityId === effectiveOwnerId) ?? profiles[0];
		if (owner === undefined) {
			toast("请先添加角色档案");
			return;
		}
		if (fact.trim() === "") {
			toast("请填写秘密事实");
			return;
		}
		const parsedBeliefs = parseBeliefLines(beliefs);
		if (parsedBeliefs.invalidLines.length > 0) {
			toast("局部认知请按「角色名：认知内容」格式每行填写一条");
			return;
		}
		const nextSecret: CodexSecretDto = {
			id: `sec_${Date.now()}`,
			fact: fact.trim(),
			knownBy: splitList(knowers),
			mistakenBeliefs: parsedBeliefs.beliefs,
			...(unlockWhen.trim() === "" ? {} : { unlockWhen: unlockWhen.trim() }),
		};
		act(
			() =>
				api.updateCodexEntityProfile(storyId, owner.entityId, {
					roleInStory: owner.roleInStory,
					summary: owner.summary,
					publicProfile: owner.publicProfile,
					deepProfile: owner.deepProfile,
					secrets: [...owner.secrets, nextSecret],
					habits: owner.habits,
				}),
			() => {
				setFact("");
				setKnowers("");
				setBeliefs("");
				setUnlockWhen("");
				onReload();
				toast("已添加秘密");
			},
		);
	};

	const deleteSecret = (owner: EntityProfileView, secretId: string) => {
		act(
			() =>
				api.updateCodexEntityProfile(storyId, owner.entityId, {
					roleInStory: owner.roleInStory,
					summary: owner.summary,
					publicProfile: owner.publicProfile,
					deepProfile: owner.deepProfile,
					secrets: owner.secrets.filter((s) => s.id !== secretId),
					habits: owner.habits,
				}),
			() => {
				setConfirmDeleteKey(null);
				onReload();
				toast("已移除这条秘密");
			},
		);
	};

	return (
		<div>
			{secretEntries.length > 0 ? (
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
						aria-label="筛选私密与误解"
						placeholder="搜索角色、秘密事实或知情者…"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
					/>
					<span className="muted" style={{ whiteSpace: "nowrap" }}>
						{filteredSecretEntries.length === secretEntries.length
							? `共 ${secretEntries.length} 条`
							: `${filteredSecretEntries.length} / ${secretEntries.length} 条`}
					</span>
				</div>
			) : null}
			<div className="tblwrap" style={{ marginBottom: 14 }}>
				<table className="tbl tbl-ledger tbl-codex-secret">
					<thead>
						<tr>
							<th>所属角色</th>
							<th>秘密事实</th>
							<th>仅知情者</th>
							<th>局部认知 / 误解</th>
							<th>揭开条件</th>
							<th>操作</th>
						</tr>
					</thead>
					<tbody>
						{secretEntries.length === 0 ? (
							<tr>
								<td colSpan={6} className="muted">
									还没有结构化秘密；为角色补充私密事实与各自当前的理解。
								</td>
							</tr>
						) : filteredSecretEntries.length === 0 ? (
							<tr>
								<td colSpan={6} className="muted">
									没有匹配的秘密条目。{" "}
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => setQuery("")}
									>
										清空筛选
									</button>
								</td>
							</tr>
						) : (
							filteredSecretEntries.map(({ owner, secret }) => {
								const rowKey = `${owner.entityId}-${secret.id}`;
								const isEditing = editingKey === rowKey;
								return (
									<tr
										key={rowKey}
										id={`codex-${secret.id}`}
										onKeyDown={(event) => {
											if (isEditing && event.key === "Escape") {
												event.stopPropagation();
												setEditingKey(null);
											}
										}}
									>
										<td aria-label="所属角色">{owner.name}</td>
										<td aria-label="秘密事实">
											{isEditing ? (
												<input
													type="text"
													className="v4in"
													aria-label="编辑秘密事实"
													value={editFact}
													onChange={(event) => setEditFact(event.target.value)}
												/>
											) : (
												secret.fact
											)}
										</td>
										<td aria-label="仅知情者">
											{isEditing ? (
												<input
													type="text"
													className="v4in"
													aria-label="编辑知情者"
													placeholder="用顿号或逗号隔开"
													value={editKnowers}
													onChange={(event) =>
														setEditKnowers(event.target.value)
													}
												/>
											) : secret.knownBy.length > 0 ? (
												secret.knownBy.join("、")
											) : (
												"仅作者掌握"
											)}
										</td>
										<td aria-label="局部认知 / 误解">
											{isEditing ? (
												<textarea
													rows={2}
													className="v4in"
													aria-label="编辑局部认知"
													placeholder="角色名：认知内容"
													value={editBeliefs}
													onChange={(event) =>
														setEditBeliefs(event.target.value)
													}
												/>
											) : Object.keys(secret.mistakenBeliefs).length === 0 ? (
												"无"
											) : (
												formatBeliefLines(secret.mistakenBeliefs)
											)}
										</td>
										<td aria-label="揭开条件">
											{isEditing ? (
												<input
													type="text"
													className="v4in"
													aria-label="编辑揭开条件"
													value={editUnlockWhen}
													onChange={(event) =>
														setEditUnlockWhen(event.target.value)
													}
												/>
											) : (
												(secret.unlockWhen ?? "自然推进")
											)}
										</td>
										<td>
											{isEditing ? (
												<span style={{ display: "inline-flex", gap: 6 }}>
													<button
														type="button"
														className="btn gold sm"
														onClick={() => saveEditedSecret(owner, secret.id)}
													>
														保存
													</button>
													<button
														type="button"
														className="btn ghost sm"
														onClick={() => setEditingKey(null)}
													>
														取消
													</button>
												</span>
											) : confirmDeleteKey === rowKey ? (
												<span style={{ display: "inline-flex", gap: 6 }}>
													<button
														type="button"
														className="btn sm danger-text"
														onClick={() => deleteSecret(owner, secret.id)}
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
												</span>
											) : (
												<span style={{ display: "inline-flex", gap: 6 }}>
													<button
														type="button"
														className="btn sm"
														onClick={() => startEditSecret(owner, secret)}
													>
														编辑
													</button>
													<button
														type="button"
														className="btn ghost sm"
														onClick={() => setConfirmDeleteKey(rowKey)}
													>
														删除
													</button>
												</span>
											)}
										</td>
									</tr>
								);
							})
						)}
					</tbody>
				</table>
			</div>
			{profiles.length === 0 ? (
				<div
					className="card"
					style={{
						padding: 12,
						display: "flex",
						flexWrap: "wrap",
						alignItems: "center",
						justifyContent: "space-between",
						gap: 10,
					}}
				>
					<span className="muted">
						还没有人物档案，先去「角色花名册」添加人物后再登记私密与局部认知。
					</span>
					<button type="button" className="btn sm" onClick={onSwitchToProfiles}>
						前往角色花名册 →
					</button>
				</div>
			) : (
				<form
					style={{ display: "grid", gap: 8 }}
					onSubmit={(event) => {
						event.preventDefault();
						addSecret();
					}}
				>
					<select
						aria-label="秘密所属角色"
						value={effectiveOwnerId}
						onChange={(event) => setOwnerId(event.target.value)}
					>
						{profiles.map((p) => (
							<option key={p.entityId} value={p.entityId}>
								{p.name}
							</option>
						))}
					</select>
					<input
						type="text"
						className="v4in"
						aria-label="秘密事实"
						placeholder="真实发生的秘密事实"
						value={fact}
						onChange={(event) => setFact(event.target.value)}
					/>
					<input
						type="text"
						className="v4in"
						aria-label="知情者"
						placeholder="仅知情者（用顿号或逗号隔开）"
						value={knowers}
						onChange={(event) => setKnowers(event.target.value)}
					/>
					{profiles.filter((p) => p.kind === "character").length > 0 ? (
						<div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
							{profiles
								.filter((p) => p.kind === "character")
								.slice(0, 12)
								.map((p) => {
									const picked = splitList(knowers).includes(p.name);
									return (
										<button
											key={p.entityId}
											type="button"
											className="chip"
											aria-pressed={picked}
											onClick={() => toggleKnowerName(p.name)}
										>
											{p.name}
										</button>
									);
								})}
						</div>
					) : null}
					<textarea
						rows={2}
						className="v4in"
						aria-label="局部认知或误解"
						placeholder="每行一条：角色名：该角色当前深信的替代认知"
						value={beliefs}
						onChange={(event) => setBeliefs(event.target.value)}
					/>
					<input
						type="text"
						className="v4in"
						aria-label="揭开条件"
						placeholder="知晓条件（可选）"
						value={unlockWhen}
						onChange={(event) => setUnlockWhen(event.target.value)}
					/>
					<div>
						<button type="submit" className="btn gold sm">
							添加秘密
						</button>
					</div>
				</form>
			)}
		</div>
	);
}
