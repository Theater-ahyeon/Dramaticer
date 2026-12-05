import { lookup } from "node:dns/promises";
import { parseApiKeyRef } from "@dramaticer/core";
import { isForbiddenSsrfHost } from "@dramaticer/core/sandbox";
import type {
	TtsResponseFormat,
	TtsStorySettings,
	TtsVoiceConfig,
} from "@dramaticer/protocol";
import { VisualStageHttpError } from "./routes-common.js";

export const MAX_TTS_AUDIO_BYTES = 10 * 1024 * 1024;
export const TTS_REQUEST_TIMEOUT_MS = 15_000;

export type TtsDnsLookup = (
	host: string,
) => Promise<{ readonly address: string }>;

const RESPONSE_FORMAT_MEDIA_TYPES: Readonly<Record<TtsResponseFormat, string>> =
	{
		mp3: "audio/mpeg",
		wav: "audio/wav",
		opus: "audio/opus",
		aac: "audio/aac",
	};

function stripHostnameBrackets(hostname: string): string {
	return hostname
		.replace(/^\[|\]$/g, "")
		.replace(/\.+$/g, "")
		.toLowerCase();
}

function extractRawAuthorityHost(rawUrl: string): string {
	const withoutScheme = rawUrl.replace(/^https?:\/\//i, "");
	const authority = withoutScheme.split(/[/?#]/, 1)[0] ?? "";
	const atIndex = authority.lastIndexOf("@");
	const hostPort = atIndex >= 0 ? authority.slice(atIndex + 1) : authority;
	if (hostPort.startsWith("[")) {
		const end = hostPort.indexOf("]");
		if (end > 0) return hostPort.slice(1, end).toLowerCase();
	}
	return (hostPort.split(":", 1)[0] ?? "").replace(/\.+$/g, "").toLowerCase();
}

export function isExplicitLoopbackHost(hostname: string): boolean {
	const bare = stripHostnameBrackets(hostname);
	return bare === "localhost" || bare === "127.0.0.1" || bare === "::1";
}

function effectivePort(url: URL): number {
	if (url.port !== "") {
		const parsed = Number(url.port);
		if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) {
			return parsed;
		}
	}
	return url.protocol === "https:" ? 443 : 80;
}

/**
 * 校验 TTS 兼容端点 URL：
 * - 仅允许 http/https，拒绝内嵌账号密码；
 * - 基线调用 `@dramaticer/core/sandbox` 的 `isForbiddenSsrfHost` 拦截内网、元数据与混淆 IP；
 * - 显式回环地址（localhost / 127.0.0.1 / [::1]）仅当 `allowLocalhost === true` 且端口不是自身服务端口时放行。
 */
export function assertSafeTtsEndpointUrl(
	rawUrl: string,
	options: {
		readonly allowLocalhost: boolean;
		readonly forbiddenPort?: number;
	},
): URL {
	const trimmed = rawUrl.trim();
	if (trimmed.length === 0) {
		throw new VisualStageHttpError(
			400,
			"bad_request",
			"兼容语音接口地址不能为空",
			{ path: "settings.endpoint.baseUrl" },
		);
	}
	let url: URL;
	try {
		url = new URL(trimmed);
	} catch {
		throw new VisualStageHttpError(
			400,
			"bad_request",
			"兼容语音接口地址不是合法 URL",
			{ path: "settings.endpoint.baseUrl" },
		);
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") {
		throw new VisualStageHttpError(
			400,
			"bad_request",
			"兼容语音接口仅支持 http 或 https 协议",
			{ path: "settings.endpoint.baseUrl" },
		);
	}
	if (url.username !== "" || url.password !== "") {
		throw new VisualStageHttpError(
			400,
			"bad_request",
			"兼容语音接口地址不得包含用户名或密码",
			{ path: "settings.endpoint.baseUrl" },
		);
	}
	const bareHost = stripHostnameBrackets(url.hostname);
	const rawHost = extractRawAuthorityHost(trimmed);
	if (bareHost.length === 0) {
		throw new VisualStageHttpError(
			400,
			"bad_request",
			"兼容语音接口缺少主机名",
			{ path: "settings.endpoint.baseUrl" },
		);
	}
	// 仅放行未混淆的字面量回环主机（防止 0x7f000001 / 2130706433 / 0177.0.0.1 等被 URL 解析后绕过检查）
	if (isExplicitLoopbackHost(bareHost) && !isExplicitLoopbackHost(rawHost)) {
		throw new VisualStageHttpError(
			400,
			"bad_request",
			"兼容语音接口地址包含混淆回环主机，已被 SSRF 安全策略拦截",
			{ path: "settings.endpoint.baseUrl" },
		);
	}
	if (isExplicitLoopbackHost(bareHost)) {
		if (!options.allowLocalhost) {
			throw new VisualStageHttpError(
				400,
				"bad_request",
				"默认禁止访问本机回环语音接口（SSRF 防护），请显式启用「允许本机回环地址」",
				{ path: "settings.endpoint.allowLocalhost" },
			);
		}
		if (
			options.forbiddenPort !== undefined &&
			effectivePort(url) === options.forbiddenPort
		) {
			throw new VisualStageHttpError(
				400,
				"bad_request",
				"兼容语音接口不可指向当前服务自身端口",
				{ path: "settings.endpoint.baseUrl" },
			);
		}
		return url;
	}
	if (isForbiddenSsrfHost(url.host) || isForbiddenSsrfHost(bareHost)) {
		throw new VisualStageHttpError(
			400,
			"bad_request",
			"兼容语音接口地址被 SSRF 安全策略拦截",
			{ path: "settings.endpoint.baseUrl" },
		);
	}
	return url;
}

async function readBoundedBytes(
	response: Response,
	maxBytes: number,
): Promise<Uint8Array> {
	const lenHeader = response.headers.get("content-length");
	if (lenHeader !== null) {
		const declared = Number(lenHeader);
		if (Number.isFinite(declared) && declared > maxBytes) {
			throw new VisualStageHttpError(
				502,
				"upstream_error",
				`语音接口返回音频超过 ${maxBytes} 字节上限`,
			);
		}
	}
	if (response.body === null) {
		const buf = new Uint8Array(await response.arrayBuffer());
		if (buf.byteLength > maxBytes) {
			throw new VisualStageHttpError(
				502,
				"upstream_error",
				`语音接口返回音频超过 ${maxBytes} 字节上限`,
			);
		}
		return buf;
	}
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value === undefined) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => {});
				throw new VisualStageHttpError(
					502,
					"upstream_error",
					`语音接口返回音频超过 ${maxBytes} 字节上限`,
				);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const merged = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		merged.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return merged;
}

export async function synthesizeEndpointSpeech(input: {
	readonly settings: TtsStorySettings;
	readonly env: Readonly<Record<string, string | undefined>>;
	readonly text: string;
	readonly voiceConfig: TtsVoiceConfig;
	readonly fetchImpl?: typeof fetch;
	readonly serverPort?: number;
	readonly dnsLookup?: TtsDnsLookup;
}): Promise<{ readonly bytes: Uint8Array; readonly mediaType: string }> {
	const { settings, env, text, voiceConfig } = input;
	const url = assertSafeTtsEndpointUrl(settings.endpoint.baseUrl, {
		allowLocalhost: settings.endpoint.allowLocalhost,
		forbiddenPort: input.serverPort,
	});
	const bareHost = stripHostnameBrackets(url.hostname);
	const isLoopback = isExplicitLoopbackHost(bareHost);

	// 当未注入测试 mock fetch 时进行 DNS 解析复检，防止 DNS 重绑定到内网/元数据地址
	const dnsFn =
		input.dnsLookup ??
		(input.fetchImpl === undefined ? (h: string) => lookup(h) : undefined);
	if (!isLoopback && dnsFn !== undefined) {
		let resolved: { readonly address: string };
		try {
			resolved = await dnsFn(bareHost);
		} catch {
			throw new VisualStageHttpError(
				502,
				"upstream_error",
				`无法解析语音接口域名：${bareHost}`,
			);
		}
		if (isForbiddenSsrfHost(resolved.address)) {
			throw new VisualStageHttpError(
				400,
				"bad_request",
				"语音接口域名解析结果命中 SSRF 内网拦截规则",
				{ path: "settings.endpoint.baseUrl" },
			);
		}
	}

	let apiKey: string;
	try {
		apiKey = parseApiKeyRef(
			settings.endpoint.apiKeyRef,
			env,
			"tts.endpoint.apiKeyRef",
		);
	} catch (error) {
		throw new VisualStageHttpError(
			400,
			"bad_request",
			error instanceof Error ? error.message : String(error),
			{ path: "settings.endpoint.apiKeyRef" },
		);
	}

	const doFetch = input.fetchImpl ?? fetch;
	const headers: Record<string, string> = {
		"Content-Type": "application/json",
	};
	if (apiKey.length > 0) {
		headers.Authorization = `Bearer ${apiKey}`;
	}

	let response: Response;
	try {
		response = await doFetch(url.toString(), {
			method: "POST",
			headers,
			body: JSON.stringify({
				model: settings.endpoint.model.trim() || "tts-1",
				input: text,
				voice: voiceConfig.voice.trim() || "alloy",
				speed: voiceConfig.rate,
				response_format: settings.endpoint.responseFormat,
			}),
			redirect: "error",
			signal: AbortSignal.timeout(TTS_REQUEST_TIMEOUT_MS),
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new VisualStageHttpError(
			502,
			"upstream_error",
			`兼容语音接口请求失败：${message}`,
		);
	}

	if (!response.ok) {
		throw new VisualStageHttpError(
			502,
			"upstream_error",
			`兼容语音接口返回错误状态（HTTP ${response.status}）`,
		);
	}

	const contentTypeHeader = (
		response.headers.get("content-type") ?? ""
	).toLowerCase();
	const mime = contentTypeHeader.split(";")[0]?.trim() ?? "";
	if (
		mime.length > 0 &&
		!mime.startsWith("audio/") &&
		mime !== "application/octet-stream"
	) {
		throw new VisualStageHttpError(
			502,
			"upstream_error",
			`兼容语音接口返回了非音频类型：${mime}`,
		);
	}

	const bytes = await readBoundedBytes(response, MAX_TTS_AUDIO_BYTES);
	const mediaType = mime.startsWith("audio/")
		? mime
		: RESPONSE_FORMAT_MEDIA_TYPES[settings.endpoint.responseFormat];
	return { bytes, mediaType };
}
