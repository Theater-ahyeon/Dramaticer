import { describe, expect, it, vi } from "vitest";
import {
	InMemoryJobQueue,
	InMemoryTelemetry,
	JobWorker,
} from "../src/index.js";

function silentTelemetry(): InMemoryTelemetry {
	return new InMemoryTelemetry({ log: () => {}, otlpEndpoint: null });
}

describe("进程内队列", () => {
	it("按优先级、可运行时间与入队顺序租约", () => {
		let now = 1_000;
		const queue = new InMemoryJobQueue({ now: () => now });
		const low = queue.enqueue("a", { n: 1 }, { priority: 0 });
		const high = queue.enqueue("a", { n: 2 }, { priority: 10 });
		const delayed = queue.enqueue("a", { n: 3 }, { delayMs: 500 });
		const first = queue.lease("w1", { limit: 10 });
		expect(first.map((job) => job.id)).toEqual([high.id, low.id]);
		expect(first.every((job) => job.status === "running")).toBe(true);
		expect(first.every((job) => job.attempts === 1)).toBe(true);
		expect(queue.depth()).toEqual({ pending: 1, running: 2, failed: 0 });
		now += 500;
		const second = queue.lease("w1", { limit: 10 });
		expect(second.map((job) => job.id)).toEqual([delayed.id]);
		expect(queue.depth()).toEqual({ pending: 0, running: 3, failed: 0 });
	});

	it("按类型过滤并尊重租约数量上限", () => {
		const queue = new InMemoryJobQueue();
		queue.enqueue("a", {});
		queue.enqueue("b", {});
		queue.enqueue("b", {});
		const leased = queue.lease("w1", { limit: 10, types: ["b"] });
		expect(leased).toHaveLength(2);
		expect(leased.every((job) => job.type === "b")).toBe(true);
		expect(queue.lease("w2", { limit: 1 })).toHaveLength(1);
	});

	it("ack 只接受租约持有者，重复 ack 失败", () => {
		const queue = new InMemoryJobQueue();
		const job = queue.enqueue("a", {});
		queue.lease("w1");
		expect(queue.ack(job.id, "w2")).toBe(false);
		expect(queue.ack(job.id, "w1")).toBe(true);
		expect(queue.ack(job.id, "w1")).toBe(false);
		expect(queue.depth()).toEqual({ pending: 0, running: 0, failed: 0 });
	});

	it("失败按指数退避重试，超过次数进入死信", () => {
		let now = 0;
		const queue = new InMemoryJobQueue({ now: () => now });
		const job = queue.enqueue("a", {}, { maxAttempts: 2 });
		queue.lease("w1");
		expect(queue.fail(job.id, "w1", new Error("first"), 100)).toBe(true);
		expect(queue.depth()).toEqual({ pending: 1, running: 0, failed: 0 });
		now += 99;
		expect(queue.lease("w1")).toHaveLength(0);
		now += 1;
		const [retried] = queue.lease("w1");
		expect(retried?.attempts).toBe(2);
		if (retried === undefined) throw new Error("没有重试任务");
		expect(queue.fail(retried.id, "w1", new Error("second"))).toBe(true);
		expect(queue.depth()).toEqual({ pending: 0, running: 0, failed: 1 });
	});

	it("extendLease 只允许持有者，关闭后拒绝入队", () => {
		const queue = new InMemoryJobQueue();
		const job = queue.enqueue("a", {});
		queue.lease("w1", { leaseMs: 1_000 });
		expect(queue.extendLease(job.id, "w2", 5_000)).toBe(false);
		expect(queue.extendLease(job.id, "w1", 5_000)).toBe(true);
		queue.close();
		expect(() => queue.enqueue("a", {})).toThrow(/已关闭/);
	});

	it("租约到期后由其他 worker 回收，次数耗尽进入死信", () => {
		let now = 1_000;
		const queue = new InMemoryJobQueue({ now: () => now });
		const job = queue.enqueue("a", {}, { maxAttempts: 2 });
		const [first] = queue.lease("w1", { leaseMs: 1_000 });
		expect(first?.leaseOwner).toBe("w1");
		now += 999;
		expect(queue.lease("w2", { leaseMs: 1_000 })).toHaveLength(0);
		now += 2;
		const [reclaimed] = queue.lease("w2", { leaseMs: 1_000 });
		expect(reclaimed?.id).toBe(job.id);
		expect(reclaimed?.attempts).toBe(2);
		expect(reclaimed?.leaseOwner).toBe("w2");
		now += 1_001;
		expect(queue.lease("w3", { leaseMs: 1_000 })).toHaveLength(0);
		expect(queue.depth()).toEqual({ pending: 0, running: 0, failed: 1 });
	});

	it("两个 worker 并发租约同一队列不会重复执行", async () => {
		const queue = new InMemoryJobQueue();
		const handled: string[] = [];
		const first = new JobWorker({ queue, pollIntervalMs: 20 });
		const second = new JobWorker({ queue, pollIntervalMs: 20 });
		first.register("demo", async (job) => {
			handled.push(job.id);
		});
		second.register("demo", async (job) => {
			handled.push(job.id);
		});
		const job = queue.enqueue("demo", {});
		await Promise.all([first.runOnce(), second.runOnce()]);
		expect(handled).toEqual([job.id]);
		expect(queue.depth()).toEqual({ pending: 0, running: 0, failed: 0 });
	});

	it("长任务按心跳续租，完成后停止续租", async () => {
		const queue = new InMemoryJobQueue();
		const extend = vi.spyOn(queue, "extendLease");
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const worker = new JobWorker({
			queue,
			concurrency: 1,
			heartbeatIntervalMs: 15,
			pollIntervalMs: 20,
		});
		worker.register("slow", async () => {
			await gate;
		});
		queue.enqueue("slow", {});
		const run = worker.runOnce();
		await new Promise((resolve) => setTimeout(resolve, 60));
		expect(extend).toHaveBeenCalled();
		release();
		await run;
		const calls = extend.mock.calls.length;
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(extend.mock.calls.length).toBe(calls);
		expect(queue.depth()).toEqual({ pending: 0, running: 0, failed: 0 });
	});

	it("空类型与非法租约参数有明确边界", () => {
		const queue = new InMemoryJobQueue();
		expect(() => queue.enqueue("  ", {})).toThrow(/不能为空/);
		expect(queue.lease("w1", { limit: 0 })).toHaveLength(0);
	});
});

describe("JobWorker", () => {
	it("runOnce 按并发租约、执行并 ack", async () => {
		const queue = new InMemoryJobQueue();
		const worker = new JobWorker({ queue, concurrency: 2, pollIntervalMs: 20 });
		const handled: string[] = [];
		worker.register("demo", async (job) => {
			handled.push(job.id);
		});
		const first = queue.enqueue("demo", {});
		const second = queue.enqueue("demo", {});
		const third = queue.enqueue("demo", {});
		await worker.runOnce();
		expect(handled.sort()).toEqual([first.id, second.id].sort());
		expect(queue.depth()).toEqual({ pending: 1, running: 0, failed: 0 });
		await worker.runOnce();
		expect(handled).toContain(third.id);
		expect(queue.depth()).toEqual({ pending: 0, running: 0, failed: 0 });
	});

	it("处理器抛错进入死信并记录失败指标", async () => {
		const telemetry = silentTelemetry();
		const queue = new InMemoryJobQueue();
		const worker = new JobWorker({
			queue,
			concurrency: 1,
			telemetry,
			pollIntervalMs: 20,
		});
		worker.register("boom", () => {
			throw new Error("handler failed");
		});
		queue.enqueue("boom", {}, { maxAttempts: 1 });
		await worker.runOnce();
		expect(queue.depth()).toEqual({ pending: 0, running: 0, failed: 1 });
		expect(telemetry.metricsText()).toContain(
			'job_runs_total{result="failed",type="boom"} 1',
		);
	});

	it("没有注册处理器时不租约任何任务", async () => {
		const queue = new InMemoryJobQueue();
		const worker = new JobWorker({ queue, pollIntervalMs: 20 });
		queue.enqueue("unknown", {});
		await worker.runOnce();
		expect(queue.depth()).toEqual({ pending: 1, running: 0, failed: 0 });
	});

	it("start/stop 可重复调用并等待在途任务", async () => {
		const queue = new InMemoryJobQueue();
		const worker = new JobWorker({ queue, pollIntervalMs: 20 });
		let runs = 0;
		worker.register("demo", () => {
			runs += 1;
		});
		queue.enqueue("demo", {});
		worker.start();
		await new Promise((resolve) => setTimeout(resolve, 80));
		await worker.stop();
		worker.start();
		await worker.stop();
		expect(runs).toBeGreaterThanOrEqual(1);
	});
});
