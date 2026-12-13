import type {
	ContextDetailBlock,
	ContextDetailDroppedItem,
	ContextReinjectItem,
	NodeContextDetailView,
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
}

/** W1-M3 `CompiledTurnIR` 检视器与 `dropped` 单轮补注面板（仅位于「检视器」签内）。 */
export const NextPromptInspector = memo(function NextPromptInspector({
	storyId,
	nodeId,
	initialDetail,
	initialReinjects,
}: NextPromptInspectorProps) {
	const toast = useToast();
	const [detail, setDetail] = useState<NodeContextDetailView | null>(
		initialDetail ?? null,
	);
	const [queued, setQueued] = useState<readonly ContextReinjectItem[]>(
		initialReinjects ?? initialDetail?.queuedReinjects ?? [],
	);
	const [loading, setLoading] = useState(false);
	const [busyId, setBusyId] = useState<string | null>(null);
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

	const handleReinject = async (item: ContextDetailDroppedItem) => {
		if (!storyId || busyId !== null) return;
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
		if (!storyId || busyId !== null) return;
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
					disabled={loading}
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
						<strong>被预算裁剪片段（dropped · {detail.dropped.length}）</strong>
						{detail.dropped.length === 0 ? (
							<p className="next-muted">本轮无预算裁剪片段</p>
						) : (
							detail.dropped.map((item) => {
								const alreadyQueued = queued.some(
									(q) => q.segmentId === item.segmentId,
								);
								return (
									<div
										key={item.segmentId}
										className="next-card next-stack"
										style={{ padding: "8px 10px", gap: "6px" }}
									>
										<div
											className="next-row"
											style={{ justifyContent: "space-between" }}
										>
											<div>
												<strong>{item.label}</strong>{" "}
												<span className="next-badge">{item.tokens} tok</span>
											</div>
											<button
												type="button"
												className="next-btn next-btn-primary"
												disabled={busyId !== null || alreadyQueued}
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
								disabled={busyId !== null}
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
