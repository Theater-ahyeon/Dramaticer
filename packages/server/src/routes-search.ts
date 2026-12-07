// server 路由：跨故事全局全文检索（GET /api/search?q=<kw>&limit=30）。
import type { ServerResponse } from "node:http";
import {
	DEFAULT_GLOBAL_SEARCH_LIMIT,
	MAX_GLOBAL_SEARCH_LIMIT,
	globalSearch,
} from "@dramaticer/core";
import type { GlobalSearchResponse } from "@dramaticer/protocol";
import { sendJson } from "./http.js";
import { fieldError, requireMethod } from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

const MAX_QUERY_LENGTH = 300;

/** 处理 `GET /api/search?q=<kw>&limit=30`（可选 `storyId` 过滤）。 */
export function handleGlobalSearchRoute(
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	parts: readonly string[],
): boolean {
	if (parts[0] !== "search" || parts.length !== 1) {
		return false;
	}
	requireMethod(method, ["GET"]);

	const rawQuery = url.searchParams.get("q") ?? "";
	if (rawQuery.length > MAX_QUERY_LENGTH) {
		throw fieldError("q", `检索关键词不能超过 ${MAX_QUERY_LENGTH} 个字符`);
	}

	const rawLimit = url.searchParams.get("limit");
	let limit = DEFAULT_GLOBAL_SEARCH_LIMIT;
	if (rawLimit !== null && rawLimit.trim().length > 0) {
		const parsed = Number(rawLimit);
		if (
			!Number.isInteger(parsed) ||
			parsed < 1 ||
			parsed > MAX_GLOBAL_SEARCH_LIMIT
		) {
			throw fieldError(
				"limit",
				`limit 必须是 1 到 ${MAX_GLOBAL_SEARCH_LIMIT} 之间的整数`,
			);
		}
		limit = parsed;
	}

	const rawStoryId = url.searchParams.get("storyId")?.trim() ?? "";
	const response: GlobalSearchResponse = globalSearch(options.store, rawQuery, {
		limit,
		...(rawStoryId.length > 0 ? { storyId: rawStoryId } : {}),
	});
	sendJson(res, 200, response);
	return true;
}
