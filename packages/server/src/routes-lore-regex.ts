import type { IncomingMessage, ServerResponse } from "node:http";
import type {
	StoryRegexTestResponse,
	StoryRegexTestScope,
} from "@dramaticer/protocol";
import { sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireStory,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

const MAX_REGEX_TEST_TEXT_CHARS = 100_000;
const VALID_SCOPES: readonly StoryRegexTestScope[] = [
	"display",
	"prompt",
	"thinking",
];

function parseScope(value: unknown): StoryRegexTestScope {
	if (value === undefined) return "display";
	if (
		typeof value === "string" &&
		(VALID_SCOPES as readonly string[]).includes(value)
	) {
		return value as StoryRegexTestScope;
	}
	throw fieldError("scope", "作用范围必须是 display、prompt 或 thinking");
}

/**
 * `POST /api/stories/:id/regex/test`：纯 0-LLM 正则脚本实时测试器。
 * 经宿主扩展点窄端口只读干跑当前故事已配置的正则规则，返回逐条命中、耗时、
 * 单条报错隔离诊断与最终文本预览，绝不修改任何楼层原文（守 I1/I4/I8/I15）。
 */
export async function handleStoryRegexTest(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["scope", "text"]);
	const scope = parseScope(body.scope);
	if (typeof body.text !== "string") {
		throw fieldError("text", "样例文本必须是字符串");
	}
	if (body.text.length > MAX_REGEX_TEST_TEXT_CHARS) {
		throw fieldError(
			"text",
			`样例文本不能超过 ${MAX_REGEX_TEST_TEXT_CHARS} 个字符`,
		);
	}
	const tester = options.extensions.textTransformTester;
	const result: StoryRegexTestResponse =
		tester != null
			? tester.testStoryRules(options.store, storyId, {
					scope,
					text: body.text,
				})
			: {
					storyId,
					scope,
					regexEnabled: false,
					inputText: body.text,
					finalText: body.text,
					totalRules: 0,
					executedRules: 0,
					matchedRules: 0,
					errorRules: 0,
					totalDurationMs: 0,
					steps: [],
				};
	sendJson(res, 200, result);
}
