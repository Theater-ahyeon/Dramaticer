import { reportRuntimeDiagnostic } from "../lib/runtime-diagnostics";

export const MAX_EVENT_LOOP_DEPTH = 4;

export function sanitizeSandboxEventDepth(depth: unknown): number | null {
	if (depth === undefined) return 0;
	if (
		typeof depth !== "number" ||
		!Number.isFinite(depth) ||
		!Number.isInteger(depth) ||
		depth < 0 ||
		depth >= MAX_EVENT_LOOP_DEPTH
	) {
		return null;
	}
	return depth;
}

export type StorySandboxHostListener = (
	event: StorySandboxEventName | string,
	payload: unknown,
	options: {
		readonly sourceFrameId?: string;
		readonly depth: number;
	},
) => void;

export type StorySandboxEventName =
	| "floor:sent"
	| "floor:added"
	| "floor:updated"
	| "branch:switched"
	| "state:changed"
	| "storage:updated";

export interface FrameTokenBucket {
	consume(cost?: number): boolean;
	reset(): void;
}

/** 令牌桶限流：防沙箱 iframe 高频刷屏事件或桥调用。 */
export function createFrameTokenBucket(
	capacity = 30,
	refillPerSec = 15,
): FrameTokenBucket {
	let tokens = capacity;
	let lastAt = Date.now();
	return {
		consume(cost = 1): boolean {
			const now = Date.now();
			const elapsedSec = Math.max(0, (now - lastAt) / 1000);
			lastAt = now;
			tokens = Math.min(capacity, tokens + elapsedSec * refillPerSec);
			if (tokens < cost) return false;
			tokens -= cost;
			return true;
		},
		reset(): void {
			tokens = capacity;
			lastAt = Date.now();
		},
	};
}

/**
 * 父页面代理的故事级事件总线：连接顶层常驻 `StorySandboxHost` 与轻量化 `FloorSandbox`。
 * - 强制环路深度上限（`MAX_EVENT_LOOP_DEPTH`）；
 * - 按来源帧 ID 进行令牌桶限流；
 * - 永不将事件回声反射回来源帧自身。
 */
export class StorySandboxEventBus {
	readonly #frames = new Map<string, () => Window | null>();
	readonly #buckets = new Map<string, FrameTokenBucket>();
	readonly #listeners = new Set<StorySandboxHostListener>();

	subscribe(listener: StorySandboxHostListener): () => void {
		this.#listeners.add(listener);
		return () => {
			this.#listeners.delete(listener);
		};
	}

	registerFrame(frameId: string, getWindow: () => Window | null): () => void {
		this.#frames.set(frameId, getWindow);
		if (!this.#buckets.has(frameId)) {
			this.#buckets.set(frameId, createFrameTokenBucket());
		}
		return () => {
			if (this.#frames.get(frameId) === getWindow) {
				this.#frames.delete(frameId);
				this.#buckets.delete(frameId);
			}
		};
	}

	emit(
		event: StorySandboxEventName | string,
		payload: unknown,
		options: {
			readonly sourceFrameId?: string;
			readonly depth?: number;
		} = {},
	): { readonly delivered: number; readonly droppedReason?: string } {
		const depth = sanitizeSandboxEventDepth(options.depth);
		if (depth === null) {
			return {
				delivered: 0,
				droppedReason: `沙箱事件环路深度非法或超过上限（${MAX_EVENT_LOOP_DEPTH}）`,
			};
		}
		if (options.sourceFrameId !== undefined) {
			const bucket =
				this.#buckets.get(options.sourceFrameId) ?? createFrameTokenBucket();
			this.#buckets.set(options.sourceFrameId, bucket);
			if (!bucket.consume(1)) {
				return {
					delivered: 0,
					droppedReason: `沙箱帧 ${options.sourceFrameId} 事件触发过快，已限流`,
				};
			}
		}
		for (const listener of this.#listeners) {
			try {
				listener(event, payload, {
					...(options.sourceFrameId !== undefined
						? { sourceFrameId: options.sourceFrameId }
						: {}),
					depth,
				});
			} catch (error) {
				reportRuntimeDiagnostic({
					source: "web",
					operation: "sandbox.event-listener",
					fallback: "继续向其他监听器与沙箱帧投递",
					error,
				});
			}
		}
		let delivered = 0;
		for (const [frameId, getWin] of this.#frames.entries()) {
			if (frameId === options.sourceFrameId) continue;
			const target = getWin();
			if (target === null) continue;
			target.postMessage(
				{
					type: "sandbox:event",
					event,
					payload,
					depth: depth + 1,
				},
				"*",
			);
			delivered += 1;
		}
		return { delivered };
	}

	clear(): void {
		this.#frames.clear();
		this.#buckets.clear();
		this.#listeners.clear();
	}
}
