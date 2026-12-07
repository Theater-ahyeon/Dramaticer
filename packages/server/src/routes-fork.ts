// server 路由：R10 任意楼层分叉为独立故事与命名存档点管理。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	cloneStoryWorldTemplate,
	deleteStoryCheckpoint,
	forkStoryAtNode,
	isJsonObject,
	readStoryCheckpoints,
	upsertStoryCheckpoint,
} from "@dramaticer/core";
import type {
	CloneStoryWorldResponse,
	DeleteStoryCheckpointResponse,
	ForkStoryResponse,
	StoryCheckpointsView,
	UpsertStoryCheckpointResponse,
} from "@dramaticer/protocol";
import { readOptionalJsonBody, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
	requireStory,
	requireStoryNode,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

const MAX_FORK_TITLE_LENGTH = 200;

/**
 * 处理故事分叉、同世界开新局与命名存档点路由：
 * - `POST /api/stories/:id/clone-world`
 * - `POST /api/stories/:id/nodes/:nodeId/fork-story`
 * - `GET / PUT / DELETE /api/stories/:id/checkpoints`（以及 `/:nodeId` 便捷形态）
 */
export async function handleForkStoryRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
	url: URL,
): Promise<boolean> {
	const [, , third, fourth, fifth] = parts;

	if (third === "clone-world" && parts.length === 3) {
		requireMethod(method, ["POST"]);
		requireStory(options.store, storyId);
		const rawBody = await readOptionalJsonBody(req, options.maxJsonBodyBytes);
		let title: string | undefined;
		let includeLore: boolean | undefined;
		if (rawBody !== null) {
			if (!isJsonObject(rawBody)) {
				throw fieldError("body", "请求体必须是 JSON 对象");
			}
			const record = rawBody as Record<string, unknown>;
			assertKnownKeys(record, ["title", "includeLore"]);
			if (record.title !== undefined) {
				if (typeof record.title !== "string") {
					throw fieldError("title", "故事标题必须是字符串");
				}
				const trimmed = record.title.trim();
				if (trimmed.length > MAX_FORK_TITLE_LENGTH) {
					throw fieldError(
						"title",
						`故事标题不能超过 ${MAX_FORK_TITLE_LENGTH} 个字符`,
					);
				}
				if (trimmed.length > 0) title = trimmed;
			}
			if (record.includeLore !== undefined) {
				if (typeof record.includeLore !== "boolean") {
					throw fieldError("includeLore", "includeLore 必须是布尔值");
				}
				includeLore = record.includeLore;
			}
		}
		const cloned = cloneStoryWorldTemplate(options.store, {
			sourceStoryId: storyId,
			...(title === undefined ? {} : { title }),
			...(includeLore === undefined ? {} : { includeLore }),
			...(options.now === undefined
				? {}
				: { clonedAt: new Date(options.now()).toISOString() }),
		});
		const response: CloneStoryWorldResponse = {
			story: cloned.story,
			origin: cloned.origin,
			summary: cloned.summary,
		};
		sendJson(res, 201, response);
		return true;
	}

	if (
		third === "nodes" &&
		parts.length === 5 &&
		fourth !== undefined &&
		fifth === "fork-story"
	) {
		requireMethod(method, ["POST"]);
		requireStory(options.store, storyId);
		requireStoryNode(options.store, storyId, fourth);
		const rawBody = await readOptionalJsonBody(req, options.maxJsonBodyBytes);
		let title: string | undefined;
		if (rawBody !== null) {
			if (!isJsonObject(rawBody)) {
				throw fieldError("body", "请求体必须是 JSON 对象");
			}
			const record = rawBody as Record<string, unknown>;
			assertKnownKeys(record, ["title"]);
			if (record.title !== undefined) {
				if (typeof record.title !== "string") {
					throw fieldError("title", "故事标题必须是字符串");
				}
				const trimmed = record.title.trim();
				if (trimmed.length > MAX_FORK_TITLE_LENGTH) {
					throw fieldError(
						"title",
						`故事标题不能超过 ${MAX_FORK_TITLE_LENGTH} 个字符`,
					);
				}
				if (trimmed.length > 0) title = trimmed;
			}
		}
		const forked = forkStoryAtNode(options.store, {
			storyId,
			nodeId: fourth,
			...(title === undefined ? {} : { title }),
			...(options.now === undefined
				? {}
				: { forkedAt: new Date(options.now()).toISOString() }),
		});
		const response: ForkStoryResponse = {
			story: forked.story,
			origin: forked.origin,
			nodeCount: forked.nodeCount,
		};
		sendJson(res, 201, response);
		return true;
	}

	if (third === "checkpoints" && (parts.length === 3 || parts.length === 4)) {
		requireStory(options.store, storyId);
		const pathNodeId = parts.length === 4 ? fourth : undefined;

		if (method === "GET" && pathNodeId === undefined) {
			const response: StoryCheckpointsView = {
				storyId,
				checkpoints: readStoryCheckpoints(options.store, storyId),
			};
			sendJson(res, 200, response);
			return true;
		}

		if (method === "PUT") {
			const body = await readObjectBody(req, options.maxJsonBodyBytes);
			assertKnownKeys(
				body,
				pathNodeId === undefined ? ["nodeId", "label"] : ["nodeId", "label"],
			);
			const nodeId = pathNodeId ?? requireText(body.nodeId, "nodeId");
			if (
				pathNodeId !== undefined &&
				body.nodeId !== undefined &&
				body.nodeId !== pathNodeId
			) {
				throw fieldError("nodeId", "请求体 nodeId 与路径参数不一致");
			}
			requireStoryNode(options.store, storyId, nodeId);
			const label = requireText(body.label, "label");
			let saved: ReturnType<typeof upsertStoryCheckpoint>;
			try {
				saved = upsertStoryCheckpoint(
					options.store,
					storyId,
					nodeId,
					label,
					options.now === undefined
						? undefined
						: new Date(options.now()).toISOString(),
				);
			} catch (error) {
				throw toBadRequest(error, "label");
			}
			const response: UpsertStoryCheckpointResponse = {
				storyId,
				nodeId: saved.nodeId,
				checkpoint: saved.checkpoint,
				checkpoints: saved.checkpoints,
			};
			sendJson(res, 200, response);
			return true;
		}

		if (method === "DELETE") {
			let nodeId = pathNodeId ?? url.searchParams.get("nodeId")?.trim() ?? "";
			if (nodeId.length === 0) {
				const rawBody = await readOptionalJsonBody(
					req,
					options.maxJsonBodyBytes,
				);
				if (rawBody !== null) {
					if (!isJsonObject(rawBody)) {
						throw fieldError("body", "请求体必须是 JSON 对象");
					}
					const record = rawBody as Record<string, unknown>;
					assertKnownKeys(record, ["nodeId"]);
					nodeId = requireText(record.nodeId, "nodeId");
				}
			}
			if (nodeId.length === 0) {
				throw fieldError("nodeId", "删除存档点必须提供 nodeId");
			}
			const removed = deleteStoryCheckpoint(options.store, storyId, nodeId);
			const response: DeleteStoryCheckpointResponse = {
				storyId,
				nodeId: removed.nodeId,
				deleted: removed.deleted,
				checkpoints: removed.checkpoints,
			};
			sendJson(res, 200, response);
			return true;
		}

		requireMethod(
			method,
			pathNodeId === undefined ? ["GET", "PUT", "DELETE"] : ["PUT", "DELETE"],
		);
	}

	return false;
}
