import type {
	ForkStoryResponse,
	StoryCheckpointView,
	StoryTree,
} from "@dramaticer/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { buildBranchTreeRows } from "./branch-tree";
import { TLink, errorText, isImeComposing, useToast } from "./ui";

export interface BranchTreeDrawerProps {
	readonly open: boolean;
	readonly storyId?: string;
	readonly storyTitle?: string;
	readonly tree: StoryTree | null;
	readonly busy: boolean;
	readonly checkpoints?: Readonly<Record<string, StoryCheckpointView>>;
	readonly onUpsertCheckpoint?: (
		nodeId: string,
		label: string,
	) => Promise<boolean>;
	readonly onDeleteCheckpoint?: (nodeId: string) => Promise<boolean>;
	readonly onForkStory?: (
		nodeId: string,
		title?: string,
	) => Promise<ForkStoryResponse | null>;
	readonly onOpenStory?: (storyId: string) => void;
	readonly onClose: () => void;
	readonly onSelectNode: (nodeId: string) => Promise<void> | void;
}

const ROLE_LABEL: Readonly<Record<string, string>> = {
	user: "你",
	assistant: "故事",
	system: "开场",
};

function isCompactViewport(): boolean {
	return (
		typeof window !== "undefined" &&
		typeof window.matchMedia === "function" &&
		window.matchMedia("(max-width: 760px)").matches
	);
}

/** 分支树导航抽屉：按需懒加载，支持任意分叉点切回、命名存档点管理与一键分叉为新故事。 */
export function BranchTreeDrawer({
	open,
	storyId,
	storyTitle,
	tree,
	busy,
	checkpoints,
	onUpsertCheckpoint,
	onDeleteCheckpoint,
	onForkStory,
	onOpenStory,
	onClose,
	onSelectNode,
}: BranchTreeDrawerProps) {
	const toast = useToast();
	const [onlyKeyNodes, setOnlyKeyNodes] = useState(false);
	const [onlyCheckpoints, setOnlyCheckpoints] = useState(false);
	const [query, setQuery] = useState("");
	const [switchingId, setSwitchingId] = useState<string | null>(null);
	const [localCheckpoints, setLocalCheckpoints] = useState<
		Readonly<Record<string, StoryCheckpointView>>
	>({});
	const [editingNodeId, setEditingNodeId] = useState<string | null>(null);
	const [editingLabel, setEditingLabel] = useState("");
	const [savingCheckpointId, setSavingCheckpointId] = useState<string | null>(
		null,
	);
	const [confirmForkNodeId, setConfirmForkNodeId] = useState<string | null>(
		null,
	);
	const [confirmDeleteCheckpointNodeId, setConfirmDeleteCheckpointNodeId] =
		useState<string | null>(null);
	const [forkingNodeId, setForkingNodeId] = useState<string | null>(null);
	const [forkResult, setForkResult] = useState<ForkStoryResponse | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const listRef = useRef<HTMLUListElement | null>(null);
	const drawerRef = useRef<HTMLElement | null>(null);
	const closeBtnRef = useRef<HTMLButtonElement | null>(null);
	const prevFocusRef = useRef<HTMLElement | null>(null);
	const wasOpenRef = useRef(false);

	const effectiveStoryId = storyId ?? tree?.storyId ?? "";
	const effectiveCheckpoints = checkpoints ?? localCheckpoints;

	// 独立挂载（未透传 checkpoints prop）时按需拉取存档点。
	useEffect(() => {
		if (!open || checkpoints !== undefined || effectiveStoryId === "") return;
		let active = true;
		void api
			.getStoryCheckpoints(effectiveStoryId)
			.then((res) => {
				if (active) setLocalCheckpoints(res.checkpoints);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [open, checkpoints, effectiveStoryId]);

	const scrollCurrentHeadInList = (behavior: ScrollBehavior = "auto") => {
		const list = listRef.current;
		if (!list) return;
		const el = list.querySelector<HTMLElement>('[aria-current="location"]');
		if (!el) return;
		// 仅滚动节点列表容器本身，绝不带动抽屉顶栏与「关闭」按钮移出视口。
		if (
			typeof list.scrollTo === "function" &&
			list.scrollHeight > list.clientHeight
		) {
			const listRect = list.getBoundingClientRect();
			const elRect = el.getBoundingClientRect();
			const nextTop =
				list.scrollTop +
				(elRect.top - listRect.top) -
				(list.clientHeight - elRect.height) / 2;
			list.scrollTo({ top: Math.max(0, nextTop), behavior });
			return;
		}
		el.scrollIntoView({ behavior, block: "nearest" });
	};

	const scrollToCurrentHead = () => {
		scrollCurrentHeadInList("smooth");
	};

	const headId = tree?.headNodeId ?? null;
	// biome-ignore lint/correctness/useExhaustiveDependencies: 仅在开屉或当前楼层变化时定位列表
	useEffect(() => {
		if (!open || !headId) return;
		const timer = window.setTimeout(() => {
			scrollCurrentHeadInList("auto");
		}, 60);
		return () => window.clearTimeout(timer);
	}, [open, headId]);

	// 开板移入焦点，关板或卸载时还原焦点并清理内联确认状态。
	useEffect(() => {
		if (open) {
			if (!wasOpenRef.current) {
				wasOpenRef.current = true;
				if (
					typeof document !== "undefined" &&
					document.activeElement instanceof HTMLElement
				) {
					prevFocusRef.current = document.activeElement;
				}
				(closeBtnRef.current ?? drawerRef.current)?.focus({
					preventScroll: true,
				});
			}
			return;
		}
		setConfirmDeleteCheckpointNodeId(null);
		setConfirmForkNodeId(null);
		if (wasOpenRef.current) {
			wasOpenRef.current = false;
			const prev = prevFocusRef.current;
			prevFocusRef.current = null;
			if (prev?.isConnected && typeof prev.focus === "function") {
				prev.focus({ preventScroll: true });
			}
		}
	}, [open]);

	useEffect(
		() => () => {
			if (!wasOpenRef.current) return;
			wasOpenRef.current = false;
			const prev = prevFocusRef.current;
			prevFocusRef.current = null;
			if (prev?.isConnected && typeof prev.focus === "function") {
				prev.focus({ preventScroll: true });
			}
		},
		[],
	);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				if (editingNodeId !== null) {
					setEditingNodeId(null);
					setActionError(null);
					return;
				}
				if (confirmDeleteCheckpointNodeId !== null) {
					setConfirmDeleteCheckpointNodeId(null);
					return;
				}
				if (confirmForkNodeId !== null) {
					setConfirmForkNodeId(null);
					return;
				}
				onClose();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [
		open,
		onClose,
		editingNodeId,
		confirmDeleteCheckpointNodeId,
		confirmForkNodeId,
	]);

	const layout = useMemo(
		() => (tree === null ? null : buildBranchTreeRows(tree)),
		[tree],
	);

	if (!open) return null;

	const rows = layout?.rows ?? [];
	const checkpointCount = rows.filter(
		(row) => effectiveCheckpoints[row.node.id] !== undefined,
	).length;
	const needle = query.trim().toLowerCase();
	const filteredByToggle = onlyCheckpoints
		? rows.filter((row) => effectiveCheckpoints[row.node.id] !== undefined)
		: onlyKeyNodes
			? rows.filter(
					(row) =>
						row.isHead ||
						row.isFork ||
						row.isLeaf ||
						row.isBranchStart ||
						row.siblingCount > 1 ||
						effectiveCheckpoints[row.node.id] !== undefined,
				)
			: rows;
	const visibleRows =
		needle === ""
			? filteredByToggle
			: filteredByToggle.filter((row) => {
					const cp = effectiveCheckpoints[row.node.id];
					return (
						`#${row.floorNo}`.includes(needle) ||
						`第${row.floorNo}楼`.includes(needle) ||
						String(row.floorNo) === needle ||
						row.node.preview.toLowerCase().includes(needle) ||
						Boolean(cp?.label.toLowerCase().includes(needle))
					);
				});

	const canMutate =
		effectiveStoryId !== "" ||
		onUpsertCheckpoint !== undefined ||
		onForkStory !== undefined;

	const saveCheckpoint = async (nodeId: string) => {
		const trimmed = editingLabel.trim();
		if (trimmed.length === 0) {
			setActionError("存档点名称不能为空");
			return;
		}
		setSavingCheckpointId(nodeId);
		setActionError(null);
		try {
			if (onUpsertCheckpoint !== undefined) {
				const ok = await onUpsertCheckpoint(nodeId, trimmed);
				if (ok) setEditingNodeId(null);
				return;
			}
			const res = await api.upsertStoryCheckpoint(effectiveStoryId, {
				nodeId,
				label: trimmed,
			});
			setLocalCheckpoints(res.checkpoints);
			toast(`已保存存档点「${res.checkpoint.label}」`);
			setEditingNodeId(null);
		} catch (error) {
			setActionError(errorText(error));
		} finally {
			setSavingCheckpointId(null);
		}
	};

	const removeCheckpoint = async (nodeId: string) => {
		setConfirmDeleteCheckpointNodeId(null);
		setSavingCheckpointId(nodeId);
		setActionError(null);
		try {
			if (onDeleteCheckpoint !== undefined) {
				await onDeleteCheckpoint(nodeId);
				if (editingNodeId === nodeId) setEditingNodeId(null);
				return;
			}
			const res = await api.deleteStoryCheckpoint(effectiveStoryId, nodeId);
			setLocalCheckpoints(res.checkpoints);
			toast("已删除存档点");
			if (editingNodeId === nodeId) setEditingNodeId(null);
		} catch (error) {
			setActionError(errorText(error));
		} finally {
			setSavingCheckpointId(null);
		}
	};

	const runFork = async (nodeId: string, floorNo: number) => {
		setForkingNodeId(nodeId);
		setActionError(null);
		try {
			const title =
				storyTitle && storyTitle.trim().length > 0
					? `${storyTitle.trim()}（第 ${floorNo} 楼分支）`
					: undefined;
			const res =
				onForkStory !== undefined
					? await onForkStory(nodeId, title)
					: await api.forkStoryAtNode(
							effectiveStoryId,
							nodeId,
							title === undefined ? {} : { title },
						);
			if (res !== null) {
				setForkResult(res);
				setConfirmForkNodeId(null);
				if (onForkStory === undefined) {
					toast(`已分叉为新故事「${res.story.title}」`);
				}
			}
		} catch (error) {
			setActionError(errorText(error));
		} finally {
			setForkingNodeId(null);
		}
	};

	return (
		<>
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在窗口上处理 */}
			<div className="inspscrim" aria-hidden="true" onClick={onClose} />
			<aside
				ref={drawerRef}
				tabIndex={-1}
				className="inspector branchtree branch-drawer"
				// biome-ignore lint/a11y/useSemanticElements: 侧滑抽屉按状态挂载
				role="dialog"
				aria-modal="true"
				aria-label="分支树"
			>
				<header>
					<h2>分支树</h2>
					<button
						ref={closeBtnRef}
						type="button"
						className="btn ghost sm"
						onClick={onClose}
					>
						关闭
					</button>
				</header>
				{actionError !== null ? (
					<div className="v4err" role="alert" style={{ marginBottom: 10 }}>
						<span>{actionError}</span>
					</div>
				) : null}
				{forkResult !== null ? (
					<div
						className="card"
						style={{
							marginBottom: 10,
							padding: "10px 12px",
							display: "flex",
							flexWrap: "wrap",
							alignItems: "center",
							justifyContent: "space-between",
							gap: 8,
						}}
					>
						<span style={{ fontSize: 13 }}>
							已分叉为「{forkResult.story.title}」（第 {forkResult.origin.floor}{" "}
							楼）
						</span>
						<div style={{ display: "flex", gap: 6 }}>
							{onOpenStory !== undefined ? (
								<button
									type="button"
									className="btn gold sm"
									onClick={() => {
										const id = forkResult.story.id;
										setForkResult(null);
										onClose();
										onOpenStory(id);
									}}
								>
									打开新故事
								</button>
							) : (
								<TLink
									className="btn gold sm"
									to={`/stories/${encodeURIComponent(forkResult.story.id)}/play`}
									onClick={onClose}
								>
									打开新故事
								</TLink>
							)}
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => setForkResult(null)}
							>
								知道了
							</button>
						</div>
					</div>
				) : null}
				{tree === null || layout === null ? (
					<p className="muted">正在读取分支结构…</p>
				) : rows.length === 0 ? (
					<p className="muted">还没有楼层</p>
				) : (
					<>
						<div className="branchtree-meta">
							<span className="muted">
								共 {rows.length} 楼 · {layout.leafCount} 条分支
								{checkpointCount > 0 ? ` · ${checkpointCount} 个存档点` : ""}
							</span>
							{layout.isHeadMidBranch ? (
								<span className="pill gold">当前停在中段</span>
							) : null}
						</div>
						<div className="branchtree-filter">
							<button
								type="button"
								className="chip"
								aria-pressed={!onlyKeyNodes && !onlyCheckpoints}
								onClick={() => {
									setOnlyKeyNodes(false);
									setOnlyCheckpoints(false);
								}}
							>
								全部楼层
							</button>
							<button
								type="button"
								className="chip"
								aria-pressed={onlyKeyNodes && !onlyCheckpoints}
								onClick={() => {
									setOnlyKeyNodes(true);
									setOnlyCheckpoints(false);
								}}
							>
								分叉与端点
							</button>
							<button
								type="button"
								className="chip"
								aria-pressed={onlyCheckpoints}
								onClick={() => setOnlyCheckpoints((value) => !value)}
							>
								{checkpointCount > 0
									? `仅看存档点 (${checkpointCount})`
									: "仅看存档点"}
							</button>
							<button
								type="button"
								className="btn ghost sm"
								onClick={scrollToCurrentHead}
							>
								定位当前
							</button>
						</div>
						<input
							type="search"
							className="v4in branchtree-search"
							aria-label="筛选分支楼层"
							placeholder="按楼号、存档点名或片段筛选…"
							value={query}
							onChange={(event) => setQuery(event.target.value)}
						/>
						{visibleRows.length === 0 ? (
							<div
								className="muted"
								style={{
									padding: "12px 2px",
									display: "flex",
									alignItems: "center",
									justifyContent: "space-between",
									gap: 8,
								}}
							>
								<span>
									{onlyCheckpoints && checkpointCount === 0
										? "还没有命名存档点。可在下方任意楼层设为存档点。"
										: "没有匹配的分支节点。"}
								</span>
								{needle !== "" || onlyKeyNodes || onlyCheckpoints ? (
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => {
											setQuery("");
											setOnlyKeyNodes(false);
											setOnlyCheckpoints(false);
										}}
									>
										重置筛选
									</button>
								) : null}
							</div>
						) : (
							<ul
								ref={listRef}
								className="branchtree-list"
								aria-label="分支节点列表"
							>
								{visibleRows.map((row) => {
									const indent = Math.min(row.branchDepth, 6);
									const checkpoint = effectiveCheckpoints[row.node.id];
									const isEditing = editingNodeId === row.node.id;
									const isConfirmingFork = confirmForkNodeId === row.node.id;
									const isConfirmingDeleteCheckpoint =
										confirmDeleteCheckpointNodeId === row.node.id;
									const rowBusy =
										busy ||
										switchingId !== null ||
										savingCheckpointId === row.node.id ||
										forkingNodeId === row.node.id;
									return (
										<li
											key={row.node.id}
											className={[
												"branchtree-item",
												row.isActivePath ? "active" : "",
												row.isHead ? "head" : "",
												row.isBranchStart ? "forked" : "",
											]
												.filter(Boolean)
												.join(" ")}
											style={
												{
													"--branch-depth": indent,
												} as React.CSSProperties
											}
										>
											<button
												type="button"
												className="branchtree-node"
												disabled={busy || switchingId !== null}
												aria-current={row.isHead ? "location" : undefined}
												onClick={async () => {
													setSwitchingId(row.node.id);
													try {
														await onSelectNode(row.node.id);
														toast(`已切换到第 ${row.floorNo} 楼`);
														if (isCompactViewport()) {
															onClose();
														}
													} finally {
														setSwitchingId(null);
													}
												}}
											>
												<span className="branchtree-head">
													<strong>
														第 {row.floorNo} 楼 ·{" "}
														{ROLE_LABEL[row.node.role] ?? "楼层"}
													</strong>
													{checkpoint !== undefined ? (
														<span className="pill teal">
															存档点 · {checkpoint.label}
														</span>
													) : null}
													{switchingId === row.node.id ? (
														<span className="pill mute">切换中…</span>
													) : null}
													{row.siblingCount > 1 ? (
														<span className="pill mute">
															候选 {row.siblingIndex}/{row.siblingCount}
														</span>
													) : null}
													{row.isHead ? (
														<span className="pill gold">
															{row.isLeaf ? "当前位置" : "当前 · 中段"}
														</span>
													) : row.isFork ? (
														<span className="pill teal">
															分叉 · {row.node.childIds.length} 支
														</span>
													) : row.isLeaf ? (
														<span className="pill mute">末端</span>
													) : null}
												</span>
												<span className="branchtree-preview">
													{row.node.preview || "（空）"}
												</span>
											</button>
											{canMutate ? (
												<div
													style={{
														display: "flex",
														flexWrap: "wrap",
														alignItems: "center",
														gap: 6,
														marginTop: 4,
													}}
												>
													{isEditing ? (
														<form
															style={{
																display: "flex",
																flexWrap: "wrap",
																alignItems: "center",
																gap: 6,
																width: "100%",
															}}
															onSubmit={(event) => {
																event.preventDefault();
																void saveCheckpoint(row.node.id);
															}}
														>
															<input
																type="text"
																className="v4in"
																aria-label={`第 ${row.floorNo} 楼存档点名称`}
																maxLength={80}
																placeholder="输入存档点名称…"
																style={{
																	flex: "1 1 140px",
																	minWidth: 0,
																	padding: "4px 8px",
																	fontSize: 12.5,
																}}
																value={editingLabel}
																disabled={rowBusy}
																onChange={(event) =>
																	setEditingLabel(event.target.value)
																}
																onKeyDown={(event) => {
																	if (
																		event.key === "Enter" &&
																		isImeComposing(event)
																	) {
																		event.preventDefault();
																	}
																}}
															/>
															<button
																type="submit"
																className="btn gold sm"
																disabled={
																	rowBusy || editingLabel.trim().length === 0
																}
															>
																{savingCheckpointId === row.node.id
																	? "保存中…"
																	: "保存"}
															</button>
															<button
																type="button"
																className="btn ghost sm"
																disabled={rowBusy}
																onClick={() => {
																	setEditingNodeId(null);
																	setActionError(null);
																}}
															>
																取消
															</button>
														</form>
													) : isConfirmingFork ? (
														<span
															className="inline-confirm"
															aria-label={`确认从第 ${row.floorNo} 楼分叉为新故事`}
														>
															<span className="muted" style={{ fontSize: 12 }}>
																从第 {row.floorNo} 楼创建独立故事？
															</span>
															<button
																type="button"
																className="btn gold sm"
																disabled={rowBusy}
																onClick={() =>
																	void runFork(row.node.id, row.floorNo)
																}
															>
																{forkingNodeId === row.node.id
																	? "分叉中…"
																	: "确认分叉"}
															</button>
															<button
																type="button"
																className="btn ghost sm"
																disabled={rowBusy}
																onClick={() => setConfirmForkNodeId(null)}
															>
																取消
															</button>
														</span>
													) : isConfirmingDeleteCheckpoint ? (
														<span
															className="inline-confirm"
															aria-label={`确认删除第 ${row.floorNo} 楼存档点`}
														>
															<span className="muted" style={{ fontSize: 12 }}>
																删除存档点「{checkpoint?.label ?? ""}」？
															</span>
															<button
																type="button"
																className="btn ghost sm"
																disabled={rowBusy}
																onClick={() =>
																	setConfirmDeleteCheckpointNodeId(null)
																}
															>
																取消
															</button>
															<button
																type="button"
																className="btn sm danger-text"
																disabled={rowBusy}
																onClick={() =>
																	void removeCheckpoint(row.node.id)
																}
															>
																{savingCheckpointId === row.node.id
																	? "删除中…"
																	: "确认删除"}
															</button>
														</span>
													) : (
														<>
															<button
																type="button"
																className="btn ghost sm"
																disabled={rowBusy}
																onClick={() => {
																	setConfirmForkNodeId(null);
																	setConfirmDeleteCheckpointNodeId(null);
																	setActionError(null);
																	setEditingNodeId(row.node.id);
																	setEditingLabel(
																		checkpoint?.label ??
																			`第 ${row.floorNo} 楼存档`,
																	);
																}}
															>
																{checkpoint !== undefined
																	? "重命名存档点"
																	: "设为存档点"}
															</button>
															{checkpoint !== undefined ? (
																<button
																	type="button"
																	className="btn ghost sm danger-text"
																	disabled={rowBusy}
																	onClick={() => {
																		setEditingNodeId(null);
																		setConfirmForkNodeId(null);
																		setActionError(null);
																		setConfirmDeleteCheckpointNodeId(
																			row.node.id,
																		);
																	}}
																>
																	删除存档点
																</button>
															) : null}
															<button
																type="button"
																className="btn ghost sm"
																disabled={rowBusy}
																onClick={() => {
																	setEditingNodeId(null);
																	setConfirmDeleteCheckpointNodeId(null);
																	setActionError(null);
																	setConfirmForkNodeId(row.node.id);
																}}
															>
																分叉为新故事
															</button>
														</>
													)}
												</div>
											) : null}
										</li>
									);
								})}
							</ul>
						)}
					</>
				)}
			</aside>
		</>
	);
}
