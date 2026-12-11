import type {
	BackgroundHealthView,
	FloorMetaView,
	StoryPathNode,
	TurnRequest,
	WritingMode,
} from "@dramaticer/protocol";

export type TurnPushKind = NonNullable<TurnRequest["push"]>;
import { SSE_EVENT_NAMES } from "@dramaticer/protocol";
import { api, isAbortError } from "../api";
import type { ComposerSendKind } from "../lib/composer-store";
import type { createPlayPathPaginator } from "../lib/play-path-paging";
import type { StreamingStore } from "../lib/streaming-store";
import type { ComposerAttachment } from "./NextPlayComposer";

export const WRITING_MODE_LABELS: Readonly<Record<WritingMode, string>> = {
	fast: "快速",
	plan: "规划",
	deep: "深度",
};

/** U6：健康状态平时隐藏；仅异常时从持久 health 快照派生告警文案。 */
export function deriveHealthAlertText(
	health: BackgroundHealthView | null,
): string | null {
	if (health === null) return null;
	if (health.light === "green" && !health.paused && health.failures === 0) {
		return null;
	}
	if (health.paused) return "后台整理已暂停，请在工作台检视器恢复或重试";
	if (health.failures > 0) {
		return `后台任务最近失败 ${health.failures} 次${health.error ? `：${health.error}` : ""}`;
	}
	if (health.light === "red" || health.light === "yellow") {
		return health.error ?? "后台整理状态异常，请打开工作台检视器排查";
	}
	return null;
}

export interface ExecuteTurnStreamOptions {
	readonly storyId: string;
	readonly mode: WritingMode;
	readonly text: string;
	readonly sendKind?: ComposerSendKind;
	readonly oocNote?: string;
	readonly push?: TurnPushKind;
	readonly attachments?: readonly ComposerAttachment[];
	readonly headNodeId: string | null;
	readonly headRevision?: number;
	readonly signal: AbortSignal;
	readonly streamingStore: StreamingStore;
	readonly paginator: ReturnType<typeof createPlayPathPaginator>;
	readonly onFloorMeta: (meta: FloorMetaView) => void;
	readonly onCompleted: () => void;
	readonly onRetry: () => void;
}

/**
 * 执行一轮流式写作：
 * - 单轮只发 1 次 `POST /api/stories/:id/turns`，不触碰 `/tree`；
 * - 结束时直接摄入 `turn.completed` 内联的新节点与 `floorMeta`，零额外 `/path` 拉取。
 */
export async function executePlayTurnStream(
	opts: ExecuteTurnStreamOptions,
): Promise<boolean> {
	const {
		storyId,
		mode,
		text,
		sendKind,
		oocNote,
		push,
		attachments,
		headNodeId,
		headRevision,
		signal,
		streamingStore,
		paginator,
		onFloorMeta,
		onCompleted,
		onRetry,
	} = opts;

	const attachedSuffix =
		attachments && attachments.length > 0
			? `\n${attachments.map((a) => `[附件: ${a.name}]`).join(" ")}`
			: "";
	const fullText = `${text}${attachedSuffix}`.trim();

	let accText = "";
	let accThinking = "";
	let stages: readonly string[] = [];
	let runId: string | null = null;
	let streamId: string | null = null;
	let completedOk = false;

	const publish = (error: string | null) => {
		streamingStore.set({
			mode,
			said: push ? null : fullText,
			rawSaid: push ? null : fullText,
			pushLabel: push ? "继续生成" : null,
			text: accText,
			thinking: accThinking,
			blocks: null,
			stages,
			checks: [],
			error,
			runId,
			streamId,
			...(error !== null ? { retry: onRetry } : {}),
		});
	};

	publish(null);

	try {
		const stream = api.streamTurn(
			storyId,
			{
				text: fullText,
				mode,
				...(push ? { push } : {}),
				...(sendKind === "ooc"
					? { turnKind: "director_cue" as const, oocDirective: fullText }
					: sendKind === "note" && oocNote
						? { oocDirective: oocNote }
						: {}),
				...(headNodeId !== null ? { expectedHeadId: headNodeId } : {}),
				...(headRevision !== undefined
					? { expectedRevision: headRevision }
					: {}),
			},
			signal,
		);

		for await (const event of stream) {
			if (event.event === SSE_EVENT_NAMES.turnStarted) {
				runId = event.data.runId;
				streamId = event.data.streamId ?? null;
			} else if (event.event === SSE_EVENT_NAMES.textDelta) {
				accText += event.data.delta;
			} else if (event.event === SSE_EVENT_NAMES.thinkingDelta) {
				accThinking += event.data.delta;
			} else if (event.event === SSE_EVENT_NAMES.turnProgress) {
				stages = [...stages, event.data.detail];
			} else if (event.event === SSE_EVENT_NAMES.draftReplace) {
				accText = event.data.text;
			} else if (event.event === SSE_EVENT_NAMES.turnCompleted) {
				const payload = event.data;
				const appended = paginator.appendCompletedTurn(
					storyId,
					payload.userNode,
					payload.node,
				);
				if (!appended) {
					void paginator.reload();
				}
				if (payload.floorMeta !== undefined) {
					onFloorMeta(payload.floorMeta);
				}
				streamingStore.set(null);
				completedOk = true;
				onCompleted();
				break;
			}
			publish(null);
		}
		return completedOk;
	} catch (err) {
		if (isAbortError(err)) {
			streamingStore.set(null);
			return false;
		}
		publish(err instanceof Error ? err.message : String(err));
		return false;
	}
}

export async function regenerateFloorStream(
	storyId: string,
	node: StoryPathNode,
	paginator: ReturnType<typeof createPlayPathPaginator>,
	cas: { readonly headNodeId: string | null; readonly headRevision?: number },
): Promise<void> {
	const stream = api.streamRegenerate(node.id, {
		...(cas.headNodeId !== null ? { expectedHeadId: cas.headNodeId } : {}),
		...(cas.headRevision !== undefined
			? { expectedRevision: cas.headRevision }
			: {}),
	});
	for await (const ev of stream) {
		if (ev.event === SSE_EVENT_NAMES.turnCompleted) {
			const ok = paginator.appendCompletedTurn(
				storyId,
				ev.data.userNode,
				ev.data.node,
			);
			if (!ok) void paginator.reload();
		}
	}
}
