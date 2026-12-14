import type { OutboxEvent } from "@dramaticer/core";
import type { Telemetry } from "../observability/telemetry.js";

/** 派发器需要的 outbox 端口；生产实现包着租户库的 tenant-data API，测试可注入内存实现。 */
export interface OutboxDispatcherPort {
	listPending(options: {
		readonly limit: number;
		readonly now: string;
	}): readonly OutboxEvent[];
	markDelivered(id: string, deliveredAt: string): void;
	reschedule(id: string, nextAttemptAt: string, lastError: string): void;
	deadLetter(id: string, lastError: string, deadLetteredAt: string): void;
	/** 可选：多消费者抢占租约；返回 false 表示已被其他消费者占用。 */
	claim?(id: string, leaseUntil: string): boolean;
}

export interface OutboxDispatchTarget {
	/** 投递一条事件；抛错表示本次投递失败，由派发器安排重试或死信。 */
	deliver(event: OutboxEvent): void | Promise<void>;
}

export interface OutboxDispatcherOptions {
	readonly port: OutboxDispatcherPort;
	readonly target: OutboxDispatchTarget;
	readonly telemetry?: Telemetry;
	readonly now?: () => number;
	readonly batchSize?: number;
	/** 含首次失败在内的总尝试次数；达到上限后转入死信。 */
	readonly maxAttempts?: number;
	readonly baseDelayMs?: number;
	readonly maxDelayMs?: number;
	/** 抢占租约时长；仅当端口实现 claim 时生效。 */
	readonly leaseMs?: number;
}

export interface OutboxDispatchSummary {
	readonly scanned: number;
	readonly delivered: number;
	readonly retried: number;
	readonly deadLettered: number;
	readonly skipped: number;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** 从 outbox 读取到期事件并投递；失败按指数退避重试，超限进死信。 */
export class OutboxDispatcher {
	readonly #options: OutboxDispatcherOptions;

	constructor(options: OutboxDispatcherOptions) {
		this.#options = options;
	}

	#nowMs(): number {
		return this.#options.now?.() ?? Date.now();
	}

	#backoffMs(attempts: number): number {
		const base = Math.max(1, this.#options.baseDelayMs ?? 5_000);
		const max = Math.max(base, this.#options.maxDelayMs ?? 3_600_000);
		const exponent = Math.min(attempts, 30);
		return Math.min(base * 2 ** exponent, max);
	}

	async dispatchOnce(): Promise<OutboxDispatchSummary> {
		const { port, target, telemetry } = this.#options;
		const nowMs = this.#nowMs();
		const nowIso = new Date(nowMs).toISOString();
		const batchSize = Math.max(1, Math.min(this.#options.batchSize ?? 50, 500));
		const maxAttempts = Math.max(1, this.#options.maxAttempts ?? 5);
		const events = port.listPending({ limit: batchSize, now: nowIso });
		let delivered = 0;
		let retried = 0;
		let deadLettered = 0;
		let skipped = 0;
		const leaseMs = Math.max(1_000, this.#options.leaseMs ?? 60_000);

		for (const event of events) {
			if (
				port.claim !== undefined &&
				!port.claim(event.id, new Date(nowMs + leaseMs).toISOString())
			) {
				skipped += 1;
				continue;
			}
			try {
				await target.deliver(event);
				port.markDelivered(event.id, new Date(this.#nowMs()).toISOString());
				delivered += 1;
				telemetry?.recordCounter("outbox_delivered_total", 1, {
					kind: event.kind,
				});
			} catch (error) {
				const message = errorMessage(error);
				const attemptNumber = event.attempts + 1;
				if (attemptNumber >= maxAttempts) {
					port.deadLetter(
						event.id,
						message,
						new Date(this.#nowMs()).toISOString(),
					);
					deadLettered += 1;
					telemetry?.recordCounter("outbox_dead_letter_total", 1, {
						kind: event.kind,
					});
					telemetry?.log("error", "outbox 事件转入死信", {
						eventId: event.id,
						kind: event.kind,
						attempts: attemptNumber,
						error: message,
					});
					continue;
				}
				const nextAttemptAt = new Date(
					this.#nowMs() + this.#backoffMs(event.attempts),
				).toISOString();
				port.reschedule(event.id, nextAttemptAt, message);
				retried += 1;
				telemetry?.recordCounter("outbox_retry_total", 1, {
					kind: event.kind,
				});
				telemetry?.log("warn", "outbox 事件暂未投递", {
					eventId: event.id,
					kind: event.kind,
					attempts: attemptNumber,
					nextAttemptAt,
					error: message,
				});
			}
		}
		return {
			scanned: events.length,
			delivered,
			retried,
			deadLettered,
			skipped,
		};
	}
}
