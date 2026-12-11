import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ActiveTurnStatus } from "@dramaticer/protocol";
import { fieldError } from "./routes-common.js";
import { SSE_HEARTBEAT_MS } from "./sse.js";

/** 终端状态（completed/aborted/error）在内存中保留的事件回放窗口（默认 5 分钟）。 */
export const DEFAULT_DETACHED_STREAM_RETENTION_MS = 300_000;

/** 单会话有序 SSE 事件环形缓冲上限；溢出时交由 compactor 折叠。 */
export const DEFAULT_DETACHED_STREAM_MAX_EVENTS = 4_096;

/** 等待首字超过该时长后触发慢思考保活通知（默认 15 秒）。 */
export const DEFAULT_SLOW_THINKING_NOTICE_MS = 15_000;

export interface BufferedStreamEvent<E extends object> {
	readonly seq: number;
	readonly event: keyof E & string;
	readonly data: E[keyof E & string];
	readonly frame: string;
}

export interface StreamCompactor<E extends object> {
	fold(entry: BufferedStreamEvent<E>): void;
	buildFrames(upToSeq: number): readonly string[];
}

export interface DetachedStreamHubOptions<E extends object, TMeta = undefined> {
	readonly idPrefix?: string;
	readonly retentionMs?: number;
	readonly maxEvents?: number;
	readonly slowThinkingNoticeMs?: number;
	readonly now?: () => number;
	readonly createCompactor?: () => StreamCompactor<E>;
	readonly isThinkingEvent?: (
		event: keyof E & string,
		data: E[keyof E & string],
	) => boolean;
	readonly isFirstTokenEvent?: (
		event: keyof E & string,
		data: E[keyof E & string],
	) => boolean;
	readonly resolveFirstTokenMs?: (
		event: keyof E & string,
		data: E[keyof E & string],
	) => number | null | undefined;
	readonly onSlowThinking?: (
		session: DetachedStreamSession<E, TMeta>,
		info: { readonly elapsedMs: number; readonly hasThinking: boolean },
	) => void;
}

export interface BeginDetachedStreamOptions<TMeta = undefined> {
	readonly meta: TMeta;
	readonly heartbeatMs?: number;
	readonly slowThinkingNoticeMs?: number;
	readonly now?: () => number;
	readonly streamId?: string;
}

export interface AttachDetachedStreamOptions {
	readonly fromSeq?: number;
	readonly runId?: string;
}

export interface DetachedStreamAbortResult {
	readonly key: string;
	readonly runId: string;
	readonly aborted: boolean;
	readonly status: ActiveTurnStatus;
}

interface Subscriber {
	readonly res: ServerResponse;
	readonly close: () => void;
}

export function formatSseFrame(
	seq: number,
	event: string,
	data: unknown,
): string {
	return `id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** 从 `?from=<seq>` 或 `Last-Event-ID` 请求头解析断线续接起点序号。 */
export function resolveResumeFromSeq(
	req: IncomingMessage | undefined,
	url: URL,
): number {
	const fromParam = url.searchParams.get("from");
	if (fromParam !== null) {
		if (!/^(0|[1-9]\d*)$/.test(fromParam)) {
			throw fieldError("from", "from 必须是非负整数");
		}
		const parsed = Number(fromParam);
		if (!Number.isSafeInteger(parsed)) {
			throw fieldError("from", "from 超出合法整数范围");
		}
		return parsed;
	}
	const rawHeader = req?.headers["last-event-id"];
	const header = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;
	if (typeof header === "string") {
		const trimmed = header.trim();
		if (/^(0|[1-9]\d*)$/.test(trimmed)) {
			const parsed = Number(trimmed);
			if (Number.isSafeInteger(parsed)) return parsed;
		}
	}
	return 0;
}

/** 判断请求是否要求返回 SSE 流（`?from`、`?stream=1`、`Accept: text/event-stream` 或 `Last-Event-ID`）。 */
export function wantsSseStream(req: IncomingMessage, url: URL): boolean {
	if (url.searchParams.get("from") !== null) return true;
	if (url.searchParams.get("stream") === "1") return true;
	const accept = req.headers.accept ?? "";
	if (accept.includes("text/event-stream")) return true;
	return req.headers["last-event-id"] !== undefined;
}

function writeRaw(res: ServerResponse, chunk: string): boolean {
	if (res.writableEnded || res.destroyed) return false;
	try {
		res.write(chunk);
		return true;
	} catch {
		return false;
	}
}

/**
 * 通用后端脱离式流式会话：
 * - 客户端断开仅移除 SSE 订阅者，绝不中止上游 `AbortController`；
 * - 使用固定容量的 O(1) 环形缓冲（头指针 + 计数，无 `Array.shift()`），溢出时交由 compactor 折叠；
 * - 内置心跳保活与慢思考进度回调。
 */
export class DetachedStreamSession<E extends object, TMeta = undefined> {
	readonly key: string;
	readonly streamId: string;
	readonly startedAt: number;
	meta: TMeta;
	readonly #controller = new AbortController();
	readonly #done = Promise.withResolvers<void>();
	readonly #subscribers = new Set<Subscriber>();
	readonly #ring: (BufferedStreamEvent<E> | undefined)[];
	readonly #maxEvents: number;
	readonly #heartbeatMs: number;
	readonly #slowThinkingNoticeMs: number;
	readonly #now: () => number;
	readonly #compactor: StreamCompactor<E> | null;
	readonly #hooks: DetachedStreamHubOptions<E, TMeta>;
	readonly #onFinish: (
		session: DetachedStreamSession<E, TMeta>,
		retain: boolean,
	) => void;
	#ringHead = 0;
	#ringCount = 0;
	#compactedUpTo = 0;
	#externalRunId: string | null = null;
	#status: Exclude<ActiveTurnStatus, "idle"> = "running";
	#firstTokenMs: number | null = null;
	#hasThinking = false;
	#finishedAt: number | null = null;
	#nextSeq = 1;
	#settled = false;
	#lastSlowNoticeAt = Number.NEGATIVE_INFINITY;
	#heartbeatTimer: NodeJS.Timeout | undefined;

	constructor(input: {
		readonly key: string;
		readonly streamId: string;
		readonly meta: TMeta;
		readonly heartbeatMs: number;
		readonly maxEvents: number;
		readonly slowThinkingNoticeMs: number;
		readonly now: () => number;
		readonly compactor: StreamCompactor<E> | null;
		readonly hooks: DetachedStreamHubOptions<E, TMeta>;
		readonly onFinish: (
			session: DetachedStreamSession<E, TMeta>,
			retain: boolean,
		) => void;
	}) {
		this.key = input.key;
		this.streamId = input.streamId;
		this.meta = input.meta;
		this.#heartbeatMs = Math.max(1, input.heartbeatMs);
		this.#maxEvents = Math.max(1, input.maxEvents);
		this.#ring = new Array<BufferedStreamEvent<E> | undefined>(this.#maxEvents);
		this.#slowThinkingNoticeMs = Math.max(1, input.slowThinkingNoticeMs);
		this.#now = input.now;
		this.startedAt = input.now();
		this.#compactor = input.compactor;
		this.#hooks = input.hooks;
		this.#onFinish = input.onFinish;
		this.#startKeepaliveTimer();
	}

	get signal(): AbortSignal {
		return this.#controller.signal;
	}
	get done(): Promise<void> {
		return this.#done.promise;
	}
	get status(): Exclude<ActiveTurnStatus, "idle"> {
		return this.#status;
	}
	get isFinished(): boolean {
		return this.#settled;
	}
	get externalRunId(): string | null {
		return this.#externalRunId;
	}
	get publicRunId(): string {
		return this.#externalRunId ?? this.streamId;
	}
	get lastSeq(): number {
		return this.#nextSeq - 1;
	}
	get firstTokenMs(): number | null {
		return this.#firstTokenMs;
	}
	get finishedAt(): number | null {
		return this.#finishedAt;
	}

	get firstSeq(): number {
		if (this.#ringCount > 0) {
			const first = this.#ring[this.#ringHead];
			if (first !== undefined) return first.seq;
		}
		return this.#compactedUpTo > 0 ? this.#compactedUpTo : 0;
	}

	setExternalRunId(runId: string): void {
		this.#externalRunId = runId;
	}

	matchesRunId(runId: string): boolean {
		if (runId === "active") return true;
		if (runId === this.streamId) return true;
		return this.#externalRunId !== null && runId === this.#externalRunId;
	}

	emit<N extends keyof E & string>(event: N, data: E[N]): number {
		if (this.#settled) return this.lastSeq;
		if (this.#hooks.isThinkingEvent?.(event, data) === true) {
			this.#hasThinking = true;
		} else if (this.#hooks.isFirstTokenEvent?.(event, data) === true) {
			if (this.#firstTokenMs === null) {
				this.#firstTokenMs = Math.max(0, this.#now() - this.startedAt);
			}
		}
		const explicitFirstTokenMs = this.#hooks.resolveFirstTokenMs?.(event, data);
		if (
			typeof explicitFirstTokenMs === "number" &&
			Number.isFinite(explicitFirstTokenMs)
		) {
			this.#firstTokenMs = explicitFirstTokenMs;
		}
		const seq = this.#nextSeq;
		this.#nextSeq += 1;
		const frame = formatSseFrame(seq, event, data);
		const entry: BufferedStreamEvent<E> = { seq, event, data, frame };
		this.#pushRing(entry);
		for (const sub of [...this.#subscribers]) {
			if (!writeRaw(sub.res, frame)) {
				sub.close();
			}
		}
		return seq;
	}

	attach(res: ServerResponse, fromSeq = 0): Promise<void> {
		if (res.writableEnded || res.destroyed) return Promise.resolve();
		const normalizedFrom = Math.max(0, Math.floor(fromSeq));
		res.setTimeout?.(0);
		res.socket?.setKeepAlive?.(true, Math.max(1_000, this.#heartbeatMs));
		res.writeHead(200, {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-cache, no-transform",
			Connection: "keep-alive",
			"X-Accel-Buffering": "no",
		});
		res.flushHeaders();

		if (!this.#replayTo(res, normalizedFrom)) {
			if (!res.writableEnded && !res.destroyed) res.end();
			return Promise.resolve();
		}
		if (this.#settled) {
			if (!res.writableEnded && !res.destroyed) res.end();
			return Promise.resolve();
		}

		const { promise, resolve } = Promise.withResolvers<void>();
		let closed = false;
		const detach = (endResponse: boolean): void => {
			if (closed) return;
			closed = true;
			res.off("close", onClose);
			this.#subscribers.delete(subscriber);
			if (endResponse && !res.writableEnded && !res.destroyed) res.end();
			resolve();
		};
		const onClose = (): void => detach(false);
		const subscriber: Subscriber = { res, close: () => detach(true) };
		this.#subscribers.add(subscriber);
		res.once("close", onClose);
		return promise;
	}

	abort(reason: unknown = new Error("用户主动停止生成")): void {
		if (!this.#controller.signal.aborted) this.#controller.abort(reason);
	}

	finish(status: "completed" | "aborted" | "error"): void {
		this.#closeSession(status, true);
	}

	discard(): void {
		this.#closeSession("error", false);
	}

	#closeSession(
		status: "completed" | "aborted" | "error",
		retain: boolean,
	): void {
		if (this.#settled) return;
		this.#settled = true;
		this.#status = status;
		this.#finishedAt = this.#now();
		this.#stopKeepaliveTimer();
		this.#onFinish(this, retain);
		for (const sub of [...this.#subscribers]) {
			sub.close();
		}
		this.#done.resolve();
	}

	#pushRing(entry: BufferedStreamEvent<E>): void {
		if (this.#ringCount === this.#maxEvents) {
			const evicted = this.#ring[this.#ringHead];
			this.#ring[this.#ringHead] = undefined;
			this.#ringHead = (this.#ringHead + 1) % this.#maxEvents;
			this.#ringCount -= 1;
			if (evicted !== undefined) {
				this.#compactedUpTo = evicted.seq;
				this.#compactor?.fold(evicted);
			}
		}
		const tail = (this.#ringHead + this.#ringCount) % this.#maxEvents;
		this.#ring[tail] = entry;
		this.#ringCount += 1;
	}

	#replayTo(res: ServerResponse, fromSeq: number): boolean {
		const compactedUpTo = this.#compactedUpTo;
		if (
			compactedUpTo > 0 &&
			fromSeq < compactedUpTo &&
			this.#compactor !== null
		) {
			const frames = this.#compactor.buildFrames(compactedUpTo);
			for (const frame of frames) {
				if (!writeRaw(res, frame)) return false;
			}
		}
		const replayFloor = Math.max(fromSeq, compactedUpTo);
		for (let i = 0; i < this.#ringCount; i += 1) {
			const entry = this.#ring[(this.#ringHead + i) % this.#maxEvents];
			if (entry === undefined || entry.seq <= replayFloor) continue;
			if (!writeRaw(res, entry.frame)) return false;
		}
		return true;
	}

	#startKeepaliveTimer(): void {
		this.#heartbeatTimer = setInterval(() => {
			if (this.#settled) return;
			for (const sub of [...this.#subscribers]) {
				if (!writeRaw(sub.res, ": ping\n\n")) {
					sub.close();
				}
			}
			this.#maybeEmitSlowThinkingProgress();
		}, this.#heartbeatMs);
		this.#heartbeatTimer.unref();
	}

	#stopKeepaliveTimer(): void {
		if (this.#heartbeatTimer !== undefined) {
			clearInterval(this.#heartbeatTimer);
			this.#heartbeatTimer = undefined;
		}
	}

	#maybeEmitSlowThinkingProgress(): void {
		if (this.#settled || this.#firstTokenMs !== null) return;
		const onSlowThinking = this.#hooks.onSlowThinking;
		if (onSlowThinking === undefined) return;
		const current = this.#now();
		const elapsedMs = current - this.startedAt;
		if (elapsedMs < this.#slowThinkingNoticeMs) return;
		if (current - this.#lastSlowNoticeAt < this.#slowThinkingNoticeMs) return;
		this.#lastSlowNoticeAt = current;
		onSlowThinking(this, { elapsedMs, hasThinking: this.#hasThinking });
	}
}

interface RetainedEntry<E extends object, TMeta> {
	readonly session: DetachedStreamSession<E, TMeta>;
	readonly expiresAt: number;
	readonly now: () => number;
	readonly timer: NodeJS.Timeout;
}

/**
 * 统一脱离式流式会话中心（5 合 1：turns / assistant / worldsmith / correct / replay）：
 * - 按资源 key 实施互斥锁（进行中再发请求返回 null -> 409）；
 * - 终端会话默认保留 >= 5 分钟（300_000 ms），支持 `?from=<seq>` 与 `Last-Event-ID` 无损续流；
 * - 服务端关闭时调用 `abortAll()` 统一中止全部活跃流并等待落盘收尾。
 */
export class DetachedStreamHub<E extends object, TMeta = undefined> {
	readonly #active = new Map<string, DetachedStreamSession<E, TMeta>>();
	readonly #retained = new Map<string, RetainedEntry<E, TMeta>>();
	readonly #idPrefix: string;
	readonly #retentionMs: number;
	readonly #maxEvents: number;
	readonly #slowThinkingNoticeMs: number;
	readonly #now: () => number;
	readonly #options: DetachedStreamHubOptions<E, TMeta>;

	constructor(options: DetachedStreamHubOptions<E, TMeta> = {}) {
		this.#options = options;
		this.#idPrefix = options.idPrefix ?? "stream";
		this.#retentionMs = Math.max(
			0,
			options.retentionMs ?? DEFAULT_DETACHED_STREAM_RETENTION_MS,
		);
		this.#maxEvents = Math.max(
			1,
			options.maxEvents ?? DEFAULT_DETACHED_STREAM_MAX_EVENTS,
		);
		this.#slowThinkingNoticeMs = Math.max(
			1,
			options.slowThinkingNoticeMs ?? DEFAULT_SLOW_THINKING_NOTICE_MS,
		);
		this.#now = options.now ?? Date.now;
	}

	isActive(key: string): boolean {
		return this.#active.has(key);
	}
	hasAnyActive(): boolean {
		return this.#active.size > 0;
	}
	activeCount(): number {
		return this.#active.size;
	}
	getActiveSession(key: string): DetachedStreamSession<E, TMeta> | null {
		return this.#active.get(key) ?? null;
	}
	getSession(key: string): DetachedStreamSession<E, TMeta> | null {
		return this.#active.get(key) ?? this.#getValidRetained(key);
	}

	begin(
		key: string,
		options: BeginDetachedStreamOptions<TMeta>,
	): DetachedStreamSession<E, TMeta> | null {
		if (this.#active.has(key)) return null;
		this.#clearRetained(key);
		const now = options.now ?? this.#now;
		const session = new DetachedStreamSession<E, TMeta>({
			key,
			streamId: options.streamId ?? `${this.#idPrefix}-${randomUUID()}`,
			meta: options.meta,
			heartbeatMs: options.heartbeatMs ?? SSE_HEARTBEAT_MS,
			maxEvents: this.#maxEvents,
			slowThinkingNoticeMs:
				options.slowThinkingNoticeMs ?? this.#slowThinkingNoticeMs,
			now,
			compactor: this.#options.createCompactor?.() ?? null,
			hooks: this.#options,
			onFinish: (finished, retain) => {
				if (this.#active.get(key) === finished) {
					this.#active.delete(key);
				}
				if (retain && this.#retentionMs > 0) {
					this.#retain(finished, now);
				}
			},
		});
		this.#active.set(key, session);
		return session;
	}

	attachStream(
		key: string,
		res: ServerResponse,
		options: AttachDetachedStreamOptions = {},
	): Promise<void> | null {
		const session = this.getSession(key);
		if (session === null) return null;
		if (options.runId !== undefined && !session.matchesRunId(options.runId)) {
			return null;
		}
		return session.attach(res, options.fromSeq ?? 0);
	}

	async abortSession(
		key: string,
		runId = "active",
		reason: unknown = new Error("用户主动停止生成"),
	): Promise<DetachedStreamAbortResult | null> {
		const active = this.#active.get(key);
		if (active !== undefined) {
			if (!active.matchesRunId(runId)) return null;
			active.abort(reason);
			await active.done;
			return {
				key,
				runId: active.publicRunId,
				aborted: active.status === "aborted",
				status: active.status,
			};
		}
		const retained = this.#getValidRetained(key);
		if (retained?.matchesRunId(runId)) {
			return {
				key,
				runId: retained.publicRunId,
				aborted: false,
				status: retained.status,
			};
		}
		if (runId === "active") {
			return {
				key,
				runId: "active",
				aborted: false,
				status: "idle",
			};
		}
		return null;
	}

	async abortAll(reason: unknown = new Error("服务端关闭")): Promise<void> {
		const entries = [...this.#active.values()];
		for (const session of entries) {
			session.abort(reason);
		}
		await Promise.all(entries.map((session) => session.done));
		for (const key of [...this.#retained.keys()]) {
			this.#clearRetained(key);
		}
	}

	#retain(session: DetachedStreamSession<E, TMeta>, now: () => number): void {
		this.#clearRetained(session.key);
		if (this.#retentionMs <= 0) return;
		const expiresAt = now() + this.#retentionMs;
		const timer = setTimeout(() => {
			const current = this.#retained.get(session.key);
			if (current?.session === session) {
				this.#retained.delete(session.key);
			}
		}, this.#retentionMs);
		timer.unref();
		this.#retained.set(session.key, { session, expiresAt, now, timer });
	}

	#getValidRetained(key: string): DetachedStreamSession<E, TMeta> | null {
		const entry = this.#retained.get(key);
		if (entry === undefined) return null;
		if (entry.now() >= entry.expiresAt) {
			this.#clearRetained(key);
			return null;
		}
		return entry.session;
	}

	#clearRetained(key: string): void {
		const entry = this.#retained.get(key);
		if (entry === undefined) return;
		clearTimeout(entry.timer);
		this.#retained.delete(key);
	}
}
