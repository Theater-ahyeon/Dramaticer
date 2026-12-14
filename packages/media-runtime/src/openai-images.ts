import { lookup } from "node:dns/promises";
import { isForbiddenSsrfHost } from "@dramaticer/core/sandbox";
import type { OpenAiImageParameters } from "@dramaticer/protocol";
import type { ImageGenerated } from "./client.js";
import type { OpenAiProviderConfig } from "./config.js";

export interface OpenAiImageRequest {
	readonly parameters: OpenAiImageParameters;
	readonly prompt: string;
	readonly negativePrompt?: string | null;
	readonly seed?: number | null;
	readonly fetchImpl?: typeof fetch;
}

async function assertPublicUrl(rawUrl: string): Promise<URL> {
	const url = new URL(rawUrl);
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new Error("OpenAI Images 仅支持 http 或 https");
	}
	if (isForbiddenSsrfHost(url.host))
		throw new Error("OpenAI Images 地址命中 SSRF 防护");
	const resolved = await lookup(url.hostname);
	if (isForbiddenSsrfHost(resolved.address)) {
		throw new Error("OpenAI Images 域名解析结果命中 SSRF 防护");
	}
	return url;
}

export async function generateOpenAiImage(
	provider: OpenAiProviderConfig,
	input: OpenAiImageRequest,
): Promise<ImageGenerated> {
	const endpoint = await assertPublicUrl(provider.baseUrl);
	const response = await (input.fetchImpl ?? fetch)(endpoint, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${provider.apiKey}`,
		},
		body: JSON.stringify({
			model: input.parameters.model,
			prompt: input.negativePrompt
				? `${input.prompt}\n避免：${input.negativePrompt}`
				: input.prompt,
			size: input.parameters.size,
			quality: input.parameters.quality,
			n: 1,
		}),
		redirect: "error",
		signal: AbortSignal.timeout(provider.timeoutMs),
	});
	if (!response.ok) throw new Error(`OpenAI Images 返回 ${response.status}`);
	const payload = (await response.json()) as unknown;
	if (
		typeof payload !== "object" ||
		payload === null ||
		!("data" in payload) ||
		!Array.isArray(payload.data)
	) {
		throw new Error("OpenAI Images 响应缺少 data");
	}
	const first: unknown = payload.data[0];
	if (
		typeof first !== "object" ||
		first === null ||
		!("b64_json" in first) ||
		typeof first.b64_json !== "string"
	) {
		throw new Error("OpenAI Images 响应缺少 b64_json");
	}
	return {
		promptId: crypto.randomUUID(),
		fileName: "",
		mediaType: "image/png",
		bytes: new Uint8Array(Buffer.from(first.b64_json, "base64")),
	};
}
