import type {
	BlueprintSuggestionOperation,
	DirectionOpenItem,
	DirectionWantItem,
} from "@dramaticer/core";
import type { DirectionView, WorldCodexView } from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { usePaletteCommands } from "./Shell";
import {
	CODEX_THREAD_STATUS_LABELS,
	CodexOpenThreadRow,
	SideStageDirectorStyle,
	type UnifiedOpenThread,
	mergeUnifiedOpenThreads,
} from "./SideStageDirectorStyle";
import "./panels.css";

export { mergeUnifiedOpenThreads, type UnifiedOpenThread };
import {
	Editable,
	Sw,
	TLink,
	Tog,
	isImeComposing,
	onStoryMutated,
	useAct,
	useLoad,
	useToast,
} from "./ui";
import { useServerEvents } from "./useServerEvents";
import { consumeInitialDirectionFromBootstrap } from "./useStoryBootstrap";

const OPERATIONS: readonly {
	op: BlueprintSuggestionOperation;
	label: string;
}[] = [
	{ op: "complete", label: "补全" },
	{ op: "find-flaws", label: "找漏洞" },
	{ op: "three-directions", label: "三种走向" },
	{ op: "expand-volume", label: "展开这一卷" },
];

const RHYTHM_PHASE_LABELS: Readonly<Record<string, string>> = {
	setup: "铺垫",
	escalate: "升温",
	climax: "高潮",
	breathe: "缓息",
	intimacy: "亲近",
};

const BEAT_VISIBILITY_LABELS: Readonly<Record<string, string>> = {
	offscreen: "幕后",
	rumor: "风声",
	approach: "逼近",
};

function sourcePill(source: "player" | "ai"): [string, string] | null {
	return source === "ai" ? ["teal", "AI 写的"] : null;
}

export function wantActionKind(
	item: Pick<DirectionWantItem, "kind">,
): "complete" | "delete" {
	return item.kind === "line" ? "complete" : "delete";
}

export function WantRow({
	item,
	busy,
	onEdit,
	onLock,
	onDelete,
}: {
	readonly item: DirectionWantItem;
	readonly busy: boolean;
	readonly onEdit: (text: string) => void;
	readonly onLock?: (locked: boolean) => void;
	readonly onDelete: () => void;
}) {
	const pill = sourcePill(item.source);
	const actionKind = wantActionKind(item);
	const [confirming, setConfirming] = useState(false);
	const cancelRef = useRef<HTMLButtonElement | null>(null);

	useEffect(() => {
		if (!item.deletable || actionKind === "complete") {
			setConfirming(false);
		}
	}, [item.deletable, actionKind]);

	useEffect(() => {
		if (confirming) cancelRef.current?.focus();
	}, [confirming]);

	const canLock =
		onLock !== undefined && (item.text.trim() !== "" || item.locked);
	return (
		<div
			className={`dirrow want kind-${item.kind}${item.done ? " done" : ""}`}
			data-id={item.id}
			data-kind={item.kind}
		>
			<div className="dirbody">
				<div className="dirtags">
					<span className="pill mute">{item.label}</span>
					{pill === null ? null : (
						<span className={`pill ${pill[0]}`}>{pill[1]}</span>
					)}
					{item.done ? <span className="pill ok">已达成</span> : null}
				</div>
				<Editable
					as="h3"
					value={item.text}
					placeholder="点这里写"
					onCommit={onEdit}
				/>
				{item.detail === null ? null : <p className="sub">{item.detail}</p>}
				{!canLock && !item.deletable ? null : (
					<div className="dirctl">
						{!canLock ? null : (
							<button
								type="button"
								className="lock"
								aria-pressed={item.locked}
								disabled={busy}
								title={item.locked ? "解锁" : "锁定后后台不再改写"}
								onClick={() => onLock(!item.locked)}
							>
								{item.locked ? "已锁定" : "锁定"}
							</button>
						)}
						{item.deletable ? (
							actionKind === "complete" ? (
								<button
									type="button"
									className="btn ghost sm"
									disabled={busy}
									onClick={onDelete}
								>
									完成
								</button>
							) : confirming ? (
								<span
									// biome-ignore lint/a11y/useSemanticElements: 内联二次确认按钮组
									role="group"
									className="dirconfirm"
									aria-label="确认删除"
									onKeyDown={(event) => {
										if (event.key === "Escape") {
											event.stopPropagation();
											setConfirming(false);
										}
									}}
									onBlur={(event) => {
										if (!event.currentTarget.contains(event.relatedTarget)) {
											setConfirming(false);
										}
									}}
								>
									<button
										type="button"
										className="btn ghost sm danger"
										disabled={busy}
										onClick={() => {
											setConfirming(false);
											onDelete();
										}}
									>
										确认删除
									</button>
									<button
										ref={cancelRef}
										type="button"
										className="btn ghost sm"
										disabled={busy}
										onClick={() => setConfirming(false)}
									>
										取消
									</button>
								</span>
							) : (
								<button
									type="button"
									className="btn ghost sm danger"
									disabled={busy}
									onClick={() => setConfirming(true)}
								>
									删除
								</button>
							)
						) : null}
					</div>
				)}
			</div>
		</div>
	);
}

function formatOpenAge(item: DirectionOpenItem): string | null {
	const parts: string[] = [];
	if (item.introducedDepth > 0) {
		parts.push(`引入于第 ${item.introducedDepth} 轮`);
	}
	if (item.stagnantFloors > 0) {
		parts.push(`已 ${item.stagnantFloors} 轮未触及`);
	}
	if (item.remaining !== null) {
		parts.push(item.remaining <= 0 ? "已到点" : `还剩 ${item.remaining} 拍`);
	}
	return parts.length > 0 ? parts.join(" · ") : null;
}

function OpenRow({
	item,
	busy,
	onEdit,
	onLock,
	onClose,
}: {
	readonly item: DirectionOpenItem;
	readonly busy: boolean;
	readonly onEdit: (text: string) => void;
	readonly onLock: (locked: boolean) => void;
	readonly onClose: () => void;
}) {
	const pill = sourcePill(item.source);
	const age = formatOpenAge(item);
	return (
		<div
			className={`dirrow open kind-${item.kind}${item.muted ? " off" : ""}`}
			data-id={item.id}
			data-kind={item.kind}
		>
			<div className="dirbody">
				<div className="dirtags">
					<span className="pill mute">{item.label}</span>
					{pill === null ? null : (
						<span className={`pill ${pill[0]}`}>{pill[1]}</span>
					)}
					{item.muted ? <span className="pill mute">已静音</span> : null}
				</div>
				<Editable
					as="h3"
					value={item.text}
					placeholder="点这里写"
					onCommit={onEdit}
				/>
				{item.detail === null ? null : <p className="sub">{item.detail}</p>}
				{age === null ? null : <p className="dirage num">{age}</p>}
				<div className="dirctl">
					{item.text.trim() === "" && !item.locked ? null : (
						<button
							type="button"
							className="lock"
							aria-pressed={item.locked}
							disabled={busy}
							title={item.locked ? "解锁" : "锁定后后台不再改写"}
							onClick={() => onLock(!item.locked)}
						>
							{item.locked ? "已锁定" : "锁定"}
						</button>
					)}
					<button
						type="button"
						className="btn ghost sm"
						disabled={busy}
						onClick={onClose}
					>
						已收
					</button>
				</div>
			</div>
		</div>
	);
}

/** 两栏：想发生的、统一未收伏笔（含风格与偏好切换）。大纲页与停靠栏共用。 */
export function DirectionPanel({
	storyId,
	compact = false,
	tick = 0,
	onChanged,
	onOpenSessionZero,
}: {
	readonly storyId: string;
	readonly compact?: boolean;
	readonly tick?: number;
	readonly onChanged?: () => void;
	readonly onOpenSessionZero?: () => void;
}) {
	const act = useAct();
	const consumedBootDirRef = useRef<string | null>(null);
	const view = useLoad<DirectionView>(() => {
		if (tick === 0 && consumedBootDirRef.current !== storyId) {
			consumedBootDirRef.current = storyId;
			return consumeInitialDirectionFromBootstrap(storyId, () =>
				api.getDirection(storyId),
			);
		}
		return api.getDirection(storyId);
	}, [storyId, tick]);
	const codex = useLoad<WorldCodexView | null>(
		() => api.getCodex(storyId).catch(() => null),
		[storyId, tick],
	);
	const [draft, setDraft] = useState("");
	const [busy, setBusy] = useState(false);
	const [constraintsOpen, setConstraintsOpen] = useState(false);
	const [panelSub, setPanelSub] = useState<"plot" | "style">("plot");

	const unifiedThreads = useMemo(
		() =>
			mergeUnifiedOpenThreads(
				view.data?.opens ?? [],
				codex.data?.threads ?? [],
			),
		[view.data?.opens, codex.data?.threads],
	);

	const run = useCallback(
		(request: Parameters<typeof api.editDirection>[1]) => {
			setBusy(true);
			void act(
				() => api.editDirection(storyId, request),
				() => {
					setBusy(false);
					view.reload();
					onChanged?.();
				},
			).then((ok) => {
				if (!ok) setBusy(false);
			});
		},
		[act, onChanged, storyId, view],
	);

	if (view.error !== null)
		return (
			<div className="v4err" role="alert">
				<span>{view.error}</span>
				<button type="button" className="btn ghost sm" onClick={view.reload}>
					重试
				</button>
			</div>
		);
	if (view.data === null) return <p className="v4empty">正在读取…</p>;
	const data = view.data;
	const premiseItems = data.wants.filter((item) => item.kind === "premise");
	const otherWants = data.wants.filter((item) => item.kind !== "premise");
	const allPremisesEmpty =
		premiseItems.length > 0 &&
		premiseItems.every((item) => item.text.trim() === "");
	const showPremises = !allPremisesEmpty || constraintsOpen;
	const visibleWants = showPremises ? data.wants : otherWants;

	return (
		<>
			<div className="dirhead" style={{ justifyContent: "space-between" }}>
				<div className="mem-subswitch" role="tablist" aria-label="导演子视图">
					<button
						type="button"
						role="tab"
						aria-selected={panelSub === "plot"}
						aria-pressed={panelSub === "plot"}
						onClick={() => setPanelSub("plot")}
					>
						走向与伏笔
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={panelSub === "style"}
						aria-pressed={panelSub === "style"}
						onClick={() => setPanelSub("style")}
					>
						风格与偏好
					</button>
				</div>
				{compact ? null : (
					<Tog
						pressed={data.spoilers === "hide"}
						onChange={(hide) =>
							act(
								() =>
									api.updateSettings(storyId, {
										blueprintSpoilers: hide ? "hide" : "show",
									}),
								view.reload,
							)
						}
					>
						隐藏 AI 写的
					</Tog>
				)}
			</div>
			{panelSub === "style" ? (
				<SideStageDirectorStyle
					storyId={storyId}
					tick={tick}
					onChanged={onChanged}
					onOpenSessionZero={onOpenSessionZero}
				/>
			) : (
				<div
					className={
						compact
							? "dirgrid compact"
							: unifiedThreads.items.length === 0
								? "dirgrid opens-empty"
								: "dirgrid"
					}
				>
					<section className="dircol" data-column="wants" aria-label="想发生的">
						<div className="dircolhead">
							<h2>想发生的</h2>
							{data.hidden === null ? null : (
								<p className="v4empty">
									AI 另有 {data.hidden.total} 条已隐藏。
								</p>
							)}
						</div>
						{visibleWants.length === 0 && !allPremisesEmpty ? (
							<p className="v4empty">暂无内容</p>
						) : null}
						{visibleWants.map((item) => (
							<WantRow
								key={item.id}
								item={item}
								busy={busy}
								onEdit={(text) => run({ op: "edit-want", id: item.id, text })}
								onLock={
									item.id === "premise:tone" || item.id === "premise:red-lines"
										? undefined
										: (locked) => run({ op: "lock-want", id: item.id, locked })
								}
								onDelete={() => run({ op: "delete-want", id: item.id })}
							/>
						))}
						{allPremisesEmpty ? (
							<div className="dir-constraints-toggle">
								<button
									type="button"
									className="btn ghost sm"
									aria-expanded={constraintsOpen}
									onClick={() => setConstraintsOpen((value) => !value)}
								>
									{constraintsOpen ? "收起剧情约束" : "＋ 添加剧情约束"}
								</button>
							</div>
						) : null}
						{data.canAdd ? (
							<div className="diradd">
								<input
									value={draft}
									placeholder="写下一件想看到的事"
									disabled={busy}
									onChange={(event) => setDraft(event.target.value)}
									onKeyDown={(event) => {
										if (
											busy ||
											isImeComposing(event) ||
											event.key !== "Enter" ||
											draft.trim() === ""
										) {
											return;
										}
										event.preventDefault();
										run({ op: "add-want", text: draft.trim() });
										setDraft("");
									}}
								/>
								<button
									type="button"
									className="btn sm"
									disabled={busy || draft.trim() === ""}
									onClick={() => {
										run({ op: "add-want", text: draft.trim() });
										setDraft("");
									}}
								>
									加上
								</button>
							</div>
						) : null}
					</section>
					<section
						className={
							unifiedThreads.items.length === 0
								? "dircol dircol-empty"
								: "dircol"
						}
						data-column="opens"
						data-testid="direction-open-threads"
						aria-label="开放伏笔 · 因果线"
					>
						<div className="dircolhead">
							<h2>开放伏笔 · 因果线</h2>
							{compact ? null : (
								<Link
									className="btn ghost sm"
									style={{ textDecoration: "none" }}
									to={`/stories/${storyId}/memory?tab=state`}
								>
									在世界与记忆中排查
								</Link>
							)}
						</div>
						{unifiedThreads.items.length === 0 ? (
							<span className="muted" style={{ fontSize: 12.5 }}>
								{unifiedThreads.closedCodexCount > 0
									? `暂无未收伏笔（另有 ${unifiedThreads.closedCodexCount} 条已兑现或已搁置）`
									: "暂无未收伏笔"}
							</span>
						) : null}
						{unifiedThreads.items.map((entry) => {
							const thread = entry.codexThread;
							if (entry.openItem !== null) {
								const item = entry.openItem;
								return (
									<div key={entry.key}>
										<OpenRow
											item={item}
											busy={busy}
											onEdit={(text) =>
												run({ op: "edit-open", id: item.id, text })
											}
											onLock={(locked) =>
												run({ op: "lock-open", id: item.id, locked })
											}
											onClose={() => run({ op: "close-open", id: item.id })}
										/>
										{thread === null ? null : (
											<div className="dirctl">
												<span className="pill gold">
													{CODEX_THREAD_STATUS_LABELS[thread.status]}
												</span>
												{thread.entityIds.map((entityId, idx) => (
													<Link
														key={entityId}
														className="btn ghost sm"
														to={`/stories/${storyId}/memory?tab=wiki&page=${encodeURIComponent(entityId)}`}
													>
														{thread.entityNames[idx] ?? entityId}
													</Link>
												))}
											</div>
										)}
									</div>
								);
							}
							return thread === null ? null : (
								<CodexOpenThreadRow
									key={entry.key}
									storyId={storyId}
									thread={thread}
									onUpdated={codex.reload}
								/>
							);
						})}
						{unifiedThreads.closedCodexCount > 0 &&
						unifiedThreads.items.length > 0 ? (
							<p className="v4hint">
								另有 {unifiedThreads.closedCodexCount} 条已兑现/已搁置伏笔，可在
								<Link
									to={`/stories/${storyId}/lore?codex=threads`}
									style={{ marginLeft: 4 }}
								>
									伏笔总览
								</Link>
								查看。
							</p>
						) : null}
					</section>
				</div>
			)}
		</>
	);
}

/** 剧情走向页：两栏加 AI 建议与修改历史。 */
export function DirectionPage() {
	const { storyId = "" } = useParams();
	const [search] = useSearchParams();
	const focus = search.get("focus");
	const act = useAct();
	const toast = useToast();
	const [directionTick, setDirectionTick] = useState(0);
	const [askingOp, setAskingOp] = useState<BlueprintSuggestionOperation | null>(
		null,
	);
	const [pendingSuggestionSince, setPendingSuggestionSince] = useState<
		number | null
	>(null);
	const [pendingElapsedSec, setPendingElapsedSec] = useState(0);
	const [busyId, setBusyId] = useState<string | null>(null);
	const [pauseBusy, setPauseBusy] = useState(false);
	const pendingBaselineRef = useRef(0);
	const channels = useLoad(
		() => api.getChannels().catch(() => null),
		[storyId],
	);
	const needsModel =
		channels.data !== null && channels.data.roles.writer === null;
	const suggestions = useLoad(
		() => api.getBlueprintSuggestions(storyId, "pending"),
		[storyId],
	);
	const versions = useLoad(() => api.getBlueprintVersions(storyId), [storyId]);
	const livingWorld = useLoad(() => api.getLivingWorld(storyId), [storyId]);
	const [idea, setIdea] = useState("");
	const suggestionCount = suggestions.data?.suggestions.length ?? 0;

	const startSuggestionPolling = useCallback(() => {
		pendingBaselineRef.current = suggestionCount;
		setPendingElapsedSec(0);
		setPendingSuggestionSince(Date.now());
	}, [suggestionCount]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时重置建议生成等待态
	useEffect(() => {
		setPendingSuggestionSince(null);
		setPendingElapsedSec(0);
	}, [storyId]);

	const sseActive = useServerEvents(
		storyId || null,
		(event) => {
			if (
				(event.storyId === undefined ||
					event.storyId === null ||
					event.storyId === storyId) &&
				(event.kind === "jobs.updated" || event.kind === "story.updated")
			) {
				suggestions.reload();
			}
		},
		pendingSuggestionSince !== null,
	);

	useEffect(() => {
		if (pendingSuggestionSince === null) {
			setPendingElapsedSec(0);
			return;
		}
		const tick = () =>
			setPendingElapsedSec(
				Math.max(0, Math.floor((Date.now() - pendingSuggestionSince) / 1000)),
			);
		tick();
		const secTimer = window.setInterval(tick, 1000);
		const pollTimer = sseActive
			? undefined
			: window.setInterval(() => {
					suggestions.reload();
				}, 15_000);
		return () => {
			window.clearInterval(secTimer);
			if (pollTimer !== undefined) window.clearInterval(pollTimer);
		};
	}, [pendingSuggestionSince, sseActive, suggestions.reload]);

	useEffect(() => {
		if (
			pendingSuggestionSince !== null &&
			suggestionCount > pendingBaselineRef.current
		) {
			setPendingSuggestionSince(null);
		}
	}, [pendingSuggestionSince, suggestionCount]);

	useEffect(
		() =>
			onStoryMutated(storyId, () => {
				setDirectionTick((value) => value + 1);
				suggestions.reload();
				versions.reload();
				livingWorld.reload();
			}),
		[storyId, suggestions.reload, versions.reload, livingWorld.reload],
	);

	// biome-ignore lint/correctness/useExhaustiveDependencies: 重载走向数据后需重新定位焦点节点
	useEffect(() => {
		if (focus === null) return;
		const timer = setTimeout(() => {
			const el = document.querySelector(`[data-id="${CSS.escape(focus)}"]`);
			if (el !== null) {
				el.classList.add("is-focus");
				el.scrollIntoView({ block: "center" });
			}
		}, 120);
		return () => clearTimeout(timer);
	}, [focus, directionTick]);

	usePaletteCommands(
		useCallback(
			() => [
				{
					label: "补全剧情走向",
					run: () => {
						if (needsModel) {
							toast("请先前往「全局设置」连接模型");
							return;
						}
						void api
							.requestBlueprintSuggestions(storyId, { operation: "complete" })
							.then(() => {
								startSuggestionPolling();
								toast("正在后台生成建议");
							})
							.catch(() => toast("没能交给后台"));
					},
				},
				{
					label: "检查剧情走向漏洞",
					run: () => {
						if (needsModel) {
							toast("请先前往「全局设置」连接模型");
							return;
						}
						void api
							.requestBlueprintSuggestions(storyId, {
								operation: "find-flaws",
							})
							.then(() => {
								startSuggestionPolling();
								toast("正在后台生成建议");
							})
							.catch(() => toast("没能交给后台"));
					},
				},
			],
			[storyId, toast, needsModel, startSuggestionPolling],
		),
	);

	const ask = async (operation: BlueprintSuggestionOperation) => {
		if (askingOp !== null) return;
		if (needsModel) {
			toast("请先前往「全局设置」连接模型后再使用 AI 建议");
			return;
		}
		setAskingOp(operation);
		try {
			await act(
				() =>
					api.requestBlueprintSuggestions(storyId, {
						operation,
						...(idea.trim() === "" ? {} : { note: idea.trim() }),
					}),
				() => {
					setIdea("");
					startSuggestionPolling();
					toast("已提交给后台生成建议，稍后会自动刷新");
				},
			);
		} finally {
			setAskingOp(null);
		}
	};

	return (
		<section data-view="direction">
			<div className="vh">
				<h1>剧情走向</h1>
			</div>
			{needsModel ? (
				<output className="setup-banner" style={{ marginBottom: 14 }}>
					<span>尚未连接模型；AI 补全、找漏洞与走向建议需先连接模型。</span>
					<TLink className="btn gold sm" to="/settings">
						去连接模型
					</TLink>
				</output>
			) : null}
			<div className="dirask-bar">
				<div className="dirask">
					<input
						value={idea}
						placeholder="补充想法（可选）"
						disabled={askingOp !== null}
						onChange={(event) => setIdea(event.target.value)}
					/>
					{OPERATIONS.map((item) => (
						<button
							type="button"
							key={item.op}
							className="btn sm"
							disabled={askingOp !== null || needsModel}
							onClick={() => void ask(item.op)}
						>
							{askingOp === item.op ? "提交中…" : item.label}
						</button>
					))}
				</div>
			</div>
			<DirectionPanel
				storyId={storyId}
				tick={directionTick}
				onChanged={() => versions.reload()}
			/>

			<div className="dirside">
				<div className="label">
					<span>AI 建议</span>
					<button type="button" className="btn sm" onClick={suggestions.reload}>
						刷新
					</button>
				</div>
				{pendingSuggestionSince !== null ? (
					<output
						className="dir-pending"
						data-testid="direction-suggestion-pending"
					>
						<span>
							正在生成建议（已用 {pendingElapsedSec} 秒）
							{pendingElapsedSec >= 30 ? " · 耗时较长，可点击手动刷新" : "…"}
						</span>
						<span className="dir-pending-acts">
							<button
								type="button"
								className="btn sm"
								onClick={suggestions.reload}
							>
								手动刷新
							</button>
							<button
								type="button"
								className="btn ghost sm"
								onClick={() => setPendingSuggestionSince(null)}
							>
								取消等待
							</button>
						</span>
					</output>
				) : (suggestions.data?.suggestions ?? []).length === 0 ? (
					<p className="v4empty">没有待处理的建议。</p>
				) : null}
				{(suggestions.data?.suggestions ?? []).map((suggestion) => {
					const sugKey = String(suggestion.id);
					return (
						<div className="dirsug" key={suggestion.id}>
							<span className="pill teal">{suggestion.title}</span>
							<p>{suggestion.reason}</p>
							<div className="dirctl">
								<button
									type="button"
									className="btn sm gold"
									disabled={busyId === sugKey}
									onClick={() => {
										setBusyId(sugKey);
										void act(
											() => api.acceptBlueprintSuggestion(suggestion.id),
											() => {
												setDirectionTick((value) => value + 1);
												suggestions.reload();
												versions.reload();
												toast("已按建议修改");
											},
										).finally(() => setBusyId(null));
									}}
								>
									接受
								</button>
								<button
									type="button"
									className="btn sm"
									disabled={busyId === sugKey}
									onClick={() => {
										setBusyId(sugKey);
										void act(
											() => api.rejectBlueprintSuggestion(suggestion.id),
											() => {
												suggestions.reload();
												toast("已忽略");
											},
										).finally(() => setBusyId(null));
									}}
								>
									不要
								</button>
							</div>
						</div>
					);
				})}
				{(versions.data?.versions.length ?? 0) > 0 ? (
					<details>
						<summary className="label">
							修改历史 · {versions.data?.versions.length} 版
						</summary>
						<div className="rows">
							{[...(versions.data?.versions ?? [])].reverse().map((version) => {
								const versionKey = `${version.nodeId}-${version.seq}`;
								return (
									<div key={versionKey}>
										<span>
											{version.source === "ai" ? "AI" : "你"} ·{" "}
											{version.changes} 处修改 ·{" "}
											{new Date(version.createdAt).toLocaleString()}
										</span>
										<span>
											<button
												type="button"
												className="btn ghost sm"
												disabled={busyId === versionKey}
												onClick={() => {
													setBusyId(versionKey);
													void act(
														() =>
															api.editStoryBlueprint(storyId, {
																versionNodeId: version.nodeId,
																versionSeq: version.seq,
															}),
														() => {
															setDirectionTick((value) => value + 1);
															versions.reload();
															toast("已回到这一版");
														},
													).finally(() => setBusyId(null));
												}}
											>
												回到这一版
											</button>
										</span>
									</div>
								);
							})}
						</div>
					</details>
				) : null}
				<div className="label" style={{ marginTop: 12 }}>
					<span>幕后动态</span>
					<button type="button" className="btn sm" onClick={livingWorld.reload}>
						刷新
					</button>
				</div>
				{livingWorld.data === null ? null : (
					<div className="rows" style={{ gap: 8 }}>
						<div className="dirsug">
							<div
								style={{
									display: "flex",
									alignItems: "center",
									justifyContent: "space-between",
									gap: 8,
									flexWrap: "wrap",
								}}
							>
								<span className="pill">
									节奏：
									{RHYTHM_PHASE_LABELS[livingWorld.data.rhythm.phase] ??
										livingWorld.data.rhythm.phase}
									{livingWorld.data.rhythm.throttled ? " · 已暂停推进" : ""}
								</span>
								<div
									style={{
										display: "inline-flex",
										alignItems: "center",
										gap: 6,
									}}
								>
									<span className="muted" style={{ fontSize: 12 }}>
										暂停幕后事件
									</span>
									<Sw
										label="暂停幕后事件"
										checked={
											livingWorld.data.paused === true ||
											livingWorld.data.rhythm.paused === true
										}
										disabled={pauseBusy}
										onChange={(nextPaused) => {
											setPauseBusy(true);
											void act(
												() =>
													api.setLivingWorldPaused(storyId, {
														paused: nextPaused,
													}),
												() => {
													livingWorld.reload();
													toast(
														nextPaused ? "已暂停幕后事件" : "已恢复幕后事件",
													);
												},
											).finally(() => setPauseBusy(false));
										}}
									/>
								</div>
							</div>
							<p>{livingWorld.data.rhythm.reason}</p>
						</div>
						{(() => {
							const activeBeats = livingWorld.data.beats
								.filter(
									(beat) =>
										beat.status === "pending" || beat.status === "queued",
								)
								.sort(
									(left, right) =>
										(left.status === "queued" ? -1 : 0) -
										(right.status === "queued" ? -1 : 0),
								);
							if (activeBeats.length === 0) {
								return <p className="v4empty">暂无待释放的幕后动态。</p>;
							}
							return activeBeats.map((beat) => {
								const queued = beat.status === "queued";
								return (
									<div className="dirsug" key={beat.id}>
										<div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
											<span className="pill teal">
												{beat.title} ·{" "}
												{BEAT_VISIBILITY_LABELS[beat.visibility] ??
													beat.visibility}
											</span>
											{queued ? (
												<span className="pill gold">已安排下一轮</span>
											) : null}
										</div>
										<p>{beat.summary}</p>
										<div className="dirctl">
											<button
												type="button"
												className="btn sm gold"
												disabled={queued}
												onClick={() =>
													act(
														() =>
															api.updateWorldBeat(storyId, beat.id, {
																action: "surface",
															}),
														() => {
															livingWorld.reload();
															toast("已安排在下一轮自然浮现");
														},
													)
												}
											>
												{queued ? "已安排" : "推到台前"}
											</button>
											<button
												type="button"
												className="btn sm"
												onClick={() =>
													act(
														() =>
															api.updateWorldBeat(storyId, beat.id, {
																action: "dismiss",
															}),
														() => {
															livingWorld.reload();
															toast("已忽略这条幕后动态");
														},
													)
												}
											>
												忽略
											</button>
										</div>
									</div>
								);
							});
						})()}
						{livingWorld.data.agendas.length > 0 ? (
							<details>
								<summary className="label">
									角色暗线 · {livingWorld.data.agendas.length} 条
								</summary>
								<div className="rows">
									{livingWorld.data.agendas.map((agenda) => (
										<div
											key={agenda.entityId}
											style={{
												display: "flex",
												justifyContent: "space-between",
												gap: 8,
												alignItems: "center",
												flexWrap: "wrap",
											}}
										>
											<span>
												{agenda.entityName} · {agenda.goal}（推演{" "}
												{agenda.clockTicks} 次）
											</span>
											<Link
												className="btn sm"
												to={`/stories/${storyId}/memory?tab=wiki&page=${encodeURIComponent(agenda.entityId)}`}
											>
												查人物档案
											</Link>
										</div>
									))}
								</div>
							</details>
						) : null}
					</div>
				)}
			</div>
		</section>
	);
}
