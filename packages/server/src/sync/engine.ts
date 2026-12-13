import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
	type EncryptedSyncKdfParams,
	type StoryStore,
	applyEncryptedSyncDelta,
	captureLocalSyncOplog,
	exportEncryptedSyncDelta,
	isReplayConflictError,
} from "@dramaticer/core";
import { decryptMediaBlob, encryptMediaBlob } from "./blob-crypto.js";
import {
	type PersistedEngineState,
	localMediaBlobPath,
	parseEnvelopeJson,
	readPersistedEngineState,
	writeLocalMediaBlob,
	writePersistedEngineState,
} from "./engine-helpers.js";
import {
	type RemoteSegmentRef,
	type SyncCycleResult,
	type SyncEngineState,
	type SyncEngineStatus,
	type SyncPullResult,
	type SyncPushResult,
	type SyncTransport,
	buildRemoteSegmentRef,
	isValidSha256Hex,
} from "./types.js";

const DEFAULT_DEBOUNCE_MS = 1_500;
const DEFAULT_POLL_INTERVAL_MS = 15_000;
const DEFAULT_RETRY_BASE_MS = 400;
const DEFAULT_RETRY_MAX_MS = 30_000;

export interface SyncEngineOptions {
	readonly store: StoryStore;
	readonly mediaDir: string;
	readonly passphrase: string;
	readonly transport: SyncTransport;
	/** 外部活跃并发守卫（接入 `TurnCoordinator.hasAnyActive()`）。 */
	readonly isBusy?: () => boolean;
	readonly debounceMs?: number;
	readonly pollIntervalMs?: number;
	readonly retryBaseDelayMs?: number;
	readonly retryMaxDelayMs?: number;
	readonly syncMediaOnPull?: boolean;
	readonly kdfParams?: EncryptedSyncKdfParams;
	readonly now?: () => number;
	readonly log?: (line: string) => void;
}

/**
 * 零手动后台加密自动同步引擎：
 * - 基于 `encrypted-sync.ts`（AES-256-GCM + scrypt + HLC + max-HLC LWW）；
 * - 支持防抖自动 Push、定时/按需自动 Pull、活跃重放 409 静默排队退避重试、媒体块按需懒同步；
 * - 所有定时器均 `.unref()`，支持 `pause()` / `resume()` / `close()` 安全托管。
 */
export class SyncEngine {
	readonly #store: StoryStore;
	readonly #mediaDir: string;
	readonly #passphrase: string;
	readonly #transport: SyncTransport;
	readonly #isBusy: () => boolean;
	readonly #debounceMs: number;
	readonly #pollIntervalMs: number;
	readonly #retryBaseDelayMs: number;
	readonly #retryMaxDelayMs: number;
	readonly #syncMediaOnPull: boolean;
	readonly #kdfParams: EncryptedSyncKdfParams | undefined;
	readonly #now: () => number;
	readonly #log: (line: string) => void;

	#running = false;
	#paused = false;
	#closed = false;
	#state: SyncEngineState = "idle";
	#pollTimer: ReturnType<typeof setInterval> | null = null;
	#debounceTimer: ReturnType<typeof setTimeout> | null = null;
	#backoffTimer: ReturnType<typeof setTimeout> | null = null;
	#abortController: AbortController | null = null;
	#inFlight: Promise<SyncCycleResult> | null = null;
	#rerunRequested = false;

	#deferredSegments = new Map<string, RemoteSegmentRef>();
	#consecutiveConflicts = 0;
	#conflictRetryCount = 0;
	#nextRetryAt: string | null = null;
	#lastSyncAt: string | null = null;
	#lastPushAt: string | null = null;
	#lastPullAt: string | null = null;
	#lastError: string | null = null;
	#pushedSegments = 0;
	#pulledSegments = 0;
	#pushedBlobs = 0;
	#pulledBlobs = 0;

	constructor(options: SyncEngineOptions) {
		this.#store = options.store;
		this.#mediaDir = options.mediaDir;
		this.#passphrase = options.passphrase;
		this.#transport = options.transport;
		this.#isBusy = options.isBusy ?? (() => false);
		this.#debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
		this.#pollIntervalMs = Math.max(
			200,
			options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS,
		);
		this.#retryBaseDelayMs = Math.max(
			20,
			options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_MS,
		);
		this.#retryMaxDelayMs = Math.max(
			this.#retryBaseDelayMs,
			options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_MS,
		);
		this.#syncMediaOnPull = options.syncMediaOnPull ?? true;
		this.#kdfParams = options.kdfParams;
		this.#now = options.now ?? (() => Date.now());
		this.#log = options.log ?? (() => {});
	}

	#clearTimers(): void {
		if (this.#pollTimer !== null) {
			clearInterval(this.#pollTimer);
			this.#pollTimer = null;
		}
		if (this.#debounceTimer !== null) {
			clearTimeout(this.#debounceTimer);
			this.#debounceTimer = null;
		}
		if (this.#backoffTimer !== null) {
			clearTimeout(this.#backoffTimer);
			this.#backoffTimer = null;
		}
		this.#nextRetryAt = null;
	}

	getStatus(): SyncEngineStatus {
		return {
			enabled: !this.#closed,
			running: this.#running && !this.#paused && !this.#closed,
			state: this.#paused ? "paused" : this.#state,
			deviceId: this.#store.getSyncDeviceId(),
			transportKind: this.#transport.kind,
			lastSyncAt: this.#lastSyncAt,
			lastPushAt: this.#lastPushAt,
			lastPullAt: this.#lastPullAt,
			lastError: this.#lastError,
			pendingConflictCount: this.#deferredSegments.size,
			conflictRetryCount: this.#conflictRetryCount,
			nextRetryAt: this.#nextRetryAt,
			pushedSegments: this.#pushedSegments,
			pulledSegments: this.#pulledSegments,
			pushedBlobs: this.#pushedBlobs,
			pulledBlobs: this.#pulledBlobs,
		};
	}

	/** 启动定时后台 Pull 与自动重试调度。 */
	start(): void {
		if (this.#closed || this.#running) return;
		this.#running = true;
		this.#paused = false;
		if (this.#state === "paused") this.#state = "idle";
		this.#pollTimer = setInterval(() => {
			if (this.#paused || this.#closed) return;
			void this.syncNow().catch((err: unknown) => {
				this.#recordError(err);
			});
		}, this.#pollIntervalMs);
		this.#pollTimer.unref?.();
	}

	/** 停止后台定时器（不销毁状态）。 */
	stop(): void {
		this.#running = false;
		this.#clearTimers();
		if (this.#state !== "error") this.#state = "idle";
	}

	/** 标记本地发生变更，按 `debounceMs` 合并防抖后自动推送。 */
	notifyLocalChange(): void {
		if (this.#closed || this.#paused) return;
		if (this.#debounceTimer !== null) {
			clearTimeout(this.#debounceTimer);
		}
		this.#debounceTimer = setTimeout(() => {
			this.#debounceTimer = null;
			if (this.#closed || this.#paused) return;
			void this.syncNow().catch((err: unknown) => {
				this.#recordError(err);
			});
		}, this.#debounceMs);
		this.#debounceTimer.unref?.();
	}

	async pause(options?: { readonly abortInFlight?: boolean }): Promise<void> {
		this.#paused = true;
		this.#clearTimers();
		if (options?.abortInFlight === true) {
			this.#abortController?.abort();
		}
		if (this.#inFlight !== null) {
			await this.#inFlight.catch(() => {});
		}
		this.#state = "paused";
	}

	resume(): void {
		if (this.#closed) return;
		this.#paused = false;
		if (this.#state === "paused") this.#state = "idle";
		if (this.#running && this.#pollTimer === null) {
			this.#pollTimer = setInterval(() => {
				if (this.#paused || this.#closed) return;
				void this.syncNow().catch((err: unknown) => {
					this.#recordError(err);
				});
			}, this.#pollIntervalMs);
			this.#pollTimer.unref?.();
		}
		if (this.#deferredSegments.size > 0) {
			this.#scheduleBackoff();
		}
	}

	async close(): Promise<void> {
		this.#closed = true;
		this.#running = false;
		this.#paused = true;
		this.#clearTimers();
		this.#abortController?.abort();
		if (this.#inFlight !== null) {
			await this.#inFlight.catch(() => {});
		}
	}

	#recordError(error: unknown): void {
		const message = error instanceof Error ? error.message : String(error);
		this.#lastError = message;
		this.#state = "error";
		this.#log(`[sync] error: ${message}`);
	}

	#scheduleBackoff(): void {
		if (this.#closed || this.#paused || this.#backoffTimer !== null) return;
		const exp = Math.min(this.#consecutiveConflicts, 8);
		const delayMs = Math.min(
			this.#retryMaxDelayMs,
			this.#retryBaseDelayMs * 2 ** exp,
		);
		this.#nextRetryAt = new Date(this.#now() + delayMs).toISOString();
		this.#state = "backoff";
		this.#backoffTimer = setTimeout(() => {
			this.#backoffTimer = null;
			this.#nextRetryAt = null;
			if (this.#closed || this.#paused) return;
			void this.syncNow().catch((err: unknown) => {
				this.#recordError(err);
			});
		}, delayMs);
		this.#backoffTimer.unref?.();
	}

	/** 立即执行一次完整 Push + Pull（单飞互斥，并发调用自动合并）。 */
	async syncNow(): Promise<SyncCycleResult> {
		if (this.#closed) throw new Error("同步引擎已关闭");
		if (this.#inFlight !== null) {
			this.#rerunRequested = true;
			return await this.#inFlight;
		}
		const run = this.#executeCycle();
		this.#inFlight = run;
		try {
			return await run;
		} finally {
			this.#inFlight = null;
			if (this.#rerunRequested && !this.#closed && !this.#paused) {
				this.#rerunRequested = false;
				this.notifyLocalChange();
			}
		}
	}

	async #executeCycle(): Promise<SyncCycleResult> {
		const ac = new AbortController();
		this.#abortController = ac;
		this.#state = "syncing";
		try {
			const push = await this.push(ac.signal);
			const pull = await this.pull(ac.signal);
			this.#lastSyncAt = new Date(this.#now()).toISOString();
			this.#lastError = null;
			if (this.#deferredSegments.size > 0) {
				this.#scheduleBackoff();
			} else {
				this.#consecutiveConflicts = 0;
				this.#state = this.#paused ? "paused" : "idle";
			}
			return { push, pull, status: this.getStatus() };
		} catch (error) {
			this.#recordError(error);
			throw error;
		} finally {
			if (this.#abortController === ac) {
				this.#abortController = null;
			}
		}
	}

	/** 仅执行推送：采集本地增量 oplog，生成不可变密文分段并上传新增加密媒体块。 */
	async push(signal?: AbortSignal): Promise<SyncPushResult> {
		const nowMs = this.#now();
		captureLocalSyncOplog(this.#store, { nowMs });
		const persisted = readPersistedEngineState(this.#store);
		const localDeviceId = this.#store.getSyncDeviceId();
		const oplogState = this.#store.getSyncOplogState();
		const pendingEntries = this.#store.listSyncOplogEntries({
			sinceSeq: persisted.lastPushedSeq,
		});
		const hasOwnEntries = pendingEntries.some(
			(e) => e.deviceId === localDeviceId,
		);

		let pushed = false;
		let segmentKey: string | null = null;
		let entryCount = 0;
		let fromSeq = persisted.lastPushedSeq;
		let toSeq = persisted.lastPushedSeq;

		if (hasOwnEntries) {
			const exported = exportEncryptedSyncDelta(this.#store, {
				passphrase: this.#passphrase,
				sinceSeq: persisted.lastPushedSeq,
				nowMs,
				...(this.#kdfParams === undefined
					? {}
					: { kdfParams: this.#kdfParams }),
			});
			if (exported.summary.entryCount > 0) {
				const ref = buildRemoteSegmentRef(
					localDeviceId,
					exported.summary.fromSeq,
					exported.summary.toSeq,
					randomUUID().slice(0, 12),
				);
				await this.#transport.putSegment(
					ref,
					JSON.stringify(exported.envelope),
					signal,
				);
				persisted.lastPushedSeq = exported.summary.toSeq;
				pushed = true;
				segmentKey = ref.key;
				entryCount = exported.summary.entryCount;
				fromSeq = exported.summary.fromSeq;
				toSeq = exported.summary.toSeq;
				this.#pushedSegments += 1;
				this.#lastPushAt = new Date(nowMs).toISOString();
			}
		} else if (oplogState.latestSeq > persisted.lastPushedSeq) {
			persisted.lastPushedSeq = oplogState.latestSeq;
		}

		const blobsUploaded = await this.#uploadPendingBlobs(persisted, signal);
		writePersistedEngineState(this.#store, persisted);
		return {
			pushed,
			segmentKey,
			entryCount,
			fromSeq,
			toSeq,
			blobsUploaded,
		};
	}

	async #uploadPendingBlobs(
		persisted: PersistedEngineState,
		signal?: AbortSignal,
	): Promise<number> {
		const uploadedSet = new Set(persisted.uploadedBlobs);
		const rows = this.#store.extensionDb
			.prepare("SELECT sha256 FROM media_blobs ORDER BY created_at ASC")
			.all() as { readonly sha256: string }[];
		let count = 0;
		for (const row of rows) {
			const sha = row.sha256.trim().toLowerCase();
			if (!isValidSha256Hex(sha) || uploadedSet.has(sha)) continue;
			const localPath = localMediaBlobPath(this.#mediaDir, sha);
			if (!existsSync(localPath)) continue;
			const alreadyRemote = await this.#transport.hasBlob(sha, signal);
			if (!alreadyRemote) {
				const rawBytes = readFileSync(localPath);
				const encrypted = encryptMediaBlob(
					this.#passphrase,
					sha,
					rawBytes,
					this.#kdfParams === undefined ? {} : { kdfParams: this.#kdfParams },
				);
				await this.#transport.putBlob(sha, encrypted, signal);
				this.#pushedBlobs += 1;
				count += 1;
			}
			uploadedSet.add(sha);
		}
		persisted.uploadedBlobs = [...uploadedSet];
		return count;
	}

	/** 仅执行拉取与幂等合并；遇到活跃重放/回合 409 时静默入队并安排指数退避重试。 */
	async pull(signal?: AbortSignal): Promise<SyncPullResult> {
		const persisted = readPersistedEngineState(this.#store);
		const appliedSet = new Set(persisted.appliedSegments);
		const localDeviceId = this.#store.getSyncDeviceId();
		const remoteRefs = await this.#transport.listSegments(signal);

		const candidates = new Map<string, RemoteSegmentRef>();
		for (const ref of this.#deferredSegments.values()) {
			if (!appliedSet.has(ref.key)) candidates.set(ref.key, ref);
		}
		for (const ref of remoteRefs) {
			if (ref.deviceId === localDeviceId || appliedSet.has(ref.key)) continue;
			candidates.set(ref.key, ref);
		}

		const ordered = [...candidates.values()].sort(
			(a, b) =>
				a.fromSeq - b.fromSeq ||
				a.toSeq - b.toSeq ||
				a.key.localeCompare(b.key),
		);

		let segmentsApplied = 0;
		let segmentsSkipped = 0;
		let segmentsDeferred = 0;
		let entriesApplied = 0;
		let nodesInserted = 0;
		const diverging = new Set<string>();
		let hitConflict = false;

		for (const ref of ordered) {
			if (hitConflict || this.#isBusy()) {
				this.#deferredSegments.set(ref.key, ref);
				segmentsDeferred += 1;
				hitConflict = true;
				continue;
			}
			const rawText = await this.#transport.getSegment(ref.key, signal);
			if (rawText === null) {
				segmentsSkipped += 1;
				this.#deferredSegments.delete(ref.key);
				continue;
			}
			const envelope = parseEnvelopeJson(rawText);
			try {
				const summary = applyEncryptedSyncDelta(this.#store, {
					passphrase: this.#passphrase,
					envelope,
					nowMs: this.#now(),
				});
				appliedSet.add(ref.key);
				this.#deferredSegments.delete(ref.key);
				segmentsApplied += 1;
				entriesApplied += summary.applied;
				nodesInserted += summary.nodesInserted;
				this.#pulledSegments += 1;
				for (const sid of summary.divergingStoryIds) diverging.add(sid);
			} catch (error) {
				if (isReplayConflictError(error)) {
					this.#deferredSegments.set(ref.key, ref);
					segmentsDeferred += 1;
					hitConflict = true;
					this.#log(`[sync] deferred segment ${ref.key} due to 409 conflict`);
					continue;
				}
				throw error;
			}
		}

		if (hitConflict) {
			this.#consecutiveConflicts += 1;
			this.#conflictRetryCount += 1;
			this.#scheduleBackoff();
		} else if (this.#deferredSegments.size === 0) {
			this.#consecutiveConflicts = 0;
		}

		persisted.appliedSegments = [...appliedSet];
		writePersistedEngineState(this.#store, persisted);
		this.#lastPullAt = new Date(this.#now()).toISOString();

		const blobsDownloaded = this.#syncMediaOnPull
			? await this.syncMissingMediaBlobs(signal)
			: 0;

		return {
			segmentsApplied,
			segmentsSkipped,
			segmentsDeferred,
			entriesApplied,
			nodesInserted,
			blobsDownloaded,
			divergingStoryIds: [...diverging],
		};
	}

	/** 按需懒拉取单个媒体块：本地已存在直接跳过，否则下载密文、校验 SHA-256 并原子落盘。 */
	async ensureMediaBlob(
		sha256: string,
		signal?: AbortSignal,
	): Promise<boolean> {
		const normalized = sha256.trim().toLowerCase();
		if (!isValidSha256Hex(normalized)) {
			throw new Error(`非法媒体块 SHA-256：${sha256}`);
		}
		if (existsSync(localMediaBlobPath(this.#mediaDir, normalized))) {
			return false;
		}
		const encrypted = await this.#transport.getBlob(normalized, signal);
		if (encrypted === null) return false;
		const plain = decryptMediaBlob(this.#passphrase, normalized, encrypted);
		writeLocalMediaBlob(this.#mediaDir, normalized, plain);
		this.#pulledBlobs += 1;
		return true;
	}

	/** 补齐本地元数据表已存在但磁盘缺失的加密媒体块。 */
	async syncMissingMediaBlobs(signal?: AbortSignal): Promise<number> {
		const rows = this.#store.extensionDb
			.prepare("SELECT sha256 FROM media_blobs ORDER BY created_at ASC")
			.all() as { readonly sha256: string }[];
		let downloaded = 0;
		for (const row of rows) {
			const sha = row.sha256.trim().toLowerCase();
			if (!isValidSha256Hex(sha)) continue;
			if (existsSync(localMediaBlobPath(this.#mediaDir, sha))) continue;
			if (await this.ensureMediaBlob(sha, signal)) downloaded += 1;
		}
		return downloaded;
	}
}
