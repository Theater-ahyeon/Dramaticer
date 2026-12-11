import type { IncomingMessage, ServerResponse } from "node:http";
import type { ChannelModelsView } from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireText,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";
import { DEFAULT_VERTEX_MODELS } from "./vertex-credentials.js";

const MODEL_LIST_TIMEOUT_MS = 15_000;

/**
 * `POST /api/channels/models`：用给定地址与已保存的密钥向供应商要模型列表，
 * 供设置页的向导选择。只读，不改配置。
 */
export async function handleChannelModelList(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
): Promise<void> {
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["api", "baseUrl", "apiKeyEnv"]);
	const api = requireText(body.api, "api");
	if (api === "google-vertex") {
		const vertexModels: ChannelModelsView = {
			models: [...DEFAULT_VERTEX_MODELS],
		};
		sendJson(res, 200, vertexModels);
		return;
	}
	if (
		api !== "openai-completions" &&
		api !== "google-generative-ai" &&
		api !== "anthropic-messages"
	) {
		throw fieldError(
			"api",
			"只有 OpenAI 兼容、Anthropic、Gemini 与 Vertex 接口支持获取模型列表",
		);
	}
	const rawBaseUrl = requireText(body.baseUrl, "baseUrl").replace(/\/+$/, "");
	const baseUrl =
		api === "anthropic-messages" ? rawBaseUrl.replace(/\/v1$/, "") : rawBaseUrl;
	let parsed: URL;
	try {
		parsed = new URL(baseUrl);
	} catch {
		throw fieldError("baseUrl", "地址不是合法的 URL");
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw fieldError("baseUrl", "地址只能是 http 或 https");
	}
	const envName = requireText(body.apiKeyEnv, "apiKeyEnv");
	const key = options.channelsEnv[envName];
	if (key === undefined || key.length === 0) {
		throw fieldError("apiKeyEnv", `密钥 ${envName} 还没有设置`);
	}
	const headers: Record<string, string> =
		api === "google-generative-ai"
			? { "x-goog-api-key": key }
			: api === "anthropic-messages"
				? { "x-api-key": key, "anthropic-version": "2023-06-01" }
				: { Authorization: `Bearer ${key}` };
	const modelsUrl =
		api === "anthropic-messages" ? `${baseUrl}/v1/models` : `${baseUrl}/models`;
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), MODEL_LIST_TIMEOUT_MS);
	let response: Response;
	try {
		response = await (options.fetch ?? fetch)(modelsUrl, {
			headers,
			signal: controller.signal,
		});
	} catch (error) {
		throw new HttpError(
			502,
			"upstream_error",
			controller.signal.aborted
				? "获取模型列表超时"
				: `连不上 ${parsed.host}：${error instanceof Error ? error.message : String(error)}`,
		);
	} finally {
		clearTimeout(timer);
	}
	if (!response.ok) {
		throw new HttpError(
			502,
			"upstream_error",
			response.status === 401 || response.status === 403
				? "密钥被拒绝（401/403），请检查密钥是否正确"
				: `获取模型列表失败：${parsed.host} 返回 ${response.status}`,
		);
	}
	let payload: unknown;
	try {
		payload = await response.json();
	} catch {
		throw new HttpError(502, "upstream_error", "模型列表不是 JSON");
	}
	const result: ChannelModelsView = { models: readModelIds(payload) };
	sendJson(res, 200, result);
}

/** OpenAI 格式 `{data:[{id}]}`；Gemini 格式 `{models:[{name:"models/x"}]}`。 */
function readModelIds(payload: unknown): string[] {
	const ids = new Set<string>();
	if (typeof payload === "object" && payload !== null) {
		const record = payload as Record<string, unknown>;
		const list = Array.isArray(record.data)
			? record.data
			: Array.isArray(record.models)
				? record.models
				: [];
		for (const item of list) {
			if (typeof item !== "object" || item === null) continue;
			const entry = item as Record<string, unknown>;
			const id =
				typeof entry.id === "string"
					? entry.id
					: typeof entry.name === "string"
						? entry.name.replace(/^models\//, "")
						: null;
			if (id !== null && id.length > 0) ids.add(id);
		}
	}
	return [...ids].sort();
}
