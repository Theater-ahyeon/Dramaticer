import {
	type BackgroundJobPlugin,
	type BackgroundJobRegistry,
	DEFAULT_BACKGROUND_JOB_LIMIT,
	type EmbeddingClient,
	type LlmClient,
	type StoryStore,
	createDefaultBackgroundJobRegistry,
	drainBackgroundJobs,
	readStoryBackgroundSwitches,
	resolveStoryBackgroundKinds,
} from "@dramaticer/core";
import type { ServerEventHub } from "./event-hub.js";

/** 调度只用运行时里的后台客户端、embedding 客户端与故事级任务注册表；测试可以给别的实现。 */
export interface BackgroundRuntime {
	readonly backgroundClient: LlmClient | null;
	readonly plannerClient: LlmClient | null;
	readonly embedder: EmbeddingClient | null;
	readonly backgroundRegistry?: BackgroundJobRegistry;
}

export interface BackgroundRuntimeSource {
	get(storyId: string): Promise<BackgroundRuntime>;
}

export type BackgroundRegistryFactory = (
	runtime: BackgroundRuntime,
) => BackgroundJobRegistry;

/** 按故事公平分桶单轮默认时间片上限（W4-A）：防止大导入/重放积压饿死其他故事。 */
export const DEFAULT_FAIR_BUCKET_SLICE = 2;

export interface BackgroundSchedulerOptions {
	readonly store: StoryStore;
	readonly runtime: BackgroundRuntimeSource;
	readonly createRegistry?: BackgroundRegistryFactory;
	readonly log: (line: string) => void;
	readonly limit?: number;
	/** 每个故事单轮最多执行的任务数（公平分桶时间片，默认 2）。 */
	readonly fairSliceLimit?: number;
	readonly now?: () => number;
	/** 额外注入的后台任务插件（如 `@dramaticer/visual-stage`）。 */
	readonly extraPlugins?: readonly BackgroundJobPlugin[];
	/** 一轮 drain 后若仍存在这些种类的 pending 任务则补跑一轮。 */
	readonly followUpJobKinds?: readonly string[];
	/** 判断指定故事当前是否正有前台回合生成中；活跃回合期间避让后台任务减少锁与额度争用。 */
	readonly isStoryBusy?: (storyId: string) => boolean;
	/** 可选事件总线：后台任务批次落盘后主动推送 `jobs.updated`。 */
	readonly eventHub?: ServerEventHub | null;
}

/**
 * 回合结束后在后台补建并执行任务。队列采用按故事公平分桶轮转（W4-A）：
 * 新调度的故事进入队头及时响应，每个故事每轮最多执行有界时间片后轮转至队尾，
 * 避免单个故事的大导入或重放积压饿死其他故事；任何时刻只有一个 drain 在跑。
 */
export class BackgroundScheduler {
	readonly #store: StoryStore;
	readonly #runtime: BackgroundRuntimeSource;
	readonly #createRegistry: BackgroundRegistryFactory | null;
	readonly #log: (line: string) => void;
	readonly #limit: number | undefined;
	readonly #fairSliceLimit: number;
	readonly #now: (() => number) | undefined;
	readonly #extraPlugins: readonly BackgroundJobPlugin[];
	readonly #followUpJobKinds: readonly string[];
	readonly #isStoryBusy: ((storyId: string) => boolean) | null;
	readonly #eventHub: ServerEventHub | null;
	readonly #queue: string[] = [];
	readonly #priorities = new Map<string, number>();
	#nextPriority = 0;
	readonly #controller = new AbortController();
	#runController = new AbortController();
	#pump: Promise<void> | null = null;
	#lastRegistry: BackgroundJobRegistry | null = null;
	#paused = false;
	#closed = false;
	readonly #deferredTimers = new Map<string, NodeJS.Timeout>();

	constructor(options: BackgroundSchedulerOptions) {
		this.#store = options.store;
		this.#runtime = options.runtime;
		this.#createRegistry = options.createRegistry ?? null;
		this.#log = options.log;
		this.#limit = options.limit;
		this.#fairSliceLimit = Math.max(
			1,
			Math.floor(options.fairSliceLimit ?? DEFAULT_FAIR_BUCKET_SLICE),
		);
		this.#now = options.now;
		this.#extraPlugins = options.extraPlugins ?? [];
		this.#followUpJobKinds = options.followUpJobKinds ?? [];
		this.#isStoryBusy = options.isStoryBusy ?? null;
		this.#eventHub = options.eventHub ?? null;
	}

	/** 是否注入了自定义的后台任务注册表工厂。 */
	hasCustomRegistry(): boolean {
		return this.#createRegistry !== null;
	}

	/** 返回最近运行或默认参数构造的后台任务注册表，供只读状态/预算查询使用。 */
	getRegistry(): BackgroundJobRegistry {
		if (this.#lastRegistry !== null) return this.#lastRegistry;
		if (this.#createRegistry !== null) {
			return this.#createRegistry({
				backgroundClient: null,
				plannerClient: null,
				embedder: null,
			});
		}
		return createDefaultBackgroundJobRegistry({
			embedder: null,
			plannerClient: null,
			extraPlugins: this.#extraPlugins,
		});
	}

	/** 把一个故事排进后台队列；最近调度的故事排在最前，重复调度只保留一次。 */
	schedule(storyId: string): void {
		if (this.#closed) return;
		this.#clearDeferredTimer(storyId);
		const index = this.#queue.indexOf(storyId);
		if (index !== -1) this.#queue.splice(index, 1);
		this.#nextPriority += 1;
		this.#priorities.set(storyId, this.#nextPriority);
		this.#queue.unshift(storyId);
		this.#startPump();
	}

	/** 从后台队列与延迟定时器中移除指定故事（用于永久删除故事前停止待执行任务）。 */
	unschedule(storyId: string): void {
		this.#clearDeferredTimer(storyId);
		const index = this.#queue.indexOf(storyId);
		if (index !== -1) this.#queue.splice(index, 1);
		this.#priorities.delete(storyId);
	}

	/** 暂停后台调度（可选中止当前轮次并等泵退出），供在线备份与原子恢复使用。 */
	async pause(
		options: { readonly abortInFlight?: boolean } = {},
	): Promise<void> {
		this.#paused = true;
		if (options.abortInFlight === true && !this.#runController.signal.aborted) {
			this.#runController.abort(new Error("后台调度暂停"));
		}
		await this.waitForIdle();
	}

	/** 恢复后台调度；若队列仍有待处理故事则立即重启泵。 */
	resume(): void {
		if (this.#closed) return;
		this.#paused = false;
		if (this.#runController.signal.aborted) {
			this.#runController = new AbortController();
		}
		if (this.#queue.length > 0) {
			this.#startPump();
		}
	}

	#startPump(): void {
		if (this.#paused || this.#closed || this.#pump !== null) return;
		let finishedSynchronously = false;
		const pump = this.#runQueue(() => {
			finishedSynchronously = true;
			this.#pump = null;
		});
		if (!finishedSynchronously) {
			this.#pump = pump;
		}
	}

	/** 等到队列里所有已排的任务都结束；服务端关闭时用它收尾。 */
	async waitForIdle(): Promise<void> {
		while (this.#pump !== null) await this.#pump;
	}

	/** 停止接收新任务，中止正在执行的处理器，并等队列退出。 */
	async close(): Promise<void> {
		if (this.#closed) return;
		this.#closed = true;
		this.#paused = true;
		this.#queue.length = 0;
		for (const storyId of this.#deferredTimers.keys()) {
			this.#clearDeferredTimer(storyId);
		}
		if (!this.#controller.signal.aborted) {
			this.#controller.abort(new Error("服务端关闭"));
		}
		if (!this.#runController.signal.aborted) {
			this.#runController.abort(new Error("服务端关闭"));
		}
		await this.waitForIdle();
	}

	async #runQueue(onDone: () => void): Promise<void> {
		try {
			while (!this.#closed && !this.#paused) {
				const storyId = this.#queue.shift();
				if (storyId === undefined) break;
				if (this.#isStoryBusy?.(storyId) === true) {
					// 前台回合生成结束后会再次 schedule(storyId)，此处让出避免争抢 SQLite 与上游额度。
					this.#priorities.delete(storyId);
					continue;
				}
				let more = false;
				try {
					more = await this.#runStory(storyId);
				} catch (error) {
					this.#log(
						`后台任务失败：${error instanceof Error ? error.message : String(error)}`,
					);
				}
				if (!more || this.#closed) {
					this.#priorities.delete(storyId);
					continue;
				}
				// 按故事公平分桶轮转：本轮时间片用尽且仍有积压时轮转至队尾，确保其他故事不被饿死。
				if (!this.#queue.includes(storyId)) {
					this.#queue.push(storyId);
				}
			}
		} finally {
			onDone();
		}
	}

	/** 跑一轮任务；还有下一轮可跑时返回 true。 */
	async #runStory(storyId: string): Promise<boolean> {
		const runtime = await this.#runtime.get(storyId);
		const client = runtime.backgroundClient;
		if (client === null) {
			this.#log("后台任务跳过：没有可用的后台客户端");
			return false;
		}
		const registry =
			this.#createRegistry !== null
				? this.#createRegistry(runtime)
				: (runtime.backgroundRegistry ??
					createDefaultBackgroundJobRegistry({
						embedder: runtime.embedder,
						plannerClient: runtime.plannerClient,
						extraPlugins: this.#extraPlugins,
					}));
		this.#lastRegistry = registry;
		const kinds = resolveStoryBackgroundKinds(
			registry,
			readStoryBackgroundSwitches(this.#store, storyId),
		);
		if (kinds.length === 0) return false;
		const signal = AbortSignal.any([
			this.#controller.signal,
			this.#runController.signal,
		]);
		const effectiveLimit = this.#limit ?? DEFAULT_BACKGROUND_JOB_LIMIT;
		// 多故事争用时启用按故事公平分桶时间片；单故事无竞争时保持完整批上限，避免单轮管线被半途截断。
		const sliceLimit =
			this.#queue.length > 0
				? Math.min(effectiveLimit, this.#fairSliceLimit)
				: effectiveLimit;
		const limitOpt = { limit: sliceLimit };
		const gapSeconds = this.#gapSeconds(storyId);
		const result = await drainBackgroundJobs({
			store: this.#store,
			registry,
			client,
			storyId,
			kinds,
			...limitOpt,
			gapSeconds,
			signal,
			...(this.#isStoryBusy === null ? {} : { isStoryBusy: this.#isStoryBusy }),
			...(this.#now === undefined ? {} : { now: this.#now }),
		});
		// 画面整理等会插一批待办记录；补跑指定 followUpJobKinds。
		const activeFollowUps = this.#followUpJobKinds.filter(
			(kind) =>
				registry.has(kind) &&
				this.#store.countBackgroundJobs({
					storyId,
					kinds: [kind],
				}).pending > 0,
		);
		let runs = result.runs;
		if (
			activeFollowUps.length > 0 &&
			!signal.aborted &&
			this.#isStoryBusy?.(storyId) !== true
		) {
			const followUp = await drainBackgroundJobs({
				store: this.#store,
				registry,
				client,
				storyId,
				kinds: activeFollowUps,
				...limitOpt,
				gapSeconds,
				signal,
				...(this.#isStoryBusy === null
					? {}
					: { isStoryBusy: this.#isStoryBusy }),
				...(this.#now === undefined ? {} : { now: this.#now }),
			});
			runs = [...runs, ...followUp.runs];
		}
		const failed = runs.filter((run) => run.status === "failed").length;
		this.#log(
			`后台任务 ${storyId}：新增 ${result.enqueued} 条，执行 ${runs.length} 条（失败 ${failed}，丢弃 ${result.discarded}）`,
		);
		// 本轮跑满批上限且未遇到失败退回 pending、且仍有剩余积压时换手重排，避免 >20 条积压滞留。
		const stalled = runs.some((run) => run.status === "pending");
		const pending = this.#store.countBackgroundJobs({ storyId }).pending;
		if (result.enqueued > 0 || runs.length > 0 || result.discarded > 0) {
			this.#eventHub?.publish("jobs.updated", {
				storyId,
				detail: {
					enqueued: result.enqueued,
					ran: runs.length,
					failed,
					pending,
				},
			});
		}
		if (
			!stalled &&
			!result.budget?.recentEvents.some(
				(event) => event.code === "budget_exhausted",
			)
		) {
			this.#armDeferredTimer(storyId, registry, kinds);
		}
		return !stalled && runs.length >= sliceLimit && pending > 0;
	}

	/** 当前路径最近一楼的时间戳（毫秒）；没有楼层或时间无效时返回 null。 */
	#latestNodeTimestamp(storyId: string): number | null {
		const headId = this.#store.getHeadState(storyId).headNodeId;
		if (headId === null) return null;
		let latest = Number.NEGATIVE_INFINITY;
		for (const node of this.#store.getPathMetaToNode(headId)) {
			const parsed = Date.parse(node.createdAt);
			if (Number.isFinite(parsed) && parsed > latest) latest = parsed;
		}
		return Number.isFinite(latest) ? latest : null;
	}

	/** 当前路径最近一楼落定到现在的真实间隙；没有楼层时视为尚未开始。 */
	#gapSeconds(storyId: string): number {
		const now = this.#now?.() ?? Date.now();
		const latest = this.#latestNodeTimestamp(storyId);
		return latest === null ? 0 : Math.max(0, (now - latest) / 1000);
	}

	/** 按最新楼层时间戳与待办创建时间重建唤醒；与 #gapSeconds 共用锚点避免 setTimeout(0) 空转。 */
	#armDeferredTimer(
		storyId: string,
		registry: BackgroundJobRegistry,
		kinds: readonly string[],
	): void {
		this.#clearDeferredTimer(storyId);
		if (this.#closed || this.#paused) return;
		const latestNodeAt = this.#latestNodeTimestamp(storyId);
		if (latestNodeAt === null) return;
		const deferredKinds = kinds.filter(
			(kind) => registry.get(kind)?.tier === "deferred",
		);
		if (deferredKinds.length === 0) return;
		const pending = this.#store.listBackgroundJobs({
			storyId,
			status: "pending",
			kinds: deferredKinds,
		});
		if (pending.length === 0) return;
		const gapMs = this.#store.getStorySettings(storyId).gapPlanSeconds * 1000;
		const jobTimes = pending
			.map((job) => Date.parse(job.createdAt))
			.filter(Number.isFinite);
		const earliestJobAt =
			jobTimes.length > 0 ? Math.min(...jobTimes) : latestNodeAt;
		const dueAt = Math.max(latestNodeAt, earliestJobAt) + gapMs;
		const now = this.#now?.() ?? Date.now();
		const delayMs = dueAt - now;
		if (delayMs <= 0) return;
		const timer = setTimeout(
			() => {
				this.#deferredTimers.delete(storyId);
				if (!this.#closed) this.schedule(storyId);
			},
			Math.min(2_147_483_647, delayMs),
		);
		timer.unref?.();
		this.#deferredTimers.set(storyId, timer);
	}

	#clearDeferredTimer(storyId: string): void {
		const timer = this.#deferredTimers.get(storyId);
		if (timer === undefined) return;
		clearTimeout(timer);
		this.#deferredTimers.delete(storyId);
	}
}
