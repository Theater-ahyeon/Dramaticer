import type { LlmChannelApi } from "@dramaticer/core";
import type {
	ChannelUpdateInput,
	ChannelsView,
	EmbeddingUpdateInput,
	ModelUpdateInput,
} from "@dramaticer/protocol";
import { VERTEX_DEFAULT_BASE_URL } from "./VertexCredentialsField";

export function sanitizeReturnTo(
	raw: string | null | undefined,
): string | null {
	const t = typeof raw === "string" ? raw.trim() : "";
	if (!t.startsWith("/") || t.startsWith("//") || /[\s\\]/.test(t)) return null;
	try {
		const url = new URL(t, "http://local.invalid");
		return url.origin === "http://local.invalid" &&
			!url.pathname.toLowerCase().startsWith("/settings")
			? `${url.pathname}${url.search}${url.hash}`
			: null;
	} catch {
		return null;
	}
}

export interface WizardProvider {
	readonly id: string;
	readonly label: string;
	readonly api?: LlmChannelApi;
	readonly baseUrl: string;
	readonly keyHint: string;
	readonly keyless?: boolean;
}

export const WIZARD_PROVIDERS: readonly WizardProvider[] = [
	{
		id: "deepseek",
		label: "DeepSeek",
		baseUrl: "https://api.deepseek.com/v1",
		keyHint: "sk-…",
	},
	{
		id: "openrouter",
		label: "OpenRouter",
		baseUrl: "https://openrouter.ai/api/v1",
		keyHint: "sk-or-…",
	},
	{
		id: "siliconflow",
		label: "硅基流动",
		baseUrl: "https://api.siliconflow.cn/v1",
		keyHint: "sk-…",
	},
	{
		id: "gemini",
		label: "Google Gemini（AI Studio）",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
		keyHint: "AIza…",
	},
	{
		id: "vertex",
		label: "Google Vertex AI（GCP 凭证 / Express Key）",
		api: "google-vertex",
		baseUrl: VERTEX_DEFAULT_BASE_URL,
		keyHint: "AQ.Ab8…（Express API Key）",
		keyless: true,
	},
	{
		id: "claude",
		label: "Anthropic Claude",
		api: "anthropic-messages",
		baseUrl: "https://api.anthropic.com",
		keyHint: "sk-ant-…",
	},
	{
		id: "local",
		label: "本地模型（Ollama / LM Studio）",
		baseUrl: "http://127.0.0.1:11434/v1",
		keyHint: "本地服务一般可留空",
		keyless: true,
	},
	{ id: "custom", label: "其他（OpenAI 兼容）", baseUrl: "", keyHint: "" },
];

const NON_CHAT_MODEL_RE =
	/(embed|bge-|rerank|whisper|tts|audio|dall-e|imagen|flux|moderation|omni-moderation)/i;

export function pickRecommendedModel(list: readonly string[]): string {
	return list.find((id) => !NON_CHAT_MODEL_RE.test(id)) ?? list[0] ?? "";
}

export function nextUniqueChannelId(
	baseId: string,
	existingIds: ReadonlySet<string>,
): string {
	if (!existingIds.has(baseId)) return baseId;
	for (let n = 2; n < 100; n += 1) {
		if (!existingIds.has(`${baseId}-${n}`)) return `${baseId}-${n}`;
	}
	return `${baseId}-${Date.now()}`;
}

export const WIZARD_DEFAULT_MODEL = {
	contextWindow: 131072,
	maxTokens: 8192,
	reasoning: false,
	enabled: true,
} as const;

export function envNameForChannel(channelId: string): string {
	return `DRAMATICER_KEY_${channelId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
}

export function slugModelAlias(text: string): string {
	return text
		.toLowerCase()
		.replace(/[^a-z0-9.-]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40);
}

/** 现有配置原样转成更新请求，完整保留 Vertex 凭证与既有字段，向导只在上面叠加新渠道与岗位。 */
export function buildWizardBaseUpdate(view: ChannelsView): {
	channels: Record<string, ChannelUpdateInput>;
	models: Record<string, ModelUpdateInput>;
	embeddings: Record<string, EmbeddingUpdateInput>;
} {
	const channels = Object.fromEntries(
		view.channels.map((c) => [
			c.id,
			{
				api: c.api,
				baseUrl: c.baseUrl,
				apiKeyEnv: c.apiKeyEnv ?? "",
				requestsPerMinute: c.requestsPerMinute,
				maxRetries: c.maxRetries,
				retryBaseDelayMs: c.retryBaseDelayMs,
				timeoutMs: c.timeoutMs,
				cacheRetention: c.cacheRetention,
				...(c.autoContinueOnTruncation
					? { autoContinueOnTruncation: true }
					: {}),
				...(c.vertexProject ? { vertexProject: c.vertexProject } : {}),
				...(c.vertexLocation ? { vertexLocation: c.vertexLocation } : {}),
				...(c.vertexCredentialsPath
					? { vertexCredentialsPath: c.vertexCredentialsPath }
					: {}),
			},
		]),
	);
	const models = Object.fromEntries(
		view.models.map((m) => [
			m.alias,
			{
				id: m.id,
				contextWindow: m.contextWindow,
				maxTokens: m.maxTokens,
				reasoning: m.reasoning,
				enabled: m.enabled,
				channels: m.channels,
			},
		]),
	);
	const embeddings = Object.fromEntries(
		view.embeddings.map((e) => [
			e.id,
			{
				api: e.api,
				baseUrl: e.baseUrl,
				apiKeyEnv: e.apiKeyEnv ?? "",
				model: e.model,
				dimensions: e.dimensions,
				batchSize: e.batchSize,
				requestsPerMinute: e.requestsPerMinute,
				maxRetries: e.maxRetries,
				retryBaseDelayMs: e.retryBaseDelayMs,
				timeoutMs: e.timeoutMs,
			},
		]),
	);
	return { channels, models, embeddings };
}
