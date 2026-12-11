import type { ServerResponse } from "node:http";
import type {
	WorldsmithAbortResultView,
	WorldsmithActiveTurnStatusView,
	WorldsmithSseEventMap,
} from "@dramaticer/protocol";
import {
	DetachedStreamHub,
	type DetachedStreamSession,
} from "./detached-stream-hub.js";

export type WorldsmithStreamSession = DetachedStreamSession<
	WorldsmithSseEventMap,
	{ readonly sessionId: string }
>;

export class WorldsmithRunCoordinator {
	readonly #hub = new DetachedStreamHub<
		WorldsmithSseEventMap,
		{ readonly sessionId: string }
	>({
		idPrefix: "worldsmith",
		isThinkingEvent: (event) => event === "thinking",
		isFirstTokenEvent: (event, data) =>
			event === "token" &&
			typeof data === "object" &&
			data !== null &&
			"delta" in data &&
			typeof data.delta === "string" &&
			data.delta.length > 0,
	});

	activeCount(): number {
		return this.#hub.activeCount();
	}

	beginSession(
		sessionId: string,
		options?: { readonly heartbeatMs?: number; readonly now?: () => number },
	): WorldsmithStreamSession | null {
		return this.#hub.begin(sessionId, {
			meta: { sessionId },
			...(options?.heartbeatMs === undefined
				? {}
				: { heartbeatMs: options.heartbeatMs }),
			...(options?.now === undefined ? {} : { now: options.now }),
		});
	}

	begin(sessionId: string): {
		readonly signal: AbortSignal;
		abort(): void;
		release(): void;
	} | null {
		const session = this.beginSession(sessionId);
		if (session === null) return null;
		return {
			signal: session.signal,
			abort: () => session.abort(new Error("用户中断")),
			release: () =>
				session.finish(session.signal.aborted ? "aborted" : "completed"),
		};
	}

	getStatus(sessionId: string): WorldsmithActiveTurnStatusView {
		const session = this.#hub.getSession(sessionId);
		if (session === null) {
			return {
				sessionId,
				active: false,
				status: "idle",
				runId: null,
				firstSeq: 0,
				lastSeq: 0,
				startedAt: null,
				finishedAt: null,
			};
		}
		return {
			sessionId,
			active: !session.isFinished,
			status: session.status,
			runId: session.publicRunId,
			firstSeq: session.firstSeq,
			lastSeq: session.lastSeq,
			startedAt: session.startedAt,
			finishedAt: session.finishedAt,
		};
	}

	async attachStream(
		sessionId: string,
		res: ServerResponse,
		fromSeq: number,
	): Promise<boolean> {
		const attach = this.#hub.attachStream(sessionId, res, { fromSeq });
		if (attach === null) return false;
		await attach;
		return true;
	}

	async abortSession(sessionId: string): Promise<WorldsmithAbortResultView> {
		const active = this.#hub.getActiveSession(sessionId);
		if (active === null) {
			const retained = this.#hub.getSession(sessionId);
			return {
				sessionId,
				runId: retained?.publicRunId ?? "active",
				aborted: false,
				status: retained?.status ?? "idle",
			};
		}
		const result = await this.#hub.abortSession(
			sessionId,
			active.publicRunId,
			new Error("用户中断"),
		);
		return {
			sessionId,
			runId: result?.runId ?? active.publicRunId,
			aborted: result?.aborted ?? false,
			status: result?.status ?? "idle",
		};
	}

	async cancel(sessionId: string): Promise<boolean> {
		const active = this.#hub.getActiveSession(sessionId);
		if (active === null) return false;
		await this.#hub.abortSession(
			sessionId,
			active.publicRunId,
			new Error("用户中断"),
		);
		return true;
	}

	async abortAll(): Promise<void> {
		await this.#hub.abortAll(new Error("服务端关闭"));
	}
}
