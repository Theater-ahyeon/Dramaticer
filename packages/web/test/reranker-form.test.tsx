import type { ChannelsView } from "@dramaticer/protocol";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RerankerSettings } from "../src/v4/RerankerSettings";
import {
	buildRerankerDraft,
	buildRerankerUpdate,
	parseRerankerDraft,
} from "../src/v4/reranker-form";

const VIEW: ChannelsView = {
	channels: [
		{
			id: "gateway",
			api: "openai-completions",
			baseUrl: "http://127.0.0.1:9/v1",
			apiKeyEnv: "MAIN_KEY",
			apiKeySet: true,
			requestsPerMinute: 30,
			maxRetries: 2,
			retryBaseDelayMs: 1_000,
			timeoutMs: 300_000,
			idleTimeoutMs: 20_000,
			cacheRetention: "short",
		},
	],
	models: [
		{
			alias: "main",
			id: "deepseek-v4",
			contextWindow: 131_072,
			maxTokens: 8_192,
			reasoning: true,
			enabled: true,
			channels: ["gateway"],
			probe: null,
			fallback: null,
		},
	],
	embeddings: [],
	reranker: null,
	roles: { writer: "main", settler: "main", planner: "main", judge: "main" },
	configuredRoles: { writer: "main" },
	warnings: [],
};

describe("重排序设置", () => {
	it("使用 bge-reranker 默认值并拒绝密钥明文", () => {
		const draft = buildRerankerDraft(null);
		expect(draft).toMatchObject({
			enabled: false,
			model: "BAAI/bge-reranker-v2-m3",
			apiKeyEnv: "",
		});
		const invalid = parseRerankerDraft({ ...draft, apiKeyEnv: "sk-secret" });
		expect(invalid.errors).toContainEqual({
			path: "reranker.apiKeyEnv",
			message: "这里只写环境变量名，不写密钥值",
		});
	});

	it("保存重排序时保留渠道、模型、嵌入与岗位配置", () => {
		const parsed = parseRerankerDraft({
			...buildRerankerDraft(null),
			enabled: true,
			apiKeyEnv: "RERANK_KEY",
		});
		expect(parsed.errors).toEqual([]);
		const update = buildRerankerUpdate(VIEW, parsed.update);
		expect(update.reranker).toEqual(parsed.update);
		expect(update.channels.gateway).toMatchObject({
			apiKeyEnv: "MAIN_KEY",
			idleTimeoutMs: 20_000,
		});
		expect(update.models.main?.channels).toEqual(["gateway"]);
		expect(update.roles).toEqual({ writer: "main" });
		expect(JSON.stringify(update)).not.toContain("sk-secret");
	});

	it("设置界面提供保存与测通控件", () => {
		const html = renderToStaticMarkup(
			<RerankerSettings view={VIEW} onSaved={() => {}} />,
		);
		expect(html).toContain("保存重排序配置");
		expect(html).toContain("测通重排序服务");
		expect(html).toContain("BAAI/bge-reranker-v2-m3");
		expect(html).toContain('aria-labelledby="reranker-settings-title"');
	});
});
