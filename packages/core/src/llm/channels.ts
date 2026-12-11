import { readFile } from "node:fs/promises";
import {
	type LlmModelRole,
	type LlmReasoningLevel,
	type LlmToolTransport,
	resolveAdaptiveMaxTokens,
} from "../domain/llm.js";
import type { LlmChannelsConfig, LlmModelConfig } from "./channel-types.js";
import { parseChannelsConfig } from "./channels-parse.js";

export {
	CACHE_RETENTION_VALUES,
	type CacheRetention,
	type ChannelYamlInput,
	type ChannelsKeyRefs,
	type ChannelsYamlUpdate,
	DEFAULT_CACHE_RETENTION,
	DEFAULT_OUTPUT_MAX_TOKENS,
	type EmbeddingApi,
	type EmbeddingProviderConfig,
	type EmbeddingYamlInput,
	LLM_CHANNEL_APIS,
	LLM_MODEL_ROLE_NAMES,
	LLM_TOOL_TRANSPORTS,
	type LlmChannelApi,
	type LlmChannelConfig,
	type LlmChannelsConfig,
	type LlmModelConfig,
	type LlmModelProbe,
	type LlmModelRole,
	type LlmModelToolsConfig,
	type LlmProbeStreaming,
	type LlmProbeSupport,
	type LlmToolTransport,
	type ModelYamlInput,
	type RerankerApi,
	type RerankerProviderConfig,
	assertCacheRetention,
	assertToolTransport,
	isCacheRetention,
	isLlmChannelApi,
	isToolTransport,
} from "./channel-types.js";
export { parseChannelsConfig } from "./channels-parse.js";
export {
	applyChannelsUpdate,
	readChannelsKeyRefs,
	readRawVertexCredentialPaths,
	setModelProbeInText,
	writeModelProbe,
} from "./channels-write.js";

/** 读取渠道配置，替换字符串里的 `${VAR}` 环境变量引用并校验。 */
export async function loadChannelsConfig(
	filePath: string,
	env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<LlmChannelsConfig> {
	let text: string;
	try {
		text = await readFile(filePath, "utf8");
	} catch (error) {
		if (
			typeof error === "object" &&
			error !== null &&
			"code" in error &&
			error.code === "ENOENT"
		) {
			throw new Error(
				`没有找到渠道配置 ${filePath}；可以复制仓库根目录的 channels.example.yaml`,
				{ cause: error },
			);
		}
		throw error;
	}
	return parseChannelsConfig(text, env, filePath);
}

/** 没有指定模型时选默认别名：优先 `main`，其次配置里唯一启用的模型。 */
export function pickDefaultModelAlias(
	config: LlmChannelsConfig,
	preferred = "main",
): string {
	const enabled = [...config.models.values()].filter((model) => model.enabled);
	if (enabled.length === 0) {
		throw new Error("渠道配置里没有启用的模型");
	}
	if (config.models.get(preferred)?.enabled === true) return preferred;
	if (enabled.length === 1) {
		return (enabled[0] as LlmModelConfig).alias;
	}
	throw new Error(
		`渠道配置里有多个启用的模型，请指定模型：${enabled
			.map((model) => model.alias)
			.join("、")}`,
	);
}

const ROLE_FALLBACK_ALIASES: Readonly<Record<LlmModelRole, string>> = {
	writer: "main",
	settler: "background",
	planner: "background",
	judge: "background",
};

/**
 * 按角色取模型别名。没有配置的角色回落到 `main`（writer）或
 * `background`（其余角色）；回落目标不存在或模型已停用时直接抛错。
 */
export function resolveModelForRole(
	config: LlmChannelsConfig,
	role: LlmModelRole,
): string {
	const configured = config.roles.get(role);
	const alias = configured ?? ROLE_FALLBACK_ALIASES[role];
	const model = config.models.get(alias);
	if (model === undefined) {
		if (configured !== undefined) {
			throw new Error(`角色 ${role} 指向的模型 ${alias} 不存在`);
		}
		throw new Error(`角色 ${role} 没有配置模型，回落的 ${alias} 模型也不存在`);
	}
	if (!model.enabled) {
		throw new Error(`角色 ${role} 指向的模型 ${alias} 已经被停用`);
	}
	return alias;
}

/** 工具传输生效值：显式配置优先，否则体检不支持函数调用时走文本协议。 */
export function resolveToolTransport(model: LlmModelConfig): LlmToolTransport {
	if (model.tools !== null) return model.tools.transport;
	return model.probe?.functionCalling === "unsupported" ? "text" : "native";
}

/** 渠道是否支持尾预填充；体检显式 unsupported 时返回 false。 */
export function resolveSupportsPrefill(model: LlmModelConfig): boolean {
	return model.probe?.prefill !== "unsupported";
}

/** 故事设置 `maxTokens` 缺省值：按思考档位自适应并与模型上限取小。 */
export function resolveDefaultMaxTokens(
	config: LlmChannelsConfig,
	modelAlias: string,
	reasoning?: LlmReasoningLevel | null,
): number {
	const model = config.models.get(modelAlias);
	if (model === undefined) throw new Error(`没有配置模型 ${modelAlias}`);
	return resolveAdaptiveMaxTokens(model.maxTokens, reasoning);
}

const MODEL_FAMILY_KEYWORDS: readonly (readonly [string, readonly string[]])[] =
	[
		["gemini", ["gemini", "gemma"]],
		["deepseek", ["deepseek"]],
		["gpt", ["gpt"]],
		["claude", ["claude"]],
		["qwen", ["qwen"]],
		["kimi", ["kimi"]],
		["glm", ["glm"]],
		["llama", ["llama"]],
		["mistral", ["mistral"]],
		["grok", ["grok"]],
	];

/**
 * 从模型名映射家族，用来判断裁判与写作是否来自同一家族。
 * 映射不到时返回完整模型名，按名称逐字比较。
 */
export function modelFamily(modelId: string): string {
	const lowered = modelId.toLowerCase();
	for (const [family, keywords] of MODEL_FAMILY_KEYWORDS) {
		if (keywords.some((keyword) => lowered.includes(keyword))) return family;
	}
	return modelId.trim();
}

/**
 * 创建路由前校验：评测裁判与写作必须来自不同模型家族。
 * 两个角色都取实际生效的模型（含缺省回落）；任一角色没有可用模型时跳过。
 */
export function validateRoleModelFamilies(config: LlmChannelsConfig): void {
	const judgeAlias =
		config.roles.get("judge") ??
		(config.models.has("background") ? "background" : null);
	const writerAlias =
		config.roles.get("writer") ?? (config.models.has("main") ? "main" : null);
	if (judgeAlias === null || writerAlias === null) return;
	const judgeModel = config.models.get(judgeAlias);
	const writerModel = config.models.get(writerAlias);
	if (judgeModel === undefined || writerModel === undefined) {
		throw new Error("渠道配置里的角色引用了不存在的模型");
	}
	const judgeFamily = modelFamily(judgeModel.id);
	if (judgeFamily !== modelFamily(writerModel.id)) return;
	throw new Error(
		`角色 judge 与 writer 必须使用不同的模型家族：judge 用 ${judgeAlias}（${judgeModel.id}），writer 用 ${writerAlias}（${writerModel.id}），两者都属于 ${judgeFamily} 家族`,
	);
}
