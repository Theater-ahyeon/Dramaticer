import { describe, expect, it } from "vitest";
import {
	formatFriendlyModelError,
	shouldRenderOptimisticSaid,
} from "../src/v4/model-errors";
import type { Streaming } from "../src/v4/play-session-types";

function makeStreaming(overrides: Partial<Streaming> = {}): Streaming {
	return {
		mode: "fast",
		said: "我推开了门。",
		rawSaid: "我推开了门。",
		pushLabel: null,
		text: "",
		blocks: null,
		stages: [],
		checks: [],
		error: null,
		runId: null,
		...overrides,
	};
}

describe("B1 模型报错人话化与首条用户气泡去重", () => {
	it("将常见英文渠道报错转为玩家可读中文并标记前往配置模型", () => {
		const vertex = formatFriendlyModelError(
			"Error: Vertex AI requires a project ID in channel configuration",
		);
		expect(vertex.summary).toContain("Vertex AI");
		expect(vertex.summary).toContain("项目 ID");
		expect(vertex.needsModelConfig).toBe(true);
		expect(vertex.detail).toContain("Vertex AI requires a project ID");

		const auth = formatFriendlyModelError(
			"HTTP 401 Unauthorized: invalid_api_key",
		);
		expect(auth.summary).toContain("密钥或凭证");
		expect(auth.needsModelConfig).toBe(true);

		const notFound = formatFriendlyModelError(
			"404 model_not_found: gemini-9-ultra does not exist",
		);
		expect(notFound.summary).toContain("模型不存在");
		expect(notFound.needsModelConfig).toBe(true);

		const timeout = formatFriendlyModelError("fetch failed: ETIMEDOUT");
		expect(timeout.summary).toContain("超时或网络中断");
		expect(timeout.needsModelConfig).toBe(true);
	});

	it("当服务端已落库同内容末尾用户楼层时隐藏乐观气泡，防止出现双用户气泡", () => {
		const streaming = makeStreaming({
			said: "我推开了门。",
			rawSaid: "我推开了门。",
			error: "HTTP 401",
		});
		// 尚未落库时渲染乐观气泡
		expect(shouldRenderOptimisticSaid([], streaming)).toBe(true);
		// 已落库同文本用户楼层时去重
		expect(
			shouldRenderOptimisticSaid(
				[{ role: "user", raw: "我推开了门。" }],
				streaming,
			),
		).toBe(false);
		// 导演提示前缀也能正确去重
		expect(
			shouldRenderOptimisticSaid(
				[{ role: "user", raw: "下一场转去码头" }],
				makeStreaming({
					said: "[导演提示] 下一场转去码头",
					rawSaid: "下一场转去码头",
				}),
			),
		).toBe(false);
	});
});
