/** 原著抽取的后台调度：不绑定故事，也不占故事的每楼后台调用预算（I11）。 */
import type { LlmClient, StoryStore } from "@dramaticer/core";
import { canonStore } from "./canon-store.js";
import {
	CanonChapterInUseError,
	CanonNoTextExtractionError,
} from "./chapter-references.js";
import { runCanonCompilation } from "./compile.js";
import {
	extractCanonChapter,
	finalizeCanonExtraction,
	runCanonBookExtraction,
} from "./extract.js";

/** 后台模型客户端与别名；story 运行时的 `bookBackground()` 直接满足这个形状。 */
export interface CanonWorkerRuntime {
	readonly client: LlmClient;
	readonly model: string;
}

export interface CanonWorkerRuntimeSource {
	get(): Promise<CanonWorkerRuntime | null>;
}

export interface CanonWorkerUpdateEvent {
	readonly bookId: string;
	readonly kind: "extract" | "compile";
	readonly chapterId: string | null;
}

export interface CanonExtractionWorkerOptions {
	readonly store: StoryStore;
	readonly runtime: CanonWorkerRuntimeSource;
	readonly log: (line: string) => void;
	readonly onUpdate?: (event: CanonWorkerUpdateEvent) => void;
}

interface CanonWorkerTask {
	readonly bookId: string;
	readonly chapterId: string | null;
	readonly mode: "resume" | "full";
	readonly kind: "extract" | "compile";
}

/**
 * 一次只跑一本书的章节（或单章重跑）。暂停由路由写库，
 * 引擎在每块之间检查状态；关闭服务时中止正在进行的请求并等循环退出。
 */
export class CanonExtractionWorker {
	readonly #store: StoryStore;
	readonly #runtime: CanonWorkerRuntimeSource;
	readonly #log: (line: string) => void;
	readonly #onUpdate: ((event: CanonWorkerUpdateEvent) => void) | undefined;
	readonly #queue: CanonWorkerTask[] = [];
	readonly #controller = new AbortController();
	#runController = new AbortController();
	#pump: Promise<void> | null = null;
	#activeBookId: string | null = null;
	#activeKind: CanonWorkerTask["kind"] | null = null;
	#paused = false;
	#closed = false;

	constructor(options: CanonExtractionWorkerOptions) {
		this.#store = options.store;
		this.#runtime = options.runtime;
		this.#log = options.log;
		this.#onUpdate = options.onUpdate;
	}

	startBook(bookId: string): void {
		this.#enqueue({ bookId, chapterId: null, mode: "resume", kind: "extract" });
	}

	reextractChapter(
		bookId: string,
		chapterId: string,
		mode: "resume" | "full",
	): void {
		this.#enqueue({ bookId, chapterId, mode, kind: "extract" });
	}

	startCompile(bookId: string): void {
		this.#enqueue({ bookId, chapterId: null, mode: "resume", kind: "compile" });
	}

	/** 预估页显示的后台模型；没有可用模型时返回 null。 */
	async modelAlias(): Promise<string | null> {
		try {
			return (await this.#runtime.get())?.model ?? null;
		} catch {
			return null;
		}
	}

	async waitForIdle(): Promise<void> {
		while (this.#pump !== null) await this.#pump;
	}

	async pause(
		options: { readonly abortInFlight?: boolean } = {},
	): Promise<void> {
		this.#paused = true;
		if (options.abortInFlight === true && !this.#runController.signal.aborted) {
			this.#runController.abort(new Error("原著后台调度暂停"));
		}
		await this.waitForIdle();
	}

	resume(): void {
		if (this.#closed) return;
		this.#paused = false;
		if (this.#runController.signal.aborted) {
			this.#runController = new AbortController();
		}
		if (this.#queue.length > 0 && this.#pump === null) {
			this.#pump = this.#runQueue();
		}
	}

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

	#enqueue(task: CanonWorkerTask): void {
		if (this.#closed) return;
		if (
			this.#activeBookId === task.bookId &&
			this.#activeKind === task.kind &&
			task.chapterId === null
		) {
			return;
		}
		const duplicate = this.#queue.some(
			(item) =>
				item.bookId === task.bookId &&
				item.chapterId === task.chapterId &&
				item.mode === task.mode &&
				item.kind === task.kind,
		);
		if (!duplicate) this.#queue.unshift(task);
		if (!this.#paused && this.#pump === null) this.#pump = this.#runQueue();
	}

	async #runQueue(): Promise<void> {
		try {
			while (!this.#closed && !this.#paused) {
				const task = this.#queue.shift();
				if (task === undefined) break;
				this.#activeBookId = task.bookId;
				this.#activeKind = task.kind;
				try {
					await this.#runTask(task);
				} catch (error) {
					const message =
						error instanceof Error ? error.message : String(error);
					const rejected =
						error instanceof CanonChapterInUseError ||
						error instanceof CanonNoTextExtractionError;
					this.#log(
						task.kind === "compile"
							? `全书汇编失败：${message}`
							: rejected
								? `原著抽取被拒绝：${message}`
								: `原著抽取失败：${message}`,
					);
					try {
						const db = canonStore(this.#store);
						if (task.kind === "compile") {
							db.finishCanonCompilation(task.bookId, "failed", message);
						} else {
							db.finishCanonExtraction(task.bookId, "failed", message);
						}
					} catch {
						// 书可能已被删除；没有可写的进度行。
					}
				} finally {
					this.#activeBookId = null;
					this.#activeKind = null;
					this.#onUpdate?.({
						bookId: task.bookId,
						kind: task.kind,
						chapterId: task.chapterId,
					});
				}
			}
		} finally {
			this.#pump = null;
		}
	}

	async #runTask(task: CanonWorkerTask): Promise<void> {
		const db = canonStore(this.#store);
		const pending =
			task.kind === "compile"
				? db.getCanonCompilation(task.bookId)?.status === "running"
				: db.getCanonExtraction(task.bookId)?.status === "running";
		// 排队期间被暂停或取消的任务不启动；开始按钮会重新排进来。
		if (!pending) return;
		const runtime = await this.#runtime.get();
		if (runtime === null) {
			if (task.kind === "compile") {
				db.finishCanonCompilation(
					task.bookId,
					"failed",
					"没有可用的后台模型：在设置里配置 background 或 settler 角色",
				);
			} else {
				db.finishCanonExtraction(
					task.bookId,
					"failed",
					"没有可用的后台模型：在设置里配置 background 或 settler 角色",
				);
			}
			return;
		}
		const signal = AbortSignal.any([
			this.#controller.signal,
			this.#runController.signal,
		]);
		const notify = (): void => {
			this.#onUpdate?.({
				bookId: task.bookId,
				kind: task.kind,
				chapterId: task.chapterId,
			});
		};
		if (task.kind === "compile") {
			await runCanonCompilation({
				store: this.#store,
				client: runtime.client,
				model: runtime.model,
				bookId: task.bookId,
				signal,
				onProgress: notify,
			});
			return;
		}
		if (task.chapterId === null) {
			await runCanonBookExtraction({
				store: this.#store,
				client: runtime.client,
				model: runtime.model,
				bookId: task.bookId,
				signal,
				onProgress: notify,
			});
			return;
		}
		await extractCanonChapter({
			store: this.#store,
			client: runtime.client,
			model: runtime.model,
			bookId: task.bookId,
			chapterId: task.chapterId,
			mode: task.mode,
			signal,
		});
		if (db.getCanonExtraction(task.bookId)?.status === "running") {
			finalizeCanonExtraction(this.#store, task.bookId);
		}
	}
}
