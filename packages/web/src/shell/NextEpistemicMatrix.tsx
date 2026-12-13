import type { MemorySecret, StoryMemoryView } from "@dramaticer/protocol";
import { memo, useMemo, useState } from "react";
import { ApiError, api, isCasConflictApiError } from "../api";
import { useToast } from "../lib/toast";
import { NEXT_TESTIDS } from "./testids";

export type EpistemicCellState = "known" | "unknown" | "mistaken";

export interface EpistemicCellView {
	readonly state: EpistemicCellState;
	readonly belief: string | null;
}

function normActor(name: string): string {
	return name.trim().toLowerCase();
}

/** 汇总所有参与认知矩阵的角色列（秘密知情者 / 误解者 / 人物百科 / 角色台账 / 手动新增角色）。 */
export function collectEpistemicActors(
	memory: StoryMemoryView | null,
	extraActors: readonly string[] = [],
): readonly string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	const push = (raw: string | undefined) => {
		const clean = raw?.trim() ?? "";
		if (!clean) return;
		const key = normActor(clean);
		if (seen.has(key)) return;
		seen.add(key);
		out.push(clean);
	};

	for (const sec of memory?.secrets ?? []) {
		for (const knower of sec.knowers) push(knower);
		for (const actor of Object.keys(sec.mistakenBeliefs)) push(actor);
	}
	for (const page of memory?.pages ?? []) {
		if (page.kind === "character") push(page.name);
	}
	for (const item of memory?.state ?? []) {
		if (item.path[0] === "character") push(item.ownerLabel ?? item.owner);
	}
	for (const extra of extraActors) push(extra);
	return out;
}

/** 判定「秘密 × 角色」三态认知状态：已知 / 错误认知 / 不知情。 */
export function resolveEpistemicCell(
	secret: MemorySecret,
	actor: string,
): EpistemicCellView {
	const key = normActor(actor);
	for (const [who, belief] of Object.entries(secret.mistakenBeliefs)) {
		if (normActor(who) === key && belief.trim().length > 0) {
			return { state: "mistaken", belief: belief.trim() };
		}
	}
	if (secret.knowers.some((k) => normActor(k) === key)) {
		return { state: "known", belief: null };
	}
	return { state: "unknown", belief: null };
}

export interface NextEpistemicMatrixProps {
	readonly storyId: string;
	readonly memory: StoryMemoryView | null;
	readonly onRefreshMemory: () => Promise<void>;
	readonly onJumpToFloor?: (nodeId: string, floorNo: number) => void;
}

/** 王牌 ④ 秘密知情边界矩阵：零截断「秘密 × 角色」三态（已知 / 不知情 / 错误认知）可视化编辑并直连后端写接口。 */
export const NextEpistemicMatrix = memo(function NextEpistemicMatrix({
	storyId,
	memory,
	onRefreshMemory,
	onJumpToFloor,
}: NextEpistemicMatrixProps) {
	const toast = useToast();
	const [extraActors, setExtraActors] = useState<readonly string[]>([]);
	const [actorDraft, setActorDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const [editingBeliefKey, setEditingBeliefKey] = useState<string | null>(null);
	const [beliefDraft, setBeliefDraft] = useState("");
	const [errorText, setErrorText] = useState<string | null>(null);

	const secrets = memory?.secrets ?? [];
	const actors = useMemo(
		() => collectEpistemicActors(memory, extraActors),
		[memory, extraActors],
	);
	const editRevision = memory?.editRevision;
	const casField =
		editRevision === undefined ? {} : { expectedEditRevision: editRevision };

	const runWrite = async (fn: () => Promise<void>, fallback: string) => {
		if (!storyId || busy) return;
		setBusy(true);
		setErrorText(null);
		try {
			await fn();
			await onRefreshMemory();
		} catch (err) {
			const msg =
				isCasConflictApiError(err) ||
				(err instanceof ApiError && err.status === 409)
					? "认知边界已被其他操作更新，请刷新后重试"
					: err instanceof Error
						? err.message
						: fallback;
			setErrorText(msg);
			toast(msg);
		} finally {
			setBusy(false);
		}
	};

	const handleAddActor = () => {
		const clean = actorDraft.trim();
		if (!clean) return;
		if (!actors.some((a) => normActor(a) === normActor(clean))) {
			setExtraActors((prev) => [...prev, clean]);
		}
		setActorDraft("");
	};

	const handleSelectState = (
		secret: MemorySecret,
		actor: string,
		nextState: EpistemicCellState,
	) => {
		const cellKey = `${secret.id}::${actor}`;
		if (nextState === "mistaken") {
			const cur = resolveEpistemicCell(secret, actor);
			setEditingBeliefKey(cellKey);
			setBeliefDraft(cur.belief ?? "");
			return;
		}
		setEditingBeliefKey((prev) => (prev === cellKey ? null : prev));
		void runWrite(async () => {
			await api.updateKnowledge(storyId, {
				secretId: secret.id,
				who: actor,
				knows: nextState === "known",
				belief: null,
				locked: true,
				...casField,
			});
			toast(
				nextState === "known"
					? `已将「${actor}」设为已知该秘密`
					: `已将「${actor}」设为不知情`,
			);
		}, "更新角色知情边界失败");
	};

	const handleSaveBelief = (secret: MemorySecret, actor: string) => {
		const clean = beliefDraft.trim();
		if (!clean) {
			setErrorText("请填写角色的错误认知内容");
			return;
		}
		void runWrite(async () => {
			await api.updateKnowledge(storyId, {
				secretId: secret.id,
				who: actor,
				knows: false,
				belief: clean,
				locked: true,
				...casField,
			});
			setEditingBeliefKey(null);
			setBeliefDraft("");
			toast(`已记录「${actor}」的错误认知并锁定`);
		}, "保存错误认知失败");
	};

	const handleToggleSecretLock = (secret: MemorySecret) => {
		const nextLocked = !secret.locked;
		void runWrite(async () => {
			await api.updateKnowledge(storyId, {
				secretId: secret.id,
				locked: nextLocked,
				...casField,
			});
			toast(nextLocked ? "已锁定该秘密知情边界" : "已解除该秘密锁定");
		}, "切换秘密锁定失败");
	};

	return (
		<div className="next-stack" data-testid={NEXT_TESTIDS.epistemicMatrix}>
			<div
				className="next-row"
				style={{
					justifyContent: "space-between",
					alignItems: "center",
					flexWrap: "wrap",
					gap: "6px",
				}}
			>
				<strong>秘密知情边界矩阵（{secrets.length}）</strong>
				<div className="next-row" style={{ gap: "4px" }}>
					<input
						type="text"
						className="next-input"
						style={{ width: "112px", padding: "3px 6px" }}
						aria-label="添加矩阵角色列"
						placeholder="添加角色列…"
						disabled={busy}
						value={actorDraft}
						data-testid={NEXT_TESTIDS.epistemicAddActorInput}
						onChange={(e) => setActorDraft(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") handleAddActor();
						}}
					/>
					<button
						type="button"
						className="next-btn"
						disabled={busy || !actorDraft.trim()}
						data-testid={NEXT_TESTIDS.epistemicAddActorBtn}
						onClick={handleAddActor}
					>
						加列
					</button>
				</div>
			</div>

			{errorText ? (
				<p className="next-muted" role="alert" style={{ color: "var(--bad)" }}>
					{errorText}
				</p>
			) : null}

			{secrets.length === 0 ? (
				<p className="next-muted">暂无秘密条目</p>
			) : actors.length === 0 ? (
				<p className="next-muted">
					已有 {secrets.length} 条秘密，添加角色列即可在矩阵中分配三态认知。
				</p>
			) : (
				<div
					className="next-card"
					style={{ padding: "8px", overflowX: "auto" }}
				>
					<table
						data-testid={NEXT_TESTIDS.epistemicMatrixTable}
						style={{
							width: "100%",
							borderCollapse: "collapse",
							fontSize: "var(--t-xs)",
						}}
					>
						<thead>
							<tr>
								<th
									style={{
										textAlign: "left",
										padding: "6px 8px",
										borderBottom: "1px solid var(--line-strong)",
										minWidth: "140px",
									}}
								>
									秘密
								</th>
								{actors.map((actor) => (
									<th
										key={actor}
										style={{
											textAlign: "left",
											padding: "6px 8px",
											borderBottom: "1px solid var(--line-strong)",
											whiteSpace: "nowrap",
										}}
									>
										{actor}
									</th>
								))}
							</tr>
						</thead>
						<tbody>
							{secrets.map((sec) => (
								<tr key={sec.id}>
									<th
										scope="row"
										style={{
											textAlign: "left",
											padding: "6px 8px",
											borderBottom: "1px solid var(--line)",
											fontWeight: 500,
											verticalAlign: "top",
										}}
									>
										<div>{sec.text}</div>
										<div
											className="next-row next-muted"
											style={{ gap: "4px", marginTop: "4px", flexWrap: "wrap" }}
										>
											<button
												type="button"
												className="next-btn next-btn-ghost"
												style={{
													minHeight: "20px",
													padding: "0 4px",
													fontSize: "11px",
												}}
												disabled={busy}
												data-testid={`${NEXT_TESTIDS.epistemicSecretLockPrefix}${sec.id}`}
												onClick={() => handleToggleSecretLock(sec)}
											>
												{sec.locked ? "已锁定" : "锁定"}
											</button>
											{sec.nodeId && sec.floorNo !== null ? (
												<button
													type="button"
													className="next-btn next-btn-ghost"
													style={{
														minHeight: "20px",
														padding: "0 4px",
														fontSize: "11px",
													}}
													onClick={() =>
														onJumpToFloor?.(
															sec.nodeId as string,
															sec.floorNo as number,
														)
													}
												>
													第 {sec.floorNo} 楼
												</button>
											) : null}
										</div>
									</th>
									{actors.map((actor) => {
										const cellKey = `${sec.id}::${actor}`;
										const cell = resolveEpistemicCell(sec, actor);
										const isEditingBelief = editingBeliefKey === cellKey;
										const selectValue: EpistemicCellState = isEditingBelief
											? "mistaken"
											: cell.state;
										const cellBg =
											selectValue === "known"
												? "var(--ok-wash)"
												: selectValue === "mistaken"
													? "var(--warn-wash)"
													: undefined;
										return (
											<td
												key={cellKey}
												data-testid={`${NEXT_TESTIDS.epistemicCellPrefix}${cellKey}`}
												data-epistemic-state={selectValue}
												style={{
													padding: "6px 8px",
													borderBottom: "1px solid var(--line)",
													background: cellBg,
													verticalAlign: "top",
													minWidth: "108px",
												}}
											>
												<div className="next-stack" style={{ gap: "4px" }}>
													<select
														className="next-select"
														style={{ padding: "2px 6px", fontSize: "11px" }}
														aria-label={`${sec.text} - ${actor} 知情状态`}
														disabled={busy}
														value={selectValue}
														data-testid={`${NEXT_TESTIDS.epistemicStateSelectPrefix}${cellKey}`}
														onChange={(e) =>
															handleSelectState(
																sec,
																actor,
																e.target.value as EpistemicCellState,
															)
														}
													>
														<option value="known">已知</option>
														<option value="unknown">不知情</option>
														<option value="mistaken">错误认知</option>
													</select>
													{isEditingBelief ? (
														<div className="next-stack" style={{ gap: "4px" }}>
															<input
																type="text"
																className="next-input"
																style={{ padding: "2px 6px", fontSize: "11px" }}
																aria-label={`${actor} 的错误认知`}
																placeholder="角色误以为…"
																disabled={busy}
																value={beliefDraft}
																data-testid={`${NEXT_TESTIDS.epistemicBeliefInputPrefix}${cellKey}`}
																onChange={(e) => setBeliefDraft(e.target.value)}
																onKeyDown={(e) => {
																	if (e.key === "Enter") {
																		handleSaveBelief(sec, actor);
																	} else if (e.key === "Escape") {
																		setEditingBeliefKey(null);
																	}
																}}
															/>
															<div className="next-row" style={{ gap: "4px" }}>
																<button
																	type="button"
																	className="next-btn next-btn-primary"
																	style={{
																		minHeight: "20px",
																		padding: "0 6px",
																		fontSize: "11px",
																	}}
																	disabled={busy}
																	data-testid={`${NEXT_TESTIDS.epistemicBeliefSavePrefix}${cellKey}`}
																	onClick={() => handleSaveBelief(sec, actor)}
																>
																	保存
																</button>
																<button
																	type="button"
																	className="next-btn next-btn-ghost"
																	style={{
																		minHeight: "20px",
																		padding: "0 4px",
																		fontSize: "11px",
																	}}
																	onClick={() => setEditingBeliefKey(null)}
																>
																	取消
																</button>
															</div>
														</div>
													) : cell.belief ? (
														<button
															type="button"
															className="next-btn next-btn-ghost"
															style={{
																textAlign: "left",
																padding: "2px 4px",
																fontSize: "11px",
																color: "var(--warn)",
																whiteSpace: "normal",
															}}
															title="点击修改错误认知"
															onClick={() => {
																setEditingBeliefKey(cellKey);
																setBeliefDraft(cell.belief ?? "");
															}}
														>
															误以为：{cell.belief}
														</button>
													) : null}
												</div>
											</td>
										);
									})}
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</div>
	);
});
