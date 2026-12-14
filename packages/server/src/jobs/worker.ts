import type { Telemetry } from "../observability/telemetry.js";
import type { JobQueue, JobRecord } from "./queue.js";

export type JobHandler = (job: JobRecord) => void | Promise<void>;

export interface JobWorkerOptions {
	readonly queue: JobQueue;
	readonly owner?: string;
	readonly concurrency?: number;
	readonly pollIntervalMs?: number;
	readonly leaseMs?: number;
	/** 续租间隔；默认租约的一半（至少 1 秒），测试可调小。 */
	readonly heartbeatIntervalMs?: number;
	readonly telemetry?: Telemetry;
	readonly now?: () => number;
}

/** 队列 worker：租约、并发、重试/死信与优雅停机。 */
export class JobWorker {
	readonly #queue: JobQueue;
	readonly #owner: string;
	readonly #concurrency: number;
	readonly #pollIntervalMs: number;
	readonly #leaseMs: number;
	readonly #heartbeatIntervalMs: number;
	readonly #telemetry: Telemetry | undefined;
	readonly #now: () => number;
	readonly #handlers = new Map<string, JobHandler>();
	readonly #inFlight = new Set<Promise<void>>();
	#timer: NodeJS.Timeout | null = null;
	#running = false;

	constructor(options: JobWorkerOptions) {
		this.#queue = options.queue;
		this.#owner = options.owner ?? `worker-${process.pid}`;
		this.#concurrency = Math.max(1, Math.trunc(options.concurrency ?? 4));
		this.#pollIntervalMs = Math.max(20, options.pollIntervalMs ?? 500);
		this.#leaseMs = Math.max(1_000, options.leaseMs ?? 30_000);
		this.#heartbeatIntervalMs = Math.max(
			10,
			options.heartbeatIntervalMs ?? Math.max(1_000, this.#leaseMs / 2),
		);
		this.#telemetry = options.telemetry;
		this.#now = options.now ?? (() => Date.now());
	}

	register(type: string, handler: JobHandler): this {
		this.#handlers.set(type, handler);
		return this;
	}

	start(): void {
		if (this.#running) return;
		this.#running = true;
		const tick = (): void => {
			if (!this.#running) return;
			void this.#drain();
			this.#timer = setTimeout(tick, this.#pollIntervalMs);
			this.#timer.unref?.();
		};
		this.#timer = setTimeout(tick, 0);
		this.#timer.unref?.();
	}

	async #drain(): Promise<void> {
		const available = this.#concurrency - this.#inFlight.size;
		if (available <= 0) return;
		const types = [...this.#handlers.keys()];
		if (types.length === 0) return;
		const jobs = this.#queue.lease(this.#owner, {
			limit: available,
			leaseMs: this.#leaseMs,
			types,
		});
		for (const job of jobs) {
			const task = this.#runJob(job).finally(() => {
				this.#inFlight.delete(task);
			});
			this.#inFlight.add(task);
		}
		this.#telemetry?.setGauge("job_queue_inflight", this.#inFlight.size);
		const depth = this.#queue.depth();
		this.#telemetry?.setGauge("job_queue_pending", depth.pending);
		this.#telemetry?.setGauge("job_queue_failed", depth.failed);
	}

	async #runJob(job: JobRecord): Promise<void> {
		const handler = this.#handlers.get(job.type);
		if (handler === undefined) return;
		const startedAt = this.#now();
		const heartbeat = setInterval(() => {
			this.#queue.extendLease(job.id, this.#owner, this.#leaseMs);
		}, this.#heartbeatIntervalMs);
		heartbeat.unref?.();
		try {
			await handler(job);
			const acked = this.#queue.ack(job.id, this.#owner);
			this.#telemetry?.recordCounter("job_runs_total", 1, {
				type: job.type,
				result: acked ? "done" : "lease_lost",
			});
			this.#telemetry?.recordCounter(
				"job_duration_ms_sum",
				this.#now() - startedAt,
				{ type: job.type },
			);
			this.#telemetry?.log("info", "任务完成", {
				jobId: job.id,
				type: job.type,
				attempts: job.attempts,
			});
		} catch (error) {
			this.#queue.fail(job.id, this.#owner, error);
			this.#telemetry?.recordCounter("job_runs_total", 1, {
				type: job.type,
				result: "failed",
			});
			this.#telemetry?.log("error", "任务失败", {
				jobId: job.id,
				type: job.type,
				attempts: job.attempts,
				error: error instanceof Error ? error.message : String(error),
			});
		} finally {
			clearInterval(heartbeat);
		}
	}

	/** 立即处理一批可租约任务；测试与定时任务可显式调用。 */
	async runOnce(): Promise<void> {
		const types = [...this.#handlers.keys()];
		if (types.length === 0) return;
		const jobs = this.#queue.lease(this.#owner, {
			limit: this.#concurrency,
			leaseMs: this.#leaseMs,
			types,
		});
		await Promise.allSettled(jobs.map(async (job) => await this.#runJob(job)));
	}

	async stop(): Promise<void> {
		this.#running = false;
		if (this.#timer !== null) {
			clearTimeout(this.#timer);
			this.#timer = null;
		}
		await Promise.allSettled([...this.#inFlight]);
	}
}
