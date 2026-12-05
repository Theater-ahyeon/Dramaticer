import type { RerollReason } from "@dramaticer/core";
import type { SseEvent, TurnCompletedPayload } from "@dramaticer/protocol";
import { useEffect, useRef, useState } from "react";
import { api, isCasConflictApiError } from "../api";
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
	const bgTimers = useRef<ReturnType<typeof setTimeout>[]>([]);

	// 顶上那条细线只在真正写作时出现，空闲时不留下一条像卡住的线。
	useEffect(() => {
		const root = document.documentElement;
		if (streaming === null) delete root.dataset.writing;
		else root.dataset.writing = "";
		return () => {
			delete root.dataset.writing;
		};
	}, [streaming]);

	useEffect(
		() => () => {
			for (const timer of bgTimers.current) clearTimeout(timer);
			bgTimers.current = [];
		},
		[],
	);

	// 写作期间背景的潮水涨起来、灯塔转得更快；离开页面时恢复。
	const busy = streaming !== null && streaming.error === null;
	useEffect(() => {
		stage.setWriting(busy);
		return () => stage.setWriting(false);
	}, [busy]);

	const consume = async (
		events: AsyncGenerator<SseEvent>,
		initial: Streaming,
	): Promise<boolean> => {
		setStreaming(initial);
		onStartTurn();
		let state = initial;
		const update = (patch: Partial<Streaming>) => {
			state = { ...state, ...patch };
			setStreaming(state);
		};
		let casConflict = false;
		try {
			for await (const event of events) {
				switch (event.event) {
					case "turn.started":
						update({ runId: event.data.runId });
						break;
					case "text.delta":
						update({ text: state.text + event.data.delta });
						break;
					case "blocks.replace":
						update({ blocks: event.data.blocks });
						break;
					case "draft.replace":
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
					case "turn.error":
						if (
							event.data.code === "conflict" &&
							typeof event.data.details === "object" &&
							event.data.details !== null &&
							(event.data.details as { readonly code?: unknown }).code ===
								"CAS_CONFLICT"
						) {
							casConflict = true;
							break;
						}
						update({ error: event.data.message });
						break;
					default:
						break;
				}
			}
		} catch (error) {
			if (isCasConflictApiError(error)) {
				abort.current = null;
				setStreaming(null);
				toast("分支版本已变化，已自动刷新最新分支");
				onRefresh();
				return false;
			}
			update({ error: errorText(error) });
		}
		abort.current = null;
		if (casConflict) {
			setStreaming(null);
			toast("分支版本已变化，已自动刷新最新分支");
			onRefresh();
			return false;
		}
		if (state.error === null) {
			setStreaming(null);
			for (const timer of bgTimers.current) clearTimeout(timer);
			bgTimers.current = [
				setTimeout(onSettledRefresh, 4_000),
				setTimeout(onSettledRefresh, 12_000),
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
		},
	) => {
		if (streaming !== null && streaming.error === null) return;
		const controller = new AbortController();
		abort.current = controller;
		stage.pulse(push === null ? 0.8 : 1.3);
		setOnce({});
		const oocDirective = extra?.oocDirective?.trim();
		const turnKind = extra?.turnKind;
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
					...(Object.keys(once).length === 0 ? {} : { features: once }),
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
				pushLabel:
					push === null
						? null
						: `推进 · ${{ advance: "一步", quick: "一场", jump: "跳跃" }[push]}`,
				text: "",
				blocks: null,
				stages: [],
				checks: [],
				error: null,
				runId: null,
			},
		);
	};

	const submit = (extra?: {
		readonly oocDirective?: string;
		readonly turnKind?: "normal" | "director_cue";
	}) => {
		const message = text.trim();
		if (message === "") {
			toast("输入为空");
			return;
		}
		if (busy) {
			if (streaming?.runId != null) {
				void steer();
			} else {
				toast("正在生成中，请稍候或完成后再发送");
			}
			return;
		}
		setText("");
		send(message, null, extra);
	};

	const reroll = (reason: RerollReason | null, label: string) => {
		if (lastAssistantId === undefined) return;
		const controller = new AbortController();
		abort.current = controller;
		stage.pulse(1);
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
				blocks: null,
				stages: [],
				checks: [],
				error: null,
				runId: null,
			},
		).then((ok) => {
			if (ok) toast("已重写");
		});
	};

	const steer = async () => {
		const message = text.trim();
		const runId = streaming?.runId ?? null;
		if (message === "" || runId === null) return;
		try {
			await api.steerTurn(storyId, runId, { text: message });
			setText("");
			toast("已追加");
		} catch (error) {
			toast(errorText(error));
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
		steer,
	};
}
