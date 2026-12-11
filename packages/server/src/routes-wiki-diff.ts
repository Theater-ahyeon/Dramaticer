// server 路由：Obsidian 百科 Markdown 差异回导（POST /api/stories/:id/import/wiki-diff，经 editState 自动加锁 I12）。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type ObsidianWikiDiffPageInput,
	ReplayConflictError,
	applyObsidianWikiDiff,
	isJsonObject,
} from "@dramaticer/core";
import type { ApplyObsidianWikiDiffResponse } from "@dramaticer/protocol";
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

/** 处理 `POST /api/stories/:id/import/wiki-diff`。 */
export async function handleStoryWikiDiffImportRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
): Promise<boolean> {
	if (parts.length !== 4 || parts[2] !== "import" || parts[3] !== "wiki-diff") {
		return false;
	}
	requireMethod(method, ["POST"]);
	requireStory(options.store, storyId);

	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, [
		"pages",
		"markdown",
		"path",
		"entityName",
		"nodeId",
		"dryRun",
	]);

	const pages: ObsidianWikiDiffPageInput[] = [];
	if (Array.isArray(body.pages)) {
		for (const [index, rawPage] of body.pages.entries()) {
			if (!isJsonObject(rawPage)) {
				throw fieldError(`pages[${index}]`, "百科页面必须是对象");
			}
			assertKnownKeys(rawPage as Record<string, unknown>, [
				"path",
				"entityName",
				"content",
			]);
			if (typeof rawPage.content !== "string") {
				throw fieldError(`pages[${index}].content`, "content 必须是字符串");
			}
			if (rawPage.path !== undefined && typeof rawPage.path !== "string") {
				throw fieldError(`pages[${index}].path`, "path 必须是字符串");
			}
			if (
				rawPage.entityName !== undefined &&
				typeof rawPage.entityName !== "string"
			) {
				throw fieldError(
					`pages[${index}].entityName`,
					"entityName 必须是字符串",
				);
			}
			pages.push({
				content: rawPage.content,
				...(typeof rawPage.path === "string" ? { path: rawPage.path } : {}),
				...(typeof rawPage.entityName === "string"
					? { entityName: rawPage.entityName }
					: {}),
			});
		}
	} else if (typeof body.markdown === "string") {
		pages.push({
			content: body.markdown,
			...(typeof body.path === "string" ? { path: body.path } : {}),
			...(typeof body.entityName === "string"
				? { entityName: body.entityName }
				: {}),
		});
	} else {
		throw fieldError("pages", "请提供 pages 数组或 markdown 字符串");
	}

	if (pages.length === 0) {
		throw fieldError("pages", "pages 不能为空");
	}
	if (
		body.nodeId !== undefined &&
		body.nodeId !== null &&
		typeof body.nodeId !== "string"
	) {
		throw fieldError("nodeId", "nodeId 必须是字符串或 null");
	}
	if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") {
		throw fieldError("dryRun", "dryRun 必须是布尔值");
	}

	try {
		const result = applyObsidianWikiDiff(options.store, storyId, pages, {
			...(body.nodeId === undefined
				? {}
				: { nodeId: body.nodeId as string | null }),
			...(body.dryRun === undefined ? {} : { dryRun: body.dryRun as boolean }),
		});
		if (result.appliedCount > 0) {
			options.eventHub?.publish("story.updated", { storyId });
			options.eventHub?.publish("ledger.settled", {
				storyId,
				nodeId: result.anchorNodeId,
			});
		}
		const view: ApplyObsidianWikiDiffResponse = result;
		sendJson(res, 200, view);
		return true;
	} catch (error) {
		if (error instanceof ReplayConflictError) {
			throw new HttpError(409, "conflict", error.message);
		}
		throw toBadRequest(error, "pages");
	}
}
