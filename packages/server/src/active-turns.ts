import { randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import type {
	ActiveTurnStatus,
	ActiveTurnStatusView,
	DisplayedContent,
	DraftReplacePayload,
	SseEventMap,
	SseEventName,
	ToolCallPayload,
	TurnAbortResultView,
	TurnCommittedPayload,
	TurnProgressPayload,
	TurnStartedPayload,
	TurnSteeringPayload,
	WritingMode,
} from "@dramaticer/protocol";
import { SSE_HEARTBEAT_MS } from "./sse.js";

/** 回合结束后在内存中保留短窗口事件缓冲，防止断线重连竞态（默认 60 秒）。 */
export const DEFAULT_ACTIVE_TURN_RETENTION_MS = 60_000;

/** 单回合有序 SSE 事件环形缓冲上限；溢出时折叠为无损前缀快照，保证有界内存。 */
export const DEFAULT_ACTIVE_TURN_MAX_EVENTS = 4_096;

/** 等待首字超过该时长后发送慢思考保活进度事件（默认 15 秒）。 */
export const DEFAULT_SLOW_THINKING_NOTICE_MS = 15_000;

const MAX_COMPACTED_PROGRESS = 32;
const MAX_COMPACTED_STEERINGS = 32;
const MAX_COMPACTED_TOOL_CALLS = 64;

export interface ActiveTurnHubOptions {
	readonly retentionMs?: number;
	readonly maxEvents?: number;
	readonly slowThinkingNoticeMs?: number;
	readonly now?: () => number;
}

export interface BeginActiveTurnOptions {
	readonly mode?: WritingMode | null;
	readonly heartbeatMs?: number;
	readonly slowThinkingNoticeMs?: number;
	readonly now?: () => number;
}

export interface AttachActiveTurnOptions {
	readonly fromSeq?: number;
	readonly runId?: string;
}

interface BufferedEvent {
	readonly seq: number;
	readonly event: SseEventName;
	readonly data: SseEventMap[SseEventName];
	readonly frame: string;
}

interface CompactedPrefix {
	upToSeq: number;
	turnStarted: TurnStartedPayload | null;
	thinking: string;
	text: string;
	blocks: readonly DisplayedContent[] | null;
	draft: DraftReplacePayload | null;
	progress: TurnProgressPayload[];
	steerings: TurnSteeringPayload[];
	toolCalls: ToolCallPayload[];
	committed: TurnCommittedPayload | null;
}

interface Subscriber {
	readonly res: ServerResponse;
	readonly close: () => void;
}

function formatSseFrame(seq: number, event: string, data: unknown): string {
	return `id: ${seq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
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

function emptyCompactedPrefix(): CompactedPrefix {
	return {
		upToSeq: 0,
		turnStarted: null,
		thinking: "",
		text: "",
		blocks: null,
		draft: null,
		progress: [],
		steerings: [],
		toolCalls: [],
		committed: null,
	};
}

/**
 * 单个故事回合的后端流式生命周期会话：
 * - 持有上游 `AbortController`（客户端断开绝不触发中止，仅显式 `/abort` 或服务端关闭才中止）；
 * - 维护有序 SSE 事件环形缓冲（支持 `?from=<seq>` 无损回放与多订阅者广播）；
 * - 维护心跳保活与慢思考首字等待进度提示。
 */
export class ActiveTurnSession {
	readonly storyId: string;
	readonly streamId: string;
	readonly startedAt: number;
	readonly #controller = new AbortController();
	readonly #done = Promise.withResolvers<void>();
	readonly #subscribers = new Set<Subscriber>();
	readonly #buffer: BufferedEvent[] = [];
	readonly #compacted = emptyCompactedPrefix();
	readonly #maxEvents: number;
	readonly #heartbeatMs: number;
	readonly #slowThinkingNoticeMs: number;
	readonly #now: () => number;
	readonly #onFinish: (session: ActiveTurnSession, retain: boolean) => void;

	#mode: WritingMode | null;
	#userNodeId: string | null = null;
	#deepRunId: string | null = null;
	#status: Exclude<ActiveTurnStatus, "idle"> = "running";
	#firstTokenMs: number | null = null;
	#hasThinking = false;
	#finishedAt: number | null = null;
	#nextSeq = 1;
	#settled = false;
	#lastSlowNoticeAt = Number.NEGATIVE_INFINITY;
	#heartbeatTimer: NodeJS.Timeout | undefined;

	constructor(input: {
		readonly storyId: string;
		readonly mode: WritingMode | null;
		readonly heartbeatMs: number;
		readonly maxEvents: number;
		readonly slowThinkingNoticeMs: number;
		readonly now: () => number;
		readonly onFinish: (session: ActiveTurnSession, retain: boolean) => void;
	}) {
		this.storyId = input.storyId;
		this.streamId = `turn-${randomUUID()}`;
		this.#mode = input.mode;
		this.#heartbeatMs = Math.max(1, input.heartbeatMs);
		this.#maxEvents = Math.max(1, input.maxEvents);
		this.#slowThinkingNoticeMs = Math.max(1, input.slowThinkingNoticeMs);
		this.#now = input.now;
		this.startedAt = input.now();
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

	get deepRunId(): string | null {
		return this.#deepRunId;
	}

	get publicRunId(): string {
		return this.#deepRunId ?? this.streamId;
	}

	get lastSeq(): number {
		return this.#nextSeq - 1;
	}

	get firstSeq(): number {
		return (
			this.#buffer[0]?.seq ??
			(this.#compacted.upToSeq > 0 ? this.#compacted.upToSeq : 0)
		);
	}

	get firstTokenMs(): number | null {
		return this.#firstTokenMs;
	}

	get finishedAt(): number | null {
		return this.#finishedAt;
	}

	setUserNodeId(userNodeId: string): void {
		this.#userNodeId = userNodeId;
	}

	setMode(mode: WritingMode): void {
		this.#mode = mode;
	}

	setDeepRunId(runId: string): void {
		this.#deepRunId = runId;
	}

	matchesRunId(runId: string): boolean {
		if (runId === "active") return true;
		if (runId === this.streamId) return true;
		return this.#deepRunId !== null && runId === this.#deepRunId;
	}

	toStatusView(): ActiveTurnStatusView {
		return {
			storyId: this.storyId,
			active: !this.#settled,
			status: this.#status,
			runId: this.publicRunId,
			deepRunId: this.#deepRunId,
			userNodeId: this.#userNodeId,
			mode: this.#mode,
			lastSeq: this.lastSeq,
			firstSeq: this.firstSeq,
			startedAt: this.startedAt,
			firstTokenMs: this.#firstTokenMs,
			finishedAt: this.#finishedAt,
		};
	}

	/** 发布一条有序 SSE 事件：记入环形缓冲并广播给全部当前订阅者。 */
	emit<N extends SseEventName>(event: N, data: SseEventMap[N]): number {
		if (this.#settled) return this.lastSeq;
		if (event === "thinking.delta") {
			this.#hasThinking = true;
		} else if (
			(event === "text.delta" &&
				(data as SseEventMap["text.delta"]).delta.length > 0) ||
			event === "draft.replace"
		) {
			if (this.#firstTokenMs === null) {
				this.#firstTokenMs = Math.max(0, this.#now() - this.startedAt);
			}
		} else if (event === "turn.completed") {
			const completed = data as SseEventMap["turn.completed"];
			if (completed.firstTokenMs !== null) {
				this.#firstTokenMs = completed.firstTokenMs;
			}
		}
		const seq = this.#nextSeq;
		this.#nextSeq += 1;
		const frame = formatSseFrame(seq, event, data);
		const entry: BufferedEvent = { seq, event, data, frame };
		if (this.#buffer.length >= this.#maxEvents) {
			const evicted = this.#buffer.shift();
			if (evicted !== undefined) this.#foldEvicted(evicted);
		}
		this.#buffer.push(entry);
		for (const sub of [...this.#subscribers]) {
			if (!writeRaw(sub.res, frame)) {
				sub.close();
			}
		}
		return seq;
	}

	/**
	 * 挂载一个 SSE 订阅者：同步回放 `seq > fromSeq` 的事件，
	 * 若会话仍在运行则无缝转入实时订阅；客户端断开只移除订阅者，绝不中止上游。
	 */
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

		const detached = Promise.withResolvers<void>();
		let closed = false;
		const detach = (endResponse: boolean): void => {
			if (closed) return;
			closed = true;
			res.off("close", onClose);
			this.#subscribers.delete(subscriber);
			if (endResponse && !res.writableEnded && !res.destroyed) {
				res.end();
			}
			detached.resolve();
		};
		const onClose = (): void => {
			detach(false);
		};
		const subscriber: Subscriber = {
			res,
			close: () => detach(true),
		};
		this.#subscribers.add(subscriber);
		res.once("close", onClose);
		return detached.promise;
	}

	abort(reason: unknown = new Error("用户主动停止生成")): void {
		if (!this.#controller.signal.aborted) {
			this.#controller.abort(reason);
		}
	}

	/** 正常结束、中止或报错收尾：先移出活跃槽位并移入短窗口回放区，再关闭全部订阅者。 */
	finish(status: "completed" | "aborted" | "error"): void {
		if (this.#settled) return;
		this.#settled = true;
		this.#status = status;
		this.#finishedAt = this.#now();
		this.#stopKeepaliveTimer();
		this.#onFinish(this, true);
		for (const sub of [...this.#subscribers]) {
			sub.close();
		}
		this.#done.resolve();
	}

	/** 开流前准备阶段失败时直接作废，不进入短窗口回放区。 */
	discard(): void {
		if (this.#settled) return;
		this.#settled = true;
		this.#status = "error";
		this.#finishedAt = this.#now();
		this.#stopKeepaliveTimer();
		this.#onFinish(this, false);
		for (const sub of [...this.#subscribers]) {
			sub.close();
		}
		this.#done.resolve();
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
		const current = this.#now();
		const elapsedMs = current - this.startedAt;
		if (elapsedMs < this.#slowThinkingNoticeMs) return;
		if (current - this.#lastSlowNoticeAt < this.#slowThinkingNoticeMs) return;
		this.#lastSlowNoticeAt = current;
		const seconds = Math.max(1, Math.floor(elapsedMs / 1_000));
		const phase = this.#hasThinking ? "模型思考中" : "等待模型响应";
		const detail = `${phase}（已等待 ${seconds} 秒）`;
		this.emit("turn.progress", { phase, detail });
	}

	#foldEvicted(entry: BufferedEvent): void {
		this.#compacted.upToSeq = entry.seq;
		switch (entry.event) {
			case "turn.started":
				this.#compacted.turnStarted = entry.data as TurnStartedPayload;
				break;
			case "thinking.delta":
				this.#compacted.thinking += (
					entry.data as SseEventMap["thinking.delta"]
				).delta;
				break;
			case "text.delta":
				this.#compacted.text += (entry.data as SseEventMap["text.delta"]).delta;
				break;
			case "blocks.replace":
				this.#compacted.blocks = (
					entry.data as SseEventMap["blocks.replace"]
				).blocks;
				break;
			case "draft.replace":
				this.#compacted.draft = entry.data as DraftReplacePayload;
				break;
			case "turn.progress": {
				const progress = entry.data as TurnProgressPayload;
				this.#compacted.progress.push(progress);
				if (this.#compacted.progress.length > MAX_COMPACTED_PROGRESS) {
					this.#compacted.progress.shift();
				}
				break;
			}
			case "turn.steering": {
				const steering = entry.data as TurnSteeringPayload;
				this.#compacted.steerings.push(steering);
				if (this.#compacted.steerings.length > MAX_COMPACTED_STEERINGS) {
					this.#compacted.steerings.shift();
				}
				break;
			}
			case "tool.call": {
				const call = entry.data as ToolCallPayload;
				this.#compacted.toolCalls.push(call);
				if (this.#compacted.toolCalls.length > MAX_COMPACTED_TOOL_CALLS) {
					this.#compacted.toolCalls.shift();
				}
				break;
			}
			case "turn.committed":
				this.#compacted.committed = entry.data as TurnCommittedPayload;
				break;
			default:
				break;
		}
	}

	#replayTo(res: ServerResponse, fromSeq: number): boolean {
		const compactedUpTo = this.#compacted.upToSeq;
		if (compactedUpTo > 0 && fromSeq < compactedUpTo) {
			const frames = this.#buildCompactedCatchupFrames(compactedUpTo);
			for (const frame of frames) {
				if (!writeRaw(res, frame)) return false;
			}
		}
		const replayFloor = Math.max(fromSeq, compactedUpTo);
		for (const entry of this.#buffer) {
			if (entry.seq <= replayFloor) continue;
			if (!writeRaw(res, entry.frame)) return false;
		}
		return true;
	}

	#buildCompactedCatchupFrames(seq: number): string[] {
		const frames: string[] = [];
		const c = this.#compacted;
		if (c.turnStarted !== null) {
			frames.push(formatSseFrame(seq, "turn.started", c.turnStarted));
		}
		if (c.thinking.length > 0) {
			frames.push(formatSseFrame(seq, "thinking.delta", { delta: c.thinking }));
		}
		if (c.text.length > 0) {
			frames.push(formatSseFrame(seq, "text.delta", { delta: c.text }));
		}
		if (c.blocks !== null) {
			frames.push(formatSseFrame(seq, "blocks.replace", { blocks: c.blocks }));
		}
		if (c.draft !== null) {
			frames.push(formatSseFrame(seq, "draft.replace", c.draft));
		}
		for (const call of c.toolCalls) {
			frames.push(formatSseFrame(seq, "tool.call", call));
		}
		for (const progress of c.progress) {
			frames.push(formatSseFrame(seq, "turn.progress", progress));
		}
		for (const steering of c.steerings) {
			frames.push(formatSseFrame(seq, "turn.steering", steering));
		}
		if (c.committed !== null) {
			frames.push(formatSseFrame(seq, "turn.committed", c.committed));
		}
		return frames;
	}
}

interface RetainedEntry {
	readonly session: ActiveTurnSession;
	readonly expiresAt: number;
	readonly now: () => number;
	readonly timer: NodeJS.Timeout;
}

/**
 * 故事回合活跃生命周期中心：
 * 统一管理每个故事的进行中回合、断线/切页 SSE `?from=<seq>` 续接、
 * 显式 `/abort`、服务端关闭中止与完成后短窗口回放。
 */
export class ActiveTurnHub {
	readonly #active = new Map<string, ActiveTurnSession>();
	readonly #retained = new Map<string, RetainedEntry>();
	readonly #retentionMs: number;
	readonly #maxEvents: number;
	readonly #slowThinkingNoticeMs: number;
	readonly #now: () => number;

	constructor(options: ActiveTurnHubOptions = {}) {
		this.#retentionMs = Math.max(
			0,
			options.retentionMs ?? DEFAULT_ACTIVE_TURN_RETENTION_MS,
		);
		this.#maxEvents = Math.max(
			1,
			options.maxEvents ?? DEFAULT_ACTIVE_TURN_MAX_EVENTS,
		);
		this.#slowThinkingNoticeMs = Math.max(
			1,
			options.slowThinkingNoticeMs ?? DEFAULT_SLOW_THINKING_NOTICE_MS,
		);
		this.#now = options.now ?? Date.now;
	}

	isActive(storyId: string): boolean {
		return this.#active.has(storyId);
	}

	hasAnyActive(): boolean {
		return this.#active.size > 0;
	}

	activeCount(): number {
		return this.#active.size;
	}

	begin(
		storyId: string,
		options: BeginActiveTurnOptions = {},
	): ActiveTurnSession | null {
		if (this.#active.has(storyId)) return null;
		this.#clearRetained(storyId);
		const now = options.now ?? this.#now;
		const session = new ActiveTurnSession({
			storyId,
			mode: options.mode ?? null,
			heartbeatMs: options.heartbeatMs ?? SSE_HEARTBEAT_MS,
			maxEvents: this.#maxEvents,
			slowThinkingNoticeMs:
				options.slowThinkingNoticeMs ?? this.#slowThinkingNoticeMs,
			now,
			onFinish: (finished, retain) => {
				if (this.#active.get(storyId) === finished) {
					this.#active.delete(storyId);
				}
				if (retain && this.#retentionMs > 0) {
					this.#retain(finished, now);
				}
			},
		});
		this.#active.set(storyId, session);
		return session;
	}

	getStatus(storyId: string): ActiveTurnStatusView {
		const active = this.#active.get(storyId);
		if (active !== undefined) return active.toStatusView();
		const retained = this.#getValidRetained(storyId);
		if (retained !== null) return retained.toStatusView();
		return {
			storyId,
			active: false,
			status: "idle",
			runId: null,
			deepRunId: null,
			userNodeId: null,
			mode: null,
			lastSeq: 0,
			firstSeq: 0,
			startedAt: null,
			firstTokenMs: null,
			finishedAt: null,
		};
	}

	attachStream(
		storyId: string,
		res: ServerResponse,
		options: AttachActiveTurnOptions = {},
	): Promise<void> | null {
		const session =
			this.#active.get(storyId) ?? this.#getValidRetained(storyId);
		if (session === null) return null;
		if (options.runId !== undefined && !session.matchesRunId(options.runId)) {
			return null;
		}
		return session.attach(res, options.fromSeq ?? 0);
	}

	/** 显式中止指定故事的进行中回合，等待落库收尾后返回最终状态；runId 不匹配返回 null。 */
	async abortTurn(
		storyId: string,
		runId: string,
		reason: unknown = new Error("用户主动停止生成"),
	): Promise<TurnAbortResultView | null> {
		const active = this.#active.get(storyId);
		if (active !== undefined) {
			if (!active.matchesRunId(runId)) return null;
			active.abort(reason);
			await active.done;
			return {
				storyId,
				runId: active.publicRunId,
				aborted: active.status === "aborted",
				status: active.status,
			};
		}
		const retained = this.#getValidRetained(storyId);
		if (retained?.matchesRunId(runId)) {
			return {
				storyId,
				runId: retained.publicRunId,
				aborted: false,
				status: retained.status,
			};
		}
		if (runId === "active") {
			return {
				storyId,
				runId: "active",
				aborted: false,
				status: "idle",
			};
		}
		return null;
	}

	/** 服务端关闭时中止全部进行中回合，等待它们把已生成的内容落库，并清理全部定时句柄。 */
	async abortAll(reason: unknown = new Error("服务端关闭")): Promise<void> {
		const entries = [...this.#active.values()];
		for (const session of entries) {
			session.abort(reason);
		}
		await Promise.all(entries.map((session) => session.done));
		for (const storyId of [...this.#retained.keys()]) {
			this.#clearRetained(storyId);
		}
	}

	#retain(session: ActiveTurnSession, now: () => number): void {
		this.#clearRetained(session.storyId);
		const expiresAt = now() + this.#retentionMs;
		const timer = setTimeout(() => {
			const current = this.#retained.get(session.storyId);
			if (current?.session === session) {
				this.#retained.delete(session.storyId);
			}
		}, this.#retentionMs);
		timer.unref();
		this.#retained.set(session.storyId, { session, expiresAt, now, timer });
	}

	#getValidRetained(storyId: string): ActiveTurnSession | null {
		const entry = this.#retained.get(storyId);
		if (entry === undefined) return null;
		if (entry.now() >= entry.expiresAt) {
			this.#clearRetained(storyId);
			return null;
		}
		return entry.session;
	}

	#clearRetained(storyId: string): void {
		const entry = this.#retained.get(storyId);
		if (entry === undefined) return;
		clearTimeout(entry.timer);
		this.#retained.delete(storyId);
	}
}
