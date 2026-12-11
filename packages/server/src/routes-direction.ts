// server 路由：剧情走向一页（两栏合并视图）与写入命令。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type DirectionView as CoreDirectionView,
	applyDirectionEdit,
	evaluateStoryRhythmLock,
	isLivingWorldPaused,
	readDirectionView,
	setLivingWorldPaused,
} from "@dramaticer/core";
import type {
	CanonDirectionView,
	DirectionEditResult,
	DirectionView,
	LivingWorldStateView,
	UpdateLivingWorldPauseRequest,
	UpdateWorldBeatRequest,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
	requireStory,
	toBadRequest,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

type ResolvedStoryScope = Awaited<
	ReturnType<NonNullable<ApiRouteOptions["scopeManager"]>["getScope"]>
>;

function toProtocolDirectionView(view: CoreDirectionView): DirectionView {
	const { extensions, ...rest } = view;
	const canon =
		extensions?.canon !== undefined
			? (extensions.canon as CanonDirectionView | null)
			: null;
	return { ...rest, canon };
}

/** 构造剧情走向两栏视图；调用方已加载 `scope` 时可同步传入以便单事务聚合。 */
export function buildDirectionView(
	options: ApiRouteOptions,
	storyId: string,
	scope: ResolvedStoryScope | null = null,
): DirectionView {
	return toProtocolDirectionView(
		readDirectionView(
			options.store,
			storyId,
			undefined,
			scope?.directionContributors,
		),
	);
}

/** `GET /api/stories/:id/direction`：合并后的两栏。 */
export async function handleDirection(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const scope =
		options.scopeManager !== undefined && options.scopeManager !== null
			? await options.scopeManager.getScope(storyId)
			: null;
	const view: DirectionView = buildDirectionView(options, storyId, scope);
	sendJson(res, 200, view);
}

/**
 * `POST /api/stories/:id/direction/edit`：编辑、锁定、删除、收线。
 * 写入仍落在原来的楼层记录与玩家修改上，旧接口不受影响。
 */
export async function handleDirectionEdit(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	const scope =
		options.scopeManager !== undefined && options.scopeManager !== null
			? await options.scopeManager.getScope(storyId)
			: null;
	let result: DirectionEditResult;
	try {
		const raw = applyDirectionEdit(
			options.store,
			storyId,
			body,
			scope?.directionContributors,
		);
		result = {
			storyId: raw.storyId,
			view: toProtocolDirectionView(raw.view),
		};
	} catch (error) {
		throw toBadRequest(error, "direction");
	}
	sendJson(res, 200, result);
}

function buildLivingWorldView(
	options: ApiRouteOptions,
	storyId: string,
): LivingWorldStateView {
	const head = options.store.getHead(storyId);
	const entityNames = new Map(
		options.store
			.listEntities(storyId)
			.map((entity) => [entity.id, entity.name] as const),
	);
	return {
		storyId,
		agendas: options.store.listNpcAgendas(storyId).map((agenda) => ({
			...agenda,
			entityName: entityNames.get(agenda.entityId) ?? "未知角色",
		})),
		beats: options.store.listPendingWorldBeats(storyId, { status: "all" }),
		rhythm: evaluateStoryRhythmLock(options.store, storyId, head?.id ?? null),
		paused: isLivingWorldPaused(options.store, storyId),
	};
}

/**
 * 剧情走向与活体世界的故事级路由分发；返回 true 表示已经处理。
 * `parts` 是整条路径按 `/` 切开的结果。
 */
export async function handleDirectionRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
): Promise<boolean> {
	const [, , third, fourth, fifth] = parts;
	if (third === "living-world") {
		if (fourth === undefined && parts.length === 3) {
			requireMethod(method, ["GET"]);
			requireStory(options.store, storyId);
			sendJson(res, 200, buildLivingWorldView(options, storyId));
			return true;
		}
		if (fourth === "pause" && parts.length === 4) {
			requireMethod(method, ["POST"]);
			requireStory(options.store, storyId);
			const body = await readObjectBody(req, options.maxJsonBodyBytes);
			assertKnownKeys(body, ["paused"]);
			if (typeof body.paused !== "boolean") {
				throw fieldError("paused", "paused 必须是布尔值");
			}
			const reqBody: UpdateLivingWorldPauseRequest = { paused: body.paused };
			setLivingWorldPaused(options.store, storyId, reqBody.paused);
			sendJson(res, 200, buildLivingWorldView(options, storyId));
			return true;
		}
		if (fourth === "beats" && fifth !== undefined && parts.length === 5) {
			requireMethod(method, ["POST"]);
			requireStory(options.store, storyId);
			const body = await readObjectBody(req, options.maxJsonBodyBytes);
			assertKnownKeys(body, ["action"]);
			if (body.action !== "dismiss" && body.action !== "surface") {
				throw fieldError("action", "action 只支持 dismiss 或 surface");
			}
			const reqBody: UpdateWorldBeatRequest = { action: body.action };
			try {
				options.store.updatePendingWorldBeatStatus(
					storyId,
					fifth,
					reqBody.action === "dismiss" ? "dismissed" : "queued",
					reqBody.action === "surface" ? null : undefined,
				);
			} catch (error) {
				if (error instanceof Error && error.message.includes("不存在")) {
					throw new HttpError(404, "not_found", error.message);
				}
				throw toBadRequest(error, "action");
			}
			sendJson(res, 200, buildLivingWorldView(options, storyId));
			return true;
		}
		throw fieldError("living-world", `没有这个接口：${parts.join("/")}`);
	}
	if (third !== "direction") return false;
	if (fourth === undefined && parts.length === 3) {
		requireMethod(method, ["GET"]);
		await handleDirection(res, options, storyId);
		return true;
	}
	if (fourth === "edit" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		await handleDirectionEdit(req, res, options, storyId);
		return true;
	}
	throw fieldError("direction", `没有这个接口：${parts.join("/")}`);
}
