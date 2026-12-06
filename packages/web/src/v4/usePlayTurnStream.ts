import type { RerollReason } from "@dramaticer/core";
import type {
	SseEvent,
	StoryPath,
	TurnCompletedPayload,
} from "@dramaticer/protocol";
import { useEffect, useRef, useState } from "react";
import {
	api,
	isAbortError,
	isCasConflictApiError,
	isNoChannelApiError,
} from "../api";
import type { OnceOverrides } from "./once";
import type { Mode, Step, Streaming } from "./play-session-types";
import { stage } from "./stage";
import { errorText, useToast } from "./ui";

export function usePlayTurnStream({
	storyId,
	mode,
	once,
	setOnce,
	text,
	setText,
	lastAssistantId,
	getLastNode,
	casGuard,
	onStartTurn,
	onRefresh,
	onSettledRefresh,
	onTurnCompleted,
}: {
	readonly storyId: string;
	readonly mode: Mode;
	readonly once: OnceOverrides;
	readonly setOnce: (next: OnceOverrides) => void;
	readonly text: string;
	readonly setText: (next: string) => void;
	readonly lastAssistantId: string | undefined;
	readonly getLastNode?: () => StoryPath["nodes"][number] | undefined;
	readonly casGuard: () => {
		readonly expectedHeadId?: string | null;
		readonly expectedRevision?: number;
	};
	readonly onStartTurn: () => void;
	readonly onRefresh: () => void;
	readonly onSettledRefresh: () => void;
	readonly onTurnCompleted?: (payload: TurnCompletedPayload) => void;
}) {
	const toast = useToast();
	const [streaming, setStreaming] = useState<Streaming | null>(null);
	const abort = useRef<AbortController | null>(null);
	const steeringRef = useRef(false);
	const mountedRef = useRef(true);
	const bgTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
	const sendRef = useRef<
		(
			message: string,
			push: Step | null,
			extra?: {
				readonly oocDirective?: string;
				readonly turnKind?: "normal" | "director_cue";
				readonly restoreText?: string;
			},
		) => void
	>(() => {});
	const rerollRef = useRef<
		(reason: RerollReason | null, label: string) => void
	>(() => {});
	const retryNodeRef = useRef<(userNodeId: string) => void>(() => {});

	// 写作期间背景的潮水涨起来、灯塔转得更快、顶上细线亮起；报错或离开页面时恢复。
	const busy = streaming !== null && streaming.error === null;
	useEffect(() => {
		const root = document.documentElement;
		if (!busy) delete root.dataset.writing;
		else root.dataset.writing = "";
		stage.setWriting(busy);
		return () => {
			delete root.dataset.writing;
			stage.setWriting(false);
		};
	}, [busy]);

	useEffect(() => {
		mountedRef.current = true;
		return () => {
			mountedRef.current = false;
			abort.current?.abort();
			abort.current = null;
			for (const timer of bgTimers.current) clearTimeout(timer);
			bgTimers.current = [];
		};
	}, []);

	const consume = async (
		events: AsyncGenerator<SseEvent>,
		initial: Streaming,
		restoreDraft?: () => void,
		retry?: () => void,
	): Promise<boolean> => {
		setStreaming(initial);
		onStartTurn();
		let state = initial;
		let started = false;
		const update = (patch: Partial<Streaming>) => {
			if (!mountedRef.current) return;
			state = { ...state, ...patch };
			setStreaming(state);
		};
		try {
			for await (const event of events) {
				if (!mountedRef.current) return false;
				switch (event.event) {
					case "turn.started":
						started = true;
						update({ runId: event.data.runId });
						break;
					case "thinking.delta":
						started = true;
						update({ thinking: (state.thinking ?? "") + event.data.delta });
						break;
					case "text.delta":
						started = true;
						update({ text: state.text + event.data.delta });
						break;
					case "blocks.replace":
						started = true;
						update({ blocks: event.data.blocks });
						break;
					case "draft.replace":
						started = true;
						update({ text: event.data.text, blocks: null });
						break;
					case "turn.progress":
						if (!state.stages.includes(event.data.phase)) {
							update({ stages: [...state.stages, event.data.phase] });
						}
						if (
							event.data.detail !== "" &&
							!state.checks.includes(event.data.detail)
						) {
							update({
								checks: [...state.checks, event.data.detail].slice(-8),
							});
						}
						break;
					case "turn.steering": {
						const note = `追加指令：${event.data.text}`;
						if (!state.checks.includes(note)) {
							update({
								checks: [...state.checks, note].slice(-8),
							});
						}
						break;
					}
					case "turn.completed":
						onTurnCompleted?.(event.data);
						break;
					default:
						break;
				}
			}
		} catch (error) {
			abort.current = null;
			if (!mountedRef.current) return false;
			if (isAbortError(error)) {
				setStreaming(null);
				if (!started && state.text === "") restoreDraft?.();
				toast("已停止生成");
				onRefresh();
				return false;
			}
			if (isCasConflictApiError(error)) {
				setStreaming(null);
				if (!started && state.text === "") restoreDraft?.();
				toast("分支版本已变化，已自动刷新最新分支");
				onRefresh();
				return false;
			}
			if (!started && state.text === "") restoreDraft?.();
			update({
				error: errorText(error),
				noChannel: isNoChannelApiError(error),
				...(retry === undefined ? {} : { retry }),
			});
			onRefresh();
			return false;
		}
		abort.current = null;
		if (!mountedRef.current) return false;
		if (state.error === null) {
			setStreaming(null);
			for (const timer of bgTimers.current) clearTimeout(timer);
			bgTimers.current = [
				setTimeout(onSettledRefresh, 3_000),
				setTimeout(onSettledRefresh, 9_000),
			];
		}
		onRefresh();
		return state.error === null;
	};

	const send = (
		message: string,
		push: Step | null,
		extra?: {
			readonly oocDirective?: string;
			readonly turnKind?: "normal" | "director_cue";
			readonly restoreText?: string;
		},
	) => {
		if (streaming !== null && streaming.error === null) return;
		const controller = new AbortController();
		abort.current = controller;
		stage.pulse(push === null ? 0.8 : 1.3);
		const prevOnce = once;
		setOnce({});
		const oocDirective = extra?.oocDirective?.trim();
		const turnKind = extra?.turnKind;
		const restoreDraft = () => {
			if (extra?.restoreText !== undefined && extra.restoreText !== "") {
				setText(extra.restoreText);
			}
			if (Object.keys(prevOnce).length > 0) {
				setOnce(prevOnce);
			}
		};
		const retry = () => {
			setStreaming(null);
			const tail = getLastNode?.();
			const expected = message.trim();
			if (
				tail !== undefined &&
				tail.role === "user" &&
				(tail.raw.trim() === expected ||
					(tail.oocDirective?.trim() ?? "") === expected)
			) {
				retryNodeRef.current(tail.id);
				return;
			}
			sendRef.current(message, push, extra);
		};
		void consume(
			api.streamTurn(
				storyId,
				{
					text: message,
					mode,
					...(push === null ? {} : { push }),
					...(turnKind === undefined ? {} : { turnKind }),
					...(oocDirective === undefined || oocDirective === ""
						? {}
						: { oocDirective }),
					...(Object.keys(prevOnce).length === 0 ? {} : { features: prevOnce }),
					...casGuard(),
				},
				controller.signal,
			),
			{
				mode,
				said:
					push === null
						? turnKind === "director_cue"
							? `[导演提示] ${message}`
							: message
						: null,
				rawSaid: push === null ? message : null,
				pushLabel:
					push === null
						? null
						: `推进 · ${{ advance: "一步", quick: "一场", jump: "跳跃" }[push]}`,
				text: "",
				thinking: "",
				startedAt: Date.now(),
				blocks: null,
				stages: [],
				checks: [],
				error: null,
				runId: null,
			},
			restoreDraft,
			retry,
		);
	};

	const submit = (extra?: {
		readonly oocDirective?: string;
		readonly turnKind?: "normal" | "director_cue";
	}): boolean => {
		const message = text.trim();
		if (message === "") {
			toast("输入为空");
			return false;
		}
		if (busy) {
			if (streaming?.runId != null) {
				void steer();
				return true;
			}
			toast("正在生成中，请稍候或完成后再发送");
			return false;
		}
		setText("");
		send(message, null, { ...extra, restoreText: message });
		return true;
	};

	const reroll = (reason: RerollReason | null, label: string) => {
		if (busy || lastAssistantId === undefined) return;
		const controller = new AbortController();
		abort.current = controller;
		stage.pulse(1);
		const retry = () => {
			setStreaming(null);
			rerollRef.current(reason, label);
		};
		void consume(
			api.streamRegenerate(
				lastAssistantId,
				{
					...(reason === null ? {} : { reason }),
					...casGuard(),
				},
				controller.signal,
			),
			{
				mode,
				said: null,
				pushLabel: reason === null ? "重写" : `重写 · ${label}`,
				text: "",
				thinking: "",
				startedAt: Date.now(),
				blocks: null,
				stages: [],
				checks: [],
				error: null,
				runId: null,
			},
			undefined,
			retry,
		).then((ok) => {
			if (ok) toast("已重写");
		});
	};

	const retryNode = (userNodeId: string) => {
		if (busy) return;
		const controller = new AbortController();
		abort.current = controller;
		stage.pulse(1);
		const retry = () => {
			setStreaming(null);
			retryNodeRef.current(userNodeId);
		};
		void consume(
			api.streamRetry(userNodeId, { mode }, controller.signal),
			{
				mode,
				said: null,
				pushLabel: "生成回复",
				text: "",
				thinking: "",
				startedAt: Date.now(),
				blocks: null,
				stages: [],
				checks: [],
				error: null,
				runId: null,
			},
			undefined,
			retry,
		);
	};

	sendRef.current = send;
	rerollRef.current = reroll;
	retryNodeRef.current = retryNode;

	const steer = async () => {
		if (steeringRef.current) return;
		const message = text.trim();
		const runId = streaming?.runId ?? null;
		if (message === "" || runId === null) return;
		steeringRef.current = true;
		try {
			await api.steerTurn(storyId, runId, { text: message });
			setText("");
			toast("已追加");
		} catch (error) {
			toast(errorText(error));
		} finally {
			steeringRef.current = false;
		}
	};

	return {
		streaming,
		setStreaming,
		busy,
		abort,
		send,
		submit,
		reroll,
		retryNode,
		steer,
	};
}
