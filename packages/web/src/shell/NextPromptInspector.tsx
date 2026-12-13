import {
	type ContextDetailBlock,
	type ContextDetailDroppedItem,
	type ContextReinjectItem,
	type NodeContextDetailView,
	SSE_EVENT_NAMES,
} from "@dramaticer/protocol";
import { memo, useCallback, useEffect, useState } from "react";
import { api } from "../api";
import { useToast } from "../lib/toast";
import { resolveDroppedFullContent, zoneTierBadge } from "./next-aces-helpers";
import { NEXT_TESTIDS } from "./testids";

export interface NextPromptInspectorProps {
	readonly storyId: string;
	readonly nodeId: string | null;
	readonly initialDetail?: NodeContextDetailView | null;
	readonly initialReinjects?: readonly ContextReinjectItem[];
	/** 可选外部重 roll 回调（注入后由宿主接管流式刷新）；未提供时直接调用 `api.streamRegenerate`。 */
	readonly onRerollWithReinject?: (
		nodeId: string,
		pinnedSegmentIds: readonly string[],
	) => Promise<void>;
	/** `streamRegenerate` 完成后回调新落盘的楼层节点 ID，供工作台同步主视图。 */
	readonly onRerolled?: (newNodeId: string) => void;
}

/** 王牌 ③ `CompiledTurnIR` 检视器与一键「记忆手术刀」（勾选钉选 dropped 片段并带钉选重 roll 本楼）。 */
export const NextPromptInspector = memo(function NextPromptInspector({
	storyId,
	nodeId,
	initialDetail,
	initialReinjects,
	onRerollWithReinject,
	onRerolled,
}: NextPromptInspectorProps) {
	const toast = useToast();
	const [detail, setDetail] = useState<NodeContextDetailView | null>(
		initialDetail ?? null,
	);
	const [queued, setQueued] = useState<readonly ContextReinjectItem[]>(
		initialReinjects ?? initialDetail?.queuedReinjects ?? [],
	);
	const [pinnedIds, setPinnedIds] = useState<ReadonlySet<string>>(
		() => new Set(),
	);
	const [loading, setLoading] = useState(false);
	const [busyId, setBusyId] = useState<string | null>(null);
	const [rerolling, setRerolling] = useState(false);
	const [rerollStatus, setRerollStatus] = useState<{
		readonly tone: "ok" | "info" | "error";
		readonly text: string;
	} | null>(null);
	const [errorText, setErrorText] = useState<string | null>(null);

	const refresh = useCallback(async () => {
		if (!storyId) return;
		setLoading(true);
		setErrorText(null);
		try {
			const [ctxRes, queueRes] = await Promise.allSettled([
				nodeId ? api.getNodeContextDetail(nodeId) : Promise.resolve(null),
				api.listContextReinjects(storyId),
			]);
			if (ctxRes.status === "fulfilled" && ctxRes.value)
				setDetail(ctxRes.value);
			if (queueRes.status === "fulfilled") setQueued(queueRes.value.items);
			else if (ctxRes.status === "fulfilled" && ctxRes.value)
				setQueued(ctxRes.value.queuedReinjects);
		} catch (err) {
			setErrorText(
				err instanceof Error ? err.message : "读取上下文检视信息失败",
			);
		} finally {
			setLoading(false);
		}
	}, [nodeId, storyId]);

	useEffect(() => {
		if (initialDetail !== undefined) {
			setDetail(initialDetail);
			setQueued(initialReinjects ?? initialDetail?.queuedReinjects ?? []);
			return;
		}
		void refresh();
	}, [initialDetail, initialReinjects, refresh]);

	const togglePin = (segmentId: string) => {
		setPinnedIds((prev) => {
			const next = new Set(prev);
			if (next.has(segmentId)) next.delete(segmentId);
			else next.add(segmentId);
			return next;
		});
	};

	const handleReinject = async (item: ContextDetailDroppedItem) => {
		if (!storyId || busyId !== null || rerolling) return;
		setBusyId(item.segmentId);
		try {
			const resolvedContent = await resolveDroppedFullContent(storyId, item);
			const res = await api.reinjectContext(storyId, {
				label: item.label,
				segmentId: item.segmentId,
				source: item.source,
				...(resolvedContent !== undefined ? { content: resolvedContent } : {}),
			});
			setQueued(res.items);
			toast(`已加入下一轮补注：「${item.label}」`);
		} catch (err) {
			toast(err instanceof Error ? err.message : "加入下一轮补注失败");
		} finally {
			setBusyId(null);
		}
	};

	const handleCancelReinject = async (id: string) => {
		if (!storyId || busyId !== null || rerolling) return;
		setBusyId(id);
		try {
			const res = await api.cancelContextReinject(storyId, id);
			setQueued(res.items);
			toast("已移出下一轮补注队列");
		} catch (err) {
			toast(err instanceof Error ? err.message : "取消补注失败");
		} finally {
			setBusyId(null);
		}
	};

	const handleRerollWithPinned = async () => {
		if (!storyId || !nodeId || rerolling || busyId !== null) return;
		const droppedItems = detail?.dropped ?? [];
		const selectedDropped = droppedItems.filter((item) =>
			pinnedIds.has(item.segmentId),
		);
		const totalCount =
			selectedDropped.filter(
				(item) => !queued.some((q) => q.segmentId === item.segmentId),
			).length + queued.length;
		if (totalCount === 0) return;

		setRerolling(true);
		setRerollStatus({
			tone: "info",
			text: `正在钉选 ${totalCount} 条记忆并重新生成本楼…`,
		});
		try {
			let latestQueue = queued;
			for (const item of selectedDropped) {
				if (latestQueue.some((q) => q.segmentId === item.segmentId)) continue;
				const resolvedContent = await resolveDroppedFullContent(storyId, item);
				const res = await api.reinjectContext(storyId, {
					label: item.label,
					segmentId: item.segmentId,
					source: item.source,
					...(resolvedContent !== undefined
						? { content: resolvedContent }
						: {}),
				});
				latestQueue = res.items;
				setQueued(res.items);
			}

			const allPinnedSegIds = [
				...new Set([
					...selectedDropped.map((d) => d.segmentId),
					...latestQueue.map((q) => q.segmentId ?? q.id),
				]),
			];

			if (onRerollWithReinject) {
				await onRerollWithReinject(nodeId, allPinnedSegIds);
				setPinnedIds(new Set());
				setRerollStatus({
					tone: "ok",
					text: `已带 ${allPinnedSegIds.length} 条钉选记忆触发重 roll`,
				});
				toast(`已带 ${allPinnedSegIds.length} 条钉选记忆重 roll 本楼`);
				return;
			}

			let completedNodeId: string | null = null;
			for await (const ev of api.streamRegenerate(nodeId)) {
				if (ev.event === SSE_EVENT_NAMES.turnCompleted) {
					completedNodeId = ev.data.node.id;
					break;
				}
			}

			setPinnedIds(new Set());
			setQueued([]);
			setRerollStatus({
				tone: "ok",
				text: completedNodeId
					? `已完成带钉选重 roll（新楼层 ${completedNodeId}）`
					: "已完成带钉选重 roll 本楼",
			});
			toast("已完成带钉选记忆重 roll 本楼");
			if (completedNodeId) onRerolled?.(completedNodeId);
		} catch (err) {
			const msg = err instanceof Error ? err.message : "带钉选重 roll 本楼失败";
			setRerollStatus({ tone: "error", text: msg });
			toast(msg);
		} finally {
			setRerolling(false);
		}
	};

	const cache = detail?.cache ?? null;
	const blocks = detail?.blocks ?? [];
	const sumZone = (zones: readonly ContextDetailBlock["zone"][]) =>
		blocks
			.filter((b) => zones.includes(b.zone))
			.reduce((s, b) => s + b.tokens, 0);
	const coldTokens = cache?.zoneTokens?.coldPrefix ?? sumZone(["coldPrefix"]);
	const archiveTokens =
		cache?.zoneTokens?.chapterArchives ?? sumZone(["chapterArchive"]);
	const hotTokens = cache?.zoneTokens
		? cache.zoneTokens.historyBlocks +
			cache.zoneTokens.hotSuffix +
			cache.zoneTokens.contract
		: sumZone(["history", "hotSuffix", "contract"]);
	const lastColdIdx = blocks.reduce(
		(acc, block, idx) =>
			block.zone === "coldPrefix" || block.zone === "chapterArchive"
				? idx
				: acc,
		-1,
	);
	const dropped = detail?.dropped ?? [];
	const effectivePinCount =
		dropped.filter(
			(item) =>
				pinnedIds.has(item.segmentId) &&
				!queued.some((q) => q.segmentId === item.segmentId),
		).length + queued.length;

	return (
		<div className="next-stack" data-testid={NEXT_TESTIDS.promptInspector}>
			<div
				className="next-row"
				style={{ justifyContent: "space-between", alignItems: "center" }}
			>
				<strong>CompiledTurnIR · Prompt 与缓存检视器</strong>
				<button
					type="button"
					className="next-btn"
					disabled={loading || rerolling}
					onClick={() => void refresh()}
				>
					{loading ? "读取中…" : "刷新"}
				</button>
			</div>
			{errorText ? (
				<p className="next-muted" role="alert">
					{errorText}
				</p>
			) : null}
			{detail ? (
				<>
					<div
						className="next-card next-stack"
						style={{ padding: "10px", gap: "6px" }}
						data-testid={NEXT_TESTIDS.inspectorCacheSummary}
					>
						<div
							className="next-row"
							style={{ justifyContent: "space-between" }}
						>
							<span>Node: {detail.nodeId}</span>
							<span className="next-badge">
								Total {detail.totalTokens} / {detail.budgetTokens} tok
							</span>
						</div>
						<div className="next-row" style={{ flexWrap: "wrap", gap: "6px" }}>
							<span className="next-badge next-badge-accent">
								Cache Hit:{" "}
								{cache?.cachedTokensRate != null
									? `${Math.round(cache.cachedTokensRate * 100)}%`
									: "N/A"}
								{cache?.hitTokens != null && cache?.promptTokens != null
									? ` (${cache.hitTokens}/${cache.promptTokens})`
									: ""}
							</span>
							<span className="next-badge">
								Prefix Stability:{" "}
								{cache?.prefixStabilityRate != null
									? `${Math.round(cache.prefixStabilityRate * 100)}%`
									: "首轮/未知"}
							</span>
						</div>
						<div className="next-muted">
							冷前缀 {coldTokens} tok · 章节归档 {archiveTokens} tok ·
							热后缀与历史 {hotTokens} tok
						</div>
						{cache?.degraded && cache.degradationReason ? (
							<div className="next-muted" style={{ color: "var(--warn)" }}>
								缓存降级原因：{cache.degradationReason}
							</div>
						) : null}
					</div>

					<div
						className="next-stack"
						data-testid={NEXT_TESTIDS.inspectorBlocksList}
					>
						<strong>最终发送 Prompt 区块（{blocks.length}）</strong>
						{blocks.length === 0 ? (
							<p className="next-muted">暂无编译区块记录</p>
						) : (
							blocks.map((block, idx) => {
								const badge = zoneTierBadge(block);
								const showBoundaryAfter =
									idx === lastColdIdx && idx < blocks.length - 1;
								return (
									<div key={`${block.segmentId}-${idx}`} className="next-stack">
										<details className="next-card next-inspector-block">
											<summary className="next-inspector-block-head">
												<span>
													<strong>{block.label}</strong>{" "}
													<span className="next-muted">
														({block.zoneLabel})
													</span>
												</span>
												<span className="next-row" style={{ gap: "4px" }}>
													<span
														className={
															badge.isCold
																? "next-badge next-badge-accent"
																: "next-badge"
														}
													>
														{badge.tier}
													</span>
													<span className="next-badge">{block.tokens} tok</span>
												</span>
											</summary>
											<div className="next-stack" style={{ marginTop: "8px" }}>
												<div className="next-muted">
													segmentId: {block.segmentId} · source: {block.source}
												</div>
												{block.messages.map((msg, mIdx) => (
													<pre
														key={`${block.segmentId}-m-${mIdx}`}
														className="next-inspector-pre"
													>
														[{msg.role}] {msg.content}
													</pre>
												))}
											</div>
										</details>
										{showBoundaryAfter ? (
											<div
												className="next-cold-hot-divider"
												data-testid={NEXT_TESTIDS.inspectorPrefixBoundary}
											>
												<span>
													▲ 冷前缀边界（Provider 缓存复用区） / ▼
													热后缀（每轮动态区）
												</span>
											</div>
										) : null}
									</div>
								);
							})
						)}
					</div>

					<div
						className="next-stack"
						data-testid={NEXT_TESTIDS.inspectorDroppedList}
					>
						<div
							className="next-row"
							style={{
								justifyContent: "space-between",
								alignItems: "center",
								flexWrap: "wrap",
								gap: "6px",
							}}
						>
							<strong>
								记忆手术刀 · 被预算裁剪片段（dropped · {dropped.length}）
							</strong>
							<button
								type="button"
								className="next-btn next-btn-primary"
								disabled={
									!nodeId ||
									rerolling ||
									busyId !== null ||
									effectivePinCount === 0
								}
								data-testid={NEXT_TESTIDS.inspectorRerollPinnedBtn}
								onClick={() => void handleRerollWithPinned()}
							>
								{rerolling
									? "重 roll 中…"
									: `带钉选重 roll 本楼（${effectivePinCount}）`}
							</button>
						</div>
						{rerollStatus ? (
							<div
								role={rerollStatus.tone === "error" ? "alert" : "status"}
								className="next-card"
								style={{
									padding: "6px 10px",
									borderColor:
										rerollStatus.tone === "error"
											? "var(--bad)"
											: rerollStatus.tone === "ok"
												? "var(--ok)"
												: "var(--line-strong)",
								}}
								data-testid={NEXT_TESTIDS.inspectorRerollStatus}
							>
								{rerollStatus.text}
							</div>
						) : null}
						{dropped.length === 0 ? (
							<p className="next-muted">本轮无预算裁剪片段</p>
						) : (
							dropped.map((item) => {
								const alreadyQueued = queued.some(
									(q) => q.segmentId === item.segmentId,
								);
								const isPinned = alreadyQueued || pinnedIds.has(item.segmentId);
								return (
									<div
										key={item.segmentId}
										className="next-card next-stack"
										style={{
											padding: "8px 10px",
											gap: "6px",
											borderColor: isPinned ? "var(--cinnabar)" : undefined,
										}}
									>
										<div
											className="next-row"
											style={{
												justifyContent: "space-between",
												gap: "8px",
												alignItems: "center",
											}}
										>
											<label
												className="next-row"
												style={{
													gap: "6px",
													cursor: "pointer",
													minWidth: 0,
													flex: 1,
												}}
											>
												<input
													type="checkbox"
													checked={isPinned}
													disabled={alreadyQueued || rerolling}
													aria-label={`钉选「${item.label}」`}
													data-testid={`${NEXT_TESTIDS.inspectorPinCheckPrefix}${item.segmentId}`}
													onChange={() => togglePin(item.segmentId)}
												/>
												<strong>{item.label}</strong>
												<span className="next-badge">{item.tokens} tok</span>
											</label>
											<button
												type="button"
												className="next-btn next-btn-primary"
												disabled={busyId !== null || rerolling || alreadyQueued}
												data-testid={`${NEXT_TESTIDS.inspectorReinjectBtnPrefix}${item.segmentId}`}
												onClick={() => void handleReinject(item)}
											>
												{alreadyQueued ? "已加入补注" : "下一轮补注"}
											</button>
										</div>
										<div className="next-muted">
											{item.reason} · {item.source}
										</div>
										{item.preview ? (
											<div className="next-muted">{item.preview}</div>
										) : null}
									</div>
								);
							})
						)}
					</div>
				</>
			) : (
				<p className="next-muted">暂无本楼 Trace 上下文记录</p>
			)}

			{queued.length > 0 ? (
				<div
					className="next-stack"
					data-testid={NEXT_TESTIDS.inspectorQueuedList}
				>
					<strong>下一轮补注队列（{queued.length}）</strong>
					{queued.map((item) => (
						<div
							key={item.id}
							className="next-card next-row"
							style={{ justifyContent: "space-between", padding: "8px 10px" }}
						>
							<div style={{ minWidth: 0, flex: 1 }}>
								<div>
									<strong>{item.label}</strong>
								</div>
								{item.content ? (
									<div className="next-muted">
										{item.content.slice(0, 96)}
										{item.content.length > 96 ? "…" : ""}
									</div>
								) : null}
							</div>
							<button
								type="button"
								className="next-btn next-btn-ghost"
								disabled={busyId !== null || rerolling}
								data-testid={`${NEXT_TESTIDS.inspectorCancelReinjectPrefix}${item.id}`}
								onClick={() => void handleCancelReinject(item.id)}
							>
								移出
							</button>
						</div>
					))}
				</div>
			) : null}
		</div>
	);
});
