import type {
	ForkStoryResponse,
	StoryCheckpointView,
	StoryTree,
} from "@dramaticer/protocol";
import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { BranchCompareModal } from "./BranchCompareModal";
import { type BranchTreeRow, buildBranchTreeRows } from "./branch-tree";
import {
	BRANCH_ROLE_LABEL,
	BRANCH_TREE_EXPAND_STEP,
	type BranchRailInfo,
	RAIL_NODE_CY,
	advanceComparePicks,
	branchRailDotClass,
	branchRowStatusPill,
	buildBranchRailMap,
	buildComparePromptText,
	buildElbowPath,
	buildRailLines,
	computeBranchHeadScrollTop,
	computeBranchTreeWindow,
	filterBranchTreeRows,
	isCompactBranchViewport,
	railLaneX,
	resolveBranchFocusIndex,
} from "./branch-tree-layout";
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

function BranchRailSvg({
	rail,
	row,
	hasCheckpoint,
	filtered,
}: {
	readonly rail: BranchRailInfo;
	readonly row: BranchTreeRow;
	readonly hasCheckpoint: boolean;
	readonly filtered: boolean;
}) {
	const nx = railLaneX(rail.lane);
	return (
		<div className="branchtree-rail" aria-hidden="true">
			<svg
				className="branchtree-rail-svg"
				width={rail.width}
				aria-hidden="true"
				focusable="false"
			>
				{buildRailLines(rail, filtered).map((line) => (
					<line
						key={line.key}
						x1={line.x}
						y1={line.y1}
						x2={line.x}
						y2={line.y2}
						className={line.active ? "rail-line active" : "rail-line"}
					/>
				))}
				{!filtered && rail.isElbow && rail.parentLane !== null ? (
					<path
						d={buildElbowPath(rail.parentLane, rail.lane)}
						className={rail.isActiveTop ? "rail-line active" : "rail-line"}
					/>
				) : null}
				{row.isHead ? (
					<circle cx={nx} cy={RAIL_NODE_CY} r={6.5} className="rail-halo" />
				) : null}
				<circle
					cx={nx}
					cy={RAIL_NODE_CY}
					r={row.isHead ? 3.8 : row.isActivePath ? 3.5 : 3}
					className={branchRailDotClass(row, hasCheckpoint)}
				/>
			</svg>
		</div>
	);
}

/** 分支树导航抽屉：支持 SVG 分叉轨线、双分支对比、千节点窗口化、命名存档点与分叉为新故事。 */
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
	const [filterMode, setFilterMode] = useState<"all" | "key" | "cp">("all");
	const [query, setQuery] = useState("");
	const [switchingId, setSwitchingId] = useState<string | null>(null);
	const [localCps, setLocalCps] = useState<
		Readonly<Record<string, StoryCheckpointView>>
	>({});
	const [rowEditor, setRowEditor] = useState<{
		readonly mode: "cp" | "del" | "fork";
		readonly nodeId: string;
	} | null>(null);
	const [editingLabel, setEditingLabel] = useState("");
	const [savingCpId, setSavingCpId] = useState<string | null>(null);
	const [forkingId, setForkingId] = useState<string | null>(null);
	const [forkResult, setForkResult] = useState<ForkStoryResponse | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [compareMode, setCompareMode] = useState(false);
	const [comparePicks, setComparePicks] = useState<readonly string[]>([]);
	const [comparePair, setComparePair] = useState<
		readonly [string, string] | null
	>(null);
	const [winState, setWinState] = useState({
		extraAbove: 0,
		extraBelow: 0,
		showAll: false,
	});
	const listRef = useRef<HTMLUListElement | null>(null);
	const drawerRef = useRef<HTMLElement | null>(null);
	const closeBtnRef = useRef<HTMLButtonElement | null>(null);
	const prevFocusRef = useRef<HTMLElement | null>(null);
	const wasOpenRef = useRef(false);

	const effectiveStoryId = storyId ?? tree?.storyId ?? "";
	const effectiveCps = checkpoints ?? localCps;
	const headId = tree?.headNodeId ?? null;

	useEffect(() => {
		if (!open || checkpoints !== undefined || !effectiveStoryId) return;
		let active = true;
		void api
			.getStoryCheckpoints(effectiveStoryId)
			.then((res) => {
				if (active) setLocalCps(res.checkpoints);
			})
			.catch(() => {});
		return () => {
			active = false;
		};
	}, [open, checkpoints, effectiveStoryId]);

	const scrollHeadInList = (behavior: ScrollBehavior = "auto") => {
		const list = listRef.current;
		const top = computeBranchHeadScrollTop(list);
		if (list && top !== null) list.scrollTo({ top, behavior });
		else
			list
				?.querySelector<HTMLElement>('[aria-current="location"]')
				?.scrollIntoView({ behavior, block: "nearest" });
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: 筛选或当前楼层变化时重置窗口偏移
	useEffect(() => {
		setWinState({ extraAbove: 0, extraBelow: 0, showAll: false });
	}, [query, filterMode, headId]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 开屉或当前楼层变化时定位列表
	useEffect(() => {
		if (!open || !headId) return;
		const timer = window.setTimeout(() => scrollHeadInList("auto"), 60);
		return () => window.clearTimeout(timer);
	}, [open, headId]);

	const restoreFocus = () => {
		if (!wasOpenRef.current) return;
		wasOpenRef.current = false;
		const prev = prevFocusRef.current;
		prevFocusRef.current = null;
		if (prev?.isConnected && typeof prev.focus === "function") {
			prev.focus({ preventScroll: true });
		}
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: 随 open 管理焦点与暂态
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
		setRowEditor(null);
		setCompareMode(false);
		setComparePicks([]);
		setComparePair(null);
		setWinState({ extraAbove: 0, extraBelow: 0, showAll: false });
		restoreFocus();
	}, [open]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 卸载时还原焦点
	useEffect(() => () => restoreFocus(), []);

	useEffect(() => {
		if (!open) return;
		const onKey = (ev: KeyboardEvent) => {
			if (ev.defaultPrevented || comparePair !== null || ev.key !== "Escape") {
				return;
			}
			ev.preventDefault();
			if (rowEditor !== null) {
				setRowEditor(null);
				setActionError(null);
			} else if (compareMode) {
				setCompareMode(false);
				setComparePicks([]);
			} else onClose();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [open, onClose, rowEditor, compareMode, comparePair]);

	const layout = useMemo(
		() => (tree === null ? null : buildBranchTreeRows(tree)),
		[tree],
	);
	const railMap = useMemo(
		() => buildBranchRailMap(layout?.rows ?? []),
		[layout],
	);
	const rowById = useMemo(
		() => new Map((layout?.rows ?? []).map((r) => [r.node.id, r] as const)),
		[layout],
	);

	if (!open) return null;

	const rows = layout?.rows ?? [];
	const cpCount = rows.filter(
		(r) => effectiveCps[r.node.id] !== undefined,
	).length;
	const isFiltered = query.trim() !== "" || filterMode !== "all";
	const visibleRows = filterBranchTreeRows(rows, {
		onlyKeyNodes: filterMode === "key",
		onlyCheckpoints: filterMode === "cp",
		query,
		checkpoints: effectiveCps,
	});
	const focusIdx = resolveBranchFocusIndex(
		visibleRows,
		comparePicks[0] ?? headId,
	);
	const win = computeBranchTreeWindow(visibleRows.length, focusIdx, winState);
	const renderedRows = visibleRows.slice(win.start, win.end);

	const canMutate =
		effectiveStoryId !== "" ||
		onUpsertCheckpoint !== undefined ||
		onForkStory !== undefined;
	const canCompare = effectiveStoryId !== "" && rows.length >= 2;

	const pickForCompare = (nodeId: string) => {
		const next = advanceComparePicks(comparePicks, nodeId);
		setComparePicks(next.picks);
		if (next.pair !== null) setComparePair(next.pair);
	};

	const switchToNode = async (nodeId: string, floorNo: number) => {
		setSwitchingId(nodeId);
		try {
			await onSelectNode(nodeId);
			toast(`已切换到第 ${floorNo} 楼`);
			setComparePair(null);
			setCompareMode(false);
			setComparePicks([]);
			if (isCompactBranchViewport()) onClose();
		} finally {
			setSwitchingId(null);
		}
	};

	const saveCheckpoint = async (nodeId: string) => {
		const trimmed = editingLabel.trim();
		if (!trimmed) {
			setActionError("存档点名称不能为空");
			return;
		}
		setSavingCpId(nodeId);
		setActionError(null);
		try {
			if (onUpsertCheckpoint) {
				if (await onUpsertCheckpoint(nodeId, trimmed)) setRowEditor(null);
				return;
			}
			const res = await api.upsertStoryCheckpoint(effectiveStoryId, {
				nodeId,
				label: trimmed,
			});
			setLocalCps(res.checkpoints);
			toast(`已保存存档点「${res.checkpoint.label}」`);
			setRowEditor(null);
		} catch (error) {
			setActionError(errorText(error));
		} finally {
			setSavingCpId(null);
		}
	};

	const removeCheckpoint = async (nodeId: string) => {
		setRowEditor(null);
		setSavingCpId(nodeId);
		setActionError(null);
		try {
			if (onDeleteCheckpoint) {
				await onDeleteCheckpoint(nodeId);
			} else {
				const res = await api.deleteStoryCheckpoint(effectiveStoryId, nodeId);
				setLocalCps(res.checkpoints);
				toast("已删除存档点");
			}
		} catch (error) {
			setActionError(errorText(error));
		} finally {
			setSavingCpId(null);
		}
	};

	const runFork = async (nodeId: string, floorNo: number) => {
		setForkingId(nodeId);
		setActionError(null);
		try {
			const title = storyTitle?.trim()
				? `${storyTitle.trim()}（第 ${floorNo} 楼分支）`
				: undefined;
			const res = onForkStory
				? await onForkStory(nodeId, title)
				: await api.forkStoryAtNode(
						effectiveStoryId,
						nodeId,
						title === undefined ? {} : { title },
					);
			if (res) {
				setForkResult(res);
				setRowEditor(null);
				if (!onForkStory) toast(`已分叉为新故事「${res.story.title}」`);
			}
		} catch (error) {
			setActionError(errorText(error));
		} finally {
			setForkingId(null);
		}
	};

	const openRowEditor = (
		mode: "cp" | "del" | "fork",
		nodeId: string,
		floorNo: number,
		cp?: StoryCheckpointView,
	) => {
		setActionError(null);
		setRowEditor({ mode, nodeId });
		if (mode === "cp") setEditingLabel(cp?.label ?? `第 ${floorNo} 楼存档`);
	};

	const renderWindowBar = (dir: "above" | "below", count: number) => {
		const step = Math.min(BRANCH_TREE_EXPAND_STEP, count);
		const label = dir === "above" ? "上方" : "下方";
		return (
			<div className="branchtree-window-bar">
				<span className="muted">
					{label}已折叠 {count} 个节点
				</span>
				<div className="branchtree-inline-acts">
					<button
						type="button"
						className="btn ghost sm"
						onClick={() =>
							setWinState((prev) =>
								dir === "above"
									? { ...prev, extraAbove: prev.extraAbove + step }
									: { ...prev, extraBelow: prev.extraBelow + step },
							)
						}
					>
						展开{label} {step} 个节点
					</button>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => setWinState((prev) => ({ ...prev, showAll: true }))}
					>
						显示全部
					</button>
				</div>
			</div>
		);
	};

	const renderConfirm = (
		ariaLabel: string,
		prompt: string,
		confirmText: string,
		confirmCls: string,
		rowBusy: boolean,
		onCancel: () => void,
		onConfirm: () => void,
	) => (
		<span className="inline-confirm" aria-label={ariaLabel}>
			<span className="muted branchtree-confirm-txt">{prompt}</span>
			<button
				type="button"
				className="btn ghost sm"
				disabled={rowBusy}
				onClick={onCancel}
			>
				取消
			</button>
			<button
				type="button"
				className={confirmCls}
				disabled={rowBusy}
				onClick={onConfirm}
			>
				{confirmText}
			</button>
		</span>
	);

	const renderRowActions = (
		row: BranchTreeRow,
		cp: StoryCheckpointView | undefined,
		rowBusy: boolean,
	) => {
		const confirmDeleteCheckpointNodeId =
			rowEditor?.mode === "del" ? rowEditor.nodeId : null;
		const activeMode =
			rowEditor?.nodeId === row.node.id ? rowEditor.mode : null;
		if (activeMode === "cp") {
			return (
				<form
					className="branchtree-cp-form"
					onSubmit={(ev) => {
						ev.preventDefault();
						void saveCheckpoint(row.node.id);
					}}
				>
					<input
						type="text"
						className="v4in branchtree-cp-input"
						aria-label={`第 ${row.floorNo} 楼存档点名称`}
						maxLength={80}
						placeholder="输入存档点名称…"
						value={editingLabel}
						disabled={rowBusy}
						onChange={(ev) => setEditingLabel(ev.target.value)}
						onKeyDown={(ev) => {
							if (ev.key === "Enter" && isImeComposing(ev)) ev.preventDefault();
						}}
					/>
					<button
						type="submit"
						className="btn gold sm"
						disabled={rowBusy || editingLabel.trim().length === 0}
					>
						{savingCpId === row.node.id ? "保存中…" : "保存"}
					</button>
					<button
						type="button"
						className="btn ghost sm"
						disabled={rowBusy}
						onClick={() => {
							setRowEditor(null);
							setActionError(null);
						}}
					>
						取消
					</button>
				</form>
			);
		}
		if (activeMode === "fork") {
			return renderConfirm(
				`确认从第 ${row.floorNo} 楼分叉为新故事`,
				`从第 ${row.floorNo} 楼创建独立故事？`,
				forkingId === row.node.id ? "分叉中…" : "确认分叉",
				"btn gold sm",
				rowBusy,
				() => setRowEditor(null),
				() => void runFork(row.node.id, row.floorNo),
			);
		}
		if (confirmDeleteCheckpointNodeId === row.node.id) {
			return renderConfirm(
				`确认删除第 ${row.floorNo} 楼存档点`,
				`删除存档点「${cp?.label ?? ""}」？`,
				savingCpId === row.node.id ? "删除中…" : "确认删除",
				"btn sm danger-text",
				rowBusy,
				() => setRowEditor(null),
				() => void removeCheckpoint(row.node.id),
			);
		}
		return (
			<>
				<button
					type="button"
					className="btn ghost sm"
					disabled={rowBusy}
					onClick={() => openRowEditor("cp", row.node.id, row.floorNo, cp)}
				>
					{cp ? "重命名存档点" : "设为存档点"}
				</button>
				{cp ? (
					<button
						type="button"
						className="btn ghost sm danger-text"
						disabled={rowBusy}
						onClick={() => openRowEditor("del", row.node.id, row.floorNo, cp)}
					>
						删除存档点
					</button>
				) : null}
				<button
					type="button"
					className="btn ghost sm"
					disabled={rowBusy}
					onClick={() => openRowEditor("fork", row.node.id, row.floorNo)}
				>
					分叉为新故事
				</button>
			</>
		);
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
					<div className="v4err branchtree-banner" role="alert">
						<span>{actionError}</span>
					</div>
				) : null}
				{forkResult !== null ? (
					<div className="card branchtree-fork-card">
						<span>
							已分叉为「{forkResult.story.title}」（第 {forkResult.origin.floor}{" "}
							楼）
						</span>
						<div className="branchtree-inline-acts">
							{onOpenStory ? (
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
								{cpCount > 0 ? ` · ${cpCount} 个存档点` : ""}
							</span>
							{layout.isHeadMidBranch ? (
								<span className="pill gold">当前停在中段</span>
							) : null}
						</div>
						<div className="branchtree-filter">
							{(
								[
									["all", "全部楼层"],
									["key", "分叉与端点"],
									[
										"cp",
										cpCount > 0 ? `仅看存档点 (${cpCount})` : "仅看存档点",
									],
								] as const
							).map(([mode, label]) => (
								<button
									key={mode}
									type="button"
									className="chip"
									aria-pressed={filterMode === mode}
									onClick={() =>
										setFilterMode((cur) =>
											mode === "cp" && cur === "cp" ? "all" : mode,
										)
									}
								>
									{label}
								</button>
							))}
							{canCompare ? (
								<button
									type="button"
									className="chip"
									aria-pressed={compareMode}
									onClick={() => {
										if (compareMode) {
											setComparePicks([]);
											setComparePair(null);
										}
										setCompareMode((prev) => !prev);
									}}
								>
									{compareMode ? "退出对比" : "对比分支"}
								</button>
							) : null}
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => {
									setWinState({ extraAbove: 0, extraBelow: 0, showAll: false });
									window.setTimeout(() => scrollHeadInList("smooth"), 30);
								}}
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
							onChange={(ev) => setQuery(ev.target.value)}
						/>
						{compareMode ? (
							<div className="branchtree-compare-bar" aria-live="polite">
								<span className="muted">
									{buildComparePromptText(comparePicks, rowById, effectiveCps)}
								</span>
								<div className="branchtree-inline-acts">
									{comparePicks.length === 2 &&
									comparePicks[0] &&
									comparePicks[1] ? (
										<button
											type="button"
											className="btn gold sm"
											onClick={() =>
												setComparePair([
													comparePicks[0] as string,
													comparePicks[1] as string,
												])
											}
										>
											查看对比
										</button>
									) : null}
									{comparePicks.length > 0 ? (
										<button
											type="button"
											className="btn ghost sm"
											onClick={() => {
												setComparePicks([]);
												setComparePair(null);
											}}
										>
											清空
										</button>
									) : null}
								</div>
							</div>
						) : null}
						{visibleRows.length === 0 ? (
							<div className="muted branchtree-empty">
								<span>
									{filterMode === "cp" && cpCount === 0
										? "还没有命名存档点。可在下方任意楼层设为存档点。"
										: "没有匹配的分支节点。"}
								</span>
								{isFiltered ? (
									<button
										type="button"
										className="btn ghost sm"
										onClick={() => {
											setQuery("");
											setFilterMode("all");
										}}
									>
										重置筛选
									</button>
								) : null}
							</div>
						) : (
							<>
								{win.hiddenAbove > 0
									? renderWindowBar("above", win.hiddenAbove)
									: null}
								<ul
									ref={listRef}
									className="branchtree-list"
									aria-label="分支节点列表"
								>
									{renderedRows.map((row) => {
										const rail = railMap.get(row.node.id);
										const cp = effectiveCps[row.node.id];
										const statusPill = branchRowStatusPill(row);
										const pickIdx = comparePicks.indexOf(row.node.id);
										const rowBusy =
											busy ||
											switchingId !== null ||
											savingCpId === row.node.id ||
											forkingId === row.node.id;
										return (
											<li
												key={row.node.id}
												className={[
													"branchtree-item",
													"branchtree-row",
													row.isActivePath ? "active" : "",
													row.isHead ? "head" : "",
													row.isBranchStart ? "forked" : "",
													pickIdx >= 0 ? "picked" : "",
												]
													.filter(Boolean)
													.join(" ")}
												style={
													{
														"--branch-depth": Math.min(row.branchDepth, 6),
													} as React.CSSProperties
												}
											>
												{rail ? (
													<BranchRailSvg
														rail={rail}
														row={row}
														hasCheckpoint={cp !== undefined}
														filtered={isFiltered}
													/>
												) : null}
												<div className="branchtree-card">
													<button
														type="button"
														className="branchtree-node"
														disabled={busy || switchingId !== null}
														aria-current={row.isHead ? "location" : undefined}
														aria-pressed={
															compareMode ? pickIdx >= 0 : undefined
														}
														onClick={async () => {
															if (compareMode) {
																pickForCompare(row.node.id);
																return;
															}
															await switchToNode(row.node.id, row.floorNo);
														}}
													>
														<span className="branchtree-head">
															<strong>
																第 {row.floorNo} 楼 ·{" "}
																{BRANCH_ROLE_LABEL[row.node.role] ?? "楼层"}
															</strong>
															{pickIdx === 0 ? (
																<span className="pill gold">对比左</span>
															) : pickIdx === 1 ? (
																<span className="pill teal">对比右</span>
															) : null}
															{cp ? (
																<span className="pill teal">
																	存档点 · {cp.label}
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
															{statusPill ? (
																<span className={statusPill.cls}>
																	{statusPill.text}
																</span>
															) : null}
														</span>
														<span className="branchtree-preview">
															{row.node.preview || "（空）"}
														</span>
													</button>
													{canMutate && !compareMode ? (
														<div className="branchtree-acts">
															{renderRowActions(row, cp, rowBusy)}
														</div>
													) : null}
												</div>
											</li>
										);
									})}
								</ul>
								{win.hiddenBelow > 0
									? renderWindowBar("below", win.hiddenBelow)
									: null}
							</>
						)}
					</>
				)}
			</aside>
			{comparePair !== null ? (
				<BranchCompareModal
					open
					storyId={effectiveStoryId}
					leftNodeId={comparePair[0]}
					rightNodeId={comparePair[1]}
					currentHeadNodeId={headId}
					busy={busy || switchingId !== null}
					onClose={() => setComparePair(null)}
					onSwap={() =>
						setComparePair((prev) =>
							prev === null ? null : [prev[1], prev[0]],
						)
					}
					onSwitchBranch={switchToNode}
				/>
			) : null}
		</>
	);
}
