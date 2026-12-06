import type { IncomingMessage, ServerResponse } from "node:http";
import { simulateStoryLore } from "@dramaticer/core";
import type { StoryLoreSimulateResponse } from "@dramaticer/protocol";
import { sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireStory,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

const MAX_SIMULATE_TEXT_CHARS = 100_000;
const MAX_SIMULATE_TOKEN_LIMIT = 100_000;

/**
 * `POST /api/stories/:id/lore/simulate`：纯 0-LLM 世界书/设定触发干跑模拟器。
 * 按故事当前启用的设定副本、导入分型与排除规则，返回命中的条目、具体关键词、
 * 预计 token 占用与激活原因。
 */
export async function handleLoreSimulate(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["text", "includeRecentFloors", "tokenLimit"]);
	if (typeof body.text !== "string") {
		throw fieldError("text", "测试文本必须是字符串");
	}
	if (body.text.length > MAX_SIMULATE_TEXT_CHARS) {
		throw fieldError(
			"text",
			`测试文本不能超过 ${MAX_SIMULATE_TEXT_CHARS} 个字符`,
		);
	}
	let includeRecentFloors = false;
	if (body.includeRecentFloors !== undefined) {
		if (typeof body.includeRecentFloors !== "boolean") {
			throw fieldError(
				"includeRecentFloors",
				"includeRecentFloors 必须是布尔值",
			);
		}
		includeRecentFloors = body.includeRecentFloors;
	}
	let tokenLimit: number | undefined;
	if (body.tokenLimit !== undefined) {
		if (
			typeof body.tokenLimit !== "number" ||
			!Number.isInteger(body.tokenLimit) ||
			body.tokenLimit < 1 ||
			body.tokenLimit > MAX_SIMULATE_TOKEN_LIMIT
		) {
			throw fieldError(
				"tokenLimit",
				`tokenLimit 必须是 1 到 ${MAX_SIMULATE_TOKEN_LIMIT} 之间的整数`,
			);
		}
		tokenLimit = body.tokenLimit;
	}
	const result: StoryLoreSimulateResponse = simulateStoryLore(
		options.store,
		storyId,
		{
			text: body.text,
			includeRecentFloors,
			...(tokenLimit === undefined ? {} : { tokenLimit }),
		},
	);
	sendJson(res, 200, result);
}
