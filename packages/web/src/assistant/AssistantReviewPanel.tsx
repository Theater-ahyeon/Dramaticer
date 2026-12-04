import type { LedgerChangeCard } from "@dramaticer/core";
import type {
	AssistantActionView,
	AssistantConversationView,
} from "@dramaticer/protocol";
import { useState } from "react";
import { LedgerValue } from "../components/ledger/LedgerValue";
import { formatFloorTime } from "../v4/format";
import { formatLedgerSource } from "../v4/ledger-view";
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
	readonly error: { readonly id: string; readonly message: string } | null;
	readonly onApproveAction: (id: string) => void;
	readonly onRejectAction: (id: string, reason: string) => void;
	readonly onApproveCard: (id: string) => void;
	readonly onRejectCard: (id: string) => void;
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
	error,
	onApproveAction,
	onRejectAction,
	onApproveCard,
	onRejectCard,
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
	const [rejectingId, setRejectingId] = useState<string | null>(null);
	const [rejectReason, setRejectReason] = useState("");
	const startReject = (id: string): void => {
		setRejectingId(id);
		setRejectReason("");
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
						onChange={(event) => onFilterChange(event.target.value)}
					>
						<option value={REVIEW_FILTER_ALL}>全部来源</option>
						{options.map((option) => (
							<option key={option.id} value={option.id}>
								{option.title}
							</option>
						))}
					</select>
				</label>
				<span className="muted">
					待确认 {visibleActions.length + visibleCards.length} 项
				</span>
			</div>
			{visibleActions.length === 0 && visibleCards.length === 0 ? (
				<p className="muted">没有待确认的修改。</p>
			) : (
				<ul className="assistant-review-list">
					{visibleCards.map((card) => (
						<LedgerReviewItem
							key={card.id}
							card={card}
							conversations={conversations}
							busyId={busyId}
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
	readonly error: { readonly id: string; readonly message: string } | null;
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
				{fields.map((field, index) => (
					<li key={`${index}-${field.label}`}>
						<span className="ledger-path">{field.label}</span>
						<LedgerValue value={field.value} />
					</li>
				))}
			</ul>
			<ReviewItemError id={action.id} error={error} />
			{rejecting ? (
				<form
					className="assistant-review-reject"
					onSubmit={(event) => {
						event.preventDefault();
						onSubmitReject(action.id);
					}}
				>
					<input
						type="text"
						aria-label="拒绝原因"
						placeholder="拒绝原因"
						value={rejectReason}
						onChange={(event) => onRejectReasonChange(event.target.value)}
					/>
					<button
						type="submit"
						disabled={rejectReason.trim().length === 0 || busyId !== null}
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
						disabled={busyId !== null}
						onClick={() => onApprove(action.id)}
					>
						{busyId === action.id ? "处理中…" : "批准"}
					</button>
					<button
						type="button"
						className="assistant-danger"
						disabled={busyId !== null}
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
	error,
	onApprove,
	onReject,
}: ReviewItemCommonProps & {
	readonly card: LedgerChangeCard;
	readonly onApprove: (id: string) => void;
	readonly onReject: (id: string) => void;
}) {
	const rows = describeLedgerRows(card);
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
						<span className="assistant-review-diff">
							原值{" "}
							{row.beforeExisted ? (
								<LedgerValue value={row.before} />
							) : (
								<span className="muted">（未记录）</span>
							)}
						</span>
						<span className="assistant-review-diff">
							新值{" "}
							{row.op === "delete" ? (
								<span className="muted">删除</span>
							) : (
								<LedgerValue value={row.after} />
							)}
						</span>
					</li>
				))}
			</ul>
			<ReviewItemError id={card.id} error={error} />
			<div className="assistant-review-actions">
				<button
					type="button"
					disabled={busyId !== null}
					onClick={() => onApprove(card.id)}
				>
					{busyId === card.id ? "处理中…" : "批准"}
				</button>
				<button
					type="button"
					className="assistant-danger"
					disabled={busyId !== null}
					onClick={() => onReject(card.id)}
				>
					拒绝
				</button>
			</div>
		</li>
	);
}
