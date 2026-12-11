import { parseLocalizedLedgerValue } from "@dramaticer/core/ledger-labels";
import type {
	FloorNoteView,
	JsonValue,
	NodeLedgerView,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { localizeDisplayValue } from "./memory-localize";
import { useOverlayEscape } from "./overlay-stack";
import { TLink, errorText, isImeComposing, showValue, useToast } from "./ui";
import {
	MAX_COLLAPSED_PILLS,
	NODE_LEDGER_CACHE,
	clearWorldPulseLedgerCache,
	deriveWorldPulseItems,
	matchPulseDiff,
} from "./world-pulse-model";

export {
	type WorldPulseCategory,
	type WorldPulseItem,
	clearWorldPulseLedgerCache,
	deriveWorldPulseItems,
	matchPulseDiff,
	onWorldPulseEnabledChange,
	setWorldPulseEnabled,
	storedWorldPulseEnabled,
} from "./world-pulse-model";

export interface WorldPulseStripProps {
	readonly storyId: string;
	readonly nodeId: string;
	readonly notes: readonly FloorNoteView[] | undefined;
	readonly isLatest: boolean;
	readonly busy: boolean;
	readonly onStartFix: (nodeId: string) => void;
	readonly onRerollWithHint: (
		nodeId: string,
		kind: "suspectedInfoLeak" | "suspectedOoc" | "bannedWords",
		reason: string,
	) => void;
	readonly onUndoDirector: (nodeId: string, rewrite: boolean) => void;
	readonly onMutated: () => void;
	readonly onDisablePulse?: () => void;
}

/**
 * 楼底「世界脉搏」微胶囊条：
 * 让后台结算出的状态、地点、关系、伏笔、秘密与一致性提醒在正文下方轻盈可见，
 * 点击任意胶囊原地弹出快捷微卡，一键锁定/修订/撤回，绝不打断阅读流。
 */
export function WorldPulseStrip({
	storyId,
	nodeId,
	notes,
	isLatest,
	busy,
	onStartFix,
	onRerollWithHint,
	onUndoDirector,
	onMutated,
	onDisablePulse,
}: WorldPulseStripProps) {
	const toast = useToast();
	const items = useMemo(() => deriveWorldPulseItems(notes), [notes]);
	const [expanded, setExpanded] = useState(false);
	const [activeKey, setActiveKey] = useState<string | null>(null);
	const [ledger, setLedger] = useState<NodeLedgerView | null>(
		() => NODE_LEDGER_CACHE.get(nodeId) ?? null,
	);
	const [ledgerLoading, setLedgerLoading] = useState(false);
	const [draft, setDraft] = useState("");
	const [saving, setSaving] = useState(false);
	const wrapRef = useRef<HTMLDivElement | null>(null);
	const cardRef = useRef<HTMLElement | null>(null);

	const activeItem = useMemo(
		() => items.find((item) => item.key === activeKey) ?? null,
		[items, activeKey],
	);

	const activeDiff = useMemo(
		() =>
			activeItem !== null && ledger !== null
				? matchPulseDiff(activeItem, ledger.diffs)
				: null,
		[activeItem, ledger],
	);

	const closePopover = useCallback(() => {
		setActiveKey(null);
	}, []);

	useOverlayEscape(
		`world-pulse-${nodeId}`,
		activeKey !== null,
		closePopover,
		"popover",
	);

	// 换楼层时清理激活浮卡状态。
	useEffect(() => {
		setActiveKey(null);
		setExpanded(false);
		setLedger(NODE_LEDGER_CACHE.get(nodeId) ?? null);
	}, [nodeId]);

	// 点击条外自动收起。
	useEffect(() => {
		if (activeKey === null) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target;
			if (target instanceof Element && wrapRef.current?.contains(target)) {
				return;
			}
			setActiveKey(null);
		};
		window.addEventListener("pointerdown", onPointerDown);
		return () => window.removeEventListener("pointerdown", onPointerDown);
	}, [activeKey]);

	// 卡片打开及台账表单就绪时确保完整滚入视口，避开底部吸底输入栏。
	useEffect(() => {
		if (activeKey === null || ledgerLoading) return;
		const el = cardRef.current;
		if (el !== null && typeof el.scrollIntoView === "function") {
			el.scrollIntoView({ block: "nearest", behavior: "auto" });
		}
	}, [activeKey, ledgerLoading]);

	// 点击状态类胶囊时懒加载本楼台账 diff，以便原地修改与加锁。
	useEffect(() => {
		if (activeItem === null || activeItem.stateOrdinal === null) return;
		const cached = NODE_LEDGER_CACHE.get(nodeId);
		if (cached !== undefined) {
			setLedger(cached);
			const matched = matchPulseDiff(activeItem, cached.diffs);
			setDraft(matched ? showValue(localizeDisplayValue(matched.value)) : "");
			return;
		}
		let alive = true;
		setLedgerLoading(true);
		void api
			.getLedger(nodeId)
			.then((view) => {
				if (!alive) return;
				if (NODE_LEDGER_CACHE.size >= 40) {
					const oldest = NODE_LEDGER_CACHE.keys().next().value;
					if (oldest !== undefined) NODE_LEDGER_CACHE.delete(oldest);
				}
				NODE_LEDGER_CACHE.set(nodeId, view);
				setLedger(view);
				const matched = matchPulseDiff(activeItem, view.diffs);
				setDraft(matched ? showValue(localizeDisplayValue(matched.value)) : "");
			})
			.catch(() => {
				if (alive) setLedger(null);
			})
			.finally(() => {
				if (alive) setLedgerLoading(false);
			});
		return () => {
			alive = false;
		};
	}, [activeItem, nodeId]);

	if (items.length === 0) return null;

	const visibleItems = expanded ? items : items.slice(0, MAX_COLLAPSED_PILLS);
	const hiddenCount = items.length - visibleItems.length;

	const commitLedgerValue = async (nextText: string, mode: "edit" | "lock") => {
		if (activeDiff === null || saving) return;
		const trimmed = nextText.trim();
		if (trimmed === "") return;
		setSaving(true);
		try {
			const parsedValue =
				mode === "lock"
					? (activeDiff.value as JsonValue)
					: (parseLocalizedLedgerValue(
							trimmed,
							activeDiff.path,
							activeDiff.value,
						) as JsonValue);
			await api.updateMemoryState(storyId, {
				path: [...activeDiff.path],
				value: parsedValue,
			});
			clearWorldPulseLedgerCache(nodeId);
			toast(
				mode === "lock"
					? `已锁定「${activeItem?.title ?? "状态"}」，后续自动结算不会覆盖`
					: `已更新并锁定「${activeItem?.title ?? "状态"}」`,
			);
			setActiveKey(null);
			onMutated();
		} catch (error) {
			toast(errorText(error));
		} finally {
			setSaving(false);
		}
	};

	const base = `/stories/${encodeURIComponent(storyId)}`;

	const cardEl =
		activeItem !== null ? (
			<section
				ref={cardRef}
				className="wp-card"
				data-testid="world-pulse-card"
				aria-label={`${activeItem.title}详情与快捷操作`}
			>
				<div className="wp-card-head">
					<strong>
						<span aria-hidden="true">{activeItem.icon} </span>
						{activeItem.title}
					</strong>
					<div className="wp-card-head-acts">
						{onDisablePulse !== undefined ? (
							<button
								type="button"
								className="btn ghost sm"
								title="隐藏所有楼层的世界脉搏条（可在阅读排版中随时重新开启）"
								onClick={() => {
									setActiveKey(null);
									onDisablePulse();
								}}
							>
								隐藏脉搏
							</button>
						) : null}
						<button
							type="button"
							className="btn ghost sm"
							aria-label="关闭世界脉搏详情"
							onClick={closePopover}
						>
							×
						</button>
					</div>
				</div>
				<p className="wp-card-desc">{activeItem.fullText}</p>
				{activeItem.note.hintAction !== undefined ? (
					<div className="wp-card-acts">
						<button
							type="button"
							className="btn sm"
							disabled={busy}
							onClick={() => {
								setActiveKey(null);
								onStartFix(nodeId);
							}}
						>
							划选改写
						</button>
						<button
							type="button"
							className="btn gold sm"
							disabled={busy}
							onClick={() => {
								const hint = activeItem.note.hintAction;
								setActiveKey(null);
								if (hint !== undefined) {
									onRerollWithHint(nodeId, hint.kind, hint.reason);
								}
							}}
						>
							按此原因重写
						</button>
					</div>
				) : activeItem.note.undoLineId !== undefined ? (
					<div className="wp-card-acts">
						<button
							type="button"
							className="btn sm"
							disabled={busy}
							onClick={() => {
								setActiveKey(null);
								onUndoDirector(nodeId, false);
							}}
						>
							仅撤回安排
						</button>
						{isLatest ? (
							<button
								type="button"
								className="btn gold sm"
								disabled={busy}
								onClick={() => {
									setActiveKey(null);
									onUndoDirector(nodeId, true);
								}}
							>
								撤回并重写
							</button>
						) : null}
					</div>
				) : (
					<div className="wp-card-ledger">
						{ledgerLoading ? (
							<p className="muted wp-card-loading">正在读取精确台账路径…</p>
						) : activeDiff !== null && activeDiff.op !== "delete" ? (
							<form
								className="wp-card-edit"
								onSubmit={(event) => {
									event.preventDefault();
									void commitLedgerValue(draft, "edit");
								}}
							>
								<input
									type="text"
									className="v4in"
									aria-label={`修改${activeItem.title}的值`}
									value={draft}
									disabled={saving || busy}
									onChange={(event) => setDraft(event.target.value)}
									onKeyDown={(event) => {
										if (
											event.key === "Enter" &&
											(isImeComposing(event) || event.keyCode === 229)
										) {
											event.preventDefault();
										}
									}}
								/>
								<div className="wp-card-acts">
									<button
										type="submit"
										className="btn gold sm"
										disabled={saving || busy || draft.trim() === ""}
									>
										{saving ? "保存中…" : "修订并锁定"}
									</button>
									<button
										type="button"
										className="btn sm"
										disabled={saving || busy}
										title="不改值，直接锁定防止后续自动记录覆盖"
										onClick={() =>
											void commitLedgerValue(
												showValue(localizeDisplayValue(activeDiff.value)),
												"lock",
											)
										}
									>
										锁定现状
									</button>
									<TLink
										className="btn ghost sm"
										to={`${base}/memory?tab=state`}
										onClick={closePopover}
									>
										完整台账 ›
									</TLink>
								</div>
							</form>
						) : (
							<div className="wp-card-acts">
								<TLink
									className="btn ghost sm"
									to={`${base}/memory?tab=state`}
									onClick={closePopover}
								>
									前往记忆台账查看 ›
								</TLink>
							</div>
						)}
					</div>
				)}
			</section>
		) : null;

	return (
		<div
			ref={wrapRef}
			className={isLatest ? "world-pulse is-latest" : "world-pulse"}
			data-testid="world-pulse-strip"
			data-non-prose="true"
		>
			{isLatest ? cardEl : null}
			<div className="wp-pills">
				{visibleItems.map((item) => {
					const isOpen = activeKey === item.key;
					return (
						<button
							key={item.key}
							type="button"
							className={`wp-pill is-${item.category}`}
							aria-expanded={isOpen}
							title={item.fullText}
							onClick={() =>
								setActiveKey((prev) => (prev === item.key ? null : item.key))
							}
						>
							<span className="wp-icon" aria-hidden="true">
								{item.icon}
							</span>
							<span className="wp-text">{item.label}</span>
						</button>
					);
				})}
				{hiddenCount > 0 ? (
					<button
						type="button"
						className="wp-pill is-more"
						aria-expanded={false}
						onClick={() => setExpanded(true)}
					>
						+{hiddenCount} 项变化
					</button>
				) : expanded && items.length > MAX_COLLAPSED_PILLS ? (
					<button
						type="button"
						className="wp-pill is-more"
						aria-expanded={true}
						onClick={() => setExpanded(false)}
					>
						收起
					</button>
				) : null}
			</div>
			{isLatest ? null : cardEl}
		</div>
	);
}
