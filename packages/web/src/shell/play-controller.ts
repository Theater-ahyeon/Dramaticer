import type {
	BackgroundHealthView,
	FloorMetaView,
	NodeRegenerateRequest,
	StoryPathNode,
	TurnCompletedPayload,
	TurnRequest,
	WritingMode,
} from "@dramaticer/protocol";

export type TurnPushKind = NonNullable<TurnRequest["push"]>;
import { SSE_EVENT_NAMES } from "@dramaticer/protocol";
import { api, isAbortError } from "../api";
import type { SseEvent } from "../api/sse";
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

function stripDataUriPrefix(dataUrl: string): string {
	return dataUrl.replace(/^data:[^;]+;base64,/i, "").trim();
}

interface ConsumeStreamContext {
	readonly storyId: string;
	readonly mode: WritingMode;
	readonly said: string | null;
	readonly rawSaid: string | null;
	readonly pushLabel: string | null;
	readonly initialRunId?: string | null;
	readonly initialLastEventSeq?: number;
	/** 续接时已经收到的正文与阶段；服务端只回放 `fromSeq` 之后的事件。 */
	readonly initialText?: string;
	readonly initialThinking?: string;
	readonly initialStages?: readonly string[];
	/** 交接给续传流时中止旧流，但不丢弃已收到的增量。 */
	readonly preserveOnAbort?: () => boolean;
	readonly streamingStore?: StreamingStore;
	readonly paginator: ReturnType<typeof createPlayPathPaginator>;
	readonly onFloorMeta?: (meta: FloorMetaView) => void;
	readonly onCompleted?: (payload: TurnCompletedPayload) => void;
	readonly onRetry?: () => void;
}

async function consumeTurnSseStream(
	stream: AsyncIterable<SseEvent>,
	ctx: ConsumeStreamContext,
): Promise<TurnCompletedPayload | null> {
	let accText = ctx.initialText ?? "";
	let accThinking = ctx.initialThinking ?? "";
	let stages: readonly string[] = ctx.initialStages ?? [];
	let runId: string | null = ctx.initialRunId ?? null;
	let streamId: string | null = null;
	let lastEventSeq = ctx.initialLastEventSeq ?? 0;
	let completedPayload: TurnCompletedPayload | null = null;

	const publish = (error: string | null) => {
		ctx.streamingStore?.set({
			mode: ctx.mode,
			said: ctx.said,
			rawSaid: ctx.rawSaid,
			pushLabel: ctx.pushLabel,
			text: accText,
			thinking: accThinking,
			blocks: null,
			stages,
			checks: [],
			error,
			runId,
			streamId,
			lastEventSeq,
			...(error !== null && ctx.onRetry !== undefined
				? { retry: ctx.onRetry }
				: {}),
		});
	};

	publish(null);

	try {
		for await (const event of stream) {
			if (typeof event.id === "number") lastEventSeq = event.id;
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
				const appended = ctx.paginator.appendCompletedTurn(
					ctx.storyId,
					payload.userNode,
					payload.node,
				);
				if (!appended) {
					void ctx.paginator.reload();
				}
				if (payload.floorMeta !== undefined) {
					ctx.onFloorMeta?.(payload.floorMeta);
				}
				ctx.streamingStore?.set(null);
				completedPayload = payload;
				ctx.onCompleted?.(payload);
				break;
			}
			publish(null);
		}
		return completedPayload;
	} catch (err) {
		if (isAbortError(err)) {
			if (ctx.preserveOnAbort?.() !== true) ctx.streamingStore?.set(null);
			return null;
		}
		// 断线时保留已收到的增量，错误与重试入口照旧，避免整段正文凭空消失。
		publish(err instanceof Error ? err.message : String(err));
		throw err;
	}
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
	/** 被续传流接管时保留已收到的增量。 */
	readonly preserveOnAbort?: () => boolean;
}

/**
 * 执行一轮流式写作：
 * - 图片附件先上传至 `/api/media/blobs` 获取 `attachmentMediaIds`（不再丢弃二进制字节）；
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
		preserveOnAbort,
	} = opts;

	const imageAttachments = (attachments ?? []).filter((a) =>
		a.mimeType.startsWith("image/"),
	);
	const otherAttachments = (attachments ?? []).filter(
		(a) => !a.mimeType.startsWith("image/"),
	);
	const otherSuffix =
		otherAttachments.length > 0
			? `\n${otherAttachments.map((a) => `[附件: ${a.name}]`).join(" ")}`
			: "";
	const fullText = `${text}${otherSuffix}`.trim();

	streamingStore.set({
		mode,
		said: push
			? null
			: fullText || (imageAttachments.length > 0 ? "[图片附件]" : ""),
		rawSaid: push ? null : fullText,
		pushLabel: push ? "继续生成" : null,
		text: "",
		thinking: "",
		blocks: null,
		stages: [],
		checks: [],
		error: null,
		runId: null,
		streamId: null,
	});

	try {
		const attachmentMediaIds: string[] = [];
		for (const att of imageAttachments.slice(0, 4)) {
			if (signal.aborted) {
				streamingStore.set(null);
				return false;
			}
			const uploaded = await api.uploadMediaBlob({
				contentBase64: stripDataUriPrefix(att.dataUrl),
				mimeType: att.mimeType,
				kind: "attachment",
				filename: att.name,
			});
			attachmentMediaIds.push(uploaded.blob.id);
		}
		if (signal.aborted) {
			streamingStore.set(null);
			return false;
		}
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
				...(attachmentMediaIds.length > 0 ? { attachmentMediaIds } : {}),
				...(headNodeId !== null ? { expectedHeadId: headNodeId } : {}),
				...(headRevision !== undefined
					? { expectedRevision: headRevision }
					: {}),
			},
			signal,
		);
		const completed = await consumeTurnSseStream(stream, {
			storyId,
			mode,
			said: push
				? null
				: fullText || (imageAttachments.length > 0 ? "[图片附件]" : ""),
			rawSaid: push ? null : fullText,
			pushLabel: push ? "继续生成" : null,
			streamingStore,
			paginator,
			onFloorMeta,
			onCompleted: () => onCompleted(),
			onRetry,
			...(preserveOnAbort !== undefined ? { preserveOnAbort } : {}),
		});
		return completed !== null;
	} catch (err) {
		if (isAbortError(err)) {
			if (preserveOnAbort?.() !== true) streamingStore.set(null);
			return false;
		}
		const message = err instanceof Error ? err.message : String(err);
		const partial = streamingStore.getSnapshot();
		streamingStore.set({
			mode,
			said: push ? null : fullText,
			rawSaid: push ? null : fullText,
			pushLabel: push ? "继续生成" : null,
			text: partial?.text ?? "",
			thinking: partial?.thinking ?? "",
			blocks: partial?.blocks ?? null,
			stages: partial?.stages ?? [],
			checks: partial?.checks ?? [],
			error: message,
			runId: partial?.runId ?? null,
			streamId: partial?.streamId ?? null,
			lastEventSeq: partial?.lastEventSeq ?? 0,
			retry: onRetry,
		});
		return false;
	}
}

export interface RegenerateFloorStreamOptions {
	readonly headNodeId: string | null;
	readonly headRevision?: number;
	readonly signal?: AbortSignal;
	readonly reason?: NodeRegenerateRequest["reason"];
	readonly mode?: WritingMode;
	readonly streamingStore?: StreamingStore;
	readonly onFloorMeta?: (meta: FloorMetaView) => void;
	readonly onCompleted?: (payload: TurnCompletedPayload) => void;
	readonly onRetry?: () => void;
}

/**
 * 为非根助手楼层流式生成新候选版本（保留原兄弟楼层 I4）：
 * - 支持 `AbortSignal`、`reason`、`thinking.delta` + `text.delta` 与 `floorMeta`/`headRevision` 更新。
 */
export async function regenerateFloorStream(
	storyId: string,
	node: StoryPathNode,
	paginator: ReturnType<typeof createPlayPathPaginator>,
	opts: RegenerateFloorStreamOptions,
): Promise<TurnCompletedPayload | null> {
	const stream = api.streamRegenerate(
		node.id,
		{
			...(opts.reason !== undefined ? { reason: opts.reason } : {}),
			...(opts.headNodeId !== null ? { expectedHeadId: opts.headNodeId } : {}),
			...(opts.headRevision !== undefined
				? { expectedRevision: opts.headRevision }
				: {}),
		},
		opts.signal,
	);
	return consumeTurnSseStream(stream, {
		storyId,
		mode: opts.mode ?? "fast",
		said: null,
		rawSaid: null,
		pushLabel: "生成新版本",
		streamingStore: opts.streamingStore,
		paginator,
		onFloorMeta: opts.onFloorMeta,
		onCompleted: opts.onCompleted,
		onRetry: opts.onRetry,
	});
}

/** 续接服务端仍在进行中的生成流（切回故事或页面刷新后恢复）。 */
export async function resumeActiveTurnStream(opts: {
	readonly storyId: string;
	readonly mode: WritingMode;
	readonly runId: string | null;
	/** 已收到的最后一个 SSE 事件序号；续传只回放它之后的事件。 */
	readonly fromSeq?: number;
	readonly initialText?: string;
	readonly initialThinking?: string;
	readonly initialStages?: readonly string[];
	readonly signal: AbortSignal;
	readonly streamingStore: StreamingStore;
	readonly paginator: ReturnType<typeof createPlayPathPaginator>;
	readonly onFloorMeta: (meta: FloorMetaView) => void;
	readonly onCompleted: () => void;
}): Promise<boolean> {
	try {
		const stream = api.streamActiveTurn(
			opts.storyId,
			opts.fromSeq ?? 0,
			opts.signal,
		);
		const completed = await consumeTurnSseStream(stream, {
			storyId: opts.storyId,
			mode: opts.mode,
			said: null,
			rawSaid: null,
			pushLabel: null,
			initialRunId: opts.runId,
			initialLastEventSeq: opts.fromSeq ?? 0,
			...(opts.initialText !== undefined
				? { initialText: opts.initialText }
				: {}),
			...(opts.initialThinking !== undefined
				? { initialThinking: opts.initialThinking }
				: {}),
			...(opts.initialStages !== undefined
				? { initialStages: opts.initialStages }
				: {}),
			streamingStore: opts.streamingStore,
			paginator: opts.paginator,
			onFloorMeta: opts.onFloorMeta,
			onCompleted: () => opts.onCompleted(),
		});
		return completed !== null;
	} catch (err) {
		if (isAbortError(err)) {
			opts.streamingStore.set(null);
			return false;
		}
		// 续接失败时保留已回放的增量，让玩家还能看到已收到的正文。
		const partial = opts.streamingStore.getSnapshot();
		opts.streamingStore.set(
			partial === null
				? null
				: {
						...partial,
						error: err instanceof Error ? err.message : String(err),
					},
		);
		return false;
	}
}
