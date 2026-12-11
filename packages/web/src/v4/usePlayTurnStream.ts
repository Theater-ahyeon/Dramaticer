import type { RerollReason } from "@dramaticer/core";
import type {
	ActiveTurnStatusView,
	StoryPath,
	TurnAbortResultView,
	TurnCompletedPayload,
} from "@dramaticer/protocol";
import {
	type MutableRefObject,
	useCallback,
	useEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import {
	ApiError,
	type SseEvent,
	api,
	isAbortError,
	isCasConflictApiError,
	isNoChannelApiError,
} from "../api";
import type { OnceOverrides } from "./once";
import {
	type Mode,
	STEP_LABEL,
	type Step,
	type Streaming,
} from "./play-session-types";
import { stage } from "./stage";
import { type StreamingStore, createStreamingStore } from "./streamingStore";
import { errorText, useToast } from "./ui";

export const STREAM_RECONNECT_BACKOFF_MS = [500, 1_500, 3_000, 6_000] as const;
const MAX_RECONNECT_ATTEMPTS = STREAM_RECONNECT_BACKOFF_MS.length;
const ABORT_SETTLE_TIMEOUT_MS = 2_000;
const REFRESH_SETTLE_TIMEOUT_MS = 3_000;

function waitBackoffDelay(
	ms: number,
	signal?: AbortSignal,
	onWakeReady?: (wake: () => void) => () => void,
): Promise<boolean> {
	if (signal?.aborted) return Promise.resolve(false);
	return new Promise<boolean>((resolve) => {
		let settled = false;
		let cleanupWake = () => {};
		const finish = (ok: boolean) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			cleanupWake();
			resolve(ok);
		};
		const onAbort = () => finish(false);
		const timer = setTimeout(() => finish(true), ms);
		signal?.addEventListener("abort", onAbort, { once: true });
		if (onWakeReady !== undefined) {
			cleanupWake = onWakeReady(() => finish(true));
		}
	});
}

async function waitForRefresh(
	onRefresh: () => unknown,
	timeoutMs: number,
): Promise<void> {
	let result: unknown;
	try {
		result = onRefresh();
	} catch {
		return;
	}
	if (
		result === null ||
		result === undefined ||
		typeof (result as PromiseLike<unknown>).then !== "function"
	) {
		return;
	}
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		await Promise.race([
			Promise.resolve(result).catch(() => {}),
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, timeoutMs);
			}),
		]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

export interface PlayTurnStreaming extends Streaming {
	/** 首字到达耗时（毫秒）；尚未吐出正文时为 null。 */
	readonly firstTokenMs?: number | null;
	/** 服务端流式生命周期 id（快/规划/深度回合均有，用于显式中止与断线续接）。 */
	readonly streamId?: string | null;
}

export interface PlayTurnStreamApi {
	readonly streamTurn: typeof api.streamTurn;
	readonly streamRegenerate: typeof api.streamRegenerate;
	readonly streamRetry: typeof api.streamRetry;
	readonly getActiveTurn: (storyId: string) => Promise<ActiveTurnStatusView>;
	readonly streamActiveTurn: (
		storyId: string,
		fromSeq?: number,
		signal?: AbortSignal,
	) => AsyncGenerator<SseEvent>;
	readonly abortTurn: (
		storyId: string,
		runId: string,
	) => Promise<TurnAbortResultView>;
	readonly steerTurn: typeof api.steerTurn;
}

/** 清理用于后台系统通知的正文摘要，去除结构化标签并截断至简短可读长度。 */
export function stripNotificationPreview(raw: string): string {
	const cleaned = raw
		.replace(/<(state_update|plot_note|thinking)>[\s\S]*?<\/\1>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (cleaned.length === 0) return "新回复已生成，可返回查看";
	return cleaned.length > 60 ? `${cleaned.slice(0, 60)}…` : cleaned;
}

/**
 * 页面切到后台且用户已授权浏览器通知时，在回复生成完成后发送一条简洁本地通知。
 * 绝不主动弹窗索取通知权限。
 */
export function notifyBackgroundTurnCompleted(
	storyId: string,
	rawText: string,
	env?: {
		readonly hidden?: boolean;
		readonly notificationCtor?: typeof Notification;
		readonly focusWindow?: () => void;
	},
): boolean {
	const isHidden =
		env?.hidden ?? (typeof document !== "undefined" ? document.hidden : false);
	if (!isHidden) return false;
	const Ctor =
		env?.notificationCtor ??
		(typeof Notification !== "undefined" ? Notification : undefined);
	if (Ctor === undefined || Ctor.permission !== "granted") return false;
	try {
		const notice = new Ctor("回复已生成", {
			body: stripNotificationPreview(rawText),
			tag: `dramaticer-turn-${storyId}`,
		});
		notice.onclick = () => {
			if (env?.focusWindow !== undefined) env.focusWindow();
			else if (typeof window !== "undefined") window.focus();
			notice.close();
		};
		return true;
	} catch {
		return false;
	}
}

/** 判断流式读取报错是否属于可按 `?from=<seq>` 续接的网络断连。 */
export function isRecoverableStreamDisconnect(error: unknown): boolean {
	if (isAbortError(error)) return false;
	if (error instanceof ApiError) {
		return (
			error.status === 0 &&
			error.body.code === "internal" &&
			error.body.message === "无法连接服务端"
		);
	}
	return error instanceof TypeError;
}

export interface PlayTurnStreamControllerDeps {
	readonly abortRef: MutableRefObject<AbortController | null>;
	readonly getMode: () => Mode;
	readonly getApi: () => PlayTurnStreamApi;
	readonly now: () => number;
	readonly onStreamingChange: (next: PlayTurnStreaming | null) => void;
	readonly onFirstTokenMsChange: (next: number | null) => void;
	readonly onStartTurn: () => void;
	readonly onRefresh: () => unknown;
	readonly onSettledRefresh: () => void;
	readonly onTurnCompleted?: (payload: TurnCompletedPayload) => void;
	readonly onToast: (message: string) => void;
	readonly onBackgroundNotify?: (storyId: string, rawText: string) => void;
	readonly abortSettleTimeoutMs?: number;
	readonly refreshSettleTimeoutMs?: number;
	readonly sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface StartTurnStreamOptions {
	readonly storyId: string;
	readonly initial: PlayTurnStreaming;
	readonly open: (signal: AbortSignal) => AsyncGenerator<SseEvent>;
	readonly restoreDraft?: () => void;
	readonly retry?: () => void;
}

/**
 * 与 React 解耦的游玩流式控制器（供 `usePlayTurnStream` 挂载与 Node 单测直接验证）：
 * - `detachForLeave` / `unmount` 仅断开本地 SSE 读流，绝不调用服务端 `/abort`；
 * - `abortRef.current.abort()`（点击「停下」或按 Esc）显式调用 `abortTurn(storyId, runId)`；
 * - `probeAndResume(storyId)` 在进入故事页时自动发现进行中回合，从 `from=0` 无缝续播；
 * - 实时记录 `firstTokenMs`，并在网络闪断时按 `?from=<lastSeq>` 自动续接。
 */
export function createPlayTurnStreamController(
	deps: PlayTurnStreamControllerDeps,
) {
	let mounted = true;
	let epoch = 0;
	let readerAbort: AbortController | null = null;
	let activeStreamId: string | null = null;
	let lastSeq = 0;
	let lastStoryId = "";
	let lastPreservedStreaming: PlayTurnStreaming | null = null;
	let inFlight = false;
	let explicitAbort = false;
	let abortTimer: ReturnType<typeof setTimeout> | null = null;
	let bgTimers: ReturnType<typeof setTimeout>[] = [];
	const wakeListeners = new Set<() => void>();
	const registerWake = (wake: () => void) => {
		wakeListeners.add(wake);
		return () => {
			wakeListeners.delete(wake);
		};
	};
	const triggerWakeNow = () => {
		for (const wake of [...wakeListeners]) wake();
	};
	const settleTimeoutMs = deps.abortSettleTimeoutMs ?? ABORT_SETTLE_TIMEOUT_MS;
	const refreshSettleTimeoutMs =
		deps.refreshSettleTimeoutMs ?? REFRESH_SETTLE_TIMEOUT_MS;

	const clearAbortTimer = () => {
		if (abortTimer !== null) {
			clearTimeout(abortTimer);
			abortTimer = null;
		}
	};

	const clearBgTimers = () => {
		for (const timer of bgTimers) clearTimeout(timer);
		bgTimers = [];
	};

	const detachLocalReader = () => {
		clearAbortTimer();
		readerAbort?.abort();
		readerAbort = null;
		deps.abortRef.current = null;
		activeStreamId = null;
	};

	const bindControllers = (
		runEpoch: number,
		targetStoryId: string,
		initialStreamId: string | null,
	): AbortController => {
		detachLocalReader();
		const readerController = new AbortController();
		const stopController = new AbortController();
		readerAbort = readerController;
		deps.abortRef.current = stopController;
		activeStreamId = initialStreamId;
		explicitAbort = false;
		stopController.signal.addEventListener(
			"abort",
			() => {
				if (epoch !== runEpoch) return;
				explicitAbort = true;
				const targetRunId = activeStreamId ?? "active";
				clearAbortTimer();
				abortTimer = setTimeout(() => {
					abortTimer = null;
					if (epoch === runEpoch) {
						readerController.abort();
					}
				}, settleTimeoutMs);
				void deps
					.getApi()
					.abortTurn(targetStoryId, targetRunId)
					.catch(() => {})
					.finally(() => {
						clearAbortTimer();
						if (epoch === runEpoch) {
							readerController.abort();
						}
					});
			},
			{ once: true },
		);
		return readerController;
	};

	const consume = async (
		events: AsyncGenerator<SseEvent>,
		initial: PlayTurnStreaming,
		runEpoch: number,
		readerController: AbortController,
		targetStoryId: string,
		initialResumedFromSeq: number | null,
		restoreDraft?: () => void,
		retry?: () => void,
	): Promise<boolean> => {
		deps.onStreamingChange(initial);
		deps.onFirstTokenMsChange(initial.firstTokenMs ?? null);
		deps.onStartTurn();
		let state: PlayTurnStreaming = initial;
		let started = false;
		let completed = false;
		let reconnectAttempts = 0;
		let lastTextSeq = 0;
		let lastThinkingSeq = 0;
		let catchupSeq: number | null = null;
		let preDropLastSeq: number | null = null;
		let resumedFromSeq: number | null = initialResumedFromSeq;
		const isCurrent = (): boolean => mounted && epoch === runEpoch;
		const update = (patch: Partial<PlayTurnStreaming>) => {
			if (!isCurrent()) return;
			state = { ...state, ...patch };
			lastStoryId = targetStoryId;
			lastPreservedStreaming =
				state.error === null && !completed ? state : lastPreservedStreaming;
			deps.onStreamingChange(state);
		};
		const tryResumeAfterDrop =
			async (): Promise<AsyncGenerator<SseEvent> | null> => {
				if (
					!isCurrent() ||
					explicitAbort ||
					reconnectAttempts >= MAX_RECONNECT_ATTEMPTS ||
					activeStreamId === null
				) {
					return null;
				}
				const delayMs =
					STREAM_RECONNECT_BACKOFF_MS[reconnectAttempts] ??
					STREAM_RECONNECT_BACKOFF_MS[STREAM_RECONNECT_BACKOFF_MS.length - 1];
				reconnectAttempts += 1;
				if (deps.sleep !== undefined) {
					await deps.sleep(delayMs, readerController.signal);
				} else {
					const ok = await waitBackoffDelay(
						delayMs,
						readerController.signal,
						registerWake,
					);
					if (!ok) return null;
				}
				if (!isCurrent() || explicitAbort) return null;
				const status = await deps
					.getApi()
					.getActiveTurn(targetStoryId)
					.catch(() => null);
				if (!isCurrent() || explicitAbort || status === null) {
					return null;
				}
				const matchesRun =
					status.runId === activeStreamId ||
					(state.runId !== null && status.deepRunId === state.runId);
				const hasRemaining =
					status.active || (matchesRun && status.lastSeq > lastSeq);
				if (!hasRemaining) return null;
				if (status.firstSeq > 1 && lastSeq < status.firstSeq - 1) {
					lastSeq = 0;
					lastTextSeq = 0;
					lastThinkingSeq = 0;
					catchupSeq = null;
					update({
						text: "",
						thinking: "",
						blocks: null,
						stages: [],
						checks: [],
					});
				}
				preDropLastSeq = lastSeq;
				resumedFromSeq = lastSeq;
				return deps
					.getApi()
					.streamActiveTurn(targetStoryId, lastSeq, readerController.signal);
			};

		let currentEvents = events;
		try {
			while (true) {
				try {
					for await (const event of currentEvents) {
						if (!isCurrent()) return false;
						const eventId =
							typeof event.id === "number" &&
							Number.isSafeInteger(event.id) &&
							event.id >= 0
								? event.id
								: undefined;
						let replaceDelta = false;
						if (eventId === undefined) {
							lastSeq += 1;
							catchupSeq = null;
						} else if (
							event.event === "turn.started" &&
							((resumedFromSeq !== null && resumedFromSeq > 0) ||
								eventId > 1 ||
								(lastSeq > 0 && eventId <= lastSeq))
						) {
							// 服务端折帧追赶突发帧全部共享 id: compactedUpTo；首帧 turn.started 到达时清空旧前缀避免双倍拼接。
							catchupSeq = eventId;
							lastTextSeq = 0;
							lastThinkingSeq = 0;
							lastSeq = Math.max(lastSeq, eventId);
							if (
								state.text !== "" ||
								(state.thinking ?? "") !== "" ||
								state.blocks !== null ||
								state.stages.length > 0 ||
								state.checks.length > 0
							) {
								update({
									text: "",
									thinking: "",
									blocks: null,
									stages: [],
									checks: [],
								});
							}
						} else if (catchupSeq !== null) {
							if (eventId > catchupSeq) {
								catchupSeq = null;
								resumedFromSeq = null;
								lastSeq = Math.max(lastSeq, eventId);
							} else if (eventId < catchupSeq) {
								continue;
							} else {
								replaceDelta = true;
								lastSeq = Math.max(lastSeq, eventId);
							}
						} else if (eventId < lastSeq) {
							continue;
						} else if (eventId === lastSeq) {
							// 同序号连续帧（无 turn.started 的折帧追赶或重复重放）：按覆盖写并用按类型水位去重。
							replaceDelta = true;
						} else {
							resumedFromSeq = null;
							lastSeq = Math.max(lastSeq, eventId);
						}

						if (
							preDropLastSeq !== null &&
							eventId !== undefined &&
							eventId > preDropLastSeq
						) {
							reconnectAttempts = 0;
							preDropLastSeq = null;
						}
						switch (event.event) {
							case "turn.started": {
								started = true;
								const streamId =
									event.data.streamId ?? event.data.runId ?? activeStreamId;
								if (streamId !== null) activeStreamId = streamId;
								update({
									runId: event.data.runId,
									...(streamId === null ? {} : { streamId }),
								});
								break;
							}
							case "thinking.delta": {
								if (eventId !== undefined) {
									if (lastThinkingSeq >= eventId) break;
									lastThinkingSeq = eventId;
								}
								started = true;
								const nextThinking = replaceDelta
									? event.data.delta
									: (state.thinking ?? "") + event.data.delta;
								update({ thinking: nextThinking });
								break;
							}
							case "text.delta": {
								if (eventId !== undefined) {
									if (lastTextSeq >= eventId) break;
									lastTextSeq = eventId;
								}
								started = true;
								const nextText = replaceDelta
									? event.data.delta
									: state.text + event.data.delta;
								if (state.firstTokenMs == null && event.data.delta.length > 0) {
									const startedAt = state.startedAt ?? deps.now();
									const measured = Math.max(0, deps.now() - startedAt);
									deps.onFirstTokenMsChange(measured);
									update({
										text: nextText,
										firstTokenMs: measured,
									});
								} else {
									update({ text: nextText });
								}
								break;
							}
							case "blocks.replace":
								started = true;
								update({ blocks: event.data.blocks });
								break;
							case "draft.replace": {
								started = true;
								if (state.firstTokenMs == null && event.data.text.length > 0) {
									const startedAt = state.startedAt ?? deps.now();
									const measured = Math.max(0, deps.now() - startedAt);
									deps.onFirstTokenMsChange(measured);
									update({
										text: event.data.text,
										blocks: null,
										firstTokenMs: measured,
									});
								} else {
									update({ text: event.data.text, blocks: null });
								}
								break;
							}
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
								if (completed) break;
								completed = true;
								if (event.data.firstTokenMs !== null) {
									deps.onFirstTokenMsChange(event.data.firstTokenMs);
									update({ firstTokenMs: event.data.firstTokenMs });
								}
								deps.onTurnCompleted?.(event.data);
								if (deps.onBackgroundNotify !== undefined) {
									deps.onBackgroundNotify(targetStoryId, event.data.node.raw);
								} else {
									notifyBackgroundTurnCompleted(
										targetStoryId,
										event.data.node.raw,
									);
								}
								break;
							default:
								break;
						}
					}
					if (!completed) {
						const resumed = await tryResumeAfterDrop();
						if (resumed !== null) {
							currentEvents = resumed;
							continue;
						}
					}
					break;
				} catch (error) {
					if (!isCurrent()) return false;
					if (explicitAbort || isAbortError(error)) {
						clearAbortTimer();
						readerAbort = null;
						deps.abortRef.current = null;
						activeStreamId = null;
						deps.onStreamingChange(null);
						if (!started && state.text === "") restoreDraft?.();
						deps.onToast("已停止生成");
						void deps.onRefresh();
						return false;
					}
					if (started && isRecoverableStreamDisconnect(error)) {
						const resumed = await tryResumeAfterDrop();
						if (resumed !== null) {
							currentEvents = resumed;
							continue;
						}
					}
					clearAbortTimer();
					readerAbort = null;
					deps.abortRef.current = null;
					activeStreamId = null;
					if (isCasConflictApiError(error)) {
						deps.onStreamingChange(null);
						if (!started && state.text === "") restoreDraft?.();
						deps.onToast("分支版本已变化，已自动刷新最新分支");
						void deps.onRefresh();
						return false;
					}
					if (!started && state.text === "") restoreDraft?.();
					update({
						error: errorText(error),
						noChannel: isNoChannelApiError(error),
						...(retry === undefined ? {} : { retry }),
					});
					void deps.onRefresh();
					return false;
				}
			}

			if (!isCurrent()) return false;
			clearAbortTimer();
			readerAbort = null;
			deps.abortRef.current = null;
			activeStreamId = null;
			if (state.error === null) {
				lastPreservedStreaming = null;
				await waitForRefresh(deps.onRefresh, refreshSettleTimeoutMs);
				if (!isCurrent()) return false;
				deps.onStreamingChange(null);
				clearBgTimers();
				bgTimers = [
					setTimeout(() => deps.onSettledRefresh(), 3_000),
					setTimeout(() => deps.onSettledRefresh(), 9_000),
				];
			} else {
				void deps.onRefresh();
			}
			return state.error === null;
		} finally {
			if (epoch === runEpoch) {
				inFlight = false;
			}
		}
	};

	return {
		mount(): void {
			mounted = true;
		},

		unmount(): void {
			mounted = false;
			epoch += 1;
			inFlight = false;
			detachLocalReader();
			clearBgTimers();
		},

		/** 切页或切换故事时调用：仅断开本地 SSE 读流，绝不向服务端发送中止请求。 */
		detachForLeave(): void {
			epoch += 1;
			inFlight = false;
			detachLocalReader();
			lastSeq = 0;
			lastStoryId = "";
			lastPreservedStreaming = null;
			explicitAbort = false;
		},

		/** 后台切回可见、pageshow 或恢复联网时自动唤醒退避重试或续接断落流，不丢字。 */
		async resumeOnWake(storyId: string): Promise<boolean> {
			if (!mounted || storyId === "" || explicitAbort) return false;
			if (inFlight) {
				triggerWakeNow();
				return false;
			}
			const probeEpoch = ++epoch;
			let status: ActiveTurnStatusView;
			try {
				status = await deps.getApi().getActiveTurn(storyId);
			} catch {
				return false;
			}
			if (!mounted || epoch !== probeEpoch) return false;
			if (!status.active) {
				if (lastPreservedStreaming !== null && lastStoryId === storyId) {
					lastPreservedStreaming = null;
					lastSeq = 0;
					deps.onStreamingChange(null);
					void deps.onRefresh();
				}
				return false;
			}
			const preserved = lastStoryId === storyId ? lastPreservedStreaming : null;
			const canContinueFromSeq =
				preserved !== null &&
				preserved.streamId === status.runId &&
				lastSeq > 0 &&
				(status.firstSeq <= 1 || lastSeq >= status.firstSeq - 1);
			const fromSeq = canContinueFromSeq ? lastSeq : 0;
			const resumeEpoch = ++epoch;
			inFlight = true;
			const readerController = bindControllers(
				resumeEpoch,
				storyId,
				status.runId,
			);
			lastSeq = fromSeq;
			return consume(
				deps
					.getApi()
					.streamActiveTurn(storyId, fromSeq, readerController.signal),
				canContinueFromSeq
					? { ...preserved, error: null }
					: {
							mode: status.mode ?? deps.getMode(),
							said: null,
							rawSaid: null,
							pushLabel: null,
							text: "",
							thinking: "",
							startedAt: status.startedAt ?? deps.now(),
							firstTokenMs: status.firstTokenMs,
							streamId: status.runId,
							blocks: null,
							stages: [],
							checks: [],
							error: null,
							runId: status.deepRunId ?? null,
						},
				resumeEpoch,
				readerController,
				storyId,
				fromSeq,
			);
		},

		startStream(options: StartTurnStreamOptions): Promise<boolean> {
			if (inFlight) return Promise.resolve(false);
			const runEpoch = ++epoch;
			inFlight = true;
			const readerController = bindControllers(runEpoch, options.storyId, null);
			lastSeq = 0;
			return consume(
				options.open(readerController.signal),
				options.initial,
				runEpoch,
				readerController,
				options.storyId,
				null,
				options.restoreDraft,
				options.retry,
			);
		},

		/** 进入故事页时检查进行中回合；若存在活跃流则从 `from=0` 无缝续接吐字与思考流。 */
		async probeAndResume(storyId: string): Promise<boolean> {
			const probeEpoch = ++epoch;
			inFlight = false;
			detachLocalReader();
			lastSeq = 0;
			explicitAbort = false;
			deps.onStreamingChange(null);
			deps.onFirstTokenMsChange(null);
			if (storyId === "") return false;
			let status: ActiveTurnStatusView;
			try {
				status = await deps.getApi().getActiveTurn(storyId);
			} catch {
				return false;
			}
			if (!mounted || epoch !== probeEpoch || !status.active) return false;
			const resumeEpoch = ++epoch;
			inFlight = true;
			const readerController = bindControllers(
				resumeEpoch,
				storyId,
				status.runId,
			);
			lastSeq = 0;
			const startedAt = status.startedAt ?? deps.now();
			return consume(
				deps.getApi().streamActiveTurn(storyId, 0, readerController.signal),
				{
					mode: status.mode ?? deps.getMode(),
					said: null,
					rawSaid: null,
					pushLabel: null,
					text: "",
					thinking: "",
					startedAt,
					firstTokenMs: status.firstTokenMs,
					streamId: status.runId,
					blocks: null,
					stages: [],
					checks: [],
					error: null,
					runId: status.deepRunId ?? null,
				},
				resumeEpoch,
				readerController,
				storyId,
				0,
			);
		},

		get lastSeq(): number {
			return lastSeq;
		},

		get activeStreamId(): string | null {
			return activeStreamId;
		},

		get isInFlight(): boolean {
			return inFlight;
		},
	};
}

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
	turnApi = api,
	now = Date.now,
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
	readonly onRefresh: () => unknown;
	readonly onSettledRefresh: () => void;
	readonly onTurnCompleted?: (payload: TurnCompletedPayload) => void;
	readonly turnApi?: PlayTurnStreamApi;
	readonly now?: () => number;
}) {
	const toast = useToast();
	const streamingStoreRef = useRef<StreamingStore | null>(null);
	if (streamingStoreRef.current === null) {
		streamingStoreRef.current = createStreamingStore();
	}
	const streamingStore = streamingStoreRef.current;
	const streaming = useSyncExternalStore(
		streamingStore.subscribeCoarse,
		streamingStore.getCoarseSnapshot,
		streamingStore.getCoarseSnapshot,
	);
	const setStreaming = useCallback(
		(next: PlayTurnStreaming | null) => {
			streamingStore.set(next);
		},
		[streamingStore],
	);
	const [firstTokenMs, setFirstTokenMs] = useState<number | null>(null);
	const abort = useRef<AbortController | null>(null);
	const steeringRef = useRef(false);
	const inFlightRef = useRef(false);
	const inFlightTokenRef = useRef(0);

	const latestRef = useRef({
		mode,
		turnApi,
		now,
		onStartTurn,
		onRefresh,
		onSettledRefresh,
		onTurnCompleted,
		toast,
	});
	latestRef.current = {
		mode,
		turnApi,
		now,
		onStartTurn,
		onRefresh,
		onSettledRefresh,
		onTurnCompleted,
		toast,
	};

	const controllerRef = useRef<ReturnType<
		typeof createPlayTurnStreamController
	> | null>(null);
	if (controllerRef.current === null) {
		controllerRef.current = createPlayTurnStreamController({
			abortRef: abort,
			getMode: () => latestRef.current.mode,
			getApi: () => latestRef.current.turnApi,
			now: () => latestRef.current.now(),
			onStreamingChange: setStreaming,
			onFirstTokenMsChange: setFirstTokenMs,
			onStartTurn: () => latestRef.current.onStartTurn(),
			onRefresh: () => latestRef.current.onRefresh(),
			onSettledRefresh: () => latestRef.current.onSettledRefresh(),
			onTurnCompleted: (payload) =>
				latestRef.current.onTurnCompleted?.(payload),
			onToast: (message) => latestRef.current.toast(message),
		});
	}
	const controller = controllerRef.current;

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
		(reason: RerollReason | null, label: string, targetNodeId?: string) => void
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
		controller.mount();
		return () => {
			controller.unmount();
			streamingStore.dispose();
		};
	}, [controller, streamingStore]);

	// 进入或切换故事页时自动检查后台活跃生成流并无缝续播；切走仅断开本地 SSE。
	useEffect(() => {
		inFlightTokenRef.current += 1;
		inFlightRef.current = false;
		void controller.probeAndResume(storyId);
		const onVisibilityChange = () => {
			if (document.visibilityState === "visible") {
				void controller.resumeOnWake(storyId);
			}
		};
		const onWake = () => {
			void controller.resumeOnWake(storyId);
		};
		document.addEventListener("visibilitychange", onVisibilityChange);
		window.addEventListener("pageshow", onWake);
		window.addEventListener("online", onWake);
		return () => {
			document.removeEventListener("visibilitychange", onVisibilityChange);
			window.removeEventListener("pageshow", onWake);
			window.removeEventListener("online", onWake);
			inFlightTokenRef.current += 1;
			inFlightRef.current = false;
			controller.detachForLeave();
		};
	}, [controller, storyId]);

	const acquireInFlightLock = (): number => {
		inFlightRef.current = true;
		inFlightTokenRef.current += 1;
		return inFlightTokenRef.current;
	};

	const releaseInFlightLock = (token: number): void => {
		if (inFlightTokenRef.current === token) {
			inFlightRef.current = false;
		}
	};

	const isTurnBusy = (): boolean =>
		inFlightRef.current ||
		controller.isInFlight ||
		(streaming !== null && streaming.error === null);

	const send = (
		message: string,
		push: Step | null,
		extra?: {
			readonly oocDirective?: string;
			readonly turnKind?: "normal" | "director_cue";
			readonly restoreText?: string;
		},
	) => {
		if (isTurnBusy()) return;
		const lockToken = acquireInFlightLock();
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
		void controller
			.startStream({
				storyId,
				open: (signal) =>
					latestRef.current.turnApi.streamTurn(
						storyId,
						{
							text: message,
							mode,
							...(push === null ? {} : { push }),
							...(turnKind === undefined ? {} : { turnKind }),
							...(oocDirective === undefined || oocDirective === ""
								? {}
								: { oocDirective }),
							...(Object.keys(prevOnce).length === 0
								? {}
								: { features: prevOnce }),
							...casGuard(),
						},
						signal,
					),
				initial: {
					mode,
					said:
						push === null
							? turnKind === "director_cue"
								? `[OOC] ${message}`
								: message
							: null,
					rawSaid: push === null ? message : null,
					pushLabel: push === null ? null : `继续生成 · ${STEP_LABEL[push]}`,
					text: "",
					thinking: "",
					startedAt: latestRef.current.now(),
					firstTokenMs: null,
					streamId: null,
					blocks: null,
					stages: [],
					checks: [],
					error: null,
					runId: null,
				},
				restoreDraft,
				retry,
			})
			.finally(() => releaseInFlightLock(lockToken));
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
		if (isTurnBusy()) {
			if (streaming?.runId != null) {
				void steer();
				return true;
			}
			if (busy) {
				toast("正在生成中，请稍候或完成后再发送");
			}
			return false;
		}
		setText("");
		send(message, null, { ...extra, restoreText: message });
		return true;
	};

	const reroll = (
		reason: RerollReason | null,
		label: string,
		targetNodeId?: string,
	) => {
		const effectiveNodeId = targetNodeId ?? lastAssistantId;
		if (isTurnBusy() || effectiveNodeId === undefined) return;
		const lockToken = acquireInFlightLock();
		stage.pulse(1);
		const retry = () => {
			setStreaming(null);
			rerollRef.current(reason, label, effectiveNodeId);
		};
		void controller
			.startStream({
				storyId,
				open: (signal) =>
					latestRef.current.turnApi.streamRegenerate(
						effectiveNodeId,
						{
							...(reason === null ? {} : { reason }),
							...casGuard(),
						},
						signal,
					),
				initial: {
					mode,
					said: null,
					pushLabel: reason === null ? "重写" : `重写 · ${label}`,
					text: "",
					thinking: "",
					startedAt: latestRef.current.now(),
					firstTokenMs: null,
					streamId: null,
					blocks: null,
					stages: [],
					checks: [],
					error: null,
					runId: null,
				},
				retry,
			})
			.then((ok) => {
				if (ok) toast("已重写");
			})
			.finally(() => releaseInFlightLock(lockToken));
	};

	const retryNode = (userNodeId: string) => {
		if (isTurnBusy()) return;
		const lockToken = acquireInFlightLock();
		stage.pulse(1);
		const retry = () => {
			setStreaming(null);
			retryNodeRef.current(userNodeId);
		};
		void controller
			.startStream({
				storyId,
				open: (signal) =>
					latestRef.current.turnApi.streamRetry(userNodeId, { mode }, signal),
				initial: {
					mode,
					said: null,
					pushLabel: "生成回复",
					text: "",
					thinking: "",
					startedAt: latestRef.current.now(),
					firstTokenMs: null,
					streamId: null,
					blocks: null,
					stages: [],
					checks: [],
					error: null,
					runId: null,
				},
				retry,
			})
			.finally(() => releaseInFlightLock(lockToken));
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
			await latestRef.current.turnApi.steerTurn(storyId, runId, {
				text: message,
			});
			setText("");
			toast("已追加");
		} catch (error) {
			toast(errorText(error));
		} finally {
			steeringRef.current = false;
		}
	};

	const stopTurn = () => {
		abort.current?.abort();
	};

	return {
		streaming,
		streamingStore,
		setStreaming,
		firstTokenMs,
		busy,
		abort,
		stopTurn,
		send,
		submit,
		reroll,
		retryNode,
		steer,
	};
}
