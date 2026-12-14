import type { QuickReplyItemDto, QuickReplySetDto } from "@dramaticer/protocol";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { ComposerStore } from "../lib/composer-store";
import { useToast } from "../lib/toast";
import { useStorySandboxHost } from "../sandbox/story-sandbox-context";
import { routeQuickReplyMessage } from "./quick-reply-router";
import { NEXT_TESTIDS } from "./testids";

export interface NextQuickReplyBarProps {
	readonly storyId?: string;
	readonly cardId?: string | null;
	readonly active?: boolean;
	readonly refreshKey?: number;
	readonly generating: boolean;
	readonly composerStore: ComposerStore;
	readonly onSend: (text: string) => void;
	readonly onQueue: (text: string) => void;
	readonly onPush?: (push: "advance" | "quick" | "jump") => void;
	readonly onOpenAssistant?: (prompt?: string) => void;
}

export function selectActiveQuickReplyItems(
	sets: readonly QuickReplySetDto[],
	storyId: string,
	cardId: string | null = null,
): readonly QuickReplyItemDto[] {
	const scopeWeight = (scope: QuickReplySetDto["scope"]): number =>
		scope === "story" ? 0 : scope === "profile" ? 1 : 2;
	const matching = sets
		.filter(
			(s) =>
				s.enabled &&
				(s.scope === "global" ||
					(s.scope === "story" && s.scopeId === storyId) ||
					(cardId !== null && s.scope === "profile" && s.scopeId === cardId)),
		)
		.sort((a, b) => scopeWeight(a.scope) - scopeWeight(b.scope));

	const items: QuickReplyItemDto[] = [];
	for (const set of matching) {
		const sorted = [...set.items].sort((a, b) => a.order - b.order);
		for (const item of sorted) {
			if (item.label.trim().length > 0 && item.message.trim().length > 0) {
				items.push(item);
			}
		}
	}
	return items;
}

const EMPTY_SETS: readonly QuickReplySetDto[] = [];

export const NextQuickReplyBar = memo(function NextQuickReplyBar({
	storyId = "",
	cardId = null,
	active = true,
	refreshKey = 0,
	generating,
	composerStore,
	onSend,
	onQueue,
	onPush,
	onOpenAssistant,
}: NextQuickReplyBarProps) {
	const toast = useToast();
	const sandboxHost = useStorySandboxHost();
	const [sets, setSets] = useState<readonly QuickReplySetDto[]>(EMPTY_SETS);
	const [popupText, setPopupText] = useState<string | null>(null);
	const hasSetsRef = useRef(false);

	useEffect(() => {
		if (!active || !storyId || refreshKey < 0) {
			if (hasSetsRef.current) {
				hasSetsRef.current = false;
				setSets(EMPTY_SETS);
			}
			return;
		}
		let cancelled = false;
		api
			.listQuickReplies()
			.then((res) => {
				if (!cancelled) {
					hasSetsRef.current = res.sets.length > 0;
					setSets(res.sets);
				}
			})
			.catch(() => {
				if (!cancelled && hasSetsRef.current) {
					hasSetsRef.current = false;
					setSets(EMPTY_SETS);
				}
			});
		return () => {
			cancelled = true;
		};
	}, [active, storyId, refreshKey]);

	const items = useMemo(
		() => (storyId ? selectActiveQuickReplyItems(sets, storyId, cardId) : []),
		[sets, storyId, cardId],
	);

	if (items.length === 0) return null;

	const insertDraft = (text: string) => {
		const current = composerStore.getSnapshot().text.trim();
		composerStore.setText(current ? `${current}\n${text}` : text);
		toast("已填入写作台");
	};

	const sendOrQueueText = (text: string) => {
		if (generating) {
			onQueue(text);
			toast("已排入待发墨签");
		} else {
			onSend(text);
		}
	};

	const sandboxActive =
		sandboxHost.enabled &&
		(sandboxHost.storyId === null || sandboxHost.storyId === storyId);

	const handleRunItem = (item: QuickReplyItemDto) => {
		const msg = item.message.trim();
		if (!msg) return;
		if (item.preventAutoExecute) {
			insertDraft(msg);
			return;
		}
		void routeQuickReplyMessage(msg, {
			sendOrQueueText,
			insertDraft,
			setDraftText: (text) => composerStore.setText(text),
			onPush,
			onOpenAssistant,
			onToast: toast,
			onPopup: (text) => setPopupText(text),
			triggerSandboxSlash: sandboxActive ? sandboxHost.triggerSlash : null,
		});
	};

	return (
		<>
			<div
				className="next-quick-replies"
				role="toolbar"
				aria-label="快捷指令"
				data-testid={NEXT_TESTIDS.quickReplyBar}
			>
				<span className="next-muted">快捷指令</span>
				{items.map((item) => (
					<span key={item.id} className="next-quick-reply-chip">
						<button
							type="button"
							title={item.title || item.message}
							data-testid={`${NEXT_TESTIDS.quickReplyChipPrefix}${item.id}`}
							onClick={() => handleRunItem(item)}
						>
							{item.label}
						</button>
						<button
							type="button"
							aria-label={`填入 ${item.label}`}
							title="填入写作台"
							data-testid={`${NEXT_TESTIDS.quickReplyInsertPrefix}${item.id}`}
							onClick={() => insertDraft(item.message.trim())}
						>
							✎
						</button>
					</span>
				))}
			</div>
			{popupText !== null ? (
				<div
					role="alertdialog"
					aria-label="快捷脚本提示"
					className="next-health-alert next-row"
					data-testid={NEXT_TESTIDS.quickReplyPopup}
				>
					<span>{popupText}</span>
					<button
						type="button"
						className="next-btn next-btn-ghost"
						data-testid={NEXT_TESTIDS.quickReplyPopupClose}
						onClick={() => setPopupText(null)}
					>
						知道了
					</button>
				</div>
			) : null}
		</>
	);
});
