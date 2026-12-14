import { randomUUID } from "node:crypto";

export type JobStatus = "pending" | "running" | "done" | "failed";

export interface JobRecord {
	readonly id: string;
	readonly type: string;
	readonly payload: unknown;
	readonly priority: number;
	readonly runAt: number;
	readonly attempts: number;
	readonly maxAttempts: number;
	readonly status: JobStatus;
	readonly leaseOwner: string | null;
	readonly leaseUntil: number | null;
	readonly lastError: string | null;
	readonly createdAt: number;
}

export interface EnqueueOptions {
	readonly priority?: number;
	readonly delayMs?: number;
	readonly maxAttempts?: number;
	readonly id?: string;
}

export interface LeaseOptions {
	readonly limit?: number;
	readonly leaseMs?: number;
	readonly types?: readonly string[];
}

export interface QueueDepth {
	readonly pending: number;
	readonly running: number;
	readonly failed: number;
}

export interface JobQueue {
	enqueue(type: string, payload: unknown, options?: EnqueueOptions): JobRecord;
	lease(owner: string, options?: LeaseOptions): readonly JobRecord[];
	ack(id: string, owner: string): boolean;
	fail(
		id: string,
		owner: string,
		error: unknown,
		retryDelayMs?: number,
	): boolean;
	extendLease(id: string, owner: string, leaseMs: number): boolean;
	depth(): QueueDepth;
	close(): void;
}

export interface InMemoryJobQueueOptions {
	readonly now?: () => number;
	readonly defaultLeaseMs?: number;
	readonly maxDelayMs?: number;
}

interface MutableJob {
	id: string;
	type: string;
	payload: unknown;
	priority: number;
	runAt: number;
	attempts: number;
	maxAttempts: number;
	status: JobStatus;
	leaseOwner: string | null;
	leaseUntil: number | null;
	lastError: string | null;
	createdAt: number;
}

function toRecord(job: MutableJob): JobRecord {
	return {
		id: job.id,
		type: job.type,
		payload: job.payload,
		priority: job.priority,
		runAt: job.runAt,
		attempts: job.attempts,
		maxAttempts: job.maxAttempts,
		status: job.status,
		leaseOwner: job.leaseOwner,
		leaseUntil: job.leaseUntil,
		lastError: job.lastError,
		createdAt: job.createdAt,
	};
}

/**
 * 进程内队列：优先级（大者先）、延迟、租约、重试与死信。
 *
 * 跨进程边界（明确契约）：
 * - 状态只在当前进程内存中，进程崩溃即丢失，多实例之间互不可见；
 * - 需要跨进程/跨重启的可靠任务必须写入租户库 outbox（tenant-data 的
 *   outbox API），由 `worker-cli` 的 outbox 轮询（至少一次投递）消费，
 *   处理端必须幂等；
 * - 不要把本队列当作多实例共享调度器；生产多实例部署时，定时/后台任务
 *   要么每个实例使用幂等键重复执行，要么进 outbox 由单个 worker 认领。
 */
export class InMemoryJobQueue implements JobQueue {
	readonly #jobs = new Map<string, MutableJob>();
	readonly #now: () => number;
	readonly #defaultLeaseMs: number;
	readonly #maxDelayMs: number;
	#closed = false;

	constructor(options: InMemoryJobQueueOptions = {}) {
		this.#now = options.now ?? (() => Date.now());
		this.#defaultLeaseMs = options.defaultLeaseMs ?? 30_000;
		this.#maxDelayMs = options.maxDelayMs ?? 24 * 60 * 60 * 1_000;
	}

	enqueue(
		type: string,
		payload: unknown,
		options: EnqueueOptions = {},
	): JobRecord {
		if (this.#closed) throw new Error("队列已关闭");
		if (type.trim().length === 0) throw new Error("任务类型不能为空");
		const now = this.#now();
		const delayMs = Math.max(
			0,
			Math.min(options.delayMs ?? 0, this.#maxDelayMs),
		);
		const job: MutableJob = {
			id: options.id ?? randomUUID(),
			type,
			payload,
			priority: Math.trunc(options.priority ?? 0),
			runAt: now + delayMs,
			attempts: 0,
			maxAttempts: Math.max(1, Math.trunc(options.maxAttempts ?? 3)),
			status: "pending",
			leaseOwner: null,
			leaseUntil: null,
			lastError: null,
			createdAt: now,
		};
		this.#jobs.set(job.id, job);
		return toRecord(job);
	}

	lease(owner: string, options: LeaseOptions = {}): readonly JobRecord[] {
		const now = this.#now();
		this.#reclaimExpired(now);
		const limit = Math.max(1, Math.min(options.limit ?? 1, 100));
		const leaseMs = Math.max(1_000, options.leaseMs ?? this.#defaultLeaseMs);
		const types = options.types === undefined ? null : new Set(options.types);
		const eligible = [...this.#jobs.values()]
			.filter(
				(job) =>
					job.status === "pending" &&
					job.runAt <= now &&
					(types === null || types.has(job.type)),
			)
			.sort((left, right) => {
				if (left.priority !== right.priority) {
					return right.priority - left.priority;
				}
				if (left.runAt !== right.runAt) return left.runAt - right.runAt;
				return left.createdAt - right.createdAt;
			})
			.slice(0, limit);
		for (const job of eligible) {
			job.status = "running";
			job.leaseOwner = owner;
			job.leaseUntil = now + leaseMs;
			job.attempts += 1;
		}
		return eligible.map(toRecord);
	}

	/** 租约到期的任务回到待处理；已用尽次数的进入死信，避免崩溃 worker 永久占用。 */
	#reclaimExpired(now: number): void {
		for (const job of this.#jobs.values()) {
			if (job.status !== "running") continue;
			if (job.leaseUntil === null || job.leaseUntil > now) continue;
			job.lastError = "租约到期";
			job.leaseOwner = null;
			job.leaseUntil = null;
			if (job.attempts >= job.maxAttempts) {
				job.status = "failed";
			} else {
				job.status = "pending";
				job.runAt = now;
			}
		}
	}

	ack(id: string, owner: string): boolean {
		const job = this.#jobs.get(id);
		if (job === undefined || job.status !== "running") return false;
		if (job.leaseOwner !== owner) return false;
		job.status = "done";
		job.leaseOwner = null;
		job.leaseUntil = null;
		return true;
	}

	fail(
		id: string,
		owner: string,
		error: unknown,
		retryDelayMs = 1_000,
	): boolean {
		const job = this.#jobs.get(id);
		if (job === undefined || job.status !== "running") return false;
		if (job.leaseOwner !== owner) return false;
		job.lastError = error instanceof Error ? error.message : String(error);
		job.leaseOwner = null;
		job.leaseUntil = null;
		if (job.attempts >= job.maxAttempts) {
			job.status = "failed";
		} else {
			job.status = "pending";
			const backoff = Math.max(
				0,
				Math.min(
					retryDelayMs * 2 ** Math.max(0, job.attempts - 1),
					this.#maxDelayMs,
				),
			);
			job.runAt = this.#now() + backoff;
		}
		return true;
	}

	extendLease(id: string, owner: string, leaseMs: number): boolean {
		const job = this.#jobs.get(id);
		if (job === undefined || job.status !== "running") return false;
		if (job.leaseOwner !== owner) return false;
		job.leaseUntil = this.#now() + Math.max(1_000, leaseMs);
		return true;
	}

	depth(): QueueDepth {
		let pending = 0;
		let running = 0;
		let failed = 0;
		for (const job of this.#jobs.values()) {
			if (job.status === "pending") pending += 1;
			else if (job.status === "running") running += 1;
			else if (job.status === "failed") failed += 1;
		}
		return { pending, running, failed };
	}

	close(): void {
		this.#closed = true;
	}
}
