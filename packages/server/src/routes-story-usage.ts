import type { IncomingMessage, ServerResponse } from "node:http";
import type { UsageStatsView } from "@dramaticer/protocol";
import { sendJson } from "./http.js";
import { queryInteger, requireMethod, requireStory } from "./routes-common.js";
import {
	DEFAULT_USAGE_DAYS,
	MAX_USAGE_DAYS,
	computeUsageStats,
} from "./routes-diagnostics.js";
import type { ApiRouteOptions } from "./routes.js";

/**
 * `GET /api/stories/:id/usage?days=30`：只统计能归属到该故事的调用，归属不到的样本不计入。
 */
export async function handleStoryUsageRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	parts: readonly string[],
): Promise<boolean> {
	const [first, second, third] = parts;
	if (
		first !== "stories" ||
		second === undefined ||
		third !== "usage" ||
		parts.length !== 3
	) {
		return false;
	}
	requireMethod(method, ["GET"]);
	requireStory(options.store, second);
	const days =
		queryInteger(url, "days", 1, MAX_USAGE_DAYS) ?? DEFAULT_USAGE_DAYS;
	const nowMs = options.now?.() ?? Date.now();
	const view: UsageStatsView = computeUsageStats(
		options.store,
		days,
		nowMs,
		second,
	);
	sendJson(res, 200, view);
	return true;
}
