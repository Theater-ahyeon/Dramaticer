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

export interface BackgroundSchedulerOptions {
	readonly store: StoryStore;
	readonly runtime: BackgroundRuntimeSource;
	readonly createRegistry?: BackgroundRegistryFactory;
	readonly log: (line: string) => void;
	readonly limit?: number;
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
 * 回合结束后在后台补建并执行任务。队列按最近调度的故事优先，任何时刻只有一个
 * drain 在跑；每个 drain 内部按任务优先级降序、创建时间升序逐个执行。
 */
export class BackgroundScheduler {
	readonly #store: StoryStore;
	readonly #runtime: BackgroundRuntimeSource;
	readonly #createRegistry: BackgroundRegistryFactory | null;
	readonly #log: (line: string) => void;
	readonly #limit: number | undefined;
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

	constructor(options: BackgroundSchedulerOptions) {
		this.#store = options.store;
		this.#runtime = options.runtime;
		this.#createRegistry = options.createRegistry ?? null;
		this.#log = options.log;
		this.#limit = options.limit;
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
		const index = this.#queue.indexOf(storyId);
		if (index !== -1) this.#queue.splice(index, 1);
		this.#nextPriority += 1;
		this.#priorities.set(storyId, this.#nextPriority);
		this.#queue.unshift(storyId);
		this.#startPump();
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
				// 按最近一次调度排序放回队列：更新的故事排在它前面，旧的积压排在后面。
				const priority = this.#priorities.get(storyId) ?? 0;
				let index = 0;
				while (
					index < this.#queue.length &&
					(this.#priorities.get(this.#queue[index] ?? "") ?? 0) > priority
				) {
					index += 1;
				}
				this.#queue.splice(index, 0, storyId);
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
		const limitOpt = { limit: effectiveLimit };
		const result = await drainBackgroundJobs({
			store: this.#store,
			registry,
			client,
			storyId,
			kinds,
			...limitOpt,
			// 服务端不知道玩家下次什么时候输入；一轮结束后按间隙已经耗尽处理。
			sessionEnded: true,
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
				sessionEnded: true,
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
		return !stalled && runs.length >= effectiveLimit && pending > 0;
	}
}
