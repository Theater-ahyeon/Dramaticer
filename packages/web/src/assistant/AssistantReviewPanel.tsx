import type { LedgerChangeCard } from "@dramaticer/core";
import type {
	AssistantActionView,
	AssistantConversationView,
} from "@dramaticer/protocol";
import { useMemo, useState } from "react";
import { LedgerValue } from "../components/ledger/LedgerValue";
import { formatFloorTime } from "../lib/format";
import { formatLedgerSource } from "../lib/ledger-view";
import { computeTextDiff } from "../lib/text-diff";
import { isImeComposing } from "../lib/ui-helpers";
import {
	ASSISTANT_ACTION_KIND_LABELS,
	REVIEW_FILTER_ALL,
	describeAssistantActionFields,
	describeLedgerRows,
	matchesReviewConversation,
	reviewConversationOptions,
	reviewConversationTitle,
} from "./review";

export interface ReviewPanelProps {
	readonly actions: readonly AssistantActionView[];
	readonly cards: readonly LedgerChangeCard[];
	readonly conversations: readonly AssistantConversationView[];
	readonly filter: string;
	readonly onFilterChange: (filter: string) => void;
	readonly busyId: string | null;
	readonly batchBusy?: boolean;
	readonly error: { readonly id: string; readonly message: string } | null;
	readonly onApproveAction: (id: string) => void;
	readonly onRejectAction: (id: string, reason: string) => void;
	readonly onApproveCard: (id: string) => void;
	readonly onRejectCard: (id: string) => void;
	readonly onApproveAll?: (
		cardIds: readonly string[],
		actionIds: readonly string[],
	) => void;
}

export function errorMessage(value: unknown): string {
	if (value instanceof Error) return value.message;
	if (typeof value === "string") return value;
	return JSON.stringify(value);
}

/** 待确认视图：助手动作与台账变更卡共用一套审阅与决定入口。 */
export function AssistantReviewPanel({
	actions,
	cards,
	conversations,
	filter,
	onFilterChange,
	busyId,
	batchBusy = false,
	error,
	onApproveAction,
	onRejectAction,
	onApproveCard,
	onRejectCard,
	onApproveAll,
}: ReviewPanelProps) {
	const options = reviewConversationOptions(actions, cards, conversations);
	const effectiveFilter = options.some((option) => option.id === filter)
		? filter
		: REVIEW_FILTER_ALL;
	const visibleActions = actions.filter((action) =>
		matchesReviewConversation(action.conversationId, effectiveFilter),
	);
	const visibleCards = cards.filter((card) =>
		matchesReviewConversation(card.assistantConversationId, effectiveFilter),
	);
	const totalVisible = visibleActions.length + visibleCards.length;
	const [rejectingId, setRejectingId] = useState<string | null>(null);
	const [rejectReason, setRejectReason] = useState("");
	const [confirmApproveAll, setConfirmApproveAll] = useState(false);
	const isBusy = busyId !== null || batchBusy;

	const startReject = (id: string): void => {
		setRejectingId(id);
		setRejectReason("");
		setConfirmApproveAll(false);
	};
	const submitReject = (id: string): void => {
		const reason = rejectReason.trim();
		if (reason.length === 0) return;
		setRejectingId(null);
		setRejectReason("");
		onRejectAction(id, reason);
	};
	return (
		<section className="assistant-conversation" aria-label="待确认修改">
			<div className="assistant-review-head">
				<label>
					来源
					<select
						value={effectiveFilter}
						onChange={(event) => {
							setConfirmApproveAll(false);
							onFilterChange(event.target.value);
						}}
					>
						<option value={REVIEW_FILTER_ALL}>全部来源</option>
						{options.map((option) => (
							<option key={option.id} value={option.id}>
								{option.title}
							</option>
						))}
					</select>
				</label>
				<div style={{ display: "flex", alignItems: "center", gap: 6 }}>
					<span className="muted">待确认 {totalVisible} 项</span>
					{onApproveAll !== undefined && totalVisible > 1 ? (
						confirmApproveAll ? (
							<>
								<button
									type="button"
									className="btn gold sm"
									disabled={isBusy}
									onClick={() => {
										setConfirmApproveAll(false);
										onApproveAll(
											visibleCards.map((c) => c.id),
											visibleActions.map((a) => a.id),
										);
									}}
								>
									{batchBusy ? "处理中…" : `确认批准全部 (${totalVisible})`}
								</button>
								<button
									type="button"
									className="btn ghost sm"
									disabled={isBusy}
									onClick={() => setConfirmApproveAll(false)}
								>
									取消
								</button>
							</>
						) : (
							<button
								type="button"
								className="btn gold sm"
								disabled={isBusy}
								onClick={() => setConfirmApproveAll(true)}
							>
								全部批准
							</button>
						)
					) : null}
				</div>
			</div>
			{totalVisible === 0 ? (
				<p className="muted">没有待确认的修改。</p>
			) : (
				<ul className="assistant-review-list">
					{visibleCards.map((card) => (
						<LedgerReviewItem
							key={card.id}
							card={card}
							conversations={conversations}
							busyId={busyId}
							batchBusy={batchBusy}
							error={error}
							onApprove={onApproveCard}
							onReject={onRejectCard}
						/>
					))}
					{visibleActions.map((action) => (
						<ActionReviewItem
							key={action.id}
							action={action}
							conversations={conversations}
							busyId={busyId}
							batchBusy={batchBusy}
							error={error}
							rejecting={rejectingId === action.id}
							rejectReason={rejectReason}
							onRejectReasonChange={setRejectReason}
							onStartReject={startReject}
							onSubmitReject={submitReject}
							onApprove={onApproveAction}
							onCancelReject={() => setRejectingId(null)}
						/>
					))}
				</ul>
			)}
		</section>
	);
}

interface ReviewItemCommonProps {
	readonly conversations: readonly AssistantConversationView[];
	readonly busyId: string | null;
	readonly batchBusy: boolean;
	readonly error: { readonly id: string; readonly message: string } | null;
}

function formatDiffValue(value: unknown): string {
	if (typeof value === "string") return value;
	if (value === null || value === undefined) return "";
	if (typeof value === "number" || typeof value === "boolean") {
		return String(value);
	}
	try {
		return JSON.stringify(value, null, 2);
	} catch {
		return String(value);
	}
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Readonly<Record<string, unknown>>)
		: null;
}

/** 从动作载荷中读取可选的原值快照（兼容 before / previous 字段）。 */
function extractActionBeforeValue(
	action: AssistantActionView,
	fieldIndex: number,
	fieldLabel: string,
): { readonly existed: boolean; readonly value: unknown } {
	const payload = asRecord(action.payload);
	if (payload === null) return { existed: false, value: undefined };
	if (action.kind === "lore" && Array.isArray(payload.entries)) {
		const entry = asRecord(payload.entries[fieldIndex]);
		if (entry !== null) {
			for (const key of ["beforeContent", "previousContent", "before"]) {
				if (typeof entry[key] === "string") {
					return { existed: true, value: entry[key] };
				}
			}
		}
	}
	const beforeObj = asRecord(payload.before) ?? asRecord(payload.previous);
	if (beforeObj !== null && fieldLabel in beforeObj) {
		return { existed: true, value: beforeObj[fieldLabel] };
	}
	return { existed: false, value: undefined };
}

/** 待审阅项的行级/词级 Diff 高亮组件（复用 text-diff.ts，使用语义设计令牌）。 */
export function ReviewDiffView({
	before,
	after,
	beforeExisted,
	op = "set",
}: {
	readonly before: unknown;
	readonly after: unknown;
	readonly beforeExisted: boolean;
	readonly op?: "set" | "delete";
}) {
	const [collapseUnchanged, setCollapseUnchanged] = useState(true);
	const beforeText = useMemo(
		() => (beforeExisted ? formatDiffValue(before) : ""),
		[beforeExisted, before],
	);
	const afterText = useMemo(
		() => (op === "delete" ? "" : formatDiffValue(after)),
		[op, after],
	);
	const diff = useMemo(
		() =>
			computeTextDiff(beforeText, afterText, {
				collapseUnchanged,
				contextLines: 1,
			}),
		[beforeText, afterText, collapseUnchanged],
	);

	if (op === "delete") {
		return (
			<div className="review-diff-box" aria-label="删除差异">
				{beforeExisted ? (
					<div className="diff-line diff-line-del">
						<span className="diff-sign" aria-hidden="true">
							-
						</span>
						<del className="diff-del">{beforeText || "（空）"}</del>
					</div>
				) : null}
				<span className="muted">删除</span>
			</div>
		);
	}

	if (!beforeExisted) {
		const lines = afterText.replace(/\r\n?/g, "\n").split("\n");
		return (
			<div className="review-diff-box" aria-label="新增差异">
				{lines.map((line, index) => (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: 新增文本按行序渲染
						key={index}
						className="diff-line diff-line-ins"
					>
						<span className="diff-sign" aria-hidden="true">
							+
						</span>
						<ins className="diff-ins">{line || "\u00A0"}</ins>
					</div>
				))}
			</div>
		);
	}

	const isCompactInline =
		!beforeText.includes("\n") &&
		!afterText.includes("\n") &&
		beforeText.length + afterText.length <= 80;

	if (isCompactInline && diff.blocks.length === 1) {
		const only = diff.blocks[0];
		if (only?.kind === "change") {
			return (
				<span className="review-diff-inline" aria-label="字段改动对比">
					{only.tokens.map((tok, index) =>
						tok.op === "del" ? (
							<del
								// biome-ignore lint/suspicious/noArrayIndexKey: token 顺序稳定
								key={index}
								className="diff-del"
							>
								{tok.text}
							</del>
						) : tok.op === "ins" ? (
							<ins
								// biome-ignore lint/suspicious/noArrayIndexKey: token 顺序稳定
								key={index}
								className="diff-ins"
							>
								{tok.text}
							</ins>
						) : (
							<span
								// biome-ignore lint/suspicious/noArrayIndexKey: token 顺序稳定
								key={index}
							>
								{tok.text}
							</span>
						),
					)}
				</span>
			);
		}
	}

	return (
		<div className="review-diff-box" aria-label="行级差异对比">
			{diff.collapsedLineCount > 0 || !collapseUnchanged ? (
				<div className="review-diff-head">
					<span className="muted">
						+{diff.stats.addedChars} / -{diff.stats.removedChars} 字
					</span>
					<button
						type="button"
						className="btn ghost sm"
						onClick={() => setCollapseUnchanged((v) => !v)}
					>
						{collapseUnchanged
							? `展开 ${diff.collapsedLineCount} 行未改`
							: "折叠未改行"}
					</button>
				</div>
			) : null}
			{diff.blocks.map((block, index) => {
				if (block.kind === "collapsed") {
					return (
						<button
							// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
							key={`fold-${index}`}
							type="button"
							className="diff-fold-btn"
							onClick={() => setCollapseUnchanged(false)}
						>
							已折叠 {block.count} 行未改内容 · 展开
						</button>
					);
				}
				if (block.kind === "equal") {
					return (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
							key={`eq-${index}`}
							className="diff-line diff-eq"
						>
							<span className="diff-sign" aria-hidden="true">
								{" "}
							</span>
							<span>{block.text || "\u00A0"}</span>
						</div>
					);
				}
				if (block.kind === "del") {
					return (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
							key={`del-${index}`}
							className="diff-line diff-line-del"
						>
							<span className="diff-sign" aria-hidden="true">
								-
							</span>
							<del className="diff-del">{block.text || "\u00A0"}</del>
						</div>
					);
				}
				if (block.kind === "ins") {
					return (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
							key={`ins-${index}`}
							className="diff-line diff-line-ins"
						>
							<span className="diff-sign" aria-hidden="true">
								+
							</span>
							<ins className="diff-ins">{block.text || "\u00A0"}</ins>
						</div>
					);
				}
				return (
					<div
						// biome-ignore lint/suspicious/noArrayIndexKey: 差异块按顺序生成
						key={`chg-${index}`}
						className="diff-line diff-line-change"
					>
						<span className="diff-sign" aria-hidden="true">
							~
						</span>
						<span>
							{block.tokens.map((tok, tokIdx) =>
								tok.op === "del" ? (
									<del
										// biome-ignore lint/suspicious/noArrayIndexKey: token 顺序稳定
										key={tokIdx}
										className="diff-del"
									>
										{tok.text}
									</del>
								) : tok.op === "ins" ? (
									<ins
										// biome-ignore lint/suspicious/noArrayIndexKey: token 顺序稳定
										key={tokIdx}
										className="diff-ins"
									>
										{tok.text}
									</ins>
								) : (
									<span
										// biome-ignore lint/suspicious/noArrayIndexKey: token 顺序稳定
										key={tokIdx}
									>
										{tok.text}
									</span>
								),
							)}
						</span>
					</div>
				);
			})}
		</div>
	);
}

function ReviewItemError({
	id,
	error,
}: {
	readonly id: string;
	readonly error: { readonly id: string; readonly message: string } | null;
}) {
	if (error === null || error.id !== id) return null;
	return (
		<p className="assistant-review-error" role="alert">
			{error.message}
		</p>
	);
}

function ActionReviewItem({
	action,
	busyId,
	batchBusy,
	error,
	rejecting,
	rejectReason,
	onRejectReasonChange,
	onStartReject,
	onSubmitReject,
	onApprove,
	onCancelReject,
	conversations,
}: ReviewItemCommonProps & {
	readonly action: AssistantActionView;
	readonly rejecting: boolean;
	readonly rejectReason: string;
	readonly onRejectReasonChange: (reason: string) => void;
	readonly onStartReject: (id: string) => void;
	readonly onSubmitReject: (id: string) => void;
	readonly onApprove: (id: string) => void;
	readonly onCancelReject: () => void;
}) {
	const fields = describeAssistantActionFields(action);
	const isBusy = busyId !== null || batchBusy;
	return (
		<li
			className="assistant-review-item"
			data-kind={action.kind}
			data-id={action.id}
		>
			<div className="assistant-review-meta">
				<span className="assistant-review-kind">
					{ASSISTANT_ACTION_KIND_LABELS[action.kind]}
				</span>
				<span className="muted">
					会话 {reviewConversationTitle(conversations, action.conversationId)}
				</span>
				<span className="muted">{formatFloorTime(action.createdAt)}</span>
			</div>
			<p className="assistant-review-summary">{action.summary}</p>
			<ul className="assistant-review-fields">
				{fields.map((field, index) => {
					const beforeInfo = extractActionBeforeValue(
						action,
						index,
						field.label,
					);
					const showTextDiff =
						beforeInfo.existed ||
						(typeof field.value === "string" &&
							(field.value.includes("\n") || field.value.length > 48));
					return (
						<li key={`${index}-${field.label}`}>
							<span className="ledger-path">{field.label}</span>
							{showTextDiff ? (
								<ReviewDiffView
									before={beforeInfo.value}
									after={field.value}
									beforeExisted={beforeInfo.existed}
									op="set"
								/>
							) : (
								<LedgerValue value={field.value} />
							)}
						</li>
					);
				})}
			</ul>
			<ReviewItemError id={action.id} error={error} />
			{rejecting ? (
				<form
					className="assistant-review-reject"
					onSubmit={(event) => {
						event.preventDefault();
						onSubmitReject(action.id);
					}}
					onKeyDown={(event) => {
						if (isImeComposing(event)) return;
						if (event.key === "Escape") {
							event.stopPropagation();
							onCancelReject();
						}
					}}
				>
					<input
						// biome-ignore lint/a11y/noAutofocus: 点击拒绝后直接聚焦原因输入框
						autoFocus
						type="text"
						aria-label="拒绝原因"
						placeholder="填写拒绝原因（必填）"
						value={rejectReason}
						onChange={(event) => onRejectReasonChange(event.target.value)}
					/>
					<button
						type="submit"
						disabled={rejectReason.trim().length === 0 || isBusy}
					>
						确定拒绝
					</button>
					<button type="button" onClick={onCancelReject}>
						取消
					</button>
				</form>
			) : (
				<div className="assistant-review-actions">
					<button
						type="button"
						disabled={isBusy}
						onClick={() => onApprove(action.id)}
					>
						{busyId === action.id ? "处理中…" : "批准"}
					</button>
					<button
						type="button"
						className="assistant-danger"
						disabled={isBusy}
						onClick={() => onStartReject(action.id)}
					>
						拒绝
					</button>
				</div>
			)}
		</li>
	);
}

function LedgerReviewItem({
	card,
	conversations,
	busyId,
	batchBusy,
	error,
	onApprove,
	onReject,
}: ReviewItemCommonProps & {
	readonly card: LedgerChangeCard;
	readonly onApprove: (id: string) => void;
	readonly onReject: (id: string) => void;
}) {
	const rows = describeLedgerRows(card);
	const isBusy = busyId !== null || batchBusy;
	const conversation =
		card.assistantConversationId === null
			? null
			: reviewConversationTitle(conversations, card.assistantConversationId);
	return (
		<li className="assistant-review-item" data-kind="ledger" data-id={card.id}>
			<div className="assistant-review-meta">
				<span className="assistant-review-kind">台账变更卡</span>
				<span className="muted">
					来源 {conversation ?? formatLedgerSource(card.source)}
				</span>
				<span className="muted">{formatFloorTime(card.createdAt)}</span>
			</div>
			<p className="assistant-review-summary">{card.text}</p>
			<ul className="assistant-review-fields">
				{rows.map((row) => (
					<li key={`${card.id}:${row.path}`}>
						<span className="ledger-path">{row.path}</span>
						<ReviewDiffView
							before={row.before}
							after={row.after}
							beforeExisted={row.beforeExisted}
							op={row.op}
						/>
					</li>
				))}
			</ul>
			<ReviewItemError id={card.id} error={error} />
			<div className="assistant-review-actions">
				<button
					type="button"
					disabled={isBusy}
					onClick={() => onApprove(card.id)}
				>
					{busyId === card.id ? "处理中…" : "批准"}
				</button>
				<button
					type="button"
					className="assistant-danger"
					title="拒绝并忽略这条台账变更"
					disabled={isBusy}
					onClick={() => onReject(card.id)}
				>
					拒绝
				</button>
			</div>
		</li>
	);
}
