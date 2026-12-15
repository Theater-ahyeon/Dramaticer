import type { DisplayedContent, WritingMode } from "@dramaticer/protocol";

/** 一楼写作过程里界面看到的东西：阶段、自查项、草稿与正文。 */
export interface Streaming {
	readonly mode: WritingMode;
	readonly said: string | null;
	/** 原始发送文本，用于与落库后的 path 末尾用户楼层去重，避免出现双用户气泡。 */
	readonly rawSaid?: string | null;
	readonly pushLabel: string | null;
	readonly text: string;
	readonly thinking?: string;
	readonly startedAt?: number;
	readonly blocks: readonly DisplayedContent[] | null;
	readonly stages: readonly string[];
	readonly checks: readonly string[];
	readonly error: string | null;
	/** 报错是因为尚未配置写作模型时，显示直达全局设置的引导按钮。 */
	readonly noChannel?: boolean;
	/** 失败后可一键重试上次请求。 */
	readonly retry?: () => void;
	/** 运行 id；有它才能在运行中追加要求。 */
	readonly runId: string | null;
}

export interface PlayTurnStreaming extends Streaming {
	/** 首字到达耗时（毫秒）；尚未吐出正文时为 null。 */
	readonly firstTokenMs?: number | null;
	/** 服务端流式生命周期 id（快/规划/深度回合均有，用于显式中止与断线续接）。 */
	readonly streamId?: string | null;
	/** 已收到的最后一个 SSE 事件序号；断线续接从它之后继续。 */
	readonly lastEventSeq?: number;
}

/**
 * 粗粒度流式状态：仅包含顶层壳层（Play / PlayComposer / PlayFloorList）关心的结构字段。
 * 流式正文 `text` / `thinking` / `blocks` / `stages` / `checks` 变化不会触发粗粒度通知，
 * 从而在 60fps 吐字期间让整页保持零重绘，仅末尾 `StreamingFloorSection` 局部刷新。
 */
export interface CoarseStreamingState {
	readonly mode: WritingMode;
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
