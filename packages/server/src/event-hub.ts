import type { IncomingMessage, ServerResponse } from "node:http";
import type { ServerEventKind, ServerEventPayload } from "@dramaticer/protocol";

interface EventSubscriber {
	readonly res: ServerResponse;
	readonly storyId: string | null;
	readonly heartbeat: ReturnType<typeof setInterval>;
}

const DEFAULT_EVENT_HUB_HEARTBEAT_MS = 25_000;
const MAX_SUBSCRIBERS = 64;

/**
 * 轻量全局 SSE 失效事件总线（`GET /api/events`）：
 * 回合状态变更、后台任务落盘或故事设置更新时主动推送失效信号，前端可按需刷新，消除盲目定时轮询。
 */
export class ServerEventHub {
	readonly #subscribers = new Set<EventSubscriber>();
	readonly #heartbeatMs: number;
	readonly #now: () => number;
	#closed = false;

	constructor(options?: {
		readonly heartbeatMs?: number;
		readonly now?: () => number;
	}) {
		this.#heartbeatMs = options?.heartbeatMs ?? DEFAULT_EVENT_HUB_HEARTBEAT_MS;
		this.#now = options?.now ?? Date.now;
	}

	get subscriberCount(): number {
		return this.#subscribers.size;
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
		const connected: ServerEventPayload = {
			kind: "connected",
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
		options?: {
			readonly storyId?: string | null;
			readonly detail?: Readonly<Record<string, unknown>>;
		},
	): void {
		if (this.#closed || this.#subscribers.size === 0) return;
		const payload: ServerEventPayload = {
			kind,
			...(options?.storyId === undefined ? {} : { storyId: options.storyId }),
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
