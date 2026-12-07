import type { ContextItemSource } from "@dramaticer/core";
import type {
	ContextDetailBlock,
	ContextDetailDroppedItem,
	NodeContextCacheSummary,
	NodeContextDetailView,
} from "@dramaticer/protocol";
import { Fragment, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import { describePrefixRebuildReason } from "./director-view";
import {
	errorText,
	formatTokens,
	useHorizontalScrollAffordance,
	useLoad,
	useToast,
} from "./ui";

export interface ContextBreakpointMarker {
	readonly id: "BP1" | "BP2" | "BP3";
	readonly label: string;
	readonly broken: boolean;
	readonly detail: string;
}

/** 计算冷前缀 / 章节归档 / 对话历史交界处的显式 BP1 / BP2 / BP3 断点位置。 */
export function buildContextBreakpointMap(
	blocks: readonly ContextDetailBlock[],
	cache: NodeContextCacheSummary | null,
): ReadonlyMap<number, ContextBreakpointMarker> {
	const map = new Map<number, ContextBreakpointMarker>();
	if (blocks.length < 2) return map;
	let lastCold = -1;
	let lastArchive = -1;
	let lastHistory = -1;
	blocks.forEach((block, index) => {
		if (block.zone === "coldPrefix") lastCold = index;
		else if (block.zone === "chapterArchive") lastArchive = index;
		else if (block.zone === "history") lastHistory = index;
	});
	const degraded = cache?.degraded === true;
	const breakFloor = cache?.breakFloor ?? null;
	const coldBroken = degraded && (breakFloor === null || breakFloor <= 1);
	const degradeDetail =
		cache?.degradationReason ??
		describePrefixRebuildReason(cache?.prefixRebuildReason);

	if (lastCold >= 0 && lastCold < blocks.length - 1) {
		map.set(lastCold, {
			id: "BP1",
			label: "冷前缀缓存断点",
			broken: coldBroken,
			detail: coldBroken
				? `已降级（${degradeDetail}）`
				: "冷前缀稳定边界（以下进入章归档 / 历史）",
		});
	}
	if (lastArchive >= 0 && lastArchive < blocks.length - 1) {
		map.set(lastArchive, {
			id: "BP2",
			label: "章节归档缓存断点",
			broken: coldBroken,
			detail: coldBroken
				? `已降级（${degradeDetail}）`
				: "章归档只追加边界（以下进入对话历史）",
		});
	}
	if (lastHistory >= 0 && lastHistory < blocks.length - 1) {
		map.set(lastHistory, {
			id: "BP3",
			label: "对话历史缓存断点",
			broken: degraded,
			detail: degraded
				? `${breakFloor !== null ? `第 ${breakFloor} 楼击穿 · ` : ""}${degradeDetail}`
				: "前缀缓存终点（以下为每轮变动热后缀）",
		});
	}
	return map;
}

/** 上下文弹窗顶部的 Prompt 缓存状态与五区概览条。 */
export function ContextCacheBanner({
	cache,
	storyId = null,
	onJumpToFloor,
}: {
	readonly cache: NodeContextCacheSummary;
	readonly storyId?: string | null;
	readonly onJumpToFloor?: () => void;
}) {
	const rebuildLabel = describePrefixRebuildReason(cache.prefixRebuildReason);
	const z = cache.zoneTokens;
	const breakFloorHref =
		storyId !== null &&
		storyId.length > 0 &&
		cache.breakFloor !== null &&
		cache.breakFloor > 0
			? `/stories/${encodeURIComponent(storyId)}/play?floor=${cache.breakFloor}`
			: null;
	return (
		<div
			className="ctxmodal-cache-banner"
			data-degraded={cache.degraded}
			aria-label="缓存断点诊断"
		>
			<div className="ctxmodal-cache-row">
				<span className={cache.degraded ? "pill bad" : "pill teal"}>
					{cache.degraded ? "缓存布局已降级" : "冷热分离正常"}
				</span>
				<span>重建原因：{rebuildLabel}</span>
				{cache.prefixStabilityRate !== null ? (
					<span className="num">
						前缀稳定 {Math.round(cache.prefixStabilityRate * 100)}%
					</span>
				) : null}
				{cache.cachedTokensRate !== null ? (
					<span className="num">
						实测命中 {Math.round(cache.cachedTokensRate * 100)}%
					</span>
				) : null}
			</div>
			{cache.degraded ? (
				<p className="ctxmodal-cache-warn">
					{cache.breakFloor !== null
						? `击穿楼层：第 ${cache.breakFloor} 楼 · `
						: ""}
					原因：{cache.degradationReason ?? rebuildLabel}
					{breakFloorHref !== null ? (
						<>
							{" · "}
							<Link
								className="mem-floor-link"
								to={breakFloorHref}
								onClick={onJumpToFloor}
							>
								直跳第 {cache.breakFloor} 楼
							</Link>
						</>
					) : null}
				</p>
			) : null}
			{z !== null ? (
				<p className="muted ctxmodal-cache-zones">
					五区分布：冷前缀 {formatTokens(z.coldPrefix)} · 章归档{" "}
					{formatTokens(z.chapterArchives)} · 历史{" "}
					{formatTokens(z.historyBlocks)} · 热后缀 {formatTokens(z.hotSuffix)} ·
					契约 {formatTokens(z.contract)}
				</p>
			) : null}
		</div>
	);
}

export interface ContextFullModalProps {
	readonly open: boolean;
	readonly storyId: string;
	readonly nodeId: string | null;
	readonly onClose: () => void;
	readonly onReinjectChanged?: () => void;
}

type ModalTab = "full" | "dropped" | "skipped";

const ROLE_LABEL: Readonly<Record<string, string>> = {
	system: "系统",
	user: "你",
	assistant: "故事",
};

/** 按来源对象拼出「去修改」链接；不直接暴露内部键名。 */
export function contextItemHref(
	base: string,
	source: ContextItemSource,
	page: string,
	tab: string | null,
): string {
	switch (source.kind) {
		case "lore":
			return `${base}/lore?entry=${encodeURIComponent(source.id)}`;
		case "wiki":
			return `${base}/memory?tab=wiki&page=${encodeURIComponent(source.id)}`;
		case "state":
			return `${base}/memory?tab=state&focus=${encodeURIComponent(source.target)}`;
		case "summary":
			return `${base}/memory?tab=line&focus=${encodeURIComponent(source.id)}`;
		case "pref":
			return `${base}/memory?tab=rule&focus=${encodeURIComponent(source.id)}`;
		case "outline":
			return `${base}/outline?focus=${encodeURIComponent(source.id)}`;
		case "floor":
		case "scene":
			return `${base}/play?node=${encodeURIComponent(source.nodeId)}`;
		case "card":
			return `${base}/prefs?tab=adv`;
		case "extension":
			if (
				source.pluginId === "native.canon" &&
				source.meta?.eventId !== undefined
			) {
				return `${base}/memory?tab=canon&event=${String(source.meta.eventId)}`;
			}
			return `${base}/${page}${tab === null ? "" : `?tab=${tab}`}`;
		case "codex":
			return `${base}/lore?codex=${encodeURIComponent(source.section)}&focus=${encodeURIComponent(source.id)}`;
		default:
			return `${base}/${page}${tab === null ? "" : `?tab=${tab}`}`;
	}
}

/**
 * 本轮上下文全文与未带入明细弹窗（按需懒加载）。
 * 一级界面严格使用中文口径（字 / 单位 / 占比 %），不暴露英文内部字段名。
 */
export function ContextFullModal({
	open,
	storyId,
	nodeId,
	onClose,
	onReinjectChanged,
}: ContextFullModalProps) {
	const toast = useToast();
	const [tab, setTab] = useState<ModalTab>("full");
	const [busyId, setBusyId] = useState<string | null>(null);
	const [expandedBlocks, setExpandedBlocks] = useState<boolean>(true);
	const [toggleEpoch, setToggleEpoch] = useState(0);
	const [blockQuery, setBlockQuery] = useState("");
	const tabsRef = useHorizontalScrollAffordance<HTMLDivElement>(
		open && nodeId !== null,
	);
	const detail = useLoad<NodeContextDetailView | null>(
		() =>
			open && nodeId !== null
				? api.getNodeContextDetail(nodeId)
				: Promise.resolve(null),
		[open, storyId, nodeId],
	);

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				onClose();
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [open, onClose]);

	if (!open || nodeId === null) return null;

	const data = detail.data;
	const base = `/stories/${encodeURIComponent(storyId)}`;
	const queued = data?.queuedReinjects ?? [];
	const dropped = data?.dropped ?? [];
	const conditionFalse = data?.conditionFalse ?? [];
	const missingSlots = data?.missingSlots ?? [];
	const skippedCount = conditionFalse.length + missingSlots.length;
	const budget = data?.budgetTokens ?? 0;
	const total = data?.totalTokens ?? 0;
	const usagePct =
		budget > 0 ? Math.min(100, Math.round((total / budget) * 100)) : 0;

	const findQueuedForSegment = (segmentId: string) =>
		queued.find((item) => item.segmentId === segmentId);

	const handleReinject = async (item: ContextDetailDroppedItem) => {
		setBusyId(item.segmentId);
		try {
			await api.reinjectContext(storyId, {
				segmentId: item.segmentId,
				label: item.label,
				source: item.source,
			});
			toast("已安排下轮带入，将在下次生成后生效并自动清除");
			detail.reload();
			onReinjectChanged?.();
		} catch (error) {
			toast(errorText(error));
		} finally {
			setBusyId(null);
		}
	};

	const handleCancelReinject = async (id: string, key: string) => {
		setBusyId(key);
		try {
			await api.cancelContextReinject(storyId, id);
			toast("已取消下轮带入");
			detail.reload();
			onReinjectChanged?.();
		} catch (error) {
			toast(errorText(error));
		} finally {
			setBusyId(null);
		}
	};

	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在窗口上处理
		<div
			className="scrim"
			onClick={(event) => {
				if (event.target === event.currentTarget) onClose();
			}}
		>
			<dialog open className="dialog ctxmodal" aria-label="本轮上下文全文">
				<header className="ctxmodal-head">
					<div>
						<h2>本轮上下文全文</h2>
						{data === null || !data.hasTrace ? null : (
							<p className="muted ctxmodal-summary">
								已带入 {formatTokens(total)} / 预算 {formatTokens(budget)}
								{budget > 0 ? `（占比 ${usagePct}%）` : ""}
							</p>
						)}
					</div>
					<button type="button" className="btn ghost sm" onClick={onClose}>
						关闭
					</button>
				</header>

				<div className="tabs ctxmodal-tabs" role="tablist" ref={tabsRef}>
					<button
						type="button"
						role="tab"
						aria-selected={tab === "full"}
						onClick={() => setTab("full")}
					>
						本轮上下文全文
						{data !== null && data.blocks.length > 0
							? `（${data.blocks.length}）`
							: ""}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={tab === "dropped"}
						onClick={() => setTab("dropped")}
					>
						因预算未带入
						{dropped.length > 0 ? `（${dropped.length}）` : ""}
					</button>
					<button
						type="button"
						role="tab"
						aria-selected={tab === "skipped"}
						onClick={() => setTab("skipped")}
					>
						未触发 / 无内容
						{skippedCount > 0 ? `（${skippedCount}）` : ""}
					</button>
				</div>

				{detail.error !== null ? (
					<p className="v4err">{detail.error}</p>
				) : detail.loading || data === null ? (
					<p className="muted">正在读取上下文明细…</p>
				) : !data.hasTrace ? (
					<p className="muted">
						这一楼还没有生成时的上下文记录（可能是开场、导入或手动改写的楼层）。
					</p>
				) : (
					<div className="ctxmodal-body">
						{queued.length === 0 ? null : (
							<div className="ctxmodal-queued" aria-label="已安排下轮带入">
								<span className="muted">已安排下轮带入：</span>
								{queued.map((item) => (
									<span className="pill gold" key={item.id}>
										{item.label}
										<button
											type="button"
											className="ctxmodal-pill-x"
											disabled={busyId === item.segmentId || busyId === item.id}
											aria-label={`取消下轮带入 ${item.label}`}
											onClick={() =>
												void handleCancelReinject(
													item.id,
													item.segmentId ?? item.id,
												)
											}
										>
											取消
										</button>
									</span>
								))}
							</div>
						)}

						{tab === "full" ? (
							<>
								{data.cache !== null ? (
									<ContextCacheBanner
										cache={data.cache}
										storyId={storyId}
										onJumpToFloor={onClose}
									/>
								) : null}
								<div className="ctxmodal-toolbar">
									<input
										type="search"
										className="v4in ctxmodal-search"
										aria-label="搜索上下文分段"
										placeholder="搜索已注入的设定、记忆或对话片段…"
										value={blockQuery}
										onChange={(event) => setBlockQuery(event.target.value)}
									/>
									{data.blocks.length > 0 ? (
										<div className="ctxmodal-toolbar-acts">
											<button
												type="button"
												className="btn ghost sm"
												onClick={() => {
													const fullText = data.blocks
														.map(
															(block) =>
																`=== [${block.zoneLabel}] ${block.label} (${formatTokens(block.tokens)}) ===\n${block.messages
																	.map(
																		(m) =>
																			`[${ROLE_LABEL[m.role] ?? m.role}]\n${m.content}`,
																	)
																	.join("\n\n")}`,
														)
														.join("\n\n");
													void navigator.clipboard
														?.writeText(fullText)
														.then(() => toast("已复制本轮全部上下文"))
														.catch(() => toast("复制失败"));
												}}
											>
												复制全文
											</button>
											<button
												type="button"
												className="btn ghost sm"
												onClick={() => {
													setExpandedBlocks((v) => !v);
													setToggleEpoch((e) => e + 1);
												}}
											>
												{expandedBlocks ? "全部收起" : "全部展开"}
											</button>
										</div>
									) : null}
								</div>
								{(() => {
									const needle = blockQuery.trim().toLowerCase();
									const matchedBlocks =
										needle === ""
											? data.blocks
											: data.blocks.filter(
													(block) =>
														block.label.toLowerCase().includes(needle) ||
														block.zoneLabel.toLowerCase().includes(needle) ||
														block.messages.some((m) =>
															m.content.toLowerCase().includes(needle),
														),
												);
									if (data.blocks.length === 0) {
										return <p className="muted">这一轮没有记录到编译分段。</p>;
									}
									if (matchedBlocks.length === 0) {
										return (
											<p className="muted">
												没有找到包含「{blockQuery}」的上下文分段。
											</p>
										);
									}
									const bpMap =
										needle === ""
											? buildContextBreakpointMap(matchedBlocks, data.cache)
											: new Map<number, ContextBreakpointMarker>();
									return (
										<div className="ctxmodal-list">
											{matchedBlocks.map((block, index) => {
												const bp = bpMap.get(index);
												const showBreakBadge =
													block.zone === "history" &&
													data.cache?.degraded === true &&
													data.cache.breakFloor !== null;
												return (
													<Fragment key={`${block.segmentId}-${index}`}>
														<details
															key={`${block.segmentId}-${index}-${toggleEpoch}-${needle}`}
															className="ctxmodal-block"
															open={expandedBlocks || needle !== ""}
														>
															<summary>
																<span className="ctxmodal-block-title">
																	<span className="pill mute">
																		{block.zoneLabel}
																	</span>
																	<strong>{block.label}</strong>
																	{showBreakBadge ? (
																		<span className="pill bad">
																			第 {data.cache?.breakFloor} 楼击穿
																		</span>
																	) : null}
																</span>
																<span className="num">
																	{formatTokens(block.tokens)}
																</span>
															</summary>
															<div className="ctxmodal-block-body">
																{block.messages.length === 0 ? (
																	<p className="muted">
																		历史记录未保存本段正文，可参考来源：
																		{block.source}
																	</p>
																) : (
																	block.messages.map((message, msgIndex) => (
																		<div
																			key={`${block.segmentId}-${index}-${msgIndex}`}
																			className="ctxmodal-msg"
																		>
																			<span className="ctxmodal-role">
																				{ROLE_LABEL[message.role] ?? "消息"}
																			</span>
																			<pre className="ctxmodal-pre">
																				{message.content}
																			</pre>
																		</div>
																	))
																)}
															</div>
														</details>
														{bp !== undefined ? (
															<div
																className="ctxmodal-bp-line"
																data-bp={bp.id}
																data-broken={bp.broken}
																title={`${bp.id} ${bp.label}：${bp.detail}`}
															>
																<span className="ctxmodal-bp-tag">{bp.id}</span>
																<span>{bp.label}</span>
																<span className="ctxmodal-bp-detail">
																	{bp.detail}
																</span>
															</div>
														) : null}
													</Fragment>
												);
											})}
										</div>
									);
								})()}
							</>
						) : null}

						{tab === "dropped" ? (
							dropped.length === 0 ? (
								<p className="muted">本轮没有因预算裁掉的内容。</p>
							) : (
								<div className="ctxmodal-list">
									{dropped.map((item, index) => {
										const existing = findQueuedForSegment(item.segmentId);
										const href = contextItemHref(
											base,
											item.itemSource,
											item.page,
											item.tab,
										);
										return (
											<div
												key={`${item.segmentId}-${index}`}
												className="ctxmodal-card"
											>
												<div className="ctxmodal-card-head">
													<span className="ctxmodal-block-title">
														<strong>{item.label}</strong>
														<span className="pill mute">{item.reason}</span>
													</span>
													<span className="num">
														{formatTokens(item.tokens)}
													</span>
												</div>
												<details className="ctxmodal-preview">
													<summary>预览内容</summary>
													<pre className="ctxmodal-pre">
														{item.preview ??
															"历史记录未保存预览摘要，可前往修改或直接安排下轮带入。"}
													</pre>
												</details>
												<div className="ctxmodal-card-acts">
													<Link
														className="btn ghost sm"
														style={{ textDecoration: "none" }}
														to={href}
														onClick={onClose}
													>
														去修改 ›
													</Link>
													{existing !== undefined ? (
														<button
															type="button"
															className="btn ghost sm"
															disabled={busyId === item.segmentId}
															onClick={() =>
																void handleCancelReinject(
																	existing.id,
																	item.segmentId,
																)
															}
														>
															取消下轮带入
														</button>
													) : (
														<button
															type="button"
															className="btn gold sm"
															disabled={busyId === item.segmentId}
															onClick={() => void handleReinject(item)}
														>
															下轮带入
														</button>
													)}
												</div>
											</div>
										);
									})}
								</div>
							)
						) : null}

						{tab === "skipped" ? (
							<div className="ctxmodal-list">
								<div className="ctxmodal-subsec">
									<h3>条件未触发</h3>
									{conditionFalse.length === 0 ? (
										<p className="muted">暂无</p>
									) : (
										conditionFalse.map((item, index) => (
											<div
												key={`cf-${item.segmentId}-${index}`}
												className="ctxmodal-skip-row"
											>
												<span>
													<strong>{item.label}</strong>{" "}
													<span className="pill mute">{item.reason}</span>
												</span>
												<Link
													className="btn ghost sm"
													style={{ textDecoration: "none" }}
													to={contextItemHref(
														base,
														item.itemSource,
														item.page,
														item.tab,
													)}
													onClick={onClose}
												>
													去修改 ›
												</Link>
											</div>
										))
									)}
								</div>
								<div className="ctxmodal-subsec">
									<h3>本轮无内容</h3>
									{missingSlots.length === 0 ? (
										<p className="muted">暂无</p>
									) : (
										missingSlots.map((item, index) => (
											<div
												key={`ms-${item.segmentId}-${index}`}
												className="ctxmodal-skip-row"
											>
												<span>
													<strong>{item.label}</strong>{" "}
													<span className="pill mute">{item.reason}</span>
												</span>
												<Link
													className="btn ghost sm"
													style={{ textDecoration: "none" }}
													to={contextItemHref(
														base,
														item.itemSource,
														item.page,
														item.tab,
													)}
													onClick={onClose}
												>
													去修改 ›
												</Link>
											</div>
										))
									)}
								</div>
							</div>
						) : null}
					</div>
				)}
			</dialog>
		</div>
	);
}
