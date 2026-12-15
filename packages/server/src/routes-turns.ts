// server 路由：回合、运行中追加要求、重写与就地纠正、场面控制（refactor/06 从 routes.ts 拆出）。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type DirectorPush,
	type FeatureSwitchOverrides,
	type NodeRewriteMode,
	type NodeTurnKind,
	type RerollReason,
	type SceneControl,
	type SceneControlKind,
	type ScenePace,
	type StorySettings,
	type StoryStore,
	type TimelineNode,
	TurnGuidanceError,
	type TurnMode,
	WRITING_MODE_KEY,
	assertDirectorPush,
	assertFeatureSwitchOverrides,
	assertRerollReason,
	assertSceneControlKind,
	assertScenePace,
	cutSceneFacts,
	endSceneAt,
	isCasConflictError,
	isJsonObject,
	isPlanWritingMode,
	isTurnMode,
	jumpSceneTime,
	locateCorrectionSpan,
	readSceneSegments,
	readStoryPluginScopeState,
	rewriteFloorSegment,
	setScenePace,
} from "@dramaticer/core";
import {
	type ActiveTurnStatusView,
	type ApiErrorBody,
	DEFAULT_IMAGE_CONFIG,
	type ImageConfig,
	type NodeCorrectAbortResultView,
	type NodeCorrectResult,
	type NodeCorrectStatusView,
	type SceneControlResult,
	type TurnAbortResultView,
	type TurnSteeringAcceptedView,
	type WritingModeSettingsView,
} from "@dramaticer/protocol";
import { resolveResumeFromSeq, wantsSseStream } from "./detached-stream-hub.js";
import { HttpError, readOptionalJsonBody, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	readOptionalCasGuard,
	requireNode,
	requireRawText,
	requireStory,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import { buildPathPage } from "./routes-stories.js";
import type { ApiRouteOptions } from "./routes.js";
import {
	handleRegenerateStream,
	handleRetryStream,
	handleTurnStream,
} from "./turns.js";

export async function handleTurns(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, [
		"text",
		"oocDirective",
		"turnKind",
		"mode",
		"push",
		"features",
		"expectedHeadId",
		"expectedRevision",
		"attachmentMediaIds",
	]);
	const cas = readOptionalCasGuard(body);
	const turnKind = readOptionalTurnKind(body.turnKind);
	const oocDirective = readOptionalOocDirective(body.oocDirective);
	const attachmentMediaIds = readOptionalAttachmentMediaIds(
		options.store,
		body.attachmentMediaIds,
	);
	let text: string;
	if (turnKind === "director_cue") {
		const rawText = typeof body.text === "string" ? body.text.trim() : "";
		if (oocDirective === null && rawText.length === 0) {
			throw fieldError("oocDirective", "纯导演提示模式需要填写 OOC 指示");
		}
		text = rawText;
	} else if (
		attachmentMediaIds !== undefined &&
		attachmentMediaIds.length > 0
	) {
		if (body.text !== undefined && typeof body.text !== "string") {
			throw fieldError("text", "text 必须是字符串");
		}
		text = typeof body.text === "string" ? body.text.trim() : "";
	} else if (readOptionalPush(body.push) !== null) {
		// 继续生成（push）不带用户楼层：前端发 `{ text: "", push }`（NextPlayView.tsx:278）。
		if (body.text !== undefined && typeof body.text !== "string") {
			throw fieldError("text", "text 必须是字符串");
		}
		text = typeof body.text === "string" ? body.text.trim() : "";
	} else {
		text = requireText(body.text, "text");
	}
	assertPlanModeAllowed(options.store, storyId, body.mode, "mode");
	rememberWritingMode(options.store, storyId, body.mode);
	await handleTurnStream(res, storyId, text, options, {
		directorPush: readOptionalPush(body.push),
		turnMode: readOptionalMode(body.mode),
		featureOverrides: readOptionalFeatures(body.features),
		...(cas === undefined ? {} : { cas }),
		...(oocDirective === null ? {} : { oocDirective }),
		...(turnKind === "normal" ? {} : { turnKind }),
		...(attachmentMediaIds === undefined ? {} : { attachmentMediaIds }),
	});
}

const MAX_TURN_ATTACHMENTS = 4;

function readOptionalAttachmentMediaIds(
	store: StoryStore,
	value: unknown,
): readonly string[] | undefined {
	if (value === undefined || value === null) return undefined;
	if (!Array.isArray(value)) {
		throw fieldError(
			"attachmentMediaIds",
			"attachmentMediaIds 必须是字符串数组",
		);
	}
	if (value.length > MAX_TURN_ATTACHMENTS) {
		throw fieldError(
			"attachmentMediaIds",
			`每轮最多附加 ${MAX_TURN_ATTACHMENTS} 个附件`,
		);
	}
	const out: string[] = [];
	const seen = new Set<string>();
	for (const [index, item] of value.entries()) {
		if (typeof item !== "string" || item.trim().length === 0) {
			throw fieldError(
				`attachmentMediaIds[${index}]`,
				"附件媒体 id 必须是非空字符串",
			);
		}
		const id = item.trim();
		if (seen.has(id)) continue;
		seen.add(id);
		if (store.getMediaBlob(id) === null) {
			throw new HttpError(404, "not_found", `媒体资产不存在：${id}`);
		}
		out.push(id);
	}
	return out;
}

function readOptionalTurnKind(value: unknown): NodeTurnKind {
	if (value === undefined || value === null) return "normal";
	if (value === "normal" || value === "director_cue") return value;
	throw fieldError("turnKind", "turnKind 只接受 normal 或 director_cue");
}

function readOptionalOocDirective(value: unknown): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string") {
		throw fieldError("oocDirective", "oocDirective 必须是字符串");
	}
	const trimmed = value.trim();
	return trimmed.length === 0 ? null : trimmed;
}

export function assertPlanModeAllowed(
	store: StoryStore,
	storyId: string,
	mode: unknown,
	path: string,
): void {
	if (mode !== "plan") return;
	const active =
		readStoryPluginScopeState(store, storyId).resolved.switches[
			"native.plan-mode"
		] === true;
	if (!active) {
		throw fieldError(
			path,
			"规划写法需要手动在插件控制台开启「规划写法（实验）」插件",
		);
	}
}

/** 本轮临时开关：不认识的开关或非法值按 400 拒绝，不悄悄忽略。 */
export function readOptionalFeatures(
	value: unknown,
): FeatureSwitchOverrides | null {
	if (value === undefined || value === null) return null;
	try {
		return assertFeatureSwitchOverrides(value, "features");
	} catch (error) {
		throw new HttpError(
			400,
			"bad_request",
			error instanceof Error ? error.message : String(error),
		);
	}
}

/**
 * 运行中追加要求：只接受属于该故事、仍在运行且句柄还在的深回合。
 * 文本校验与队列上限由 core 的句柄负责，这里只做状态映射。
 */
export async function handleTurnSteering(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
	runId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const run = options.store.getTurnRun(runId);
	if (run === null || run.storyId !== storyId) {
		throw new HttpError(404, "not_found", `运行不存在：${runId}`);
	}
	const active = options.runs.get(runId);
	if (run.status !== "running" || active === null) {
		throw new HttpError(409, "conflict", "运行已经结束，不能再追加要求");
	}
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["text"]);
	if (typeof body.text !== "string") {
		throw fieldError("text", "text 必须是字符串");
	}
	try {
		active.push(body.text);
	} catch (error) {
		if (!(error instanceof TurnGuidanceError)) throw error;
		if (error.reason === "queue_full") {
			throw new HttpError(409, "conflict", error.message);
		}
		throw fieldError("text", error.message);
	}
	const accepted: TurnSteeringAcceptedView = { runId };
	sendJson(res, 202, accepted);
}

/**
 * `GET /api/stories/:id/turns/active`：
 * - 不带 `from` 且未请求 SSE 时，返回该故事当前生成流状态（`ActiveTurnStatusView`）；
 * - 携带 `?from=<seq>` 或 `Accept: text/event-stream` 时，回放 `seq > from` 的缓冲事件并无缝续接实时流。
 */
export async function handleActiveTurn(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	if (!wantsSseStream(req, url)) {
		const status: ActiveTurnStatusView = options.turns.getActiveStatus(storyId);
		sendJson(res, 200, status);
		return;
	}
	const fromSeq = resolveResumeFromSeq(req, url);
	const runIdParam = url.searchParams.get("runId");
	const runId =
		runIdParam !== null && runIdParam.trim().length > 0
			? runIdParam.trim()
			: undefined;
	const attached = options.turns.attachStream(storyId, res, {
		fromSeq,
		...(runId === undefined ? {} : { runId }),
	});
	if (attached === null) {
		throw new HttpError(404, "not_found", "这个故事当前没有可续接的生成流");
	}
	await attached;
}

/**
 * `POST /api/stories/:id/turns/:runId/abort`：
 * 显式中止指定故事正在运行的生成流，等待上游退出并保存已生成正文后返回结果。
 */
export async function handleTurnAbort(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
	runId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const result: TurnAbortResultView | null = await options.turns.abortTurn(
		storyId,
		runId,
	);
	if (result === null) {
		throw new HttpError(404, "not_found", `运行不存在：${runId}`);
	}
	sendJson(res, 200, result);
}

export function readOptionalMode(value: unknown): TurnMode | null {
	if (value === undefined) return null;
	// 规划写法在存储层是快速回合加一组固定的准备阶段。
	if (value === "plan") return "fast";
	if (!isTurnMode(value)) {
		throw fieldError("mode", "回合的 mode 只接受 fast、plan 或 deep");
	}
	return value;
}

/** 玩家在这一轮选的写法就是之后的写法；程序不自己切换（I6）。 */
export function rememberWritingMode(
	store: StoryStore,
	storyId: string,
	mode: unknown,
): void {
	if (mode === "plan") store.setStoryValue(storyId, WRITING_MODE_KEY, "plan");
	else if (mode === "fast" || mode === "deep") {
		store.setStoryValue(storyId, WRITING_MODE_KEY, null);
	}
}

/** 故事设置里的写法与生图配置：补齐默认 imageConfig，规划时对界面报告 plan。 */
export function withWritingMode(
	store: StoryStore,
	settings: StorySettings,
	validateImageConfig?: (value: unknown, label?: string) => unknown,
): WritingModeSettingsView {
	const hydratedImageConfig: ImageConfig =
		settings.imageConfig === null
			? DEFAULT_IMAGE_CONFIG
			: validateImageConfig !== undefined
				? (validateImageConfig(
						{ ...DEFAULT_IMAGE_CONFIG, ...settings.imageConfig },
						"故事设置的 imageConfig",
					) as ImageConfig)
				: ({
						...DEFAULT_IMAGE_CONFIG,
						...settings.imageConfig,
					} as ImageConfig);
	const turnMode =
		settings.turnMode === "fast" && isPlanWritingMode(store, settings.storyId)
			? ("plan" as const)
			: settings.turnMode;
	return {
		...settings,
		turnMode,
		imageConfig: hydratedImageConfig,
	};
}

export function readOptionalPush(value: unknown): DirectorPush | null {
	if (value === undefined) return null;
	try {
		return assertDirectorPush(value, "回合的 push");
	} catch (error) {
		throw fieldError(
			"push",
			error instanceof Error ? error.message : "回合的 push 不合法",
		);
	}
}

export async function handleRegenerate(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): Promise<void> {
	const node = requireNode(options.store, nodeId);
	if (node.role !== "assistant") {
		throw fieldError("nodeId", `楼层 ${nodeId} 不是助手楼层，不能重新生成`);
	}
	const body = await readOptionalJsonBody(req, options.maxJsonBodyBytes);
	const parsed = readOptionalRegenerateBody(body);
	await handleRegenerateStream(res, nodeId, options, parsed.reason, parsed.cas);
}

/**
 * 就地纠正：只重写选中的片段，写成旧楼层的兄弟节点。旧楼层与它的 Trace
 * 原样保留；纠正意见同时写进用户意志。选中的片段必须逐字出现在楼层里
 * 且只出现一次，失败时按 400 拒绝并指出字段。
 */
export async function handleNodeCorrect(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): Promise<void> {
	const node = requireNode(options.store, nodeId);
	if (node.role !== "assistant") {
		throw fieldError("nodeId", `楼层 ${nodeId} 不是助手楼层，不能就地纠正`);
	}
	if (options.runtime === null) {
		throw new HttpError(500, "internal", "服务端没有配置渠道");
	}
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, [
		"quote",
		"instruction",
		"mode",
		"range",
		"persistWill",
		"expectedHeadId",
		"expectedRevision",
	]);
	const quote = requireRawText(body.quote, "quote");
	const instruction = requireText(body.instruction, "instruction");
	const mode: NodeRewriteMode =
		body.mode === undefined
			? "replace"
			: body.mode === "replace" || body.mode === "truncate_continue"
				? body.mode
				: (() => {
						throw fieldError(
							"mode",
							"mode 只接受 replace 或 truncate_continue",
						);
					})();
	let range: { readonly start: number; readonly end: number } | undefined;
	if (body.range !== undefined) {
		if (
			!isJsonObject(body.range) ||
			typeof body.range.start !== "number" ||
			typeof body.range.end !== "number"
		) {
			throw fieldError("range", "range 必须包含数值 start 与 end");
		}
		range = { start: body.range.start, end: body.range.end };
	}
	let persistWill: boolean | undefined;
	if (body.persistWill !== undefined) {
		if (typeof body.persistWill !== "boolean") {
			throw fieldError("persistWill", "persistWill 必须是布尔值");
		}
		persistWill = body.persistWill;
	}
	const cas = readOptionalCasGuard(body);
	try {
		locateCorrectionSpan(node.raw, quote, { range, mode });
	} catch (error) {
		throw fieldError(
			"quote",
			error instanceof Error ? error.message : "选中的片段不合法",
		);
	}
	if (options.turns.isStoryBusy(node.storyId)) {
		throw new HttpError(
			409,
			"conflict",
			options.turns.describeBusyConflict(
				node.storyId,
				"当前故事正忙，无法开始选区重写",
			),
		);
	}
	const runtime = await options.runtime.get(node.storyId);
	const stream = options.turns.beginCorrect(node.storyId, {
		meta: { nodeId: node.id },
		heartbeatMs: options.heartbeatMs,
		now: options.now,
	});
	if (stream === null) {
		throw new HttpError(
			409,
			"conflict",
			options.turns.describeBusyConflict(
				node.storyId,
				"当前故事已有正在进行的回合或选区重写任务",
			),
		);
	}
	stream.emit("correct.started", {
		storyId: node.storyId,
		nodeId: node.id,
		runId: stream.publicRunId,
		streamId: stream.streamId,
	});
	const completion = (async (): Promise<NodeCorrectResult> => {
		try {
			const result = await rewriteFloorSegment({
				store: options.store,
				client: runtime.chatClient,
				storyId: node.storyId,
				nodeId: node.id,
				quote,
				instruction,
				mode,
				...(range === undefined ? {} : { range }),
				...(persistWill === undefined ? {} : { persistWill }),
				...(cas === undefined ? {} : { cas }),
				model: runtime.modelAlias,
				maxTokens: runtime.maxTokens,
				temperature: runtime.settings.temperature,
				signal: stream.signal,
			});
			const view: NodeCorrectResult = {
				node: result.node,
				path: buildPathPage(
					options.store,
					node.storyId,
					result.node.id,
					options.listNodeImagesForNodes,
				),
				beforeNodeId: result.beforeNodeId,
				mode: result.mode,
				rewriteRange: result.rewriteRange,
				replacement: result.replacement,
				willId: result.willId,
			};
			options.eventHub?.publish("story.updated", {
				storyId: node.storyId,
				detail: { reason: "correct", nodeId: result.node.id },
			});
			stream.emit("correct.completed", view);
			stream.finish("completed");
			return view;
		} catch (error) {
			const mapped = isCasConflictError(error)
				? new HttpError(409, "conflict", error.message, error.details)
				: error;
			const errorBody: ApiErrorBody =
				mapped instanceof HttpError
					? {
							code: mapped.code,
							message: mapped.message,
							...(mapped.details === undefined
								? {}
								: { details: mapped.details }),
						}
					: {
							code: stream.signal.aborted ? "conflict" : "internal",
							message:
								mapped instanceof Error ? mapped.message : String(mapped),
						};
			stream.emit("correct.error", errorBody);
			stream.finish(stream.signal.aborted ? "aborted" : "error");
			throw mapped;
		}
	})();
	void completion.catch(() => {});
	const requestUrl = new URL(req.url ?? "/", "http://localhost");
	if (wantsSseStream(req, requestUrl)) {
		await stream.attach(res, 0);
		return;
	}
	const view = await completion;
	sendJson(res, 201, view);
}

/** `GET /api/stories/:id/correct/active` 与 `GET /api/nodes/:id/correct/active`。 */
export async function handleCorrectActive(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	options: ApiRouteOptions,
	storyId: string,
	fixedNodeId?: string,
): Promise<void> {
	requireStory(options.store, storyId);
	if (wantsSseStream(req, url)) {
		const fromSeq = resolveResumeFromSeq(req, url);
		const runIdParam = url.searchParams.get("runId");
		const runId =
			runIdParam !== null && runIdParam.trim().length > 0
				? runIdParam.trim()
				: undefined;
		const attached = options.turns.correct.attachStream(storyId, res, {
			fromSeq,
			...(runId === undefined ? {} : { runId }),
		});
		if (attached === null) {
			throw new HttpError(404, "not_found", "这个故事当前没有可续接的重写流");
		}
		await attached;
		return;
	}
	const session = options.turns.correct.getSession(storyId);
	const status: NodeCorrectStatusView =
		session === null
			? {
					storyId,
					nodeId: fixedNodeId ?? null,
					active: false,
					status: "idle",
					runId: null,
					lastSeq: 0,
					firstSeq: 0,
					startedAt: null,
					finishedAt: null,
				}
			: {
					storyId,
					nodeId: session.meta.nodeId,
					active: !session.isFinished,
					status: session.status,
					runId: session.publicRunId,
					lastSeq: session.lastSeq,
					firstSeq: session.firstSeq,
					startedAt: session.startedAt,
					finishedAt: session.finishedAt,
				};
	sendJson(res, 200, status);
}

/** `POST /api/stories/:id/correct/:runId/abort` 与 `/api/nodes/:id/correct/abort`。 */
export async function handleCorrectAbort(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
	runId = "active",
): Promise<void> {
	requireStory(options.store, storyId);
	const result = await options.turns.correct.abortSession(
		storyId,
		runId,
		new Error("用户主动停止选区重写"),
	);
	if (result === null) {
		throw new HttpError(404, "not_found", `选区重写任务不存在：${runId}`);
	}
	const view: NodeCorrectAbortResultView = {
		storyId,
		runId: result.runId,
		aborted: result.aborted,
		status: result.status,
	};
	sendJson(res, 200, view);
}

/**
 * 场面控制：结束这一场、跳到某个时间、调整节奏、一键切场（`scene-cut`）。
 * 均落在当前路径的助手楼层上；非法载荷在写入任何东西之前拒绝。
 */
export async function handleSceneControl(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): Promise<void> {
	const node = requireNode(options.store, nodeId);
	if (node.role !== "assistant") {
		throw fieldError("nodeId", `楼层 ${nodeId} 不是助手楼层，不能做场面控制`);
	}
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	if (body.kind === "scene-cut") {
		assertKnownKeys(body, ["kind", "note", "time"]);
		if (body.note !== undefined && typeof body.note !== "string") {
			throw fieldError("note", "note 必须是字符串");
		}
		if (body.time !== undefined && typeof body.time !== "string") {
			throw fieldError("time", "time 必须是字符串");
		}
		let control: SceneControl;
		try {
			control = cutSceneFacts({
				store: options.store,
				storyId: node.storyId,
				nodeId: node.id,
				note: typeof body.note === "string" ? body.note : null,
				time: typeof body.time === "string" ? body.time : null,
			}).endControl;
		} catch (error) {
			throw toBadRequest(error, "kind");
		}
		const enqueued = options.store.enqueueStoryBackgroundJobs({
			storyId: node.storyId,
			kinds: ["scene_archive"],
		});
		if (enqueued.length > 0) {
			options.scheduler?.schedule(node.storyId);
		}
		const head = options.store.getHead(node.storyId);
		const scenes = readSceneSegments(options.store, head?.id ?? control.nodeId);
		const view: SceneControlResult = {
			control,
			scenes,
			directorConfig: null,
			sceneArchiveEnqueued: enqueued.length > 0,
		};
		sendJson(res, 201, view);
		return;
	}
	const kind = readSceneControlKind(body.kind);
	const control = await applySceneControl(options, node, kind, body);
	const head = options.store.getHead(node.storyId);
	const scenes = readSceneSegments(options.store, head?.id ?? control.nodeId);
	const view: SceneControlResult = {
		control,
		scenes,
		directorConfig:
			kind === "pace"
				? options.store.getStorySettings(node.storyId).directorConfig
				: null,
	};
	sendJson(res, 201, view);
}

/** 只读请求体里的 `kind`；未知取值按 400 拒绝。 */
export function readSceneControlKind(value: unknown): SceneControlKind {
	try {
		return assertSceneControlKind(value, "场面控制的 kind");
	} catch (error) {
		throw fieldError(
			"kind",
			error instanceof Error ? error.message : "场面控制的 kind 不合法",
		);
	}
}

export async function applySceneControl(
	options: ApiRouteOptions,
	node: TimelineNode,
	kind: SceneControlKind,
	body: Record<string, unknown>,
): Promise<SceneControl> {
	switch (kind) {
		case "end-scene": {
			assertKnownKeys(body, ["kind", "note"]);
			const note = body.note;
			if (note !== undefined && typeof note !== "string") {
				throw fieldError("note", "note 必须是字符串");
			}
			try {
				return endSceneAt({
					store: options.store,
					storyId: node.storyId,
					nodeId: node.id,
					note: typeof note === "string" ? note : null,
				});
			} catch (error) {
				throw toBadRequest(error, "kind");
			}
		}
		case "jump-time": {
			assertKnownKeys(body, ["kind", "time"]);
			const time = requireText(body.time, "time");
			try {
				const result = await jumpSceneTime({
					store: options.store,
					storyId: node.storyId,
					nodeId: node.id,
					time,
				});
				return result.control;
			} catch (error) {
				throw toBadRequest(error, "time");
			}
		}
		case "pace": {
			assertKnownKeys(body, ["kind", "pace"]);
			let pace: ScenePace;
			try {
				pace = assertScenePace(body.pace, "场面控制的 pace");
			} catch (error) {
				throw toBadRequest(error, "pace");
			}
			try {
				const result = await setScenePace({
					store: options.store,
					storyId: node.storyId,
					nodeId: node.id,
					pace,
				});
				return result.control;
			} catch (error) {
				throw toBadRequest(error, "kind");
			}
		}
	}
}

/** 重 roll 的原因与可选 CAS 字段都可以省略；给了就必须是已知取值。 */
export function readOptionalRerollReason(body: unknown): RerollReason | null {
	return readOptionalRegenerateBody(body).reason;
}

function readOptionalRegenerateBody(body: unknown): {
	readonly reason: RerollReason | null;
	readonly cas?: {
		readonly expectedHeadId?: string | null;
		readonly expectedRevision?: number;
	};
} {
	if (body === null) return { reason: null };
	if (!isJsonObject(body)) {
		throw fieldError("body", "请求体必须是 JSON 对象");
	}
	assertKnownKeys(body, ["reason", "expectedHeadId", "expectedRevision"]);
	const cas = readOptionalCasGuard(body);
	if (body.reason === undefined) return { reason: null, cas };
	try {
		return {
			reason: assertRerollReason(body.reason, "重 roll 的 reason"),
			cas,
		};
	} catch (error) {
		throw fieldError(
			"reason",
			error instanceof Error ? error.message : "重 roll 的 reason 不合法",
		);
	}
}

/** `POST /api/nodes/:id/retry`：只接受用户楼层，可带单轮模式。 */
export async function handleRetry(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): Promise<void> {
	const node = requireNode(options.store, nodeId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["mode"]);
	assertPlanModeAllowed(options.store, node.storyId, body.mode, "mode");
	await handleRetryStream(res, nodeId, options, readOptionalMode(body.mode));
}
