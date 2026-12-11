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
import {
	type BufferedStreamEvent,
	DEFAULT_DETACHED_STREAM_MAX_EVENTS,
	DEFAULT_DETACHED_STREAM_RETENTION_MS,
	DEFAULT_SLOW_THINKING_NOTICE_MS,
	DetachedStreamHub,
	type DetachedStreamSession,
	type StreamCompactor,
	formatSseFrame,
} from "./detached-stream-hub.js";

/** 回合结束后在内存中保留终端事件缓冲，防止移动端切后台/断线重连竞态（默认 5 分钟）。 */
export const DEFAULT_ACTIVE_TURN_RETENTION_MS =
	DEFAULT_DETACHED_STREAM_RETENTION_MS;

/** 单回合有序 SSE 事件环形缓冲上限；溢出时折叠为无损前缀快照，保证有界内存。 */
export const DEFAULT_ACTIVE_TURN_MAX_EVENTS =
	DEFAULT_DETACHED_STREAM_MAX_EVENTS;

export { DEFAULT_SLOW_THINKING_NOTICE_MS };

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

interface TurnSessionMeta {
	mode: WritingMode | null;
	userNodeId: string | null;
	deepRunId: string | null;
}

class BoundedRing<T> {
	readonly #items: (T | undefined)[];
	readonly #cap: number;
	#head = 0;
	#count = 0;

	constructor(capacity: number) {
		this.#cap = Math.max(1, capacity);
		this.#items = new Array<T | undefined>(this.#cap);
	}

	push(value: T): void {
		if (this.#count === this.#cap) {
			this.#items[this.#head] = value;
			this.#head = (this.#head + 1) % this.#cap;
			return;
		}
		this.#items[(this.#head + this.#count) % this.#cap] = value;
		this.#count += 1;
	}

	toArray(): T[] {
		const out: T[] = [];
		for (let i = 0; i < this.#count; i += 1) {
			const item = this.#items[(this.#head + i) % this.#cap];
			if (item !== undefined) out.push(item);
		}
		return out;
	}
}

class TurnStreamCompactor implements StreamCompactor<SseEventMap> {
	turnStarted: TurnStartedPayload | null = null;
	thinking = "";
	text = "";
	blocks: readonly DisplayedContent[] | null = null;
	draft: DraftReplacePayload | null = null;
	readonly progress = new BoundedRing<TurnProgressPayload>(
		MAX_COMPACTED_PROGRESS,
	);
	readonly steerings = new BoundedRing<TurnSteeringPayload>(
		MAX_COMPACTED_STEERINGS,
	);
	readonly toolCalls = new BoundedRing<ToolCallPayload>(
		MAX_COMPACTED_TOOL_CALLS,
	);
	committed: TurnCommittedPayload | null = null;

	fold(entry: BufferedStreamEvent<SseEventMap>): void {
		switch (entry.event) {
			case "turn.started":
				this.turnStarted = entry.data as TurnStartedPayload;
				break;
			case "thinking.delta":
				this.thinking += (entry.data as SseEventMap["thinking.delta"]).delta;
				break;
			case "text.delta":
				this.text += (entry.data as SseEventMap["text.delta"]).delta;
				break;
			case "blocks.replace":
				this.blocks = (entry.data as SseEventMap["blocks.replace"]).blocks;
				break;
			case "draft.replace":
				this.draft = entry.data as DraftReplacePayload;
				break;
			case "turn.progress":
				this.progress.push(entry.data as TurnProgressPayload);
				break;
			case "turn.steering":
				this.steerings.push(entry.data as TurnSteeringPayload);
				break;
			case "tool.call":
				this.toolCalls.push(entry.data as ToolCallPayload);
				break;
			case "turn.committed":
				this.committed = entry.data as TurnCommittedPayload;
				break;
			default:
				break;
		}
	}

	buildFrames(seq: number): readonly string[] {
		const frames: string[] = [];
		if (this.turnStarted !== null) {
			frames.push(formatSseFrame(seq, "turn.started", this.turnStarted));
		}
		if (this.thinking.length > 0) {
			frames.push(
				formatSseFrame(seq, "thinking.delta", { delta: this.thinking }),
			);
		}
		if (this.text.length > 0) {
			frames.push(formatSseFrame(seq, "text.delta", { delta: this.text }));
		}
		if (this.blocks !== null) {
			frames.push(
				formatSseFrame(seq, "blocks.replace", { blocks: this.blocks }),
			);
		}
		if (this.draft !== null) {
			frames.push(formatSseFrame(seq, "draft.replace", this.draft));
		}
		for (const call of this.toolCalls.toArray()) {
			frames.push(formatSseFrame(seq, "tool.call", call));
		}
		for (const progress of this.progress.toArray()) {
			frames.push(formatSseFrame(seq, "turn.progress", progress));
		}
		for (const steering of this.steerings.toArray()) {
			frames.push(formatSseFrame(seq, "turn.steering", steering));
		}
		if (this.committed !== null) {
			frames.push(formatSseFrame(seq, "turn.committed", this.committed));
		}
		return frames;
	}
}

/**
 * 单个故事回合的后端流式生命周期会话（委托 `DetachedStreamSession` 实现）。
 */
export class ActiveTurnSession {
	readonly #inner: DetachedStreamSession<SseEventMap, TurnSessionMeta>;

	constructor(inner: DetachedStreamSession<SseEventMap, TurnSessionMeta>) {
		this.#inner = inner;
	}

	get storyId(): string {
		return this.#inner.key;
	}

	get streamId(): string {
		return this.#inner.streamId;
	}

	get startedAt(): number {
		return this.#inner.startedAt;
	}

	get signal(): AbortSignal {
		return this.#inner.signal;
	}

	get done(): Promise<void> {
		return this.#inner.done;
	}

	get status(): Exclude<ActiveTurnStatus, "idle"> {
		return this.#inner.status;
	}

	get isFinished(): boolean {
		return this.#inner.isFinished;
	}

	get deepRunId(): string | null {
		return this.#inner.meta.deepRunId;
	}

	get publicRunId(): string {
		return this.#inner.publicRunId;
	}

	get lastSeq(): number {
		return this.#inner.lastSeq;
	}

	get firstSeq(): number {
		return this.#inner.firstSeq;
	}

	get firstTokenMs(): number | null {
		return this.#inner.firstTokenMs;
	}

	get finishedAt(): number | null {
		return this.#inner.finishedAt;
	}

	setUserNodeId(userNodeId: string): void {
		this.#inner.meta.userNodeId = userNodeId;
	}

	setMode(mode: WritingMode): void {
		this.#inner.meta.mode = mode;
	}

	setDeepRunId(runId: string): void {
		this.#inner.meta.deepRunId = runId;
		this.#inner.setExternalRunId(runId);
	}

	matchesRunId(runId: string): boolean {
		return this.#inner.matchesRunId(runId);
	}

	toStatusView(): ActiveTurnStatusView {
		return {
			storyId: this.storyId,
			active: !this.isFinished,
			status: this.status,
			runId: this.publicRunId,
			deepRunId: this.#inner.meta.deepRunId,
			userNodeId: this.#inner.meta.userNodeId,
			mode: this.#inner.meta.mode,
			lastSeq: this.lastSeq,
			firstSeq: this.firstSeq,
			startedAt: this.startedAt,
			firstTokenMs: this.firstTokenMs,
			finishedAt: this.finishedAt,
		};
	}

	emit<N extends SseEventName>(event: N, data: SseEventMap[N]): number {
		return this.#inner.emit(event, data);
	}

	attach(res: ServerResponse, fromSeq = 0): Promise<void> {
		return this.#inner.attach(res, fromSeq);
	}

	abort(reason: unknown = new Error("用户主动停止生成")): void {
		this.#inner.abort(reason);
	}

	finish(status: "completed" | "aborted" | "error"): void {
		this.#inner.finish(status);
	}

	discard(): void {
		this.#inner.discard();
	}
}

/**
 * 故事回合活跃生命周期中心：委托 `DetachedStreamHub` 实现。
 */
export class ActiveTurnHub {
	readonly #hub: DetachedStreamHub<SseEventMap, TurnSessionMeta>;
	readonly #sessions = new WeakMap<
		DetachedStreamSession<SseEventMap, TurnSessionMeta>,
		ActiveTurnSession
	>();

	constructor(options: ActiveTurnHubOptions = {}) {
		this.#hub = new DetachedStreamHub<SseEventMap, TurnSessionMeta>({
			idPrefix: "turn",
			retentionMs: options.retentionMs ?? DEFAULT_ACTIVE_TURN_RETENTION_MS,
			maxEvents: options.maxEvents ?? DEFAULT_ACTIVE_TURN_MAX_EVENTS,
			slowThinkingNoticeMs:
				options.slowThinkingNoticeMs ?? DEFAULT_SLOW_THINKING_NOTICE_MS,
			now: options.now,
			createCompactor: () => new TurnStreamCompactor(),
			isThinkingEvent: (event) => event === "thinking.delta",
			isFirstTokenEvent: (event, data) =>
				(event === "text.delta" &&
					(data as SseEventMap["text.delta"]).delta.length > 0) ||
				event === "draft.replace",
			resolveFirstTokenMs: (event, data) =>
				event === "turn.completed"
					? (data as SseEventMap["turn.completed"]).firstTokenMs
					: undefined,
			onSlowThinking: (session, { elapsedMs, hasThinking }) => {
				const seconds = Math.max(1, Math.floor(elapsedMs / 1_000));
				const phase = hasThinking ? "模型思考中" : "等待模型响应";
				const detail = `${phase}（已等待 ${seconds} 秒）`;
				session.emit("turn.progress", { phase, detail });
			},
		});
	}

	isActive(storyId: string): boolean {
		return this.#hub.isActive(storyId);
	}

	hasAnyActive(): boolean {
		return this.#hub.hasAnyActive();
	}

	activeCount(): number {
		return this.#hub.activeCount();
	}

	begin(
		storyId: string,
		options: BeginActiveTurnOptions = {},
	): ActiveTurnSession | null {
		const inner = this.#hub.begin(storyId, {
			meta: {
				mode: options.mode ?? null,
				userNodeId: null,
				deepRunId: null,
			},
			heartbeatMs: options.heartbeatMs,
			slowThinkingNoticeMs: options.slowThinkingNoticeMs,
			now: options.now,
		});
		if (inner === null) return null;
		const wrapped = new ActiveTurnSession(inner);
		this.#sessions.set(inner, wrapped);
		return wrapped;
	}

	getStatus(storyId: string): ActiveTurnStatusView {
		const session = this.#hub.getSession(storyId);
		if (session !== null) {
			return this.#wrap(session).toStatusView();
		}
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
		return this.#hub.attachStream(storyId, res, options);
	}

	async abortTurn(
		storyId: string,
		runId: string,
		reason: unknown = new Error("用户主动停止生成"),
	): Promise<TurnAbortResultView | null> {
		const result = await this.#hub.abortSession(storyId, runId, reason);
		if (result === null) return null;
		return {
			storyId,
			runId: result.runId,
			aborted: result.aborted,
			status: result.status,
		};
	}

	async abortAll(reason: unknown = new Error("服务端关闭")): Promise<void> {
		await this.#hub.abortAll(reason);
	}

	#wrap(
		inner: DetachedStreamSession<SseEventMap, TurnSessionMeta>,
	): ActiveTurnSession {
		const existing = this.#sessions.get(inner);
		if (existing !== undefined) return existing;
		const created = new ActiveTurnSession(inner);
		this.#sessions.set(inner, created);
		return created;
	}
}
