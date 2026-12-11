import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
	JobHealthCounts,
	ServerConnectedEvent,
	ServerEventKind,
	ServerEventPayload,
} from "@dramaticer/protocol";

interface EventSubscriber {
	readonly res: ServerResponse;
	readonly storyId: string | null;
	readonly heartbeat: ReturnType<typeof setInterval>;
}

const DEFAULT_EVENT_HUB_HEARTBEAT_MS = 25_000;
const MAX_SUBSCRIBERS = 64;
const JOBS_THROTTLE_MS = 300;

export interface ServerEventPublishOptions {
	readonly storyId?: string | null;
	readonly nodeId?: string;
	readonly headRevision?: number;
	readonly memoryRevision?: number;
	readonly editRevision?: number;
	readonly activeRunId?: string | null;
	readonly healthCounts?: JobHealthCounts;
	readonly detail?: Readonly<Record<string, unknown>>;
}

interface PendingThrottledJob {
	readonly key: string;
	latestOptions: ServerEventPublishOptions;
	timer: ReturnType<typeof setTimeout>;
}

/**
 * 轻量全局 SSE 失效事件总线（`GET /api/events`）：
 * 回合状态变更、后台任务落盘或故事设置更新时主动推送失效信号，首帧下发 `{ bootId, versions }`（X7），
 * 客户端据此识别服务重启并按差异刷新，消除盲目定时轮询。
 */
export class ServerEventHub {
	readonly #bootId: string;
	readonly #subscribers = new Set<EventSubscriber>();
	readonly #heartbeatMs: number;
	readonly #now: () => number;
	readonly #versions = new Map<Exclude<ServerEventKind, "connected">, number>();
	readonly #lastJobEmitAt = new Map<string, number>();
	readonly #pendingJobs = new Map<string, PendingThrottledJob>();
	#closed = false;

	constructor(options?: {
		readonly bootId?: string;
		readonly heartbeatMs?: number;
		readonly now?: () => number;
	}) {
		this.#bootId = options?.bootId ?? randomUUID();
		this.#heartbeatMs = options?.heartbeatMs ?? DEFAULT_EVENT_HUB_HEARTBEAT_MS;
		this.#now = options?.now ?? Date.now;
	}

	get bootId(): string {
		return this.#bootId;
	}

	get subscriberCount(): number {
		return this.#subscribers.size;
	}

	getVersion(kind: Exclude<ServerEventKind, "connected">): number {
		return this.#versions.get(kind) ?? 0;
	}

	getVersions(): Readonly<Record<string, number>> {
		return Object.fromEntries(this.#versions);
	}

	attach(
		req: IncomingMessage,
		res: ServerResponse,
		storyId: string | null = null,
	): void {
		if (this.#closed) {
			res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
			res.end("server closing");
			return;
		}
		if (this.#subscribers.size >= MAX_SUBSCRIBERS) {
			const oldest = this.#subscribers.values().next().value;
			if (oldest !== undefined) {
				this.#detach(oldest);
				try {
					oldest.res.end();
				} catch {
					// 忽略已断开连接的关闭异常。
				}
			}
		}
		res.writeHead(200, {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-cache, no-transform",
			Connection: "keep-alive",
			"X-Accel-Buffering": "no",
		});
		const connected: ServerConnectedEvent = {
			kind: "connected",
			bootId: this.#bootId,
			versions: this.getVersions(),
			...(storyId === null ? {} : { storyId }),
			at: new Date(this.#now()).toISOString(),
		};
		this.#writeEvent(res, connected);

		const heartbeat = setInterval(() => {
			if (res.writableEnded || res.destroyed) {
				this.#detach(subscriber);
				return;
			}
			try {
				res.write(": keepalive\n\n");
			} catch {
				this.#detach(subscriber);
			}
		}, this.#heartbeatMs);
		heartbeat.unref?.();

		const subscriber: EventSubscriber = { res, storyId, heartbeat };
		this.#subscribers.add(subscriber);

		const cleanup = (): void => {
			this.#detach(subscriber);
		};
		req.once("close", cleanup);
		res.once("close", cleanup);
		res.once("error", cleanup);
	}

	publish(
		kind: Exclude<ServerEventKind, "connected">,
		options?: ServerEventPublishOptions,
	): void {
		if (this.#closed) return;
		this.#versions.set(kind, (this.#versions.get(kind) ?? 0) + 1);
		if (kind === "jobs.updated") {
			this.#publishThrottledJob(options ?? {});
			return;
		}
		this.#emitNow(kind, options);
	}

	#publishThrottledJob(options: ServerEventPublishOptions): void {
		const jobTag =
			typeof options.detail?.jobId === "number" ||
			typeof options.detail?.jobId === "string"
				? String(options.detail.jobId)
				: typeof options.detail?.kind === "string"
					? options.detail.kind
					: "story";
		const key = `${options.storyId ?? "__global__"}:${jobTag}`;
		const now = this.#now();
		const lastAt = this.#lastJobEmitAt.get(key) ?? Number.NEGATIVE_INFINITY;
		const elapsed = now - lastAt;
		if (elapsed >= JOBS_THROTTLE_MS) {
			const pending = this.#pendingJobs.get(key);
			if (pending !== undefined) {
				clearTimeout(pending.timer);
				this.#pendingJobs.delete(key);
			}
			this.#lastJobEmitAt.set(key, now);
			this.#emitNow("jobs.updated", options);
			return;
		}
		const existing = this.#pendingJobs.get(key);
		if (existing !== undefined) {
			existing.latestOptions = options;
			return;
		}
		const delay = Math.max(1, JOBS_THROTTLE_MS - elapsed);
		const entry: PendingThrottledJob = {
			key,
			latestOptions: options,
			timer: setTimeout(() => {
				this.#pendingJobs.delete(key);
				if (this.#closed) return;
				this.#lastJobEmitAt.set(key, this.#now());
				this.#emitNow("jobs.updated", entry.latestOptions);
			}, delay),
		};
		entry.timer.unref?.();
		this.#pendingJobs.set(key, entry);
	}

	#emitNow(
		kind: Exclude<ServerEventKind, "connected">,
		options?: ServerEventPublishOptions,
	): void {
		if (this.#closed || this.#subscribers.size === 0) return;
		const payload: ServerEventPayload = {
			kind,
			...(options?.storyId === undefined ? {} : { storyId: options.storyId }),
			...(options?.nodeId === undefined ? {} : { nodeId: options.nodeId }),
			...(options?.headRevision === undefined
				? {}
				: { headRevision: options.headRevision }),
			...(options?.memoryRevision === undefined
				? {}
				: { memoryRevision: options.memoryRevision }),
			...(options?.editRevision === undefined
				? {}
				: { editRevision: options.editRevision }),
			...(options?.activeRunId === undefined
				? {}
				: { activeRunId: options.activeRunId }),
			...(options?.healthCounts === undefined
				? {}
				: { healthCounts: options.healthCounts }),
			at: new Date(this.#now()).toISOString(),
			...(options?.detail === undefined ? {} : { detail: options.detail }),
		};
		const wire = formatSseEvent(payload);
		for (const sub of [...this.#subscribers]) {
			if (
				sub.storyId !== null &&
				payload.storyId !== undefined &&
				payload.storyId !== null &&
				sub.storyId !== payload.storyId
			) {
				continue;
			}
			if (sub.res.writableEnded || sub.res.destroyed) {
				this.#detach(sub);
				continue;
			}
			try {
				sub.res.write(wire);
			} catch {
				this.#detach(sub);
			}
		}
	}

	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		for (const pending of this.#pendingJobs.values()) {
			clearTimeout(pending.timer);
		}
		this.#pendingJobs.clear();
		for (const sub of [...this.#subscribers]) {
			this.#detach(sub);
			try {
				sub.res.end();
			} catch {
				// 忽略关闭期写异常。
			}
		}
	}

	#detach(sub: EventSubscriber): void {
		if (!this.#subscribers.delete(sub)) return;
		clearInterval(sub.heartbeat);
	}

	#writeEvent(res: ServerResponse, payload: ServerEventPayload): void {
		try {
			res.write(formatSseEvent(payload));
		} catch {
			// 写失败由 close/error 清理。
		}
	}
}

function formatSseEvent(payload: ServerEventPayload): string {
	return `event: ${payload.kind}\ndata: ${JSON.stringify(payload)}\n\n`;
}
