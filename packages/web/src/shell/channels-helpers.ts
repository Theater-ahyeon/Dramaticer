import type {
	ChannelProbeResult,
	ChannelUpdateInput,
	ChannelView,
	ChannelsUpdateRequest,
	ChannelsView,
	EmbeddingUpdateInput,
	ModelUpdateInput,
} from "@dramaticer/protocol";
import { reportRuntimeDiagnostic } from "../lib/runtime-diagnostics";

export type ChannelApiFormat = ChannelView["api"];

export interface ChannelProviderTemplate {
	readonly id: string;
	readonly label: string;
	readonly api: ChannelApiFormat;
	readonly baseUrl: string;
	readonly defaultKeyEnv: string;
	readonly requiresKey: boolean;
	readonly defaultModel: string;
	readonly defaultUtilityModel: string;
	readonly note: string;
}

export const CHANNEL_PROVIDER_TEMPLATES: readonly ChannelProviderTemplate[] = [
	{
		id: "openai",
		label: "OpenAI",
		api: "openai-completions",
		baseUrl: "https://api.openai.com/v1",
		defaultKeyEnv: "DRAMATICER_KEY_OPENAI",
		requiresKey: true,
		defaultModel: "gpt-4o",
		defaultUtilityModel: "gpt-4o-mini",
		note: "官方或标准 OpenAI 协议服务",
	},
	{
		id: "anthropic",
		label: "Anthropic",
		api: "anthropic-messages",
		baseUrl: "https://api.anthropic.com",
		defaultKeyEnv: "DRAMATICER_KEY_ANTHROPIC",
		requiresKey: true,
		defaultModel: "claude-sonnet-4-20250514",
		defaultUtilityModel: "claude-3-5-haiku-20241022",
		note: "Claude 原生 Messages 接口",
	},
	{
		id: "deepseek",
		label: "DeepSeek",
		api: "openai-completions",
		baseUrl: "https://api.deepseek.com/v1",
		defaultKeyEnv: "DRAMATICER_KEY_DEEPSEEK",
		requiresKey: true,
		defaultModel: "deepseek-chat",
		defaultUtilityModel: "deepseek-chat",
		note: "DeepSeek 官方对话与推理接口",
	},
	{
		id: "gemini",
		label: "Gemini",
		api: "google-generative-ai",
		baseUrl: "https://generativelanguage.googleapis.com/v1beta",
		defaultKeyEnv: "DRAMATICER_KEY_GEMINI",
		requiresKey: true,
		defaultModel: "gemini-2.5-pro",
		defaultUtilityModel: "gemini-2.5-flash",
		note: "Google Gemini AI Studio 接口",
	},
	{
		id: "openrouter",
		label: "OpenRouter",
		api: "openai-completions",
		baseUrl: "https://openrouter.ai/api/v1",
		defaultKeyEnv: "DRAMATICER_KEY_OPENROUTER",
		requiresKey: true,
		defaultModel: "anthropic/claude-sonnet-4",
		defaultUtilityModel: "openai/gpt-4o-mini",
		note: "多模型聚合网关，支持自动回落路由",
	},
	{
		id: "ollama",
		label: "Ollama（本地）",
		api: "openai-completions",
		baseUrl: "http://127.0.0.1:11434/v1",
		defaultKeyEnv: "",
		requiresKey: false,
		defaultModel: "qwen2.5:14b",
		defaultUtilityModel: "qwen2.5:7b",
		note: "本机或局域网开源模型，可免密钥直连",
	},
	{
		id: "custom",
		label: "通用中转 / OpenAI 兼容",
		api: "openai-completions",
		baseUrl: "https://api.example.com/v1",
		defaultKeyEnv: "DRAMATICER_KEY_CUSTOM",
		requiresKey: true,
		defaultModel: "gpt-4o",
		defaultUtilityModel: "gpt-4o-mini",
		note: "NewAPI / OneAPI 等第三方 OpenAI 兼容中转",
	},
];

export const API_FORMAT_OPTIONS: readonly {
	readonly value: ChannelApiFormat;
	readonly label: string;
}[] = [
	{ value: "openai-completions", label: "OpenAI 兼容（Chat Completions）" },
	{ value: "openai-responses", label: "OpenAI Responses" },
	{ value: "anthropic-messages", label: "Anthropic Messages" },
	{ value: "google-generative-ai", label: "Google Gemini" },
	{ value: "google-vertex", label: "Google Vertex AI" },
];

export interface ProbeDiagnostic {
	readonly kind: "ok" | "auth" | "quota" | "network" | "stream" | "other";
	readonly title: string;
	readonly detail: string;
}

export function classifyProbeDiagnostic(
	input: { readonly result: ChannelProbeResult } | { readonly error: unknown },
): ProbeDiagnostic {
	if ("result" in input) {
		const { alias, channel, probe } = input.result;
		const notesText = probe.notes.join("；");
		if (probe.streaming === "streaming") {
			return {
				kind: "ok",
				title: `连通正常（${channel} · ${probe.modelId}）`,
				detail: `模型别名 ${alias}：流式输出正常，工具调用 ${probe.functionCalling}，思考 ${probe.thinking}，预填充 ${probe.prefill}。${notesText ? `详情：${notesText}` : ""}`,
			};
		}
		if (probe.streaming === "buffered") {
			return {
				kind: "stream",
				title: "流式降级（仅整段返回）",
				detail: `渠道 ${channel}（${probe.modelId}）未分段返回流式增量，或中间流式被缓冲。${notesText}`,
			};
		}
		const lower = notesText.toLowerCase();
		return classifyErrorMessage(
			notesText || `渠道 ${channel} 未返回有效流式响应`,
			lower,
		);
	}
	const raw =
		input.error instanceof Error ? input.error.message : String(input.error);
	return classifyErrorMessage(raw, raw.toLowerCase());
}

function classifyErrorMessage(raw: string, lower: string): ProbeDiagnostic {
	if (
		/\b(401|403)\b/.test(lower) ||
		/unauthorized|forbidden|invalid.*key|authentication|密钥被拒绝|api.?key/.test(
			lower,
		)
	) {
		return {
			kind: "auth",
			title: "鉴权失败（401/403）",
			detail: `密钥无效或权限不足，请检查 API Key 是否保存正确。原始信息：${raw}`,
		};
	}
	if (
		/\b429\b/.test(lower) ||
		/quota|rate.?limit|insufficient|exceeded|billing|balance|限流|配额|余额/.test(
			lower,
		)
	) {
		return {
			kind: "quota",
			title: "额度不足或触发限流（429）",
			detail: `账号余额/配额不足或请求频率过高，请检查供应商额度或调低每分钟请求数。原始信息：${raw}`,
		};
	}
	if (
		/stream|abort|premature|unexpected end|eof|interrupted|流式|中断/.test(
			lower,
		)
	) {
		return {
			kind: "stream",
			title: "流式输出中断",
			detail: `SSE 响应在中途断开或未能正常收尾，请检查中转服务流式支持与超时设置。原始信息：${raw}`,
		};
	}
	if (
		/network|econnrefused|enotfound|etimedout|fetch failed|timeout|socket|dns|连不上|超时/.test(
			lower,
		)
	) {
		return {
			kind: "network",
			title: "网络连接失败或超时",
			detail: `无法到达目标地址，请检查接口地址（Base URL）、本机网络或服务是否已启动。原始信息：${raw}`,
		};
	}
	return { kind: "other", title: "连通测试失败", detail: raw };
}

export interface EditableChannel {
	readonly originalId: string;
	readonly id: string;
	readonly api: ChannelApiFormat;
	readonly baseUrl: string;
	readonly apiKeyEnv: string;
	readonly apiKeySet: boolean;
	readonly enabled: boolean;
	readonly requestsPerMinute: number;
	readonly maxRetries: number;
	readonly retryBaseDelayMs: number;
	readonly timeoutMs: number;
	readonly idleTimeoutMs?: number;
	readonly cacheRetention: ChannelView["cacheRetention"];
	readonly autoContinueOnTruncation: boolean;
	readonly vertexProject?: string | null;
	readonly vertexLocation?: string | null;
	readonly vertexCredentialsPath?: string | null;
}

export const ENV_NAME_RE = /^[A-Z][A-Z0-9_]{1,63}$/;

export function sanitizeChannelId(raw: string): string {
	return raw
		.trim()
		.replace(/\s+/g, "-")
		.replace(/[^A-Za-z0-9_-]/g, "");
}

export function defaultEnvNameForChannel(channelId: string): string {
	const norm = channelId
		.toUpperCase()
		.replace(/[^A-Z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "");
	return `DRAMATICER_KEY_${norm || "CUSTOM"}`.slice(0, 64);
}

export function templateToEditableChannel(
	tpl: ChannelProviderTemplate,
	id: string,
): EditableChannel {
	return {
		originalId: id,
		id,
		api: tpl.api,
		baseUrl: tpl.baseUrl,
		apiKeyEnv: tpl.requiresKey ? defaultEnvNameForChannel(id) : "",
		apiKeySet: !tpl.requiresKey,
		enabled: true,
		requestsPerMinute: 30,
		maxRetries: 2,
		retryBaseDelayMs: 1000,
		timeoutMs: 300_000,
		cacheRetention: "short",
		autoContinueOnTruncation: false,
	};
}

export function toEditableChannels(
	view: ChannelsView | null,
): EditableChannel[] {
	if (view === null) return [];
	const usedInActiveModel = new Set<string>();
	for (const m of view.models) {
		if (m.enabled) {
			for (const ch of m.channels) usedInActiveModel.add(ch);
		}
	}
	return view.channels.map((ch) => ({
		originalId: ch.id,
		id: ch.id,
		api: ch.api,
		baseUrl: ch.baseUrl,
		apiKeyEnv: ch.apiKeyEnv ?? "",
		apiKeySet: ch.apiKeySet,
		enabled: usedInActiveModel.size === 0 || usedInActiveModel.has(ch.id),
		requestsPerMinute: ch.requestsPerMinute,
		maxRetries: ch.maxRetries,
		retryBaseDelayMs: ch.retryBaseDelayMs,
		timeoutMs: ch.timeoutMs,
		idleTimeoutMs: ch.idleTimeoutMs,
		cacheRetention: ch.cacheRetention,
		autoContinueOnTruncation: ch.autoContinueOnTruncation === true,
		vertexProject: ch.vertexProject,
		vertexLocation: ch.vertexLocation,
		vertexCredentialsPath: ch.vertexCredentialsPath,
	}));
}

export function reorderFallbackList(
	list: readonly string[],
	index: number,
	delta: -1 | 1,
): string[] {
	const target = index + delta;
	if (target < 0 || target >= list.length) return [...list];
	const next = [...list];
	const [item] = next.splice(index, 1);
	if (item === undefined) return next;
	next.splice(target, 0, item);
	return next;
}

export function nextTemplateChannelId(
	templateId: string,
	existing: readonly EditableChannel[],
): { readonly tpl: ChannelProviderTemplate; readonly id: string } {
	const tpl =
		CHANNEL_PROVIDER_TEMPLATES.find((t) => t.id === templateId) ??
		CHANNEL_PROVIDER_TEMPLATES[0];
	let id = tpl.id;
	let seq = 2;
	while (existing.some((c) => c.id === id)) {
		id = `${tpl.id}-${seq}`;
		seq += 1;
	}
	return { tpl, id };
}

export function resolveChannelViewModels(view: ChannelsView): {
	readonly primaryModelId: string;
	readonly primaryMaxTokens: number;
	readonly utilityModelId: string;
	readonly fallbackOrder: string[];
} {
	const writerAlias = view.roles.writer ?? "main";
	const writerModel =
		view.models.find((m) => m.alias === writerAlias) ?? view.models[0];
	const utilityAlias = view.roles.settler ?? "background";
	const utilityModel =
		view.models.find((m) => m.alias === utilityAlias) ?? writerModel;
	return {
		primaryModelId: writerModel?.id ?? "",
		primaryMaxTokens: writerModel?.maxTokens ?? 8192,
		utilityModelId: utilityModel?.id ?? writerModel?.id ?? "",
		fallbackOrder: writerModel?.channels
			? [...writerModel.channels]
			: view.channels.map((c) => c.id),
	};
}

const ONBOARDING_DISMISSED_KEY = "dramaticer.next.onboarding.dismissed";

export function isOnboardingNeeded(
	channels: ChannelsView | null | undefined,
): boolean {
	if (!channels) return false;
	const usableChannelIds = new Set(
		channels.channels
			.filter(
				(ch) =>
					ch.apiKeySet &&
					(ch.api !== "google-vertex" || ch.vertexCredentialsSet !== false),
			)
			.map((ch) => ch.id),
	);
	if (usableChannelIds.size === 0) return true;
	return !channels.models.some(
		(m) => m.enabled && m.channels.some((id) => usableChannelIds.has(id)),
	);
}

export function readOnboardingDismissed(): boolean {
	try {
		return typeof sessionStorage !== "undefined"
			? sessionStorage.getItem(ONBOARDING_DISMISSED_KEY) === "1"
			: false;
	} catch {
		return false;
	}
}

export function setOnboardingDismissed(dismissed: boolean): void {
	try {
		if (typeof sessionStorage === "undefined") return;
		if (dismissed) sessionStorage.setItem(ONBOARDING_DISMISSED_KEY, "1");
		else sessionStorage.removeItem(ONBOARDING_DISMISSED_KEY);
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "channels.onboarding-dismissed.write",
			fallback: "仅本次会话保留引导状态",
			error,
		});
	}
}

export function buildChannelsUpdatePayload(params: {
	readonly existing: ChannelsView | null;
	readonly draftChannels: readonly EditableChannel[];
	readonly primaryModelId: string;
	readonly primaryMaxTokens?: string;
	readonly utilityModelId: string;
	readonly fallbackOrder: readonly string[];
}): ChannelsUpdateRequest {
	const channels: Record<string, ChannelUpdateInput> = {};
	const enabledIds = new Set<string>();
	for (const ch of params.draftChannels) {
		const id = ch.id.trim();
		if (id.length === 0) throw new Error("渠道名称（ID）不能为空");
		if (id in channels) throw new Error(`存在重复的渠道名称：${id}`);
		if (ch.baseUrl.trim().length === 0 && ch.api !== "google-vertex") {
			throw new Error(`渠道 ${id} 的接口地址不能为空`);
		}
		if (ch.enabled) enabledIds.add(id);
		channels[id] = {
			api: ch.api,
			baseUrl: ch.baseUrl.trim(),
			apiKeyEnv: ch.apiKeyEnv.trim(),
			requestsPerMinute: ch.requestsPerMinute,
			maxRetries: ch.maxRetries,
			retryBaseDelayMs: ch.retryBaseDelayMs,
			timeoutMs: ch.timeoutMs,
			...(ch.idleTimeoutMs === undefined
				? {}
				: { idleTimeoutMs: ch.idleTimeoutMs }),
			cacheRetention: ch.cacheRetention,
			autoContinueOnTruncation: ch.autoContinueOnTruncation,
			...(ch.api === "google-vertex" && ch.vertexProject
				? { vertexProject: ch.vertexProject }
				: {}),
			...(ch.api === "google-vertex" && ch.vertexLocation
				? { vertexLocation: ch.vertexLocation }
				: {}),
			...(ch.api === "google-vertex" && ch.vertexCredentialsPath
				? { vertexCredentialsPath: ch.vertexCredentialsPath }
				: {}),
		};
	}
	const orderedEnabled = params.fallbackOrder.filter((id) =>
		enabledIds.has(id),
	);
	for (const id of enabledIds) {
		if (!orderedEnabled.includes(id)) orderedEnabled.push(id);
	}
	if (orderedEnabled.length === 0) {
		throw new Error("至少保留一个已启用的渠道，才能保存模型路由");
	}
	const primaryId = params.primaryModelId.trim();
	if (primaryId.length === 0) throw new Error("请填写写作主模型 ID");
	const utilityId = params.utilityModelId.trim() || primaryId;

	const models: Record<string, ModelUpdateInput> = {};
	for (const model of params.existing?.models ?? []) {
		const mappedChannels = model.channels.filter((id) => id in channels);
		models[model.alias] = {
			id: model.id,
			contextWindow: model.contextWindow,
			maxTokens: model.maxTokens,
			reasoning: model.reasoning,
			enabled: model.enabled,
			channels:
				mappedChannels.length > 0 ? mappedChannels : [orderedEnabled[0] ?? ""],
		};
	}
	const writerAlias = params.existing?.roles.writer ?? "main";
	const prevMain = models[writerAlias];
	const outputCap =
		params.primaryMaxTokens === undefined
			? (prevMain?.maxTokens ?? 8192)
			: Number(params.primaryMaxTokens);
	if (!Number.isSafeInteger(outputCap) || outputCap < 1) {
		throw new Error("写作主模型输出上限须为正整数");
	}
	models[writerAlias] = {
		id: primaryId,
		contextWindow: prevMain?.contextWindow ?? 131_072,
		maxTokens: outputCap,
		reasoning: prevMain?.reasoning ?? false,
		enabled: true,
		channels: orderedEnabled,
	};
	const utilityAlias =
		params.existing?.roles.settler &&
		params.existing.roles.settler !== writerAlias
			? params.existing.roles.settler
			: "background";
	const prevBg = models[utilityAlias];
	models[utilityAlias] = {
		id: utilityId,
		contextWindow: prevBg?.contextWindow ?? 131_072,
		maxTokens: prevBg?.maxTokens ?? 4_096,
		reasoning: prevBg?.reasoning ?? false,
		enabled: true,
		// 后台岗位模型有独立的渠道偏好，界面不暴露它，必须按原值保留。
		channels: prevBg?.channels ?? orderedEnabled,
	};

	const embeddings: Record<string, EmbeddingUpdateInput> = {};
	for (const emb of params.existing?.embeddings ?? []) {
		embeddings[emb.id] = {
			api: emb.api,
			baseUrl: emb.baseUrl,
			apiKeyEnv: emb.apiKeyEnv ?? "",
			model: emb.model,
			dimensions: emb.dimensions,
			batchSize: emb.batchSize,
			requestsPerMinute: emb.requestsPerMinute,
			maxRetries: emb.maxRetries,
			retryBaseDelayMs: emb.retryBaseDelayMs,
			timeoutMs: emb.timeoutMs,
		};
	}

	const roles: ChannelsUpdateRequest["roles"] = {
		writer: writerAlias,
		settler: params.existing?.configuredRoles.settler ?? utilityAlias,
		planner: params.existing?.configuredRoles.planner ?? utilityAlias,
		judge: params.existing?.configuredRoles.judge ?? utilityAlias,
	};
	return { channels, models, embeddings, roles };
}
