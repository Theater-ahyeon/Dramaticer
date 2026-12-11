import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { ActiveTurnStatus } from "@dramaticer/protocol";
import { fieldError } from "./routes-common.js";
import { SSE_HEARTBEAT_MS } from "./sse.js";

export const DEFAULT_DETACHED_STREAM_RETENTION_MS = 300_000;
export const DEFAULT_DETACHED_STREAM_MAX_EVENTS = 4_096;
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

type StreamEventFn<E extends object, R> = (
	event: keyof E & string,
	data: E[keyof E & string],
) => R;

export interface DetachedStreamHubOptions<E extends object, TMeta = undefined> {
	readonly idPrefix?: string;
	readonly retentionMs?: number;
	readonly maxEvents?: number;
	readonly slowThinkingNoticeMs?: number;
	readonly now?: () => number;
	readonly createCompactor?: () => StreamCompactor<E>;
	readonly isThinkingEvent?: StreamEventFn<E, boolean>;
	readonly isFirstTokenEvent?: StreamEventFn<E, boolean>;
	readonly resolveFirstTokenMs?: StreamEventFn<E, number | null | undefined>;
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
	readonly ownerClientId?: string | null;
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

export interface ReadOnlyStreamAttachment<E extends object> {
	readonly key: string;
	readonly runId: string;
	readonly status: Exclude<ActiveTurnStatus, "idle">;
	readonly ownerClientId: string | null;
	readonly takeoverCount: number;
	readonly readOnly: true;
	readonly firstSeq: number;
	readonly lastSeq: number;
	readonly bufferedEvents: readonly BufferedStreamEvent<E>[];
	readonly attachSse: (res: ServerResponse, fromSeq?: number) => Promise<void>;
}

export interface DetachedStreamTakeoverResult {
	readonly key: string;
	readonly runId: string;
	readonly previousOwnerClientId: string | null;
	readonly ownerClientId: string;
	readonly takeoverCount: number;
	readonly status: Exclude<ActiveTurnStatus, "idle">;
	readonly lastSeq: number;
}

export function formatSseFrame(
	seq: number,
	event: string,
	data: unknown,
): string {
	return `id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

export function resolveResumeFromSeq(
	req: IncomingMessage | undefined,
	url: URL,
): number {
	const fromParam = url.searchParams.get("from");
	if (fromParam !== null) {
		if (!/^(0|[1-9]\d*)$/.test(fromParam))
			throw fieldError("from", "from 必须是非负整数");
		const parsed = Number(fromParam);
		if (!Number.isSafeInteger(parsed))
			throw fieldError("from", "from 超出合法整数范围");
		return parsed;
	}
	const raw = req?.headers["last-event-id"];
	const header = (Array.isArray(raw) ? raw[0] : raw)?.trim();
	if (header !== undefined && /^(0|[1-9]\d*)$/.test(header)) {
		const parsed = Number(header);
		if (Number.isSafeInteger(parsed)) return parsed;
	}
	return 0;
}

export function wantsSseStream(req: IncomingMessage, url: URL): boolean {
	return (
		url.searchParams.get("from") !== null ||
		url.searchParams.get("stream") === "1" ||
		(req.headers.accept ?? "").includes("text/event-stream") ||
		req.headers["last-event-id"] !== undefined
	);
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

interface SessionCfg<E extends object, TMeta> {
	maxEvents: number;
	heartbeatMs: number;
	slowThinkingNoticeMs: number;
	now: () => number;
	compactor: StreamCompactor<E> | null;
	hooks: DetachedStreamHubOptions<E, TMeta>;
	onFinish: (s: DetachedStreamSession<E, TMeta>, retain: boolean) => void;
}

/** 后端脱离式流式会话：客户端断开不中止上游，O(1) 环形缓冲，内置心跳与多端只读/接管。 */
export class DetachedStreamSession<E extends object, TMeta = undefined> {
	readonly key: string;
	readonly streamId: string;
	readonly startedAt: number;
	meta: TMeta;
	ownerClientId: string | null;
	takeoverCount = 0;
	readonly #controller = new AbortController();
	readonly #done = Promise.withResolvers<void>();
	readonly #subscribers = new Set<{ res: ServerResponse; close: () => void }>();
	readonly #ring: (BufferedStreamEvent<E> | undefined)[];
	readonly #cfg: SessionCfg<E, TMeta>;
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

	constructor(
		input: SessionCfg<E, TMeta> & {
			key: string;
			streamId: string;
			meta: TMeta;
			ownerClientId?: string | null;
		},
	) {
		this.key = input.key;
		this.streamId = input.streamId;
		this.meta = input.meta;
		this.ownerClientId = input.ownerClientId ?? null;
		this.#cfg = {
			...input,
			heartbeatMs: Math.max(1, input.heartbeatMs),
			maxEvents: Math.max(1, input.maxEvents),
			slowThinkingNoticeMs: Math.max(1, input.slowThinkingNoticeMs),
		};
		this.#ring = new Array<BufferedStreamEvent<E> | undefined>(
			this.#cfg.maxEvents,
		);
		this.startedAt = input.now();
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
		const first = this.#ringCount > 0 ? this.#ring[this.#ringHead] : undefined;
		return first?.seq ?? (this.#compactedUpTo > 0 ? this.#compactedUpTo : 0);
	}

	setExternalRunId(runId: string): void {
		this.#externalRunId = runId;
	}
	takeover(clientId: string) {
		const previousOwnerClientId = this.ownerClientId;
		this.ownerClientId = clientId;
		this.takeoverCount += 1;
		return {
			previousOwnerClientId,
			ownerClientId: clientId,
			takeoverCount: this.takeoverCount,
		};
	}
	snapshotBufferedEvents(fromSeq = 0): readonly BufferedStreamEvent<E>[] {
		const floor = Math.max(0, Math.floor(fromSeq));
		const out: BufferedStreamEvent<E>[] = [];
		for (let i = 0; i < this.#ringCount; i += 1) {
			const entry = this.#ring[(this.#ringHead + i) % this.#cfg.maxEvents];
			if (entry !== undefined && entry.seq > floor) out.push(entry);
		}
		return out;
	}
	matchesRunId(runId: string): boolean {
		return (
			runId === "active" ||
			runId === this.streamId ||
			(this.#externalRunId !== null && runId === this.#externalRunId)
		);
	}

	emit<N extends keyof E & string>(event: N, data: E[N]): number {
		if (this.#settled) return this.lastSeq;
		if (this.#cfg.hooks.isThinkingEvent?.(event, data) === true) {
			this.#hasThinking = true;
		} else if (
			this.#cfg.hooks.isFirstTokenEvent?.(event, data) === true &&
			this.#firstTokenMs === null
		) {
			this.#firstTokenMs = Math.max(0, this.#cfg.now() - this.startedAt);
		}
		const explicitMs = this.#cfg.hooks.resolveFirstTokenMs?.(event, data);
		if (typeof explicitMs === "number" && Number.isFinite(explicitMs)) {
			this.#firstTokenMs = explicitMs;
		}
		const seq = this.#nextSeq++;
		const frame = formatSseFrame(seq, event, data);
		this.#pushRing({ seq, event, data, frame });
		for (const sub of [...this.#subscribers]) {
			if (!writeRaw(sub.res, frame)) sub.close();
		}
		return seq;
	}

	attach(res: ServerResponse, fromSeq = 0): Promise<void> {
		if (res.writableEnded || res.destroyed) return Promise.resolve();
		res.setTimeout?.(0);
		res.socket?.setKeepAlive?.(true, Math.max(1_000, this.#cfg.heartbeatMs));
		res.writeHead(200, {
			"Content-Type": "text/event-stream; charset=utf-8",
			"Cache-Control": "no-cache, no-transform",
			Connection: "keep-alive",
			"X-Accel-Buffering": "no",
		});
		res.flushHeaders();
		if (
			!this.#replayTo(res, Math.max(0, Math.floor(fromSeq))) ||
			this.#settled
		) {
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
		const subscriber = { res, close: () => detach(true) };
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

	#closeSession(status: "completed" | "aborted" | "error", retain: boolean) {
		if (this.#settled) return;
		this.#settled = true;
		this.#status = status;
		this.#finishedAt = this.#cfg.now();
		if (this.#heartbeatTimer !== undefined) {
			clearInterval(this.#heartbeatTimer);
			this.#heartbeatTimer = undefined;
		}
		this.#cfg.onFinish(this, retain);
		for (const sub of [...this.#subscribers]) sub.close();
		this.#done.resolve();
	}

	#pushRing(entry: BufferedStreamEvent<E>): void {
		if (this.#ringCount === this.#cfg.maxEvents) {
			const evicted = this.#ring[this.#ringHead];
			this.#ring[this.#ringHead] = undefined;
			this.#ringHead = (this.#ringHead + 1) % this.#cfg.maxEvents;
			this.#ringCount -= 1;
			if (evicted !== undefined) {
				this.#compactedUpTo = evicted.seq;
				this.#cfg.compactor?.fold(evicted);
			}
		}
		this.#ring[(this.#ringHead + this.#ringCount) % this.#cfg.maxEvents] =
			entry;
		this.#ringCount += 1;
	}

	#replayTo(res: ServerResponse, fromSeq: number): boolean {
		const upTo = this.#compactedUpTo;
		if (upTo > 0 && fromSeq < upTo && this.#cfg.compactor !== null) {
			for (const frame of this.#cfg.compactor.buildFrames(upTo)) {
				if (!writeRaw(res, frame)) return false;
			}
		}
		const replayFloor = Math.max(fromSeq, upTo);
		for (let i = 0; i < this.#ringCount; i += 1) {
			const entry = this.#ring[(this.#ringHead + i) % this.#cfg.maxEvents];
			if (entry !== undefined && entry.seq > replayFloor) {
				if (!writeRaw(res, entry.frame)) return false;
			}
		}
		return true;
	}

	#startKeepaliveTimer(): void {
		this.#heartbeatTimer = setInterval(() => {
			if (this.#settled) return;
			for (const sub of [...this.#subscribers]) {
				if (!writeRaw(sub.res, ": ping\n\n")) sub.close();
			}
			this.#maybeEmitSlowThinkingProgress();
		}, this.#cfg.heartbeatMs);
		this.#heartbeatTimer.unref();
	}

	#maybeEmitSlowThinkingProgress(): void {
		const onSlowThinking = this.#cfg.hooks.onSlowThinking;
		if (this.#settled || this.#firstTokenMs !== null || !onSlowThinking) return;
		const current = this.#cfg.now();
		const elapsedMs = current - this.startedAt;
		if (
			elapsedMs < this.#cfg.slowThinkingNoticeMs ||
			current - this.#lastSlowNoticeAt < this.#cfg.slowThinkingNoticeMs
		) {
			return;
		}
		this.#lastSlowNoticeAt = current;
		onSlowThinking(this, { elapsedMs, hasThinking: this.#hasThinking });
	}
}

/** 统一脱离式流式会话中心：互斥锁、终端保留窗口、多端只读挂接与显式接管。 */
export class DetachedStreamHub<E extends object, TMeta = undefined> {
	readonly #active = new Map<string, DetachedStreamSession<E, TMeta>>();
	readonly #retained = new Map<
		string,
		{
			session: DetachedStreamSession<E, TMeta>;
			expiresAt: number;
			now: () => number;
			timer: NodeJS.Timeout;
		}
	>();
	readonly #options: DetachedStreamHubOptions<E, TMeta>;

	constructor(options: DetachedStreamHubOptions<E, TMeta> = {}) {
		this.#options = options;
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
		const now = options.now ?? this.#options.now ?? Date.now;
		const retentionMs = Math.max(
			0,
			this.#options.retentionMs ?? DEFAULT_DETACHED_STREAM_RETENTION_MS,
		);
		const session = new DetachedStreamSession<E, TMeta>({
			key,
			streamId:
				options.streamId ??
				`${this.#options.idPrefix ?? "stream"}-${randomUUID()}`,
			meta: options.meta,
			ownerClientId: options.ownerClientId ?? null,
			heartbeatMs: options.heartbeatMs ?? SSE_HEARTBEAT_MS,
			maxEvents: Math.max(
				1,
				this.#options.maxEvents ?? DEFAULT_DETACHED_STREAM_MAX_EVENTS,
			),
			slowThinkingNoticeMs: Math.max(
				1,
				options.slowThinkingNoticeMs ??
					this.#options.slowThinkingNoticeMs ??
					DEFAULT_SLOW_THINKING_NOTICE_MS,
			),
			now,
			compactor: this.#options.createCompactor?.() ?? null,
			hooks: this.#options,
			onFinish: (finished, retain) => {
				if (this.#active.get(key) === finished) this.#active.delete(key);
				if (retain && retentionMs > 0) this.#retain(finished, now, retentionMs);
			},
		});
		this.#active.set(key, session);
		return session;
	}
	#resolveSession(
		key: string,
		runId?: string,
	): DetachedStreamSession<E, TMeta> | null {
		const session = this.getSession(key);
		if (session === null) return null;
		return runId !== undefined && !session.matchesRunId(runId) ? null : session;
	}
	attachStream(
		key: string,
		res: ServerResponse,
		options: AttachDetachedStreamOptions = {},
	): Promise<void> | null {
		const session = this.#resolveSession(key, options.runId);
		return session === null ? null : session.attach(res, options.fromSeq ?? 0);
	}
	attachReadOnly(
		key: string,
		options: AttachDetachedStreamOptions = {},
	): ReadOnlyStreamAttachment<E> | null {
		const session = this.#resolveSession(key, options.runId);
		if (session === null) return null;
		const baseFromSeq = options.fromSeq ?? 0;
		return {
			key,
			runId: session.publicRunId,
			status: session.status,
			ownerClientId: session.ownerClientId,
			takeoverCount: session.takeoverCount,
			readOnly: true,
			firstSeq: session.firstSeq,
			lastSeq: session.lastSeq,
			bufferedEvents: session.snapshotBufferedEvents(baseFromSeq),
			attachSse: (res, fromSeq = baseFromSeq) => session.attach(res, fromSeq),
		};
	}
	takeoverRun(
		key: string,
		clientId: string,
	): DetachedStreamTakeoverResult | null {
		const normalized = clientId.trim();
		if (normalized.length === 0) {
			throw fieldError("clientId", "clientId 必须是非空字符串");
		}
		const active = this.#active.get(key);
		if (active === undefined) return null;
		return {
			key,
			runId: active.publicRunId,
			...active.takeover(normalized),
			status: active.status,
			lastSeq: active.lastSeq,
		};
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
		return runId === "active"
			? { key, runId: "active", aborted: false, status: "idle" }
			: null;
	}
	async abortAll(reason: unknown = new Error("服务端关闭")): Promise<void> {
		const entries = [...this.#active.values()];
		for (const session of entries) session.abort(reason);
		await Promise.all(entries.map((s) => s.done));
		for (const key of [...this.#retained.keys()]) this.#clearRetained(key);
	}
	#retain(
		session: DetachedStreamSession<E, TMeta>,
		now: () => number,
		ms: number,
	): void {
		this.#clearRetained(session.key);
		const timer = setTimeout(() => {
			if (this.#retained.get(session.key)?.session === session) {
				this.#retained.delete(session.key);
			}
		}, ms);
		timer.unref();
		this.#retained.set(session.key, {
			session,
			expiresAt: now() + ms,
			now,
			timer,
		});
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
		if (entry !== undefined) {
			clearTimeout(entry.timer);
			this.#retained.delete(key);
		}
	}
}
