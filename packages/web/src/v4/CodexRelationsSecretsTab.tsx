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

function parseBeliefLines(raw: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of raw.split(/[\n；;]+/)) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		const sep = trimmed.search(/[：:]/);
		if (sep <= 0) continue;
		const actor = trimmed.slice(0, sep).trim();
		const belief = trimmed.slice(sep + 1).trim();
		if (actor.length > 0 && belief.length > 0) {
			out[actor] = belief;
		}
	}
	return out;
}

export function CodexRelationsTab({
	storyId,
	profiles,
	relations,
	onReload,
}: {
	readonly storyId: string;
	readonly profiles: readonly EntityProfileView[];
	readonly relations: readonly EntityRelationView[];
	readonly onReload: () => void;
}) {
	const act = useAct();
	const toast = useToast();
	const [relSource, setRelSource] = useState("");
	const [relType, setRelType] = useState("");
	const [relTarget, setRelTarget] = useState("");
	const [relNote, setRelNote] = useState("");

	const createRelation = () => {
		const source = relSource || profiles[0]?.entityId || "";
		const target =
			relTarget || profiles[1]?.entityId || profiles[0]?.entityId || "";
		if (source === "" || target === "" || relType.trim() === "") return;
		act(
			() =>
				api.createCodexRelation(storyId, {
					sourceEntityId: source,
					relationType: relType.trim(),
					targetEntityId: target,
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
			<div className="rows" style={{ marginBottom: 14 }}>
				{relations.length === 0 ? (
					<p className="muted">还没有登记人物或地点之间的关系。</p>
				) : (
					relations.map((rel) => (
						<div key={rel.id}>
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
							<button
								type="button"
								className="btn ghost sm"
								onClick={() =>
									act(
										() => api.deleteCodexRelation(storyId, rel.id),
										() => {
											onReload();
											toast("已删除关系");
										},
									)
								}
							>
								删除
							</button>
						</div>
					))
				)}
			</div>
			<div style={{ display: "grid", gap: 8 }}>
				<div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
					<select
						aria-label="关系起点"
						value={relSource || profiles[0]?.entityId || ""}
						onChange={(event) => setRelSource(event.target.value)}
					>
						{profiles.map((p) => (
							<option key={p.entityId} value={p.entityId}>
								{p.name}
							</option>
						))}
					</select>
					<input
						type="text"
						aria-label="关系类型"
						placeholder="关系（如：师徒、宿敌、位于）"
						value={relType}
						onChange={(event) => setRelType(event.target.value)}
					/>
					<select
						aria-label="关系终点"
						value={
							relTarget || profiles[1]?.entityId || profiles[0]?.entityId || ""
						}
						onChange={(event) => setRelTarget(event.target.value)}
					>
						{profiles.map((p) => (
							<option key={p.entityId} value={p.entityId}>
								{p.name}
							</option>
						))}
					</select>
				</div>
				<input
					type="text"
					aria-label="关系说明"
					placeholder="补充说明（可选）"
					value={relNote}
					onChange={(event) => setRelNote(event.target.value)}
				/>
				<div>
					<button
						type="button"
						className="btn primary sm"
						onClick={createRelation}
					>
						添加关系
					</button>
				</div>
			</div>
		</div>
	);
}

export function CodexSecretsTab({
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
	const [ownerId, setOwnerId] = useState("");
	const [fact, setFact] = useState("");
	const [knowers, setKnowers] = useState("");
	const [beliefs, setBeliefs] = useState("");
	const [unlockWhen, setUnlockWhen] = useState("");

	const secretEntries = profiles.flatMap((owner) =>
		owner.secrets.map((secret) => ({ owner, secret })),
	);

	const addSecret = () => {
		const owner = profiles.find((p) => p.entityId === ownerId) ?? profiles[0];
		if (owner === undefined || fact.trim() === "") return;
		const nextSecret: CodexSecretDto = {
			id: `sec_${Date.now()}`,
			fact: fact.trim(),
			knownBy: splitList(knowers),
			mistakenBeliefs: parseBeliefLines(beliefs),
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
				toast("已记下私密与局部认知");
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
				onReload();
				toast("已移除这条秘密");
			},
		);
	};

	return (
		<div>
			<div className="tblwrap" style={{ marginBottom: 14 }}>
				<table className="tbl">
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
						) : (
							secretEntries.map(({ owner, secret }) => (
								<tr key={`${owner.entityId}-${secret.id}`}>
									<td>{owner.name}</td>
									<td>{secret.fact}</td>
									<td>
										{secret.knownBy.length > 0
											? secret.knownBy.join("、")
											: "仅作者掌握"}
									</td>
									<td>
										{Object.keys(secret.mistakenBeliefs).length === 0
											? "无"
											: formatBeliefLines(secret.mistakenBeliefs)}
									</td>
									<td>{secret.unlockWhen ?? "自然推进"}</td>
									<td>
										<button
											type="button"
											className="btn ghost sm"
											onClick={() => deleteSecret(owner, secret.id)}
										>
											删除
										</button>
									</td>
								</tr>
							))
						)}
					</tbody>
				</table>
			</div>
			<div style={{ display: "grid", gap: 8 }}>
				<select
					aria-label="秘密所属角色"
					value={ownerId || profiles[0]?.entityId || ""}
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
					aria-label="秘密事实"
					placeholder="真实发生的秘密事实"
					value={fact}
					onChange={(event) => setFact(event.target.value)}
				/>
				<input
					type="text"
					aria-label="知情者"
					placeholder="仅知情者（用顿号或逗号隔开）"
					value={knowers}
					onChange={(event) => setKnowers(event.target.value)}
				/>
				<textarea
					rows={2}
					aria-label="局部认知或误解"
					placeholder="每行一条：角色名：该角色当前深信的替代认知"
					value={beliefs}
					onChange={(event) => setBeliefs(event.target.value)}
				/>
				<input
					type="text"
					aria-label="揭开条件"
					placeholder="知晓条件（可选）"
					value={unlockWhen}
					onChange={(event) => setUnlockWhen(event.target.value)}
				/>
				<div>
					<button type="button" className="btn primary sm" onClick={addSecret}>
						添加秘密
					</button>
				</div>
			</div>
		</div>
	);
}
