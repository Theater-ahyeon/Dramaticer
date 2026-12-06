// server 路由：故事级数值台账 0-LLM 上下限护栏配置（ledger.numeric_bounds）。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	assertLedgerNumericBoundsMap,
	readStoryLedgerNumericBounds,
	writeStoryLedgerNumericBounds,
} from "@dramaticer/core";
import type { StoryLedgerBoundsView } from "@dramaticer/protocol";
import { sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
	requireStory,
	toBadRequest,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

/**
 * 处理数值台账上下限配置路由：
 * - `GET /api/stories/:id/ledger/bounds`
 * - `PUT /api/stories/:id/ledger/bounds`
 */
export async function handleLedgerBoundsRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
): Promise<boolean> {
	const [, , third, fourth] = parts;
	if (third !== "ledger" || fourth !== "bounds" || parts.length !== 4) {
		return false;
	}
	requireMethod(method, ["GET", "PUT"]);
	requireStory(options.store, storyId);

	if (method === "GET") {
		const response: StoryLedgerBoundsView = {
			storyId,
			bounds: readStoryLedgerNumericBounds(options.store, storyId),
		};
		sendJson(res, 200, response);
		return true;
	}

	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["bounds"]);
	let validated: ReturnType<typeof assertLedgerNumericBoundsMap>;
	try {
		validated = assertLedgerNumericBoundsMap(body.bounds, "bounds");
	} catch (error) {
		throw toBadRequest(error, "bounds");
	}
	for (const [pattern, bound] of Object.entries(validated)) {
		if (bound.maxDeltaPerTurn !== undefined && bound.maxDeltaPerTurn <= 0) {
			throw fieldError(
				`bounds.${pattern}.maxDeltaPerTurn`,
				`规则 ${pattern} 的单轮最大变化幅度必须大于 0`,
			);
		}
	}
	const saved = writeStoryLedgerNumericBounds(
		options.store,
		storyId,
		validated,
	);
	const response: StoryLedgerBoundsView = {
		storyId,
		bounds: saved,
	};
	sendJson(res, 200, response);
	return true;
}
