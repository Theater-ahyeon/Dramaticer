import { statSync } from "node:fs";
import { readFile as readFileAsync } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	LLM_MODEL_ROLE_NAMES,
	type LlmChannelsConfig,
	RUNTIME_COMPUTE_PROFILE_SPECS,
	applyDisplayTextTransforms,
	countOpenPromises,
	isReplayConflictError,
	isReplayMode,
	isRuntimeComputeProfile,
	parseChannelsConfig,
	readBackgroundHealth,
	readDirectorArrangementLineId,
	readDirectorInterferenceStats,
	readEffectiveEdits,
	readPinnedLineIds,
	readRerollRates,
	readRuntimeComputeProfile,
	readSceneSegments,
	readStoryCacheHistory,
	readStoryPluginScopeState,
	readStoryPromiseLimit,
	readStoryStagePanelDefinitions,
	recomputeBackgroundFromNode,
	replayBackgroundFromNode,
	resolveModelForRole,
	resolveStoryStagePanels,
	setRuntimeComputeProfile,
	translateLedgerDisplayValue,
	translateLedgerField,
	translateLedgerSegment,
	undoDirectorArrangement,
} from "@dramaticer/core";
import type {
	ApiErrorBody,
	BackgroundHealthView,
	BackgroundReplayAbortResultView,
	BackgroundReplayResult,
	BackgroundReplayStatusView,
	DirectorInterferenceStatsView,
	DirectorLineUndoResult,
	DirectorLinesView,
	FloorCost,
	FloorNoteView,
	RerollRatesView,
	StoryCacheHistoryView,
	StoryComputeProfileResponse,
	StoryDisplayViewFloorItem,
	StoryDisplayViewResponse,
	StoryFloorsView,
	StoryOverviewView,
	StoryReplayRunsView,
	StoryStagePanelsResponse,
	VectorRequeueResult,
} from "@dramaticer/protocol";
import { resolveResumeFromSeq, wantsSseStream } from "./detached-stream-hub.js";
import { HttpError, sendJson } from "./http.js";
import { handleCardRoute } from "./routes-card.js";
import {
	assertHeadCas,
	assertKnownKeys,
	fieldError,
	queryInteger,
	readObjectBody,
	readOptionalCasGuard,
	requireMethod,
	requireStory,
	requireStoryNode,
	requireText,
} from "./routes-common.js";
import { handleMemoryRoute } from "./routes-memory.js";
import { handlePluginsRoute } from "./routes-plugins.js";
import type { ApiRouteOptions } from "./routes.js";
import { getChannelsEnvVersion } from "./server-bootstrap.js";

function computeProfileView(
	storyId: string,
	profile: "lean" | "rich" | "abundant",
): StoryComputeProfileResponse {
	const spec = RUNTIME_COMPUTE_PROFILE_SPECS[profile];
	return {
		storyId,
		profile,
		manualByPlayer: profile !== "lean",
		callsPerFloor: spec.callsPerFloor,
		uncapped: spec.uncapped,
		allowTurnAuditDefault: spec.allowTurnAuditDefault,
	};
}

function publishStoryAndJobs(
	options: ApiRouteOptions,
	storyId: string,
	detail: Readonly<Record<string, unknown>>,
): void {
	options.eventHub?.publish("jobs.updated", { storyId, detail });
	options.eventHub?.publish("story.updated", { storyId, detail });
}

function createReplaySafetySnapshot(options: ApiRouteOptions): void {
	options.store.tryCreateSafetySnapshot("replay", {
		onError: (err) =>
			options.log(
				`[safety-snapshot] replay 失败: ${err instanceof Error ? err.message : String(err)}`,
			),
	});
}

/**
 * v4 工单新增的故事级接口集中在这里，`routes.ts` 只在分发处问一句。
 * 返回 true 表示已经处理。
 */
export async function handleNextStoryRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
	url: URL,
): Promise<boolean> {
	const [, , third, fourth, fifth] = parts;
	if (await handleMemoryRoute(req, res, method, options, storyId, parts, url)) {
		return true;
	}
	if (await handleCardRoute(req, res, method, options, storyId, parts)) {
		return true;
	}
	if (await handlePluginsRoute(req, res, method, options, storyId, parts)) {
		return true;
	}
	if (third === "stats" && fourth === "rerolls" && parts.length === 4) {
		requireMethod(method, ["GET"]);
		requireStory(options.store, storyId);
		const report: RerollRatesView = readRerollRates(options.store, storyId);
		sendJson(res, 200, report);
		return true;
	}
	if (third === "background" && fourth === "health" && parts.length === 4) {
		requireMethod(method, ["GET"]);
		requireStory(options.store, storyId);
		const health: BackgroundHealthView = await backgroundHealthView(
			options,
			storyId,
		);
		sendJson(res, 200, health);
		return true;
	}
	if (
		third === "background" &&
		fourth === "compute-profile" &&
		parts.length === 4
	) {
		requireMethod(method, ["GET", "PUT"]);
		requireStory(options.store, storyId);
		if (method === "GET") {
			sendJson(
				res,
				200,
				computeProfileView(
					storyId,
					readRuntimeComputeProfile(options.store, storyId),
				),
			);
			return true;
		}
		const raw = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(raw, ["profile", "manualByPlayer"]);
		if (!isRuntimeComputeProfile(raw.profile)) {
			throw fieldError("profile", "profile 只支持 lean、rich 或 abundant");
		}
		if (typeof raw.manualByPlayer !== "boolean") {
			throw fieldError("manualByPlayer", "manualByPlayer 必须是布尔值");
		}
		if (raw.profile !== "lean" && raw.manualByPlayer !== true) {
			throw new HttpError(
				403,
				"forbidden",
				"I11 约束：仅允许玩家手动切换高配算力档位，程序不得自动放宽后台预算",
			);
		}
		const saved = setRuntimeComputeProfile(
			options.store,
			storyId,
			raw.profile,
			{
				manualByPlayer: raw.manualByPlayer,
			},
		);
		publishStoryAndJobs(options, storyId, {
			reason: "compute-profile",
			profile: saved,
		});
		options.scheduler?.schedule(storyId);
		sendJson(res, 200, computeProfileView(storyId, saved));
		return true;
	}
	if (third === "display-view" && parts.length === 3) {
		requireMethod(method, ["POST"]);
		requireStory(options.store, storyId);
		const raw = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(raw, ["nodeIds"]);
		if (!Array.isArray(raw.nodeIds) || raw.nodeIds.length === 0) {
			throw fieldError("nodeIds", "nodeIds 必须是非空数组");
		}
		if (raw.nodeIds.length > 200) {
			throw fieldError("nodeIds", "单次最多转换 200 个楼层显示视图");
		}
		const headId = options.store.getHeadState(storyId).headNodeId;
		const pathIds =
			headId === null
				? []
				: options.store.getPathMetaToNode(headId).map((n) => n.id);
		const floors: StoryDisplayViewFloorItem[] = [];
		for (const item of raw.nodeIds) {
			const node = requireStoryNode(
				options.store,
				storyId,
				requireText(item, "nodeIds"),
			);
			if (node.role !== "user" && node.role !== "assistant") continue;
			const idx = pathIds.lastIndexOf(node.id);
			floors.push({
				nodeId: node.id,
				role: node.role,
				displayText: applyDisplayTextTransforms(
					options.store,
					storyId,
					node.raw,
					{
						role: node.role,
						depth: idx >= 0 ? pathIds.length - 1 - idx : 0,
					},
				),
			});
		}
		const body: StoryDisplayViewResponse = { storyId, floors };
		sendJson(res, 200, body);
		return true;
	}
	if (
		third === "background" &&
		fourth === "replay" &&
		fifth === "active" &&
		parts.length === 5
	) {
		requireMethod(method, ["GET"]);
		requireStory(options.store, storyId);
		if (wantsSseStream(req, url)) {
			const runIdParam = url.searchParams.get("runId")?.trim();
			const attached = options.turns.replay.attachStream(storyId, res, {
				fromSeq: resolveResumeFromSeq(req, url),
				...(runIdParam ? { runId: runIdParam } : {}),
			});
			if (attached === null) {
				throw new HttpError(
					404,
					"not_found",
					"这个故事当前没有可续接的后台重放流",
				);
			}
			await attached;
			return true;
		}
		const s = options.turns.replay.getSession(storyId);
		const status: BackgroundReplayStatusView = {
			storyId,
			startNodeId: s?.meta.startNodeId ?? null,
			active: s !== null && !s.isFinished,
			status: s?.status ?? "idle",
			runId: s?.publicRunId ?? null,
			lastSeq: s?.lastSeq ?? 0,
			firstSeq: s?.firstSeq ?? 0,
			startedAt: s?.startedAt ?? null,
			finishedAt: s?.finishedAt ?? null,
		};
		sendJson(res, 200, status);
		return true;
	}
	if (
		third === "background" &&
		fourth === "replay" &&
		((parts.length === 5 && fifth === "abort") ||
			(parts.length === 6 && parts[5] === "abort"))
	) {
		requireMethod(method, ["POST"]);
		requireStory(options.store, storyId);
		const runId =
			parts.length === 6 ? decodeURIComponent(fifth ?? "") : "active";
		const result = await options.turns.replay.abortSession(
			storyId,
			runId,
			new Error("用户主动停止后台重放"),
		);
		if (result === null) {
			throw new HttpError(404, "not_found", `后台重放任务不存在：${runId}`);
		}
		const view: BackgroundReplayAbortResultView = {
			storyId,
			runId: result.runId,
			aborted: result.aborted,
			status: result.status,
		};
		sendJson(res, 200, view);
		return true;
	}
	if (third === "background" && fourth === "replay" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		requireStory(options.store, storyId);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, [
			"startNodeId",
			"mode",
			"expectedHeadId",
			"expectedRevision",
		]);
		const startNodeId = requireText(body.startNodeId, "startNodeId");
		requireStoryNode(options.store, storyId, startNodeId);
		if (!isReplayMode(body.mode)) {
			throw fieldError("mode", "mode 只支持 deterministic 或 llm");
		}
		const cas = readOptionalCasGuard(body);
		if (cas !== undefined) {
			assertHeadCas(options.store, storyId, cas);
		}
		const headState = options.store.getHeadState(storyId);
		const headMeta =
			headState.headNodeId === null
				? []
				: options.store.getPathMetaToNode(headState.headNodeId);
		if (!headMeta.some((node) => node.id === startNodeId)) {
			throw fieldError("startNodeId", "起始楼层不在当前分支路径上");
		}
		if (options.turns.isStoryBusy(storyId)) {
			throw new HttpError(
				409,
				"conflict",
				options.turns.describeBusyConflict(
					storyId,
					"当前故事正忙，请稍后再重放后台结算",
				),
			);
		}
		if (options.store.getActiveStagingReplay(storyId) !== null) {
			throw new HttpError(409, "conflict", "后台重放正在进行中，请稍后再试");
		}
		if (body.mode === "deterministic") {
			createReplaySafetySnapshot(options);
			const result: BackgroundReplayResult = recomputeBackgroundFromNode({
				store: options.store,
				storyId,
				startNodeId,
				...cas,
			});
			publishStoryAndJobs(options, storyId, {
				reason: "replay",
				mode: "deterministic",
			});
			sendJson(res, 200, result);
			return true;
		}
		const client =
			options.runtime === null
				? null
				: await options.runtime.backgroundClient(storyId);
		if (client === null) {
			throw new HttpError(
				400,
				"bad_request",
				"没有可用的后台模型：请在设置里配置 background 或 settler 角色",
			);
		}
		const scope =
			options.scopeManager !== undefined && options.scopeManager !== null
				? await options.scopeManager.getScope(storyId)
				: null;
		const stream = options.turns.beginReplay(storyId, {
			meta: { startNodeId },
			heartbeatMs: options.heartbeatMs,
			now: options.now,
		});
		if (stream === null) {
			throw new HttpError(
				409,
				"conflict",
				options.turns.describeBusyConflict(
					storyId,
					"后台重放正在进行中，请稍后再试",
				),
			);
		}
		createReplaySafetySnapshot(options);
		stream.emit("replay.started", {
			storyId,
			startNodeId,
			runId: stream.publicRunId,
			streamId: stream.streamId,
		});
		const completion = (async (): Promise<BackgroundReplayResult> => {
			try {
				const result: BackgroundReplayResult = await replayBackgroundFromNode({
					store: options.store,
					client,
					storyId,
					startNodeId,
					signal: stream.signal,
					...(scope === null ? {} : { turnCommitHooks: scope.turnCommitHooks }),
					...cas,
				});
				if (result.status !== "committed" && stream.signal.aborted) {
					const abortMessage = result.error ?? "用户主动停止后台重放";
					stream.emit("replay.error", {
						code: "conflict",
						message: abortMessage,
					});
					stream.finish("aborted");
					throw new HttpError(409, "conflict", abortMessage);
				}
				publishStoryAndJobs(options, storyId, {
					reason: "replay",
					mode: "llm",
				});
				stream.emit("replay.completed", result);
				stream.finish("completed");
				return result;
			} catch (error) {
				const mapped = isReplayConflictError(error)
					? new HttpError(409, "conflict", error.message)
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
				stream.emit("replay.error", errorBody);
				stream.finish(stream.signal.aborted ? "aborted" : "error");
				throw mapped;
			}
		})();
		void completion.catch(() => {});
		if (wantsSseStream(req, url)) {
			await stream.attach(res, 0);
			return true;
		}
		const result = await completion;
		sendJson(res, 200, result);
		return true;
	}
	if (
		third === "background" &&
		fourth === "replay-runs" &&
		parts.length === 4
	) {
		requireMethod(method, ["GET"]);
		requireStory(options.store, storyId);
		const limit = queryInteger(url, "limit", 1, 100) ?? 20;
		const view: StoryReplayRunsView = {
			storyId,
			runs: options.store.listReplayRuns(storyId, limit),
		};
		sendJson(res, 200, view);
		return true;
	}
	if (third === "overview" && parts.length === 3) {
		requireMethod(method, ["GET"]);
		requireStory(options.store, storyId);
		sendJson(res, 200, storyOverview(options, storyId));
		return true;
	}
	if (third === "floors" && parts.length === 3) {
		requireMethod(method, ["GET"]);
		requireStory(options.store, storyId);
		sendJson(res, 200, storyFloors(options, storyId));
		return true;
	}
	if (third === "cache-history" && parts.length === 3) {
		requireMethod(method, ["GET"]);
		requireStory(options.store, storyId);
		const limit = queryInteger(url, "limit", 1, 50) ?? 20;
		const view: StoryCacheHistoryView = readStoryCacheHistory(
			options.store,
			storyId,
			{ limit },
		);
		sendJson(res, 200, view);
		return true;
	}
	if (third === "stage-panel" && parts.length === 3) {
		requireMethod(method, ["GET"]);
		requireStory(options.store, storyId);
		const rawNodeId = url.searchParams.get("nodeId");
		if (rawNodeId !== null && rawNodeId.trim().length === 0) {
			throw fieldError("nodeId", "nodeId 不能为空");
		}
		const nodeId =
			rawNodeId !== null
				? requireStoryNode(options.store, storyId, rawNodeId).id
				: (options.store.getHead(storyId)?.id ?? null);
		const enabled = readStoryPluginScopeState(
			options.store,
			storyId,
		).resolved.enabledIds.includes("native.stage-panel");
		const customPanels = enabled
			? readStoryStagePanelDefinitions(options.store, storyId)
			: null;
		const view: StoryStagePanelsResponse = {
			enabled,
			nodeId,
			panels: !enabled
				? []
				: customPanels === null
					? resolveStoryStagePanels(options.store, storyId, nodeId)
					: resolveStoryStagePanels(
							options.store,
							storyId,
							nodeId,
							customPanels,
						),
		};
		sendJson(res, 200, view);
		return true;
	}
	if (third === "embeddings" && fourth === "rebuild" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		requireStory(options.store, storyId);
		const batchLimit = options.store.getStorySettings(storyId).batchMaxFloors;
		const requeued = options.store.requeueStaleEmbeddingsJobs(
			storyId,
			batchLimit,
		);
		if (requeued > 0 && options.scheduler != null) {
			options.scheduler.schedule(storyId);
		}
		const vectorStats = options.store.getStaleVectorStats(storyId);
		const result: VectorRequeueResult = {
			storyId,
			requeued,
			staleVectorCount: vectorStats.staleCount,
			driftedEmbeddingModel: vectorStats.driftedModel,
		};
		sendJson(res, 200, result);
		return true;
	}
	if (third === "director") {
		requireStory(options.store, storyId);
		if (fourth === "stats" && parts.length === 4) {
			requireMethod(method, ["GET"]);
			const stats: DirectorInterferenceStatsView =
				readDirectorInterferenceStats(options.store, storyId);
			sendJson(res, 200, stats);
			return true;
		}
		if ((fourth === "lines" || fourth === "muted") && parts.length === 4) {
			requireMethod(method, ["GET"]);
			sendJson(res, 200, directorLinesView(options, storyId));
			return true;
		}
		if (fourth === "muted" && fifth !== undefined && parts.length === 5) {
			requireMethod(method, ["PUT", "DELETE"]);
			if (method === "PUT")
				options.store.muteDirectorLine(storyId, fifth, null);
			else options.store.unmuteDirectorLine(storyId, fifth);
			sendJson(res, 200, directorLinesView(options, storyId));
			return true;
		}
		if (fourth === "undo" && parts.length === 4) {
			requireMethod(method, ["POST"]);
			const body = await readObjectBody(req, options.maxJsonBodyBytes);
			const nodeId = body.nodeId;
			if (typeof nodeId !== "string" || nodeId.length === 0) {
				throw fieldError("nodeId", "撤回导演安排必须提供 nodeId");
			}
			const node = options.store.getNode(nodeId);
			if (node === null || node.storyId !== storyId) {
				throw new HttpError(404, "not_found", `楼层节点不存在：${nodeId}`);
			}
			// 决策记在玩家楼层上；界面传回复楼层时往上找一层。
			const lineId = readDirectorArrangementLineId(
				options.store,
				storyId,
				nodeId,
			);
			if (lineId === null) {
				throw fieldError(
					"nodeId",
					"这一楼的导演安排没有对应的剧情线，无法撤回",
				);
			}
			await undoDirectorArrangement({
				store: options.store,
				storyId,
				nodeId,
				lineId,
			});
			const result: DirectorLineUndoResult = {
				...directorLinesView(options, storyId),
				mutedLineId: lineId,
			};
			sendJson(res, 200, result);
			return true;
		}
	}
	return false;
}

function directorLinesView(
	options: ApiRouteOptions,
	storyId: string,
): DirectorLinesView {
	const head = options.store.getHead(storyId);
	const muted = options.store.listMutedDirectorLines(storyId);
	const mutedIds = new Set(muted.map((item) => item.lineId));
	const states =
		head === null ? [] : options.store.readDirectorLineStates(head.id);
	const pinned = readPinnedLineIds(options.store, storyId);
	const edits = readEffectiveEdits(options.store, storyId, null, "line");
	const depth =
		head === null
			? 0
			: options.store
					.getPathToNode(head.id)
					.filter((node) => node.role === "assistant").length;
	return {
		storyId,
		headNodeId: head?.id ?? null,
		muted,
		pinned,
		maxOpenPromises: readStoryPromiseLimit(options.store, storyId),
		lines: states.map((state) => ({
			...state.line,
			pinned: pinned.includes(state.line.id),
			locked: edits.get(state.line.id)?.locked === true,
			by: edits.get(state.line.id)?.value != null ? "player" : "ai",
			openedDepth: state.openedDepth,
			lastTouchedDepth: state.lastTouchedDepth,
			remaining:
				state.line.countdown === null
					? null
					: state.line.countdown - (depth - state.lastTouchedDepth),
			muted: mutedIds.has(state.line.id),
		})),
	};
}

/** 非叙事元标签：整块剥离内容，避免思考链、状态补丁或脚本样式污染书架摘要。 */
const NON_PROSE_BLOCK_TAG =
	/^(?:style|script|thinking|think|reasoning|thought|analysis|scratchpad|reflection|progress|tucao|advice|status|options|state_update|plot_note|background|updatevariable|jsonpatch|状态栏|选项|选择|变量更新|思考|分析|[\w-]*planning[\w~-]*)$/i;

/** 去掉非叙事块与 HTML/Markdown 标记后的正文开头，给书架与「上回说到」用。 */
function plainExcerpt(raw: string, max: number): string {
	let text = raw.replace(/```[\s\S]*?```/g, "");
	for (let pass = 0; pass < 6; pass += 1) {
		const next = text.replace(
			/<([^\s/>]+)[^>]*>[\s\S]*?<\/\1>/g,
			(whole, tag: string) => (NON_PROSE_BLOCK_TAG.test(tag) ? "" : whole),
		);
		if (next === text) break;
		text = next;
	}
	text = text
		.replace(/<[^>]+>/g, " ")
		.replace(/[*_`#>~]+/g, "")
		.replace(/\s+/g, " ")
		.trim();
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

function storyOverview(
	options: ApiRouteOptions,
	storyId: string,
): StoryOverviewView {
	const store = options.store;
	const head = store.getHead(storyId);
	if (head === null) {
		return {
			storyId,
			floors: 0,
			chapter: 1,
			lines: 0,
			openPromises: 0,
			recap: "",
			updatedAt: null,
		};
	}
	const path = store.getPathToNode(head.id);
	const assistants = path.filter((node) => node.role === "assistant");
	const states = store.readDirectorLineStates(head.id);
	const promises = countOpenPromises(states);
	const last = assistants.at(-1) ?? path.at(-1);
	const recapSource =
		last === undefined
			? ""
			: last.role === "user" || last.role === "assistant"
				? applyDisplayTextTransforms(options.store, storyId, last.raw, {
						role: last.role,
						depth: 0,
					})
				: last.raw;
	return {
		storyId,
		floors: path.length,
		chapter: store.listDirectorChapterReviewsAlongPath(head.id).length + 1,
		lines: states.length - promises,
		openPromises: promises,
		recap: plainExcerpt(recapSource, 160),
		updatedAt: head.createdAt,
	};
}

const HINT_TITLES: Readonly<Record<string, string>> = {
	suspectedInfoLeak: "怀疑提前泄密",
	suspectedOoc: "疑似出戏 / 元叙事",
	bannedWords: "触发禁用词",
};

/** 当前路径上每一楼的场次条、批注与开销；正文仍从路径接口读。 */
export function storyFloors(
	options: ApiRouteOptions,
	storyId: string,
): StoryFloorsView {
	const store = options.store;
	const headNodeId = store.getHeadState(storyId).headNodeId;
	if (headNodeId === null) return { storyId, headNodeId: null, floors: [] };
	const fullPath = store.getPathMetaToNode(headNodeId);
	const path = fullPath.slice(-80);
	const firstFloorNo = fullPath.length - path.length + 1;
	const muted = new Set(
		store.listMutedDirectorLines(storyId).map((item) => item.lineId),
	);
	const lightNodes = fullPath.map((item) => ({ ...item, raw: "" }));
	const headStub = lightNodes[lightNodes.length - 1] ?? null;
	const sceneStarts = new Map<string, number>();
	readSceneSegments(
		{
			getNode: (id) => (id === headNodeId ? headStub : null),
			getPathToNode: () => lightNodes,
			getSceneLog: (id) => store.getSceneLog(id),
			listSceneControlKindsOnPath: (id, kind) =>
				store.listSceneControlKindsOnPath(id, kind),
			listSceneEndNodeIdsOnPath: (id) => store.listSceneEndNodeIdsOnPath(id),
		},
		headNodeId,
	).forEach((segment, index) => {
		sceneStarts.set(segment.startNodeId, index + 1);
	});
	const assistantIds: string[] = [];
	const decisionLookupIds: string[] = [];
	for (const node of path) {
		if (node.role === "assistant") {
			assistantIds.push(node.id);
			decisionLookupIds.push(node.id);
			if (node.parentId !== null) decisionLookupIds.push(node.parentId);
		}
	}
	const sceneLogsByNode = store.listSceneLogsForNodes(assistantIds);
	const decisionsByNode =
		store.listDirectorDecisionsForNodes(decisionLookupIds);
	const diffsByNode = store.listStateDiffsForNodes(storyId, assistantIds);
	const tracesByNode = store.listTurnTracesForNodes(assistantIds);
	const floors = path.map((node, index) => {
		const notes: FloorNoteView[] = [];
		let slate: {
			scene: number;
			present: readonly string[];
			change: string | null;
		} | null = null;
		let cost: FloorCost | null = null;
		if (node.role === "assistant") {
			const scene = sceneLogsByNode.get(node.id) ?? null;
			const sceneNo = sceneStarts.get(node.id);
			if (sceneNo !== undefined) {
				slate = {
					scene: sceneNo,
					present: scene?.present ?? [],
					change: scene?.sceneCard?.change ?? null,
				};
			}
			const decision =
				decisionsByNode.get(node.id) ??
				(node.parentId === null
					? null
					: (decisionsByNode.get(node.parentId) ?? null));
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
				} else if (typeof lineId === "string" && muted.has(lineId)) {
					notes.push({
						tone: "gold",
						title: "导演 · 已撤回",
						text: "这条安排不会再出现",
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
			for (const hint of scene?.hints ?? []) {
				notes.push({
					tone: "gold",
					title: HINT_TITLES[hint.kind] ?? "内容提醒",
					text: hint.reason,
					hintAction: {
						kind: hint.kind,
						reason: hint.reason,
						...(hint.excerpt === undefined ? {} : { excerpt: hint.excerpt }),
					},
				});
			}
			for (const diff of (diffsByNode.get(node.id) ?? []).slice(0, 6)) {
				notes.push(stateNote(diff.path, diff.op === "delete", diff.value));
			}
			const trace = tracesByNode.get(node.id) ?? null;
			if (trace !== null) {
				const cache = trace.cache;
				const { promptTokens, completionTokens, cachedTokens } =
					trace.llm.usage;
				const cachedTokensRate =
					cache?.cachedTokensRate !== undefined
						? cache.cachedTokensRate
						: cachedTokens !== null && promptTokens !== null && promptTokens > 0
							? Math.min(1, cachedTokens / promptTokens)
							: null;
				const prefixStabilityRate = cache?.prefixStabilityRate ?? null;
				const effectiveMode =
					trace.plan !== undefined ? "plan" : trace.turnMode;
				const totalMs = trace.deep?.durationMs ?? trace.timing.durationMs;
				const firstTokenMs = trace.timing.firstTokenMs;
				const sharedCache = {
					...(cache?.prefixBytes === undefined
						? {}
						: { prefixBytes: cache.prefixBytes }),
					...(cache?.stablePrefixBytes === undefined
						? {}
						: { stablePrefixBytes: cache.stablePrefixBytes }),
					previousPrefixBytes: cache?.previousPrefixBytes ?? null,
					prefixRebuildReason: cache?.prefixRebuildReason ?? null,
					prefixStabilityRate,
					cachedTokensRate,
				};
				cost = {
					input: promptTokens,
					output: completionTokens,
					cached: cachedTokens,
					waitMs:
						effectiveMode === "plan" ? totalMs : (firstTokenMs ?? totalMs),
					firstTokenMs,
					totalMs,
					mode: effectiveMode,
					...(trace.plan === undefined ? {} : { plan: trace.plan }),
					...sharedCache,
					cache: cache
						? {
								hitTokens: cache.hitTokens,
								promptTokens: cache.promptTokens,
								source: cache.source,
								...sharedCache,
								degraded: cache.degraded,
								degradationReason: cache.degradationReason ?? null,
								breakFloor: cache.breakFloor ?? null,
								coldPrefixHash: cache.coldPrefixHash ?? null,
								zoneTokens: cache.zoneTokens ?? null,
							}
						: null,
				};
			}
		}
		return {
			nodeId: node.id,
			role: node.role,
			no: firstFloorNo + index,
			slate,
			notes,
			cost,
		};
	});
	return { storyId, headNodeId, floors };
}

function summarize(value: unknown): string {
	const text = typeof value === "string" ? value : JSON.stringify(value);
	if (text === undefined) return "";
	return text.length > 60 ? `${text.slice(0, 60)}…` : text;
}

interface CachedChannelsHealthEntry {
	readonly channelsEnv: Readonly<Record<string, string | undefined>>;
	readonly eventVersion: number;
	readonly envVersion: number;
	readonly mtimeMs: number | null;
	readonly size: number | null;
	readonly config: LlmChannelsConfig;
}

const CACHED_CHANNELS_FOR_HEALTH = new Map<string, CachedChannelsHealthEntry>();

async function loadCachedChannelsConfigForHealth(
	options: ApiRouteOptions,
): Promise<LlmChannelsConfig | null> {
	const channelsPath = options.channelsPath;
	if (channelsPath === null) return null;
	const eventVersion = options.eventHub?.getVersion("channels.updated") ?? -1;
	const envVersion = getChannelsEnvVersion(options.channelsEnv);
	const cached = CACHED_CHANNELS_FOR_HEALTH.get(channelsPath);
	let mtimeMs: number | null = null;
	let size: number | null = null;
	if (eventVersion < 0) {
		try {
			const st = statSync(channelsPath);
			mtimeMs = st.mtimeMs;
			size = st.size;
		} catch {}
	}
	if (
		cached !== undefined &&
		cached.channelsEnv === options.channelsEnv &&
		cached.envVersion === envVersion &&
		(eventVersion >= 0
			? cached.eventVersion === eventVersion
			: cached.mtimeMs === mtimeMs && cached.size === size)
	) {
		return cached.config;
	}
	const config = parseChannelsConfig(
		await readFileAsync(channelsPath, "utf8"),
		options.channelsEnv,
		channelsPath,
	);
	CACHED_CHANNELS_FOR_HEALTH.set(channelsPath, {
		channelsEnv: options.channelsEnv,
		eventVersion,
		envVersion,
		mtimeMs,
		size,
		config,
	});
	return config;
}

/** 后台是否暂停，加上用到出错模型的岗位；渠道文件读不了时岗位留空。 */
export async function backgroundHealthView(
	options: ApiRouteOptions,
	storyId: string,
): Promise<BackgroundHealthView> {
	const health = readBackgroundHealth(options.store, storyId);
	if (health.model === null || options.channelsPath === null) {
		return { ...health, roles: [] };
	}
	try {
		const config = await loadCachedChannelsConfigForHealth(options);
		if (config === null) return { ...health, roles: [] };
		const roles = LLM_MODEL_ROLE_NAMES.filter((role) => {
			try {
				return (
					config.models.get(resolveModelForRole(config, role))?.id ===
					health.model
				);
			} catch {
				return false;
			}
		});
		return { ...health, roles };
	} catch {
		return { ...health, roles: [] };
	}
}

function stateNote(
	path: readonly string[],
	removed: boolean,
	value: unknown,
): { tone: "plain"; title: string; text: string } {
	const [head = "", ...rest] = path;
	const translatedHead = translateLedgerSegment(head);
	const hasKnownCategory = translatedHead !== head;
	const title = hasKnownCategory ? translatedHead : "状态";
	const segments = hasKnownCategory ? rest : path;
	const [subject, ...fields] = segments;
	const field = fields.map((part) => translateLedgerField(part)).join("的");
	const who =
		subject === undefined
			? title
			: field.length === 0
				? subject
				: `${subject}的${field}`;
	return {
		tone: "plain",
		title,
		text: removed
			? `${who}：不再记录`
			: `${who}：${summarize(translateLedgerDisplayValue(value))}`,
	};
}
