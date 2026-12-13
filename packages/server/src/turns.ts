import type { ServerResponse } from "node:http";
import {
	type ChatTurnResult,
	DeepTurnWithoutCommitError,
	type DirectorPush,
	type FeatureSwitchOverrides,
	type GenerateAssistantTurnOptions,
	type HeadCasGuard,
	LlmAllChannelsFailedError,
	LlmProviderError,
	type NodeTurnKind,
	type ParsedContent,
	type RerollReason,
	type StoryStore,
	type TurnDraftSnapshot,
	type TurnMode,
	type TurnStartedInfo,
	generateAssistantTurn,
	isCasConflictError,
	isPlanWritingMode,
	readAssistantPrefill,
	readSceneSegments,
	regenerateAssistantTurn,
	resolveTurnMode,
	translateLedgerDisplayValue,
	translateLedgerField,
	translateLedgerSegment,
} from "@dramaticer/core";
import {
	type ActiveTurnAttachView,
	type ActiveTurnStatusView,
	type ActiveTurnTakeoverResponse,
	type ApiErrorBody,
	type BackgroundReplaySseEventMap,
	type FloorCost,
	type FloorMetaView,
	type FloorNoteView,
	type NodeAttachmentView,
	type NodeCorrectSseEventMap,
	type TurnAbortResultView,
	type TurnCompletedNode,
	type WritingMode,
	toDisplayedBlocks,
} from "@dramaticer/protocol";
import {
	ActiveTurnHub,
	type ActiveTurnHubOptions,
	type ActiveTurnSession,
	type AttachActiveTurnOptions,
	type BeginActiveTurnOptions,
} from "./active-turns.js";
import type { BackgroundScheduler } from "./background.js";
import {
	type BeginDetachedStreamOptions,
	DetachedStreamHub,
	type DetachedStreamSession,
} from "./detached-stream-hub.js";
import type { ServerEventHub } from "./event-hub.js";
import { HttpError } from "./http.js";
import { assertHeadCas } from "./routes-common.js";
import type { StoryRuntime, StoryRuntimeManager } from "./runtime.js";

/** 每个故事同一时间只允许一个回合；冲突的请求直接返回 409。 */
export interface TurnTicket {
	readonly signal: AbortSignal;
	abort(reason?: unknown): void;
	release(): void;
}

export interface CorrectSessionMeta {
	readonly nodeId: string;
}

export interface ReplaySessionMeta {
	readonly startNodeId: string;
}

export class TurnCoordinator {
	readonly #hub: ActiveTurnHub;
	readonly #exclusiveLocks = new Set<string>();
	readonly #owners = new Map<
		string,
		{ streamId: string; ownerClientId: string | null; takeoverCount: number }
	>();
	readonly correct: DetachedStreamHub<
		NodeCorrectSseEventMap,
		CorrectSessionMeta
	>;
	readonly replay: DetachedStreamHub<
		BackgroundReplaySseEventMap,
		ReplaySessionMeta
	>;

	constructor(options?: ActiveTurnHubOptions) {
		this.#hub = new ActiveTurnHub(options);
		this.correct = new DetachedStreamHub<
			NodeCorrectSseEventMap,
			CorrectSessionMeta
		>({
			idPrefix: "correct",
			retentionMs: options?.retentionMs,
			maxEvents: options?.maxEvents,
			slowThinkingNoticeMs: options?.slowThinkingNoticeMs,
			now: options?.now,
			onSlowThinking: (session, { elapsedMs }) => {
				const seconds = Math.max(1, Math.floor(elapsedMs / 1_000));
				session.emit("correct.progress", {
					phase: "正在改写选中片段",
					detail: `正在改写选中片段（已等待 ${seconds} 秒）`,
				});
			},
		});
		this.replay = new DetachedStreamHub<
			BackgroundReplaySseEventMap,
			ReplaySessionMeta
		>({
			idPrefix: "replay",
			retentionMs: options?.retentionMs,
			maxEvents: options?.maxEvents,
			slowThinkingNoticeMs: options?.slowThinkingNoticeMs,
			now: options?.now,
			onSlowThinking: (session, { elapsedMs }) => {
				const seconds = Math.max(1, Math.floor(elapsedMs / 1_000));
				session.emit("replay.progress", {
					phase: "正在后台重放",
					detail: `正在后台重放（已运行 ${seconds} 秒）`,
				});
			},
		});
	}

	isActive(storyId: string): boolean {
		return this.#hub.isActive(storyId);
	}

	/** 判断故事当前是否持有独占维护锁（例如永久删除）。 */
	isStoryLocked(storyId: string): boolean {
		return this.#exclusiveLocks.has(storyId);
	}

	/** 判断故事当前是否正在运行前台回合、后台重放或选区重写（不含独占维护锁，供独占锁内排空复核使用）。 */
	hasActiveStoryTask(storyId: string): boolean {
		return (
			this.#hub.isActive(storyId) ||
			this.replay.isActive(storyId) ||
			this.correct.isActive(storyId)
		);
	}

	/** 判断故事当前是否正在运行前台回合、后台重放、选区重写或独占维护操作（供后台调度避让与互斥守卫共用）。 */
	isStoryBusy(storyId: string): boolean {
		return (
			this.#exclusiveLocks.has(storyId) || this.hasActiveStoryTask(storyId)
		);
	}

	/** 判断全局是否存在任意正在运行的前台回合、后台重放、选区重写或独占维护操作。 */
	hasAnyActive(): boolean {
		return (
			this.#hub.hasAnyActive() ||
			this.replay.hasAnyActive() ||
			this.correct.hasAnyActive() ||
			this.#exclusiveLocks.size > 0
		);
	}

	/** 返回当前占用该故事的并发任务冲突文案，避免各路由手写不全的局部判忙分支。 */
	describeBusyConflict(storyId: string, fallback: string): string {
		if (this.#exclusiveLocks.has(storyId)) {
			return "当前故事正在执行独占维护操作，请稍后再试";
		}
		if (this.replay.isActive(storyId)) {
			return "后台重放正在进行中，请稍后再试";
		}
		if (this.correct.isActive(storyId)) {
			return "当前故事正在执行选区重写，请稍后再试";
		}
		if (this.#hub.isActive(storyId)) {
			return "当前正在生成回复，请稍后再试";
		}
		return fallback;
	}

	/** 依次中止并等待该故事当前活跃的前台回合、后台重放与选区重写会话。 */
	async abortAllStoryTasks(storyId: string, reason: Error): Promise<void> {
		const activeTurn = this.#hub.getStatus(storyId);
		if (activeTurn.active && activeTurn.runId !== null) {
			await this.#hub.abortTurn(storyId, activeTurn.runId, reason);
		}
		if (this.replay.isActive(storyId)) {
			await this.replay.abortSession(storyId, "active", reason);
		}
		if (this.correct.isActive(storyId)) {
			await this.correct.abortSession(storyId, "active", reason);
		}
	}

	/**
	 * 获取故事级排他维护锁（用于永久删除等跨 await 操作，封堵 TOCTOU 窗口）：
	 * 占位成功后立即阻止新的前台回合、后台重放、选区重写与后台调度启动；
	 * 若同一故事已有独占维护进行中则返回 null。
	 */
	acquireExclusiveLock(storyId: string): (() => void) | null {
		if (this.#exclusiveLocks.has(storyId)) return null;
		this.#exclusiveLocks.add(storyId);
		let released = false;
		return () => {
			if (released) return;
			released = true;
			this.#exclusiveLocks.delete(storyId);
		};
	}

	activeCount(): number {
		return this.#hub.activeCount();
	}

	beginSession(
		storyId: string,
		options?: BeginActiveTurnOptions,
	): ActiveTurnSession | null {
		if (this.isStoryBusy(storyId)) {
			return null;
		}
		const session = this.#hub.begin(storyId, options);
		if (session !== null) {
			this.#owners.set(storyId, {
				streamId: session.streamId,
				ownerClientId: null,
				takeoverCount: 0,
			});
		}
		return session;
	}

	begin(storyId: string): TurnTicket | null {
		if (this.isStoryBusy(storyId)) {
			return null;
		}
		const session = this.#hub.begin(storyId);
		if (session === null) return null;
		return {
			signal: session.signal,
			abort: (reason?: unknown) => session.abort(reason),
			release: () => session.discard(),
		};
	}

	/** 原子校验四态互斥后开启后台重放会话，封堵跨 await 的 TOCTOU 窗口。 */
	beginReplay(
		storyId: string,
		options: BeginDetachedStreamOptions<ReplaySessionMeta>,
	): DetachedStreamSession<
		BackgroundReplaySseEventMap,
		ReplaySessionMeta
	> | null {
		if (this.isStoryBusy(storyId)) {
			return null;
		}
		return this.replay.begin(storyId, options);
	}

	/** 原子校验四态互斥后开启选区重写会话，封堵跨 await 的 TOCTOU 窗口。 */
	beginCorrect(
		storyId: string,
		options: BeginDetachedStreamOptions<CorrectSessionMeta>,
	): DetachedStreamSession<NodeCorrectSseEventMap, CorrectSessionMeta> | null {
		if (this.isStoryBusy(storyId)) {
			return null;
		}
		return this.correct.begin(storyId, options);
	}

	getActiveStatus(storyId: string): ActiveTurnStatusView {
		return this.#hub.getStatus(storyId);
	}

	getAttachView(storyId: string): ActiveTurnAttachView {
		const status = this.#hub.getStatus(storyId);
		const owner = status.runId !== null ? this.#owners.get(storyId) : undefined;
		return {
			...status,
			readOnly: true,
			ownerClientId: owner?.ownerClientId ?? null,
			takeoverCount: owner?.takeoverCount ?? 0,
		};
	}

	attachStream(
		storyId: string,
		res: ServerResponse,
		options?: AttachActiveTurnOptions,
	): Promise<void> | null {
		return this.#hub.attachStream(storyId, res, options);
	}

	attachReadOnly(
		storyId: string,
		res: ServerResponse,
		options?: AttachActiveTurnOptions,
	): Promise<void> | null {
		return this.#hub.attachStream(storyId, res, options);
	}

	takeoverRun(
		storyId: string,
		clientId: string,
	): ActiveTurnTakeoverResponse | null {
		if (!this.#hub.isActive(storyId)) return null;
		const status = this.#hub.getStatus(storyId);
		if (!status.active || status.runId === null) return null;
		const existing = this.#owners.get(storyId);
		const previousOwnerClientId = existing?.ownerClientId ?? null;
		const takeoverCount = (existing?.takeoverCount ?? 0) + 1;
		this.#owners.set(storyId, {
			streamId: existing?.streamId ?? status.runId,
			ownerClientId: clientId,
			takeoverCount,
		});
		return {
			storyId,
			runId: status.runId,
			previousOwnerClientId,
			ownerClientId: clientId,
			takeoverCount,
			status: status.status,
			lastSeq: status.lastSeq,
		};
	}

	abortTurn(
		storyId: string,
		runId: string,
		reason?: unknown,
	): Promise<TurnAbortResultView | null> {
		return this.#hub.abortTurn(storyId, runId, reason);
	}

	/** 服务端关闭时中止全部回合、选区重写与后台重放，并等它们把已生成的内容写完。 */
	async abortAll(reason: unknown = new Error("服务端关闭")): Promise<void> {
		await Promise.all([
			this.#hub.abortAll(reason),
			this.correct.abortAll(reason),
			this.replay.abortAll(reason),
		]);
	}
}

/**
 * 正在运行的深回合句柄表：按 `runId` 找到追加要求的入口。
 * 运行结束或流关闭时移除，追加请求随后按运行状态返回 409。
 */
export interface ActiveTurnRun {
	readonly runId: string;
	readonly storyId: string;
	/** 追加一条指引；校验与拒绝理由由 core 的句柄给出。 */
	readonly push: (text: string) => void;
}

export class TurnRunRegistry {
	readonly #runs = new Map<string, ActiveTurnRun>();

	register(run: ActiveTurnRun): void {
		this.#runs.set(run.runId, run);
	}

	unregister(runId: string): void {
		this.#runs.delete(runId);
	}

	get(runId: string): ActiveTurnRun | null {
		return this.#runs.get(runId) ?? null;
	}

	get size(): number {
		return this.#runs.size;
	}
}

export interface TurnRouteOptions {
	readonly store: StoryStore;
	readonly runtime: StoryRuntimeManager | null;
	readonly turns: TurnCoordinator;
	readonly runs: TurnRunRegistry;
	readonly log: (line: string) => void;
	readonly heartbeatMs: number;
	readonly eventHub?: ServerEventHub | null;
	readonly scheduler?: BackgroundScheduler | null;
	readonly now?: () => number;
}

interface GenerationHooks {
	readonly onTextDelta: (
		delta: string,
		snapshot: readonly ParsedContent[],
	) => void;
	readonly onThinkingDelta: (delta: string) => void;
	readonly onToolCall: (call: {
		readonly name: string;
		readonly ok: boolean;
	}) => void;
	readonly onToolProgress: (event: {
		readonly phase: string;
		readonly detail: string;
	}) => void;
	readonly onDraftReplace: (draft: TurnDraftSnapshot) => void;
	readonly onTurnStarted: (started: TurnStartedInfo) => void;
	readonly now: () => number;
}

interface StreamTurnOptions {
	readonly res: ServerResponse;
	readonly storyId: string;
	readonly session: ActiveTurnSession;
	readonly options: TurnRouteOptions;
	/** 流开始前准备楼层，返回 turn.started 里要带的用户楼层 id。 */
	readonly prepare: (
		runtime: StoryRuntime,
		signal: AbortSignal,
	) => Promise<string>;
	readonly run: (
		runtime: StoryRuntime,
		signal: AbortSignal,
		hooks: GenerationHooks,
	) => Promise<ChatTurnResult>;
}

export interface TurnRequestInputs {
	/** 单轮推进档位；请求没给时为 null。 */
	readonly directorPush?: DirectorPush | null;
	/** 单轮模式；请求没给时为 null，使用故事设置。 */
	readonly turnMode?: TurnMode | null;
	/** 本轮临时开关；请求没给时为 null。 */
	readonly featureOverrides?: FeatureSwitchOverrides | null;
	/** 可选的头指针 CAS 护栏；冲突在开启 SSE 前返回 HTTP 409。 */
	readonly cas?: HeadCasGuard;
	/** 可选本轮 OOC 导演批注（绝不进入 nodes.raw）。 */
	readonly oocDirective?: string | null;
	/** 可选楼层交互类型（`normal` 或纯 OOC `director_cue`）。 */
	readonly turnKind?: NodeTurnKind;
	/** 可选随用户楼层一起落盘的媒体附件 blob id 列表（最多 4 个）。 */
	readonly attachmentMediaIds?: readonly string[];
}

const MAX_TURN_ATTACHMENTS = 4;

function validateAttachmentMediaIds(
	store: StoryStore,
	ids: readonly string[] | undefined,
): readonly string[] {
	if (ids === undefined || ids.length === 0) return [];
	if (ids.length > MAX_TURN_ATTACHMENTS) {
		throw new HttpError(
			400,
			"bad_request",
			`每轮最多附加 ${MAX_TURN_ATTACHMENTS} 个附件`,
			{ path: "attachmentMediaIds" },
		);
	}
	const deduped: string[] = [];
	const seen = new Set<string>();
	for (const rawId of ids) {
		const id = typeof rawId === "string" ? rawId.trim() : "";
		if (id.length === 0) {
			throw new HttpError(400, "bad_request", "附件媒体 id 必须是非空字符串", {
				path: "attachmentMediaIds",
			});
		}
		if (seen.has(id)) continue;
		seen.add(id);
		if (store.getMediaBlob(id) === null) {
			throw new HttpError(404, "not_found", `媒体资产不存在：${id}`);
		}
		deduped.push(id);
	}
	return deduped;
}

/**
 * `POST /api/stories/:id/turns` 的 SSE 实现：先建用户楼层，再启动由服务端持有生命周期的流式生成；
 * 客户端断开/切页仅断开当前 SSE 订阅，后台继续生成并落库，可随时按 `?from=<seq>` 续接。
 */
export async function handleTurnStream(
	res: ServerResponse,
	storyId: string,
	text: string,
	options: TurnRouteOptions,
	inputs: TurnRequestInputs = {},
): Promise<void> {
	const turnMode = resolveRequestedTurnMode(
		options.store,
		storyId,
		inputs.turnMode ?? null,
	);
	const displayMode = resolveDisplayWritingMode(
		options.store,
		storyId,
		turnMode,
	);
	const attachmentMediaIds = validateAttachmentMediaIds(
		options.store,
		inputs.attachmentMediaIds,
	);
	if (inputs.cas !== undefined) {
		assertHeadCas(options.store, storyId, inputs.cas);
	}
	const session = options.turns.beginSession(storyId, {
		mode: displayMode,
		heartbeatMs: options.heartbeatMs,
		...(options.now === undefined ? {} : { now: options.now }),
	});
	if (session === null) {
		throw new HttpError(
			409,
			"conflict",
			options.turns.describeBusyConflict(storyId, "这个故事正在生成上一轮回复"),
		);
	}
	let userNodeId: string | null = null;
	let postUserCas: HeadCasGuard | undefined;
	await streamTurn({
		res,
		storyId,
		session,
		options,
		prepare: async () => {
			const turnKind = inputs.turnKind ?? "normal";
			const oocDirective =
				typeof inputs.oocDirective === "string" &&
				inputs.oocDirective.trim().length > 0
					? inputs.oocDirective.trim()
					: null;
			const raw =
				turnKind === "director_cue" ? (oocDirective ?? text.trim()) : text;
			const committedUser = options.store.uow.run((ports) => {
				const head = ports.nodes.getHead(storyId);
				const userNode = ports.nodes.appendNode({
					storyId,
					parentId: head?.id ?? null,
					role: "user",
					raw,
					...(inputs.cas === undefined ? {} : { cas: inputs.cas }),
					...(turnKind !== "normal" || oocDirective !== null
						? {
								metadata: {
									turnKind,
									...(oocDirective !== null ? { oocDirective } : {}),
								},
							}
						: {}),
				});
				for (const mediaId of attachmentMediaIds) {
					const blob = options.store.getMediaBlob(mediaId);
					if (blob === null) {
						throw new HttpError(404, "not_found", `媒体资产不存在：${mediaId}`);
					}
					const kind = blob.mimeType.startsWith("image/")
						? "image"
						: blob.mimeType.startsWith("audio/")
							? "audio"
							: "file";
					options.store.addNodeAttachment({
						storyId,
						nodeId: userNode.id,
						mediaId,
						kind,
						mimeType: blob.mimeType,
						filename: blob.filename,
					});
				}
				return {
					userNode,
					headState: ports.nodes.getHeadState(storyId),
				};
			});
			userNodeId = committedUser.userNode.id;
			if (inputs.cas !== undefined) {
				postUserCas = {
					expectedHeadId: committedUser.headState.headNodeId,
					expectedRevision: committedUser.headState.headRevision,
				};
			}
			return committedUser.userNode.id;
		},
		run: async (runtime, signal, hooks) => {
			if (userNodeId === null) {
				throw new Error("准备用户楼层失败");
			}
			return generateAssistantTurn({
				...turnOptions(runtime, storyId, options),
				userNodeId,
				turnMode,
				directorPush: inputs.directorPush ?? null,
				featureOverrides: inputs.featureOverrides ?? null,
				...(postUserCas === undefined ? {} : { cas: postUserCas }),
				signal,
				...hooks,
			});
		},
	});
}

/**
 * `POST /api/nodes/:id/retry` 的 SSE 实现：以已有的用户楼层为父节点重新生成回复。
 * 不追加新的用户楼层，用于深回合失败或中止后重试同一轮。
 */
export async function handleRetryStream(
	res: ServerResponse,
	nodeId: string,
	options: TurnRouteOptions,
	turnMode: TurnMode | null,
): Promise<void> {
	const userNode = options.store.getNode(nodeId);
	if (userNode === null) {
		throw new HttpError(404, "not_found", `楼层节点不存在：${nodeId}`);
	}
	if (userNode.role !== "user") {
		throw new HttpError(
			400,
			"bad_request",
			`楼层 ${nodeId} 不是用户楼层，不能重试这一轮`,
		);
	}
	const storyId = userNode.storyId;
	const resolvedMode = resolveRequestedTurnMode(
		options.store,
		storyId,
		turnMode,
	);
	const session = options.turns.beginSession(storyId, {
		mode: resolveDisplayWritingMode(options.store, storyId, resolvedMode),
		heartbeatMs: options.heartbeatMs,
		...(options.now === undefined ? {} : { now: options.now }),
	});
	if (session === null) {
		throw new HttpError(
			409,
			"conflict",
			options.turns.describeBusyConflict(storyId, "这个故事正在生成上一轮回复"),
		);
	}
	await streamTurn({
		res,
		storyId,
		session,
		options,
		prepare: async () => userNode.id,
		run: async (runtime, signal, hooks) =>
			generateAssistantTurn({
				...turnOptions(runtime, storyId, options),
				userNodeId: userNode.id,
				turnMode,
				signal,
				...hooks,
			}),
	});
}

/**
 * `POST /api/nodes/:id/regenerate` 的 SSE 实现：以旧助手楼层的父楼层为锚点
 * 新建兄弟楼层，旧楼层与旧 Trace 保持不变。
 */
export async function handleRegenerateStream(
	res: ServerResponse,
	nodeId: string,
	options: TurnRouteOptions,
	rerollReason: RerollReason | null = null,
	cas?: HeadCasGuard,
): Promise<void> {
	const assistantNode = options.store.getNode(nodeId);
	if (assistantNode === null) {
		throw new HttpError(404, "not_found", `楼层节点不存在：${nodeId}`);
	}
	if (assistantNode.role !== "assistant") {
		throw new HttpError(
			400,
			"bad_request",
			`楼层 ${nodeId} 不是助手楼层，不能重新生成`,
		);
	}
	const userNodeId = assistantNode.parentId;
	if (userNodeId === null) {
		throw new HttpError(
			400,
			"bad_request",
			`助手楼层 ${nodeId} 没有父用户楼层`,
		);
	}
	const storyId = assistantNode.storyId;
	if (cas !== undefined) {
		assertHeadCas(options.store, storyId, cas);
	}
	const resolvedMode = resolveRequestedTurnMode(options.store, storyId, null);
	const session = options.turns.beginSession(storyId, {
		mode: resolveDisplayWritingMode(options.store, storyId, resolvedMode),
		heartbeatMs: options.heartbeatMs,
		...(options.now === undefined ? {} : { now: options.now }),
	});
	if (session === null) {
		throw new HttpError(
			409,
			"conflict",
			options.turns.describeBusyConflict(storyId, "这个故事正在生成上一轮回复"),
		);
	}
	await streamTurn({
		res,
		storyId,
		session,
		options,
		prepare: async () => {
			if (cas !== undefined) {
				assertHeadCas(options.store, storyId, cas);
			}
			return userNodeId;
		},
		run: async (runtime, signal, hooks) =>
			regenerateAssistantTurn({
				...turnOptions(runtime, storyId, options),
				assistantNodeId: nodeId,
				rerollReason,
				...(cas === undefined ? {} : { cas }),
				signal,
				...hooks,
			}),
	});
}

function turnOptions(
	runtime: StoryRuntime,
	storyId: string,
	options: TurnRouteOptions,
): Omit<GenerateAssistantTurnOptions, "userNodeId"> {
	const transportRewriterPlugin = runtime.storyScope.isPluginEnabled(
		"compat.st-worldbook",
	)
		? "compat.st-worldbook"
		: runtime.storyScope.isPluginEnabled("compat.st-preset")
			? "compat.st-preset"
			: undefined;
	const assistantPrefill = readAssistantPrefill(options.store, storyId);
	return {
		store: options.store,
		client: runtime.chatClient,
		storyId,
		template: runtime.template,
		providers: runtime.providers,
		transportRewriter: runtime.transportRewriter,
		...(transportRewriterPlugin === undefined
			? {}
			: { transportRewriterPlugin }),
		worldGuards: runtime.storyScope.worldGuards,
		afterTurnHooks: runtime.storyScope.afterTurnHooks,
		pluginTools: runtime.storyScope.toolsByPhase,
		disabledPluginTools: runtime.storyScope.disabledToolsByPhase,
		turnCommitHooks: runtime.storyScope.turnCommitHooks,
		...(assistantPrefill === null
			? {}
			: { assistantPrefill, prefillFallback: "nudge" as const }),
		supportsPrefill: runtime.supportsPrefill,
		budgetTokens: runtime.settings.budgetTokens,
		structuredOutput: runtime.settings.structuredOutput,
		toolTransport: runtime.toolTransport,
		embedder: runtime.embedder,
		reranker: runtime.reranker,
		viewpoint: runtime.settings.viewpoint,
		activePluginIds: runtime.storyScope.activePluginIds,
		model: runtime.modelAlias,
		maxTokens: runtime.maxTokens,
		temperature: runtime.settings.temperature,
		reasoning: runtime.settings.reasoning,
	};
}

async function streamTurn(stream: StreamTurnOptions): Promise<void> {
	const { res, storyId, session, options } = stream;
	let userNodeId: string | null = null;
	let runtime: StoryRuntime;
	try {
		if (options.runtime === null) {
			throw new HttpError(500, "internal", "服务端没有配置渠道");
		}
		runtime = await options.runtime.get(storyId);
		if (session.signal.aborted) {
			session.discard();
			return;
		}
		userNodeId = await stream.prepare(runtime, session.signal);
		session.setUserNodeId(userNodeId);
		if (session.signal.aborted) {
			session.discard();
			return;
		}
	} catch (error) {
		session.discard();
		throw error;
	}

	const subscriberDone =
		res.writableEnded || res.destroyed
			? Promise.resolve()
			: session.attach(res, 0);

	void runDetachedTurn({
		storyId,
		userNodeId,
		runtime,
		session,
		options,
		run: stream.run,
	});

	await subscriberDone;
}

async function runDetachedTurn(input: {
	readonly storyId: string;
	readonly userNodeId: string;
	readonly runtime: StoryRuntime;
	readonly session: ActiveTurnSession;
	readonly options: TurnRouteOptions;
	readonly run: StreamTurnOptions["run"];
}): Promise<void> {
	const { storyId, userNodeId, runtime, session, options, run } = input;
	let started = false;
	const activeRuns: string[] = [];
	const sendStarted = (runId: string | null): void => {
		if (started) return;
		started = true;
		if (runId !== null) session.setDeepRunId(runId);
		session.emit("turn.started", {
			storyId,
			userNodeId,
			runId,
			streamId: session.streamId,
		});
		options.eventHub?.publish("turn.state", {
			storyId,
			detail: { state: "started", userNodeId, runId },
		});
	};
	const unregisterRuns = (): void => {
		for (const runId of activeRuns) options.runs.unregister(runId);
		activeRuns.length = 0;
	};
	const now = options.now ?? Date.now;
	let lastDraftAt = Number.NEGATIVE_INFINITY;
	let shouldScheduleBackground = false;
	try {
		const result = await run(runtime, session.signal, {
			onTurnStarted: (startedTurn) => {
				sendStarted(startedTurn.runId);
				const handle = startedTurn.handle;
				if (handle === null) return;
				activeRuns.push(handle.runId);
				options.runs.register({
					runId: handle.runId,
					storyId,
					push: (text) => {
						handle.pushGuidance(text);
						session.emit("turn.steering", { runId: handle.runId, text });
					},
				});
			},
			onTextDelta: (delta) => {
				session.emit("text.delta", { delta });
			},
			onThinkingDelta: (delta) => {
				session.emit("thinking.delta", { delta });
			},
			onToolCall: (call) => {
				session.emit("tool.call", { name: call.name, ok: call.ok });
			},
			onToolProgress: (event) => {
				session.emit("turn.progress", {
					phase: event.phase,
					detail: event.detail,
				});
			},
			onDraftReplace: (draft) => {
				const current = now();
				if (current - lastDraftAt >= 100) {
					lastDraftAt = current;
					session.emit("draft.replace", {
						text: draft.text,
						version: draft.version,
					});
				}
			},
			now,
		});
		session.emit("blocks.replace", {
			blocks: toDisplayedBlocks(result.blocks),
		});
		const deep = result.trace.deep;
		const traceRun = result.trace.run;
		if (deep !== null && traceRun !== null && deep.commit !== "none") {
			session.emit("turn.committed", {
				storyId,
				runId: traceRun.runId,
				nodeId: result.node.id,
				blocks: toDisplayedBlocks(result.blocks),
				commit: deep.commit,
			});
		}
		if (result.trace.llm.stopReason === "aborted") {
			session.emit("turn.error", {
				code: "upstream_error",
				message: "回合被中止，已经生成的内容已保存",
			});
			options.log("回合被中止：已保留部分正文");
			unregisterRuns();
			session.finish("aborted");
			options.eventHub?.publish("turn.state", {
				storyId,
				detail: { state: "aborted" },
			});
			return;
		}
		const userAttachments = options.store
			.listNodeAttachments(result.userNode.id)
			.map(
				(att): NodeAttachmentView => ({
					id: att.id,
					mediaBlobId: att.mediaId,
					mimeType: att.mimeType,
					url: `/api/media/blobs/${encodeURIComponent(att.mediaId)}`,
					...(att.filename ? { filename: att.filename } : {}),
				}),
			);
		const completedUserNode: TurnCompletedNode =
			userAttachments.length > 0
				? { ...result.userNode, attachments: userAttachments }
				: result.userNode;
		const headRevision = options.store.getHeadState(storyId).headRevision;
		const floorMeta = buildCompletedFloorMeta(options.store, result);
		session.emit("turn.completed", {
			storyId,
			userNode: completedUserNode,
			node: result.node,
			blocks: toDisplayedBlocks(result.blocks),
			stateDiffs: result.stateDiffs,
			plotNotes: result.plotNotes,
			usage: result.trace.llm.usage,
			trace: result.trace,
			firstTokenMs: result.trace.timing.firstTokenMs,
			floorMeta,
			headRevision,
		});
		unregisterRuns();
		session.finish("completed");
		options.eventHub?.publish("turn.state", {
			storyId,
			detail: { state: "completed", nodeId: result.node.id },
		});
		shouldScheduleBackground = true;
	} catch (error) {
		sendStarted(null);
		if (session.signal.aborted) {
			session.emit("turn.error", {
				code: "upstream_error",
				message: "回合已中止",
			});
			options.log("回合已中止");
			unregisterRuns();
			session.finish("aborted");
			options.eventHub?.publish("turn.state", {
				storyId,
				detail: { state: "aborted" },
			});
		} else {
			session.emit("turn.error", toTurnError(error));
			options.log(
				`回合失败：${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
			);
			unregisterRuns();
			session.finish("error");
			options.eventHub?.publish("turn.state", {
				storyId,
				detail: { state: "error" },
			});
		}
	} finally {
		unregisterRuns();
		if (!session.isFinished) {
			session.finish("error");
		}
		if (shouldScheduleBackground) {
			options.scheduler?.schedule(storyId);
		}
	}
}

function resolveDisplayWritingMode(
	store: StoryStore,
	storyId: string,
	turnMode: TurnMode,
): WritingMode {
	if (turnMode === "fast" && isPlanWritingMode(store, storyId)) {
		return "plan";
	}
	return turnMode;
}

/** 写任何楼层之前先解析模式与防失控上限；配置非法时按 400 拒绝。 */
function resolveRequestedTurnMode(
	store: StoryStore,
	storyId: string,
	requested: TurnMode | null,
): TurnMode {
	try {
		return resolveTurnMode(store, storyId, requested, null).mode;
	} catch (error) {
		throw new HttpError(
			400,
			"bad_request",
			error instanceof Error ? error.message : "回合模式不可用",
			{ path: requested === null ? "turnMode" : "mode" },
		);
	}
}

function toTurnError(error: unknown): ApiErrorBody {
	if (isCasConflictError(error)) {
		return { code: "conflict", message: error.message, details: error.details };
	}
	if (error instanceof HttpError) {
		return error.details === undefined
			? { code: error.code, message: error.message }
			: { code: error.code, message: error.message, details: error.details };
	}
	if (
		error instanceof LlmAllChannelsFailedError ||
		error instanceof LlmProviderError
	) {
		return { code: "upstream_error", message: error.message };
	}
	if (error instanceof DeepTurnWithoutCommitError) {
		return { code: "internal", message: error.message };
	}
	return { code: "internal", message: "生成失败" };
}

function buildCompletedFloorMeta(
	store: StoryStore,
	result: ChatTurnResult,
): FloorMetaView {
	const fullPath = store.getPathMetaToNode(result.node.id);
	const no = fullPath.length;
	const scene = store.getSceneLog(result.node.id);
	let slate: FloorMetaView["slate"] = null;
	if (scene !== null) {
		const lightNodes = fullPath.map((item) => ({ ...item, raw: "" }));
		const headStub = lightNodes.at(-1) ?? null;
		let sceneNo = 1;
		const segments = readSceneSegments(
			{
				getNode: (id) => (id === result.node.id ? headStub : null),
				getPathToNode: () => lightNodes,
				getSceneLog: (id) => store.getSceneLog(id),
				listSceneControlKindsOnPath: (id, kind) =>
					store.listSceneControlKindsOnPath(id, kind),
				listSceneEndNodeIdsOnPath: (id) => store.listSceneEndNodeIdsOnPath(id),
			},
			result.node.id,
		);
		const matchedIdx = segments.findIndex(
			(seg) => seg.startNodeId === result.node.id,
		);
		if (matchedIdx >= 0) {
			sceneNo = matchedIdx + 1;
			slate = {
				scene: sceneNo,
				present: scene.present,
				change: scene.sceneCard?.change ?? null,
			};
		}
	}
	const notes: FloorNoteView[] = [];
	const decision =
		store.getDirectorDecision(result.node.id) ??
		store.getDirectorDecision(result.userNode.id);
	if (decision !== null) {
		const lineId = decision.signals.lineId;
		const reason =
			decision.mechanisms.find((item) => item.triggered)?.reason ??
			decision.mechanisms[0]?.reason ??
			"";
		if (decision.directive === null) {
			notes.push({
				tone: "plain",
				title: "导演 · 不干预",
				text: reason || "这一轮没有加任何安排",
			});
		} else {
			notes.push({
				tone: "gold",
				title: "导演 · 旧的每拍安排",
				text: reason,
				...(typeof lineId === "string" ? { undoLineId: lineId } : {}),
			});
		}
	}
	for (const diff of result.stateDiffs.slice(0, 6)) {
		const [head = "", ...rest] = diff.path;
		const translatedHead = translateLedgerSegment(head);
		const hasKnown = translatedHead !== head;
		const title = hasKnown ? translatedHead : "状态";
		const [subject, ...fields] = hasKnown ? rest : diff.path;
		const field = fields.map((part) => translateLedgerField(part)).join("的");
		const who =
			subject === undefined
				? title
				: field.length === 0
					? subject
					: `${subject}的${field}`;
		const text =
			diff.op === "delete"
				? `${who}：不再记录`
				: `${who}：${summarizeMetaValue(translateLedgerDisplayValue(diff.value))}`;
		notes.push({ tone: "plain", title, text });
	}
	const trace = result.trace;
	const cache = trace.cache;
	const cachedTokensRate =
		cache?.cachedTokensRate !== undefined
			? cache.cachedTokensRate
			: trace.llm.usage.cachedTokens !== null &&
					trace.llm.usage.promptTokens !== null &&
					trace.llm.usage.promptTokens > 0
				? Math.min(
						1,
						trace.llm.usage.cachedTokens / trace.llm.usage.promptTokens,
					)
				: null;
	const prefixStabilityRate = cache?.prefixStabilityRate ?? null;
	const effectiveMode = trace.plan !== undefined ? "plan" : trace.turnMode;
	const totalMs = trace.deep?.durationMs ?? trace.timing.durationMs;
	const firstTokenMs = trace.timing.firstTokenMs;
	const waitMs = effectiveMode === "plan" ? totalMs : (firstTokenMs ?? totalMs);
	const cost: FloorCost = {
		input: trace.llm.usage.promptTokens,
		output: trace.llm.usage.completionTokens,
		cached: trace.llm.usage.cachedTokens,
		waitMs,
		firstTokenMs,
		totalMs,
		mode: effectiveMode,
		...(trace.plan === undefined ? {} : { plan: trace.plan }),
		prefixStabilityRate,
		...(cache?.stablePrefixBytes === undefined
			? {}
			: { stablePrefixBytes: cache.stablePrefixBytes }),
		...(cache?.prefixBytes === undefined
			? {}
			: { prefixBytes: cache.prefixBytes }),
		previousPrefixBytes: cache?.previousPrefixBytes ?? null,
		prefixRebuildReason: cache?.prefixRebuildReason ?? null,
		cachedTokensRate,
		cache: cache
			? {
					hitTokens: cache.hitTokens,
					promptTokens: cache.promptTokens,
					source: cache.source,
					...(cache.prefixBytes === undefined
						? {}
						: { prefixBytes: cache.prefixBytes }),
					previousPrefixBytes: cache.previousPrefixBytes ?? null,
					...(cache.stablePrefixBytes === undefined
						? {}
						: { stablePrefixBytes: cache.stablePrefixBytes }),
					prefixStabilityRate,
					prefixRebuildReason: cache.prefixRebuildReason ?? null,
					cachedTokensRate,
					degraded: cache.degraded,
					degradationReason: cache.degradationReason ?? null,
					breakFloor: cache.breakFloor ?? null,
					coldPrefixHash: cache.coldPrefixHash ?? null,
					zoneTokens: cache.zoneTokens ?? null,
				}
			: null,
	};
	return {
		nodeId: result.node.id,
		role: result.node.role,
		no,
		slate,
		notes,
		cost,
	};
}

function summarizeMetaValue(value: unknown): string {
	const text = typeof value === "string" ? value : JSON.stringify(value);
	if (text === undefined) return "";
	return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}
