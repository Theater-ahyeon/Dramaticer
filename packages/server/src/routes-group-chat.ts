// server 路由：群聊演职员表与下一发言人调度（GET/PUT/DELETE /api/stories/:id/cast, POST /api/stories/:id/cast/next-speaker）。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	isGroupChatStrategy,
	isJsonObject,
	selectNextGroupChatSpeaker,
} from "@dramaticer/core";
import type {
	DeleteStoryCastMemberResponse,
	NextGroupChatSpeakerResponse,
	StoryCastMembersResponse,
	UpsertStoryCastMemberResponse,
} from "@dramaticer/protocol";
import { HttpError, readOptionalJsonBody, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
	requireStory,
	toBadRequest,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

function parseCastMemberPatch(
	body: Record<string, unknown>,
	pathProfileId?: string,
): {
	readonly profileId: string;
	readonly entityId?: string | null;
	readonly talkativeness?: number;
	readonly muted?: boolean;
	readonly sortOrder?: number;
	readonly triggerKeywords?: readonly string[];
} {
	assertKnownKeys(body, [
		"profileId",
		"entityId",
		"talkativeness",
		"muted",
		"sortOrder",
		"triggerKeywords",
	]);
	const rawProfileId = pathProfileId ?? body.profileId;
	if (typeof rawProfileId !== "string" || rawProfileId.trim().length === 0) {
		throw fieldError("profileId", "profileId 必须是非空字符串");
	}
	if (
		body.entityId !== undefined &&
		body.entityId !== null &&
		typeof body.entityId !== "string"
	) {
		throw fieldError("entityId", "entityId 必须是字符串或 null");
	}
	if (
		body.talkativeness !== undefined &&
		(typeof body.talkativeness !== "number" ||
			!Number.isFinite(body.talkativeness))
	) {
		throw fieldError("talkativeness", "talkativeness 必须是有限数字");
	}
	if (body.muted !== undefined && typeof body.muted !== "boolean") {
		throw fieldError("muted", "muted 必须是布尔值");
	}
	if (
		body.sortOrder !== undefined &&
		(typeof body.sortOrder !== "number" || !Number.isInteger(body.sortOrder))
	) {
		throw fieldError("sortOrder", "sortOrder 必须是整数");
	}
	if (
		body.triggerKeywords !== undefined &&
		(!Array.isArray(body.triggerKeywords) ||
			body.triggerKeywords.some((item) => typeof item !== "string"))
	) {
		throw fieldError("triggerKeywords", "triggerKeywords 必须是字符串数组");
	}
	return {
		profileId: rawProfileId.trim(),
		...(body.entityId === undefined
			? {}
			: { entityId: body.entityId as string | null }),
		...(body.talkativeness === undefined
			? {}
			: { talkativeness: body.talkativeness as number }),
		...(body.muted === undefined ? {} : { muted: body.muted as boolean }),
		...(body.sortOrder === undefined
			? {}
			: { sortOrder: body.sortOrder as number }),
		...(body.triggerKeywords === undefined
			? {}
			: { triggerKeywords: body.triggerKeywords as readonly string[] }),
	};
}

/** 处理 `/api/stories/:id/cast` 与 `/api/stories/:id/cast/next-speaker`。 */
export async function handleGroupChatRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
): Promise<boolean> {
	if (parts[2] !== "cast") return false;
	requireStory(options.store, storyId);

	// POST /api/stories/:id/cast/next-speaker
	if (parts.length === 4 && parts[3] === "next-speaker") {
		requireMethod(method, ["POST"]);
		const raw = await readOptionalJsonBody(req, options.maxJsonBodyBytes);
		if (raw !== null && !isJsonObject(raw)) {
			throw fieldError("body", "请求体必须是 JSON 对象");
		}
		const body = (raw ?? {}) as Record<string, unknown>;
		assertKnownKeys(body, [
			"strategy",
			"profileId",
			"entityId",
			"recentText",
			"excludeLastSpeaker",
		]);
		if (body.strategy !== undefined && !isGroupChatStrategy(body.strategy)) {
			throw fieldError(
				"strategy",
				'strategy 必须是 "natural"、"round_robin"、"random_pool" 或 "manual_call"',
			);
		}
		if (
			body.profileId !== undefined &&
			body.profileId !== null &&
			typeof body.profileId !== "string"
		) {
			throw fieldError("profileId", "profileId 必须是字符串或 null");
		}
		if (
			body.entityId !== undefined &&
			body.entityId !== null &&
			typeof body.entityId !== "string"
		) {
			throw fieldError("entityId", "entityId 必须是字符串或 null");
		}
		if (
			body.recentText !== undefined &&
			body.recentText !== null &&
			typeof body.recentText !== "string"
		) {
			throw fieldError("recentText", "recentText 必须是字符串或 null");
		}
		if (
			body.excludeLastSpeaker !== undefined &&
			typeof body.excludeLastSpeaker !== "boolean"
		) {
			throw fieldError("excludeLastSpeaker", "excludeLastSpeaker 必须是布尔值");
		}
		try {
			const selected = selectNextGroupChatSpeaker(options.store, storyId, {
				...(body.strategy === undefined ? {} : { strategy: body.strategy }),
				...(body.profileId === undefined
					? {}
					: { profileId: body.profileId as string | null }),
				...(body.entityId === undefined
					? {}
					: { entityId: body.entityId as string | null }),
				...(body.recentText === undefined
					? {}
					: { recentText: body.recentText as string | null }),
				...(body.excludeLastSpeaker === undefined
					? {}
					: { excludeLastSpeaker: body.excludeLastSpeaker as boolean }),
			});
			const view: NextGroupChatSpeakerResponse = {
				storyId,
				strategy: selected.strategy,
				member: selected.member,
				displayName: selected.displayName,
				entityId: selected.entityId,
				promptCacheKey: selected.promptCacheKey,
				reason: selected.reason,
			};
			sendJson(res, 200, view);
			return true;
		} catch (error) {
			throw toBadRequest(error, "cast");
		}
	}

	// GET / PUT / DELETE /api/stories/:id/cast[/:profileId]
	if (parts.length !== 3 && parts.length !== 4) {
		throw new HttpError(404, "not_found", "没有这个接口");
	}
	const pathProfileId = parts[3];

	if (method === "GET" && pathProfileId === undefined) {
		const view: StoryCastMembersResponse = {
			storyId,
			members: options.store.listStoryCastMembers(storyId),
		};
		sendJson(res, 200, view);
		return true;
	}

	if (method === "PUT") {
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		if (pathProfileId === undefined && Array.isArray(body.members)) {
			assertKnownKeys(body, ["members"]);
			const patches = (body.members as unknown[]).map((item) => {
				if (!isJsonObject(item)) {
					throw fieldError("members", "members 条目必须是对象");
				}
				return parseCastMemberPatch(item as Record<string, unknown>);
			});
			try {
				options.store.uow.run(() => {
					const keep = new Set(patches.map((p) => p.profileId));
					for (const existing of options.store.listStoryCastMembers(storyId)) {
						if (!keep.has(existing.profileId)) {
							options.store.removeStoryCastMember(storyId, existing.profileId);
						}
					}
					for (const patch of patches) {
						options.store.upsertStoryCastMember({ storyId, ...patch });
					}
				});
			} catch (error) {
				throw toBadRequest(error, "members");
			}
			const view: StoryCastMembersResponse = {
				storyId,
				members: options.store.listStoryCastMembers(storyId),
			};
			sendJson(res, 200, view);
			return true;
		}
		const patch = parseCastMemberPatch(body, pathProfileId);
		try {
			const member = options.store.upsertStoryCastMember({
				storyId,
				...patch,
			});
			const view: UpsertStoryCastMemberResponse = { member };
			sendJson(res, 200, view);
			return true;
		} catch (error) {
			throw toBadRequest(error, "cast");
		}
	}

	if (method === "DELETE") {
		let profileId = pathProfileId ?? url.searchParams.get("profileId");
		if (!profileId) {
			const raw = await readOptionalJsonBody(req, options.maxJsonBodyBytes);
			if (isJsonObject(raw)) {
				assertKnownKeys(raw as Record<string, unknown>, ["profileId"]);
				if (typeof raw.profileId === "string") profileId = raw.profileId;
			}
		}
		if (!profileId || profileId.trim().length === 0) {
			throw fieldError("profileId", "缺少 profileId");
		}
		const deleted = options.store.removeStoryCastMember(
			storyId,
			profileId.trim(),
		);
		const view: DeleteStoryCastMemberResponse = { deleted };
		sendJson(res, 200, view);
		return true;
	}

	throw new HttpError(405, "bad_request", `不支持的方法：${method}`);
}
