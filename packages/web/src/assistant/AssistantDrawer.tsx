import type { LedgerChangeCard } from "@dramaticer/core";
import type {
	AssistantActionView,
	AssistantConversationDetailView,
	AssistantConversationStatus,
	AssistantConversationStatusView,
	AssistantConversationView,
	AssistantMessageView,
	AssistantSkillView,
	ModelView,
	UpdateAssistantConversationRequest,
} from "@dramaticer/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { assistantApi } from "../api/assistant";
import { ErrorNotice } from "../components/ErrorNotice";
import { useToast } from "../lib/toast";
import { emitStoryMutated, isImeComposing } from "../lib/ui-helpers";
import { AssistantChatPane } from "./AssistantChatPane";
import { AssistantConversationList } from "./AssistantConversationList";
import {
	AssistantReviewPanel,
	type ReviewPanelProps,
	errorMessage,
} from "./AssistantReviewPanel";
import {
	type ConversationListState,
	applyConversationList,
	createConversationListState,
	patchConversation,
	removeConversation,
	selectConversation,
	upsertConversation,
} from "./conversation-list";
import { ASSISTANT_CONVERSATION_DEFAULTS } from "./permissions";
import { REVIEW_FILTER_ALL } from "./review";
import {
	type AssistantRunState,
	applyAssistantSseEvent,
	applyPersistedAssistantEvents,
	createAssistantRunState,
	selectLatestRunEvents,
} from "./stream";

export type { ReviewPanelProps };

const POLL_INTERVAL_MS = 700;
const ACTION_POLL_INTERVAL_MS = 5_000;
const ACTIVE_KEY_PREFIX = "dramaticer.assistant.active";

export interface AssistantSummary {
	readonly running: boolean;
	readonly failed: boolean;
	readonly pendingActions: number;
	readonly conversationId: string | null;
}

export const EMPTY_ASSISTANT_SUMMARY: AssistantSummary = {
	running: false,
	failed: false,
	pendingActions: 0,
	conversationId: null,
};

export interface PendingAssistantPrompt {
	readonly seq: number;
	readonly text: string;
}

export function isPendingPromptReadyToDispatch(input: {
	readonly open: boolean;
	readonly isHydrated: boolean;
	readonly conversationsLoaded: boolean;
	readonly listActiveId: string | null;
	readonly activeConversationId: string | null;
	readonly detailError: unknown;
}): boolean {
	if (!input.open || !input.isHydrated || !input.conversationsLoaded) {
		return false;
	}
	if (input.listActiveId === null) return true;
	return (
		input.activeConversationId === input.listActiveId ||
		input.detailError !== null
	);
}

export function resolvePendingPromptTargetId(input: {
	readonly activeConversationId: string | null;
	readonly listActiveId: string | null;
	readonly conversations: readonly AssistantConversationView[];
}): string | null {
	if (input.activeConversationId !== null) return input.activeConversationId;
	if (
		input.listActiveId !== null &&
		input.conversations.some((item) => item.id === input.listActiveId)
	) {
		return input.listActiveId;
	}
	return input.conversations[0]?.id ?? null;
}

export function shouldSkipConversationLoadEffect(input: {
	readonly conversationId: string;
	readonly inFlightPromptConvId: string | null;
}): boolean {
	return input.inFlightPromptConvId === input.conversationId;
}

export function shouldDiscardConversationLoadResult(input: {
	readonly cancelled: boolean;
	readonly conversationId: string;
	readonly sendGenAtStart: number;
	readonly currentSendGen: number;
	readonly activeSendConvId: string | null;
	readonly inFlightPromptConvId: string | null;
}): boolean {
	return (
		input.cancelled ||
		input.sendGenAtStart !== input.currentSendGen ||
		input.activeSendConvId === input.conversationId ||
		input.inFlightPromptConvId === input.conversationId
	);
}

export interface AssistantDrawerProps {
	readonly storyId: string;
	readonly open: boolean;
	readonly onClose: () => void;
	readonly onSummaryChange: (summary: AssistantSummary) => void;
	readonly pendingPrompt?: PendingAssistantPrompt | null;
	readonly onPendingPromptConsumed?: (seq: number) => void;
}

/** 故事页右侧的助手抽屉；关闭后组件仍然挂载，运行中的事件继续进入状态。 */
export function AssistantDrawer({
	storyId,
	open,
	onClose,
	onSummaryChange,
	pendingPrompt = null,
	onPendingPromptConsumed,
}: AssistantDrawerProps) {
	const toast = useToast();
	const [skills, setSkills] = useState<readonly AssistantSkillView[]>([]);
	const [models, setModels] = useState<readonly ModelView[]>([]);
	const [list, setList] = useState<ConversationListState>(
		createConversationListState,
	);
	const activeIdRef = useRef<string | null>(null);
	activeIdRef.current = list.activeId;
	const [query, setQuery] = useState("");
	const [listLoading, setListLoading] = useState(false);
	const [conversationsLoaded, setConversationsLoaded] = useState(false);
	const [listError, setListError] = useState<unknown>(null);
	const dispatchedPromptSeqRef = useRef<number | null>(null);
	const inFlightPromptConvIdRef = useRef<string | null>(null);
	const activeSendConvIdRef = useRef<string | null>(null);
	const sendGenerationRef = useRef(0);
	const [detail, setDetail] = useState<AssistantConversationDetailView | null>(
		null,
	);
	const [status, setStatus] = useState<AssistantConversationStatusView | null>(
		null,
	);
	const [messages, setMessages] = useState<readonly AssistantMessageView[]>([]);
	const [run, setRun] = useState<AssistantRunState>(createAssistantRunState);
	const [input, setInput] = useState("");
	const [streaming, setStreaming] = useState(false);
	const [error, setError] = useState<unknown>(null);
	const [busy, setBusy] = useState(false);
	const [mobileConvMenuOpen, setMobileConvMenuOpen] = useState(false);
	const [mobileRenaming, setMobileRenaming] = useState(false);
	const [mobileRenameValue, setMobileRenameValue] = useState("");
	const [mobileConfirmDelete, setMobileConfirmDelete] = useState(false);
	const [pendingActions, setPendingActions] = useState(0);
	const [view, setView] = useState<"chat" | "review">("chat");
	const [reviewActions, setReviewActions] = useState<
		readonly AssistantActionView[]
	>([]);
	const [reviewCards, setReviewCards] = useState<readonly LedgerChangeCard[]>(
		[],
	);
	const [reviewConversations, setReviewConversations] = useState<
		readonly AssistantConversationView[]
	>([]);
	const [reviewFilter, setReviewFilter] = useState(REVIEW_FILTER_ALL);
	const [reviewBusyId, setReviewBusyId] = useState<string | null>(null);
	const [reviewBatchBusy, setReviewBatchBusy] = useState(false);
	const [reviewError, setReviewError] = useState<{
		readonly id: string;
		readonly message: string;
	} | null>(null);
	const lastPromptRef = useRef<string | null>(null);
	const runRef = useRef(run);
	runRef.current = run;
	const queryRef = useRef(query);
	queryRef.current = query;
	const closeButtonRef = useRef<HTMLButtonElement | null>(null);

	useEffect(() => {
		if (open) closeButtonRef.current?.focus();
	}, [open]);

	const active = detail?.conversation ?? null;

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事或会话时收起移动端菜单与重命名状态
	useEffect(() => {
		setMobileConvMenuOpen(false);
		setMobileRenaming(false);
		setMobileConfirmDelete(false);
	}, [storyId, active?.id]);

	useEffect(() => {
		if (!mobileConvMenuOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (isImeComposing(event) || event.defaultPrevented) return;
			if (event.key === "Escape") {
				event.preventDefault();
				event.stopPropagation();
				setMobileConvMenuOpen(false);
				setMobileConfirmDelete(false);
			}
		};
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target as HTMLElement | null;
			if (
				target !== null &&
				target.closest(".assistant-mobile-conv-menu") === null
			) {
				setMobileConvMenuOpen(false);
				setMobileConfirmDelete(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("pointerdown", onPointerDown);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("pointerdown", onPointerDown);
		};
	}, [mobileConvMenuOpen]);

	const loadConversations = useCallback(
		async (search: string): Promise<void> => {
			setListLoading(true);
			try {
				const view = await assistantApi.listConversations({
					storyId,
					query: search.trim().length === 0 ? undefined : search.trim(),
					limit: 50,
				});
				setList((previous) => {
					const next = applyConversationList(previous, view);
					if (next.activeId !== null) return next;
					const first = next.conversations[0];
					return first === undefined
						? next
						: selectConversation(next, first.id);
				});
				setListError(null);
			} catch (value) {
				setListError(value);
			} finally {
				setListLoading(false);
				setConversationsLoaded(true);
			}
		},
		[storyId],
	);

	const refreshPendingActions = useCallback(async (): Promise<void> => {
		try {
			const [actionView, proposalView] = await Promise.all([
				assistantApi.listActions({
					storyId,
					status: "pending",
					limit: 100,
				}),
				assistantApi.listProposals(storyId, "pending"),
			]);
			setReviewActions(actionView.actions);
			setReviewCards(proposalView.proposals);
			setPendingActions(
				actionView.actions.length + proposalView.proposals.length,
			);
		} catch (value) {
			setListError(value);
		}
	}, [storyId]);

	const [hydratedStoryId, setHydratedStoryId] = useState<string | null>(() =>
		open ? storyId : null,
	);
	useEffect(() => {
		if (open) setHydratedStoryId(storyId);
	}, [open, storyId]);
	const isHydrated = open || hydratedStoryId === storyId;

	// biome-ignore lint/correctness/useExhaustiveDependencies: 切换故事时复位局部对话与审查状态
	useEffect(() => {
		setList(createConversationListState());
		setConversationsLoaded(false);
		dispatchedPromptSeqRef.current = null;
		inFlightPromptConvIdRef.current = null;
		activeSendConvIdRef.current = null;
		sendGenerationRef.current += 1;
		setDetail(null);
		setStatus(null);
		setMessages([]);
		setRun(createAssistantRunState());
		setInput("");
		setError(null);
		setQuery("");
		setView("chat");
		setReviewFilter(REVIEW_FILTER_ALL);
		setReviewActions([]);
		setReviewCards([]);
		setReviewConversations([]);
		setReviewBusyId(null);
		setReviewBatchBusy(false);
		setReviewError(null);
		setPendingActions(0);
		lastPromptRef.current = null;
	}, [storyId]);

	useEffect(() => {
		if (!isHydrated) return;
		let cancelled = false;
		const stored = readStoredConversation(storyId);
		if (stored !== null) {
			setList((previous) => selectConversation(previous, stored));
		}
		void assistantApi.listSkills().then(
			(view) => {
				if (!cancelled) setSkills(view.skills);
			},
			(value: unknown) => {
				if (!cancelled) setListError(value);
			},
		);
		void assistantApi.getChannels().then(
			(view) => {
				if (!cancelled) setModels(view.models);
			},
			() => {
				if (!cancelled) setModels([]);
			},
		);
		void loadConversations("");
		void refreshPendingActions();
		void assistantApi.listConversations({ storyId, limit: 100 }).then(
			(view) => {
				if (!cancelled) setReviewConversations(view.conversations);
			},
			() => {
				if (!cancelled) setReviewConversations([]);
			},
		);
		return () => {
			cancelled = true;
		};
	}, [storyId, isHydrated, loadConversations, refreshPendingActions]);

	useEffect(() => {
		if (list.activeId === null) {
			localStorage.removeItem(activeKey(storyId));
			return;
		}
		localStorage.setItem(activeKey(storyId), list.activeId);
	}, [storyId, list.activeId]);

	useEffect(() => {
		const id = list.activeId;
		if (id === null) return;
		if (
			shouldSkipConversationLoadEffect({
				conversationId: id,
				inFlightPromptConvId: inFlightPromptConvIdRef.current,
			})
		) {
			return;
		}
		if (
			inFlightPromptConvIdRef.current !== null &&
			inFlightPromptConvIdRef.current !== id
		) {
			inFlightPromptConvIdRef.current = null;
		}
		const sendGenAtStart = sendGenerationRef.current;
		let cancelled = false;
		setDetail(null);
		setStatus(null);
		setMessages([]);
		setRun(createAssistantRunState());
		setError(null);
		void (async () => {
			try {
				const [detailView, statusView, eventsView] = await Promise.all([
					assistantApi.getConversation(id),
					assistantApi.getStatus(id),
					assistantApi.listEvents(id, 0),
				]);
				if (
					shouldDiscardConversationLoadResult({
						cancelled,
						conversationId: id,
						sendGenAtStart,
						currentSendGen: sendGenerationRef.current,
						activeSendConvId: activeSendConvIdRef.current,
						inFlightPromptConvId: inFlightPromptConvIdRef.current,
					})
				) {
					return;
				}
				const latest = selectLatestRunEvents(eventsView.events);
				const restored = applyPersistedAssistantEvents(
					createAssistantRunState(),
					latest,
				);
				setDetail(detailView);
				setMessages(detailView.messages);
				setStatus(statusView);
				setRun({
					...restored,
					lastSeq: Math.max(restored.lastSeq, statusView.lastEventSeq),
				});
			} catch (value) {
				if (
					!shouldDiscardConversationLoadResult({
						cancelled,
						conversationId: id,
						sendGenAtStart,
						currentSendGen: sendGenerationRef.current,
						activeSendConvId: activeSendConvIdRef.current,
						inFlightPromptConvId: inFlightPromptConvIdRef.current,
					})
				) {
					setError(value);
				}
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [list.activeId]);

	// 关闭抽屉或刷新后重新接管运行：按 `after` 续读事件，不重复应用正文。
	useEffect(() => {
		const id = list.activeId;
		if (id === null || status?.status !== "running" || streaming) return;
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const tick = async (): Promise<void> => {
			try {
				const [statusView, eventsView] = await Promise.all([
					assistantApi.getStatus(id),
					assistantApi.listEvents(id, runRef.current.lastSeq),
				]);
				if (cancelled) return;
				setRun((previous) => {
					const next = applyPersistedAssistantEvents(
						previous,
						eventsView.events,
					);
					return {
						...next,
						lastSeq: Math.max(next.lastSeq, eventsView.lastSeq),
					};
				});
				if (statusView.status !== "running") {
					const detailView = await assistantApi.getConversation(id);
					setDetail(detailView);
					setMessages(detailView.messages);
					setRun(createAssistantRunState(statusView.lastEventSeq));
					setStatus(statusView);
					void loadConversations(queryRef.current);
					void refreshPendingActions();
					return;
				}
				setStatus(statusView);
			} catch (value) {
				if (!cancelled) setError(value);
			}
			if (!cancelled) timer = setTimeout(() => void tick(), POLL_INTERVAL_MS);
		};
		timer = setTimeout(() => void tick(), POLL_INTERVAL_MS);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [
		list.activeId,
		status?.status,
		streaming,
		loadConversations,
		refreshPendingActions,
	]);

	const running = streaming || status?.status === "running";
	const failed =
		status?.status === "failed" ||
		status?.status === "interrupted" ||
		(run.error !== null && status?.status !== "cancelled");

	// 待确认动作数量供右下角标记使用；仅在抽屉打开或助手运行中轮询，收起且空闲时不空转。
	useEffect(() => {
		if (!open && !running) return;
		let cancelled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const schedule = () => {
			if (cancelled) return;
			timer = setTimeout(() => void tick(), ACTION_POLL_INTERVAL_MS);
		};
		const tick = async (): Promise<void> => {
			if (typeof document === "undefined" || !document.hidden) {
				await refreshPendingActions();
			}
			schedule();
		};
		if (open) {
			void refreshPendingActions();
		}
		schedule();
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [open, running, refreshPendingActions]);

	useEffect(() => {
		onSummaryChange({
			running,
			failed,
			pendingActions,
			conversationId: list.activeId,
		});
	}, [onSummaryChange, running, failed, pendingActions, list.activeId]);

	const reloadConversation = useCallback(async (id: string): Promise<void> => {
		try {
			const [detailView, statusView] = await Promise.all([
				assistantApi.getConversation(id),
				assistantApi.getStatus(id),
			]);
			setDetail(detailView);
			setMessages(detailView.messages);
			setStatus(statusView);
			setRun(createAssistantRunState(statusView.lastEventSeq));
		} catch (value) {
			setError(value);
		}
	}, []);

	const createConversation = async (): Promise<void> => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			const conversation = await assistantApi.createConversation({
				storyId,
				...ASSISTANT_CONVERSATION_DEFAULTS,
			});
			setList((previous) => upsertConversation(previous, conversation));
			setQuery("");
			await loadConversations("");
		} catch (value) {
			setError(value);
		} finally {
			setBusy(false);
		}
	};

	const updateConversation = async (
		patch: UpdateAssistantConversationRequest,
	): Promise<void> => {
		if (active === null || busy) return;
		setBusy(true);
		setError(null);
		try {
			const updated = await assistantApi.updateConversation(active.id, patch);
			setList((previous) => patchConversation(previous, updated));
			setDetail((previous) =>
				previous === null ? previous : { ...previous, conversation: updated },
			);
		} catch (value) {
			setError(value);
		} finally {
			setBusy(false);
		}
	};

	const renameConversation = async (
		id: string,
		title: string,
	): Promise<void> => {
		if (busy) return;
		setBusy(true);
		setError(null);
		try {
			const updated = await assistantApi.updateConversation(id, { title });
			setList((previous) => patchConversation(previous, updated));
			setDetail((previous) =>
				previous !== null && previous.conversation.id === id
					? { ...previous, conversation: updated }
					: previous,
			);
		} catch (value) {
			setError(value);
		} finally {
			setBusy(false);
		}
	};

	const deleteConversation = async (id: string): Promise<boolean> => {
		if (busy) return false;
		setBusy(true);
		setError(null);
		try {
			await assistantApi.deleteConversation(id);
			setList((previous) => removeConversation(previous, id));
			if (detail?.conversation.id === id) {
				setDetail(null);
				setStatus(null);
				setMessages([]);
				setRun(createAssistantRunState());
			}
			await loadConversations(queryRef.current);
			return true;
		} catch (value) {
			setError(value);
			return false;
		} finally {
			setBusy(false);
		}
	};

	const sendMessage = async (
		overrideText?: string,
		overrideTargetId?: string,
	): Promise<void> => {
		const targetId = overrideTargetId ?? active?.id ?? null;
		if (targetId === null || streaming || status?.status === "running") return;
		const text = (overrideText ?? input).trim();
		if (text.length === 0) return;
		lastPromptRef.current = text;
		sendGenerationRef.current += 1;
		activeSendConvIdRef.current = targetId;
		if (overrideText === undefined) setInput("");
		setError(null);
		setStreaming(true);
		setRun(createAssistantRunState(runRef.current.lastSeq));
		setStatus((previous) =>
			previous === null
				? {
						conversationId: targetId,
						status: "running",
						lastEventSeq: 0,
						updatedAt: new Date().toISOString(),
						lastMessageAt: null,
					}
				: { ...previous, status: "running" },
		);
		setMessages((previous) => [
			...previous,
			{
				conversationId: targetId,
				ordinal: (previous.at(-1)?.ordinal ?? 0) + 1,
				role: "user",
				text,
				toolName: null,
				toolResult: null,
				usage: null,
				createdAt: new Date().toISOString(),
			},
		]);
		let receivedEvent = false;
		try {
			for await (const event of assistantApi.streamMessage(targetId, text)) {
				receivedEvent = true;
				if (activeIdRef.current !== targetId) continue;
				setRun((previous) => applyAssistantSseEvent(previous, event));
				if (event.event === "assistant.error") {
					setError(new Error(event.data.message));
				}
			}
		} catch (value) {
			if (activeIdRef.current === targetId) {
				setError(value);
				if (!receivedEvent && overrideText === undefined) setInput(text);
			}
		} finally {
			if (activeSendConvIdRef.current === targetId) {
				activeSendConvIdRef.current = null;
			}
			setStreaming(false);
			if (activeIdRef.current === targetId) {
				await reloadConversation(targetId);
			}
			await loadConversations(queryRef.current);
			await refreshPendingActions();
		}
	};

	const lastRetryPrompt = useMemo(() => {
		for (let i = messages.length - 1; i >= 0; i -= 1) {
			const msg = messages[i];
			if (msg?.role === "user" && msg.text.trim().length > 0) {
				return msg.text.trim();
			}
		}
		return lastPromptRef.current;
	}, [messages]);

	const retryLastMessage = async (): Promise<void> => {
		if (lastRetryPrompt === null) return;
		await sendMessage(lastRetryPrompt);
	};

	const sendMessageRef = useRef(sendMessage);
	sendMessageRef.current = sendMessage;

	useEffect(() => {
		if (
			!isPendingPromptReadyToDispatch({
				open,
				isHydrated,
				conversationsLoaded,
				listActiveId: list.activeId,
				activeConversationId: active?.id ?? null,
				detailError: error,
			})
		) {
			return;
		}
		if (pendingPrompt === null || pendingPrompt === undefined) return;
		if (dispatchedPromptSeqRef.current === pendingPrompt.seq) return;
		dispatchedPromptSeqRef.current = pendingPrompt.seq;
		const text = pendingPrompt.text.trim();
		onPendingPromptConsumed?.(pendingPrompt.seq);
		if (text.length === 0) return;
		setView("chat");
		if (streaming || status?.status === "running" || busy) {
			setInput(text);
			toast("助手正在运行中，已将指令填入输入框");
			return;
		}
		const runPrompt = async () => {
			let targetId = resolvePendingPromptTargetId({
				activeConversationId: active?.id ?? null,
				listActiveId: list.activeId,
				conversations: list.conversations,
			});
			if (targetId === null) {
				try {
					const created = await assistantApi.createConversation({
						storyId,
						...ASSISTANT_CONVERSATION_DEFAULTS,
					});
					inFlightPromptConvIdRef.current = created.id;
					activeIdRef.current = created.id;
					setDetail({
						conversation: created,
						messages: [],
						compaction: null,
						context: {
							used: 0,
							budget: created.contextBudget,
							percent: 0,
							parts: [],
						},
					});
					setList((previous) => upsertConversation(previous, created));
					targetId = created.id;
				} catch (value) {
					inFlightPromptConvIdRef.current = null;
					setError(value);
					setInput(text);
					return;
				}
			} else {
				inFlightPromptConvIdRef.current = targetId;
				activeIdRef.current = targetId;
				if (list.activeId !== targetId) {
					setList((previous) => selectConversation(previous, targetId));
				}
			}
			try {
				await sendMessageRef.current(text, targetId);
			} finally {
				if (inFlightPromptConvIdRef.current === targetId) {
					inFlightPromptConvIdRef.current = null;
				}
			}
		};
		void runPrompt();
	}, [
		open,
		isHydrated,
		conversationsLoaded,
		pendingPrompt,
		list.activeId,
		active?.id,
		error,
		list.conversations,
		streaming,
		status?.status,
		busy,
		storyId,
		onPendingPromptConsumed,
		toast,
	]);

	const cancelRun = async (): Promise<void> => {
		if (active === null) return;
		setError(null);
		try {
			await assistantApi.cancel(active.id);
		} catch (value) {
			setError(value);
		} finally {
			await reloadConversation(active.id);
		}
	};

	const compactContext = async (instructions: string): Promise<boolean> => {
		if (active === null || busy || running) return false;
		setBusy(true);
		setError(null);
		try {
			const trimmed = instructions.trim();
			await assistantApi.compactConversation(
				active.id,
				trimmed.length === 0 ? {} : { instructions: trimmed },
			);
			await reloadConversation(active.id);
			return true;
		} catch (value) {
			setError(value);
			return false;
		} finally {
			setBusy(false);
		}
	};

	const reviewConversationList = useMemo(() => {
		const byId = new Map(
			reviewConversations.map((conversation) => [
				conversation.id,
				conversation,
			]),
		);
		for (const conversation of list.conversations) {
			byId.set(conversation.id, conversation);
		}
		return [...byId.values()];
	}, [reviewConversations, list.conversations]);

	const approveReviewAction = async (id: string): Promise<void> => {
		if (reviewBusyId !== null || reviewBatchBusy) return;
		setReviewBusyId(id);
		setReviewError(null);
		try {
			await assistantApi.approveAction(id);
			await refreshPendingActions();
			emitStoryMutated(storyId);
			toast("已批准修改，相关页面已自动刷新");
		} catch (value) {
			setReviewError({ id, message: errorMessage(value) });
		} finally {
			setReviewBusyId(null);
		}
	};

	const rejectReviewAction = async (
		id: string,
		reason: string,
	): Promise<void> => {
		if (reviewBusyId !== null || reviewBatchBusy) return;
		setReviewBusyId(id);
		setReviewError(null);
		try {
			await assistantApi.rejectAction(id, reason);
			await refreshPendingActions();
			toast("已驳回该项建议");
		} catch (value) {
			setReviewError({ id, message: errorMessage(value) });
		} finally {
			setReviewBusyId(null);
		}
	};

	const decideReviewCard = async (
		id: string,
		action: "approve" | "reject",
	): Promise<void> => {
		if (reviewBusyId !== null || reviewBatchBusy) return;
		setReviewBusyId(id);
		setReviewError(null);
		try {
			await assistantApi.decideProposal(id, action);
			await refreshPendingActions();
			if (action === "approve") {
				emitStoryMutated(storyId);
				toast("已采纳记忆变更，相关页面已刷新");
			} else {
				toast("已忽略该记忆变更");
			}
		} catch (value) {
			setReviewError({ id, message: errorMessage(value) });
		} finally {
			setReviewBusyId(null);
		}
	};

	const approveAllReviewItems = async (
		cardIds: readonly string[],
		actionIds: readonly string[],
	): Promise<void> => {
		if (reviewBusyId !== null || reviewBatchBusy) return;
		if (cardIds.length === 0 && actionIds.length === 0) return;
		setReviewBatchBusy(true);
		setReviewError(null);
		let approvedCount = 0;
		let failedCount = 0;
		let firstError: { readonly id: string; readonly message: string } | null =
			null;
		try {
			for (const id of cardIds) {
				setReviewBusyId(id);
				try {
					await assistantApi.decideProposal(id, "approve");
					approvedCount += 1;
				} catch (value) {
					failedCount += 1;
					if (firstError === null) {
						firstError = { id, message: errorMessage(value) };
					}
				}
			}
			for (const id of actionIds) {
				setReviewBusyId(id);
				try {
					await assistantApi.approveAction(id);
					approvedCount += 1;
				} catch (value) {
					failedCount += 1;
					if (firstError === null) {
						firstError = { id, message: errorMessage(value) };
					}
				}
			}
			await refreshPendingActions();
			if (approvedCount > 0) emitStoryMutated(storyId);
			if (firstError !== null) setReviewError(firstError);
			if (failedCount === 0) {
				toast(`已批准全部 ${approvedCount} 项修改`);
			} else if (approvedCount > 0) {
				toast(`已批准 ${approvedCount} 项，${failedCount} 项失败`);
			} else {
				toast("批准失败，请查看具体错误原因");
			}
		} finally {
			setReviewBusyId(null);
			setReviewBatchBusy(false);
		}
	};

	const statusValue: AssistantConversationStatus =
		status?.status ?? active?.status ?? "idle";

	return (
		<>
			{open ? (
				// biome-ignore lint/a11y/useKeyWithClickEvents: Esc 在窗口上处理
				<div className="assistant-scrim" aria-hidden="true" onClick={onClose} />
			) : null}
			<aside
				className="assistant-drawer"
				role={open ? "dialog" : undefined}
				aria-modal={open ? "true" : undefined}
				aria-label="应用内助手"
				aria-hidden={!open}
				hidden={!open}
			>
				<header className="assistant-head">
					<h2>助手</h2>
					<div
						className="assistant-view-tabs"
						role="tablist"
						aria-label="助手视图"
					>
						<button
							type="button"
							role="tab"
							aria-selected={view === "chat"}
							className={view === "chat" ? "active" : undefined}
							onClick={() => setView("chat")}
						>
							对话
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={view === "review"}
							className={view === "review" ? "active" : undefined}
							onClick={() => setView("review")}
						>
							待确认{pendingActions === 0 ? "" : `（${pendingActions}）`}
						</button>
					</div>
					<button
						ref={closeButtonRef}
						type="button"
						className="assistant-close"
						onClick={onClose}
						aria-label="关闭助手"
					>
						✕
					</button>
				</header>
				<ErrorNotice error={error} />
				{view === "chat" ? (
					<div className="assistant-mobile-conv-bar" aria-label="切换助手会话">
						<select
							aria-label="切换助手会话"
							value={list.activeId ?? ""}
							disabled={busy || list.conversations.length === 0}
							onChange={(event) => {
								const nextId = event.target.value;
								if (nextId.length === 0) return;
								setList((previous) => selectConversation(previous, nextId));
							}}
						>
							{list.conversations.length === 0 ? (
								<option value="">暂无会话</option>
							) : (
								list.conversations.map((conversation) => {
									const sName =
										skills.find((item) => item.id === conversation.skill)
											?.name ?? conversation.skill;
									return (
										<option key={conversation.id} value={conversation.id}>
											{conversation.title}（{sName}）
										</option>
									);
								})
							)}
						</select>
						<button
							type="button"
							className="btn ghost sm"
							disabled={busy}
							onClick={() => {
								void createConversation();
							}}
						>
							＋ 新建
						</button>
						{active !== null ? (
							<div className="headmenu assistant-mobile-conv-menu">
								<button
									type="button"
									className="btn ghost sm"
									aria-label="当前会话操作"
									aria-haspopup="menu"
									aria-expanded={mobileConvMenuOpen}
									disabled={busy}
									onClick={() => {
										setMobileConvMenuOpen((value) => {
											if (value) setMobileConfirmDelete(false);
											return !value;
										});
									}}
								>
									⋯
								</button>
								{mobileConvMenuOpen ? (
									<div
										className="pushmenu"
										role="menu"
										aria-label="当前会话操作"
									>
										<button
											type="button"
											role="menuitem"
											onClick={() => {
												setMobileConvMenuOpen(false);
												setMobileConfirmDelete(false);
												setMobileRenameValue(active.title);
												setMobileRenaming(true);
											}}
										>
											重命名会话
										</button>
										{mobileConfirmDelete ? (
											<div
												className="headmenu-confirm"
												aria-label="确认删除当前会话"
											>
												<button
													type="button"
													role="menuitem"
													onClick={() => setMobileConfirmDelete(false)}
												>
													取消
												</button>
												<button
													type="button"
													role="menuitem"
													className="danger"
													disabled={busy}
													onClick={() => {
														setMobileConvMenuOpen(false);
														setMobileConfirmDelete(false);
														void deleteConversation(active.id);
													}}
												>
													确认删除
												</button>
											</div>
										) : (
											<button
												type="button"
												role="menuitem"
												className="danger"
												onClick={() => setMobileConfirmDelete(true)}
											>
												删除会话
											</button>
										)}
									</div>
								) : null}
							</div>
						) : null}
						{active !== null && mobileRenaming ? (
							<form
								className="assistant-rename"
								onSubmit={(event) => {
									event.preventDefault();
									const trimmed = mobileRenameValue.trim();
									if (trimmed.length === 0) return;
									setMobileRenaming(false);
									void renameConversation(active.id, trimmed);
								}}
							>
								<input
									type="text"
									aria-label="重命名当前会话"
									value={mobileRenameValue}
									onChange={(event) => setMobileRenameValue(event.target.value)}
									onKeyDown={(event) => {
										if (isImeComposing(event)) return;
										if (event.key === "Escape") {
											event.preventDefault();
											event.stopPropagation();
											setMobileRenaming(false);
										}
									}}
								/>
								<button
									type="submit"
									disabled={busy || mobileRenameValue.trim().length === 0}
								>
									保存
								</button>
								<button type="button" onClick={() => setMobileRenaming(false)}>
									取消
								</button>
							</form>
						) : null}
					</div>
				) : null}
				<div className="assistant-body" data-view={view}>
					<AssistantConversationList
						storyId={storyId}
						list={list}
						skills={skills}
						query={query}
						listLoading={listLoading}
						listError={listError}
						busy={busy}
						onSearch={(searchText) => {
							setQuery(searchText);
							void loadConversations(searchText);
						}}
						onClearSearch={() => {
							setQuery("");
							void loadConversations("");
						}}
						onCreate={createConversation}
						onSelect={(id) =>
							setList((previous) => selectConversation(previous, id))
						}
						onRename={renameConversation}
						onDelete={deleteConversation}
					/>
					{view === "review" ? (
						<AssistantReviewPanel
							actions={reviewActions}
							cards={reviewCards}
							conversations={reviewConversationList}
							filter={reviewFilter}
							onFilterChange={setReviewFilter}
							busyId={reviewBusyId}
							batchBusy={reviewBatchBusy}
							error={reviewError}
							onApproveAction={(id) => void approveReviewAction(id)}
							onRejectAction={(id, reason) =>
								void rejectReviewAction(id, reason)
							}
							onApproveCard={(id) => void decideReviewCard(id, "approve")}
							onRejectCard={(id) => void decideReviewCard(id, "reject")}
							onApproveAll={(cardIds, actionIds) =>
								void approveAllReviewItems(cardIds, actionIds)
							}
						/>
					) : (
						<AssistantChatPane
							active={active}
							detail={detail}
							messages={messages}
							run={run}
							skills={skills}
							models={models}
							statusValue={statusValue}
							running={running}
							streaming={streaming}
							busy={busy}
							input={input}
							canRetry={lastRetryPrompt !== null}
							onInputChange={setInput}
							onCreateConversation={createConversation}
							onUpdateConversation={updateConversation}
							onCancelRun={cancelRun}
							onCompactContext={compactContext}
							onSendMessage={() => sendMessage()}
							onRetryLast={retryLastMessage}
						/>
					)}
				</div>
			</aside>
		</>
	);
}

function activeKey(storyId: string): string {
	return `${ACTIVE_KEY_PREFIX}.${storyId}`;
}

function readStoredConversation(storyId: string): string | null {
	try {
		const value = localStorage.getItem(activeKey(storyId));
		return value === null || value.length === 0 ? null : value;
	} catch {
		return null;
	}
}
