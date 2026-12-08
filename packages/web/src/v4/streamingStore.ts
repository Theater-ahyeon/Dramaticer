import type { Mode } from "./play-session-types";
import type { PlayTurnStreaming } from "./usePlayTurnStream";

/**
 * 粗粒度流式状态：仅包含顶层壳层（Play / PlayComposer / PlayFloorList）关心的结构字段。
 * 流式正文 `text` / `thinking` / `blocks` / `stages` / `checks` 变化不会触发粗粒度通知，
 * 从而在 60fps 吐字期间让整页保持零重绘，仅末尾 `StreamingFloorSection` 局部刷新。
 */
export interface CoarseStreamingState {
	readonly mode: Mode;
	readonly runId: string | null;
	readonly streamId?: string | null;
	readonly error: string | null;
	readonly noChannel?: boolean;
	readonly retry?: () => void;
}

export interface StreamingStore {
	set(next: PlayTurnStreaming | null): void;
	getSnapshot(): PlayTurnStreaming | null;
	getCoarseSnapshot(): CoarseStreamingState | null;
	subscribeFine(listener: () => void): () => void;
	subscribeCoarse(listener: () => void): () => void;
	dispose(): void;
}

function toCoarse(next: PlayTurnStreaming | null): CoarseStreamingState | null {
	if (next === null) return null;
	return {
		mode: next.mode,
		runId: next.runId,
		streamId: next.streamId,
		error: next.error,
		noChannel: next.noChannel,
		retry: next.retry,
	};
}

function coarseEqual(
	a: CoarseStreamingState | null,
	b: CoarseStreamingState | null,
): boolean {
	if (a === b) return true;
	if (a === null || b === null) return false;
	return (
		a.mode === b.mode &&
		a.runId === b.runId &&
		a.streamId === b.streamId &&
		a.error === b.error &&
		a.noChannel === b.noChannel &&
		a.retry === b.retry
	);
}

/**
 * 外部 RAF 合帧流式状态存储：
 * - 结构切换（开始/结束/报错/runId 变化）立即同步通知粗、细两层订阅者；
 * - 高频 delta（text/thinking/blocks）合并到单个 animationFrame（≤60fps）只通知细粒度订阅者。
 */
export function createStreamingStore(options?: {
	readonly scheduleFrame?: (cb: () => void) => number;
	readonly cancelFrame?: (id: number) => void;
}): StreamingStore {
	let snapshot: PlayTurnStreaming | null = null;
	let coarse: CoarseStreamingState | null = null;
	let pendingFrame: number | null = null;
	const fineListeners = new Set<() => void>();
	const coarseListeners = new Set<() => void>();

	const scheduleFrame =
		options?.scheduleFrame ??
		(typeof window !== "undefined" &&
		typeof window.requestAnimationFrame === "function"
			? (cb: () => void) => window.requestAnimationFrame(cb)
			: null);
	const cancelFrame =
		options?.cancelFrame ??
		(typeof window !== "undefined" &&
		typeof window.cancelAnimationFrame === "function"
			? (id: number) => window.cancelAnimationFrame(id)
			: null);

	const flushFine = (): void => {
		pendingFrame = null;
		for (const listener of fineListeners) listener();
	};

	const emitCoarse = (): void => {
		for (const listener of coarseListeners) listener();
	};

	return {
		set(next: PlayTurnStreaming | null): void {
			snapshot = next;
			const nextCoarse = toCoarse(next);
			const coarseChanged = !coarseEqual(coarse, nextCoarse);
			if (coarseChanged) {
				coarse = nextCoarse;
				if (pendingFrame !== null && cancelFrame !== null) {
					cancelFrame(pendingFrame);
					pendingFrame = null;
				}
				emitCoarse();
				flushFine();
				return;
			}
			if (fineListeners.size === 0) return;
			if (scheduleFrame === null) {
				flushFine();
				return;
			}
			if (pendingFrame === null) {
				pendingFrame = scheduleFrame(flushFine);
			}
		},

		getSnapshot(): PlayTurnStreaming | null {
			return snapshot;
		},

		getCoarseSnapshot(): CoarseStreamingState | null {
			return coarse;
		},

		subscribeFine(listener: () => void): () => void {
			fineListeners.add(listener);
			return () => {
				fineListeners.delete(listener);
			};
		},

		subscribeCoarse(listener: () => void): () => void {
			coarseListeners.add(listener);
			return () => {
				coarseListeners.delete(listener);
			};
		},

		dispose(): void {
			if (pendingFrame !== null && cancelFrame !== null) {
				cancelFrame(pendingFrame);
				pendingFrame = null;
			}
			fineListeners.clear();
			coarseListeners.clear();
		},
	};
}
