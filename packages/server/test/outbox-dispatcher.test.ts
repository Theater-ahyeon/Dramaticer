import type { OutboxEvent } from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import {
	OutboxDispatcher,
	type OutboxDispatcherPort,
} from "../src/jobs/outbox-dispatcher.js";

interface StoredEvent {
	readonly id: string;
	readonly kind: OutboxEvent["kind"];
	readonly payload: string;
	readonly idempotencyKey: string;
	attempts: number;
	readonly createdAt: string;
	nextAttemptAt: string | null;
	deliveredAt: string | null;
	deadLetteredAt: string | null;
	lastError: string | null;
}

function event(id: string, overrides: Partial<StoredEvent> = {}): StoredEvent {
	return {
		id,
		kind: "usage",
		payload: "{}",
		idempotencyKey: `${id}:key`,
		attempts: 0,
		createdAt: "2026-01-01T00:00:00.000Z",
		nextAttemptAt: null,
		deliveredAt: null,
		deadLetteredAt: null,
		lastError: null,
		...overrides,
	};
}

class MemoryOutboxPort implements OutboxDispatcherPort {
	readonly events: StoredEvent[];
	readonly claimResults = new Map<string, boolean>();

	constructor(events: readonly StoredEvent[]) {
		this.events = events.map((item) => ({ ...item }));
	}

	listPending(options: {
		readonly limit: number;
		readonly now: string;
	}): readonly OutboxEvent[] {
		return this.events
			.filter(
				(item) =>
					item.deliveredAt === null &&
					item.deadLetteredAt === null &&
					(item.nextAttemptAt === null || item.nextAttemptAt <= options.now),
			)
			.slice(0, options.limit)
			.map((item) => ({ ...item }));
	}

	claim(id: string, leaseUntil: string): boolean {
		const result = this.claimResults.get(id) ?? true;
		if (!result) return false;
		const target = this.#get(id);
		target.nextAttemptAt = leaseUntil;
		return true;
	}

	markDelivered(id: string, deliveredAt: string): void {
		this.#get(id).deliveredAt = deliveredAt;
	}

	reschedule(id: string, nextAttemptAt: string, lastError: string): void {
		const target = this.#get(id);
		target.attempts += 1;
		target.nextAttemptAt = nextAttemptAt;
		target.lastError = lastError;
	}

	deadLetter(id: string, lastError: string, deadLetteredAt: string): void {
		const target = this.#get(id);
		target.deadLetteredAt = deadLetteredAt;
		target.lastError = lastError;
	}

	#get(id: string): StoredEvent {
		const target = this.events.find((item) => item.id === id);
		if (target === undefined) throw new Error(`未知事件 ${id}`);
		return target;
	}
}

const NOW = Date.parse("2026-01-01T00:00:10.000Z");

describe("OutboxDispatcher", () => {
	it("成功投递后标记 delivered 并统计", async () => {
		const port = new MemoryOutboxPort([event("a"), event("b")]);
		const delivered: string[] = [];
		const dispatcher = new OutboxDispatcher({
			port,
			target: {
				deliver: (item) => {
					delivered.push(item.id);
				},
			},
			now: () => NOW,
		});
		const summary = await dispatcher.dispatchOnce();
		expect(delivered).toEqual(["a", "b"]);
		expect(summary).toEqual({
			scanned: 2,
			delivered: 2,
			retried: 0,
			deadLettered: 0,
			skipped: 0,
		});
		expect(port.events.every((item) => item.deliveredAt !== null)).toBe(true);
	});

	it("失败按指数退避重试并记录错误", async () => {
		const port = new MemoryOutboxPort([event("a")]);
		const dispatcher = new OutboxDispatcher({
			port,
			target: {
				deliver: () => {
					throw new Error("上游 502");
				},
			},
			now: () => NOW,
			baseDelayMs: 5_000,
		});
		const summary = await dispatcher.dispatchOnce();
		expect(summary).toMatchObject({ delivered: 0, retried: 1 });
		expect(port.events[0]?.attempts).toBe(1);
		expect(port.events[0]?.lastError).toBe("上游 502");
		expect(port.events[0]?.nextAttemptAt).toBe("2026-01-01T00:00:15.000Z");

		const retry = await dispatcher.dispatchOnce();
		expect(retry.scanned).toBe(0);
	});

	it("连续失败达到上限后转入死信并停止重试", async () => {
		const port = new MemoryOutboxPort([
			event("a"),
			event("b", { attempts: 2 }),
		]);
		const dispatcher = new OutboxDispatcher({
			port,
			target: {
				deliver: () => {
					throw new Error("永久失败");
				},
			},
			now: () => NOW,
			maxAttempts: 3,
		});
		const summary = await dispatcher.dispatchOnce();
		expect(summary).toMatchObject({ retried: 1, deadLettered: 1 });
		const dead = port.events.find((item) => item.id === "b");
		expect(dead?.deadLetteredAt).toBe("2026-01-01T00:00:10.000Z");
		expect(dead?.lastError).toBe("永久失败");
	});

	it("退避时间受上限约束", async () => {
		const port = new MemoryOutboxPort([event("a", { attempts: 20 })]);
		const dispatcher = new OutboxDispatcher({
			port,
			target: {
				deliver: () => {
					throw new Error("x");
				},
			},
			now: () => NOW,
			baseDelayMs: 1_000,
			maxDelayMs: 30_000,
			maxAttempts: 50,
		});
		await dispatcher.dispatchOnce();
		expect(port.events[0]?.nextAttemptAt).toBe("2026-01-01T00:00:40.000Z");
	});

	it("租约被其他消费者占用时跳过且不投递", async () => {
		const port = new MemoryOutboxPort([event("a"), event("b")]);
		port.claimResults.set("a", false);
		const delivered: string[] = [];
		const dispatcher = new OutboxDispatcher({
			port,
			target: {
				deliver: (item) => {
					delivered.push(item.id);
				},
			},
			now: () => NOW,
			leaseMs: 60_000,
		});
		const summary = await dispatcher.dispatchOnce();
		expect(delivered).toEqual(["b"]);
		expect(summary.skipped).toBe(1);
		expect(port.events[0]?.deliveredAt).toBeNull();
	});

	it("单条失败不影响同批其他事件投递", async () => {
		const port = new MemoryOutboxPort([event("a"), event("b")]);
		const dispatcher = new OutboxDispatcher({
			port,
			target: {
				deliver: (item) => {
					if (item.id === "a") throw new Error("a 失败");
				},
			},
			now: () => NOW,
		});
		const summary = await dispatcher.dispatchOnce();
		expect(summary).toMatchObject({ delivered: 1, retried: 1 });
		expect(port.events[1]?.deliveredAt).not.toBeNull();
	});
});
