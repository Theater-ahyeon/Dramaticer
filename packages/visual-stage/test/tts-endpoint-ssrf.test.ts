import { DEFAULT_TTS_STORY_SETTINGS } from "@dramaticer/protocol";
import { describe, expect, it } from "vitest";
import {
	MAX_TTS_AUDIO_BYTES,
	assertSafeTtsEndpointUrl,
	assertTtsStorySettings,
	synthesizeEndpointSpeech,
} from "../../media-runtime/src/index.js";

const HTTP_SCHEME = "http:" + "//";
const HTTPS_SCHEME = "https:" + "//";

describe("TTS 兼容端点 SSRF 防护与离线合成代理 (I10)", () => {
	it.each([
		`${HTTP_SCHEME}169.254.169.254/latest/meta-data`,
		`${HTTP_SCHEME}10.0.0.1/v1/audio/speech`,
		`${HTTP_SCHEME}172.16.0.12/v1/audio/speech`,
		`${HTTP_SCHEME}192.168.1.50/v1/audio/speech`,
		`${HTTP_SCHEME}0.0.0.0:8080/v1/audio/speech`,
		`${HTTP_SCHEME}[fc00::1]/v1/audio/speech`,
		`${HTTP_SCHEME}[fe80::1]/v1/audio/speech`,
		`${HTTP_SCHEME}0x7f000001/v1/audio/speech`,
		`${HTTP_SCHEME}2130706433/v1/audio/speech`,
		"file:///etc/passwd",
		`${HTTPS_SCHEME}user:secret@example.com/v1/audio/speech`,
		`${HTTP_SCHEME}tts.internal/v1/audio/speech`,
		`${HTTP_SCHEME}tts.local/v1/audio/speech`,
	])("始终拦截危险或内网地址：%s", (badUrl) => {
		expect(() =>
			assertSafeTtsEndpointUrl(badUrl, { allowLocalhost: true }),
		).toThrow();
	});

	it("回环地址默认禁止，仅当 allowLocalhost=true 且非自身端口时放行", () => {
		expect(() =>
			assertSafeTtsEndpointUrl("http://127.0.0.1:9880/v1/audio/speech", {
				allowLocalhost: false,
			}),
		).toThrow(/SSRF/);
		expect(() =>
			assertSafeTtsEndpointUrl("http://localhost:9880/v1/audio/speech", {
				allowLocalhost: false,
			}),
		).toThrow(/SSRF/);
		expect(() =>
			assertSafeTtsEndpointUrl(`${HTTP_SCHEME}[::1]:9880/v1/audio/speech`, {
				allowLocalhost: false,
			}),
		).toThrow(/SSRF/);

		// 即使 allowLocalhost=true，也禁止打回 Dramaticer 自身服务端口
		expect(() =>
			assertSafeTtsEndpointUrl("http://127.0.0.1:4312/api/health", {
				allowLocalhost: true,
				forbiddenPort: 4312,
			}),
		).toThrow(/自身端口/);

		const allowed = assertSafeTtsEndpointUrl(
			"http://127.0.0.1:9880/v1/audio/speech",
			{
				allowLocalhost: true,
				forbiddenPort: 4312,
			},
		);
		expect(allowed.hostname).toBe("127.0.0.1");
	});

	it("拒绝明文密钥与 DNS 重绑定到内网 IP", async () => {
		expect(() =>
			assertTtsStorySettings({
				...DEFAULT_TTS_STORY_SETTINGS,
				enabled: true,
				mode: "endpoint",
				endpoint: {
					baseUrl: "https://example.com/v1/audio/speech",
					model: "tts-1",
					apiKeyRef: "sk-plaintext-secret",
					responseFormat: "mp3",
					allowLocalhost: false,
				},
			}),
		).toThrow(/环境变量/);

		await expect(
			synthesizeEndpointSpeech({
				settings: {
					...DEFAULT_TTS_STORY_SETTINGS,
					enabled: true,
					mode: "endpoint",
					endpoint: {
						baseUrl: "https://example.com/v1/audio/speech",
						model: "tts-1",
						apiKeyRef: "",
						responseFormat: "wav",
						allowLocalhost: false,
					},
				},
				env: {},
				text: "测试重绑定",
				voiceConfig: { voice: "v1", rate: 1, pitch: 1 },
				dnsLookup: async () => ({ address: "10.0.0.5" }),
				fetchImpl: async () => {
					throw new Error("should not reach fetch");
				},
			}),
		).rejects.toThrow(/SSRF/);
	});

	it("使用 mock fetch 验证授权头、redirect=error、音频字节返回与体积上限", async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		const wavBytes = new Uint8Array([82, 73, 70, 70, 36, 0, 0, 0]);
		const result = await synthesizeEndpointSpeech({
			settings: {
				...DEFAULT_TTS_STORY_SETTINGS,
				enabled: true,
				mode: "endpoint",
				endpoint: {
					baseUrl: "https://example.com/v1/audio/speech",
					model: "tts-hd",
					apiKeyRef: "${TEST_TTS_KEY}",
					responseFormat: "wav",
					allowLocalhost: false,
				},
			},
			env: { TEST_TTS_KEY: "token-from-env" },
			text: "夜雨敲打着旧窗。",
			voiceConfig: { voice: "lin-voice", rate: 1.2, pitch: 1 },
			dnsLookup: async () => ({ address: "93.184.216.34" }),
			fetchImpl: async (url, init = {}) => {
				calls.push({ url: String(url), init });
				return new Response(wavBytes, {
					status: 200,
					headers: { "Content-Type": "audio/wav" },
				});
			},
		});

		expect(calls).toHaveLength(1);
		expect(calls[0]?.init.redirect).toBe("error");
		expect(
			(calls[0]?.init.headers as Record<string, string>).Authorization,
		).toBe("Bearer token-from-env");
		expect(result.mediaType).toBe("audio/wav");
		expect(result.bytes).toEqual(wavBytes);

		// 超过 10 MB 上限时拦截
		await expect(
			synthesizeEndpointSpeech({
				settings: {
					...DEFAULT_TTS_STORY_SETTINGS,
					enabled: true,
					mode: "endpoint",
					endpoint: {
						baseUrl: "https://example.com/v1/audio/speech",
						model: "tts-hd",
						apiKeyRef: "",
						responseFormat: "mp3",
						allowLocalhost: false,
					},
				},
				env: {},
				text: "超限音频",
				voiceConfig: { voice: "v1", rate: 1, pitch: 1 },
				fetchImpl: async () =>
					new Response(new Uint8Array(16), {
						status: 200,
						headers: {
							"Content-Type": "audio/mpeg",
							"Content-Length": String(MAX_TTS_AUDIO_BYTES + 1),
						},
					}),
			}),
		).rejects.toThrow(/上限/);
	});
});
