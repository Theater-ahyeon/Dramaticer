import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	loadImagesConfig,
	parseImagesConfig,
} from "../../media-runtime/src/index.js";

const env = {
	COMFY_URL: "http://127.0.0.1:8188",
	COMFY_KEY: "comfy-secret",
	NAI_KEY: "pst-test",
};

function configText(overrides = ""): string {
	return `
providers:
  comfy:
    api: comfyui
    baseUrl: \${COMFY_URL}
    apiKey: \${COMFY_KEY}
${overrides}
`;
}

describe("parseImagesConfig", () => {
	it("解析 provider 与默认超时、轮询间隔", () => {
		const config = parseImagesConfig(configText(), env);
		expect(config.providers.get("comfy")).toEqual({
			id: "comfy",
			api: "comfyui",
			baseUrl: "http://127.0.0.1:8188",
			apiKey: "comfy-secret",
			timeoutMs: 300_000,
			pollIntervalMs: 1_000,
		});
	});

	it("接受显式超时、轮询间隔与空 apiKey", () => {
		const text = configText()
			.replace("apiKey: ${COMFY_KEY}", 'apiKey: ""')
			.replace(
				"    baseUrl: ${COMFY_URL}",
				"    baseUrl: ${COMFY_URL}\n    timeoutMs: 120000\n    pollIntervalMs: 250",
			);
		const config = parseImagesConfig(text, env);
		expect(config.providers.get("comfy")).toMatchObject({
			apiKey: "",
			timeoutMs: 120_000,
			pollIntervalMs: 250,
		});
	});

	it("NovelAI 默认每分钟 10 次，可覆盖；comfyui 不接受该字段", () => {
		const text = `providers:
  nai:
    api: novelai
    apiKey: \${NAI_KEY}
    maxRequestsPerMinute: 3
`;
		expect(parseImagesConfig(text, env).providers.get("nai")).toMatchObject({
			api: "novelai",
			maxRequestsPerMinute: 3,
		});
		const defaulted = text.replace("    maxRequestsPerMinute: 3\n", "");
		const defaultedNai = parseImagesConfig(defaulted, env).providers.get("nai");
		expect(defaultedNai?.api).toBe("novelai");
		if (defaultedNai?.api !== "novelai") throw new Error("期望 novelai 提供方");
		expect(defaultedNai.maxRequestsPerMinute).toBe(10);
		const comfy = configText().replace(
			"    apiKey: ${COMFY_KEY}",
			"    apiKey: ${COMFY_KEY}\n    maxRequestsPerMinute: 3",
		);
		expect(() => parseImagesConfig(comfy, env)).toThrow(
			/images\.yaml\.providers\.comfy\.maxRequestsPerMinute/,
		);
	});

	it("providers 为空时返回空配置", () => {
		expect(parseImagesConfig("providers: {}\n", env).providers.size).toBe(0);
	});

	it("未知根字段、未知 api 与未知 provider 字段都抛错并指出路径", () => {
		expect(() => parseImagesConfig("providers: {}\nextra: 1\n", env)).toThrow(
			/images\.yaml\.extra/,
		);
		const unknownApi = configText().replace("api: comfyui", "api: midjourney");
		expect(() => parseImagesConfig(unknownApi, env)).toThrow(
			/images\.yaml\.providers\.comfy\.api/,
		);
		const unknownField = configText().replace(
			"    apiKey: ${COMFY_KEY}",
			"    apiKey: ${COMFY_KEY}\n    secret: x",
		);
		expect(() => parseImagesConfig(unknownField, env)).toThrow(
			/images\.yaml\.providers\.comfy\.secret/,
		);
	});

	it("非法 URL 与非正数超时都抛错", () => {
		const badUrl = configText().replace("${COMFY_URL}", "not a url");
		expect(() => parseImagesConfig(badUrl, env)).toThrow(
			/images\.yaml\.providers\.comfy\.baseUrl/,
		);
		const ftpUrl = configText().replace("${COMFY_URL}", "ftp://127.0.0.1:8188");
		expect(() => parseImagesConfig(ftpUrl, env)).toThrow(
			/images\.yaml\.providers\.comfy\.baseUrl/,
		);
		const zeroTimeout = configText().replace(
			"    apiKey: ${COMFY_KEY}",
			"    apiKey: ${COMFY_KEY}\n    timeoutMs: 0",
		);
		expect(() => parseImagesConfig(zeroTimeout, env)).toThrow(
			/images\.yaml\.providers\.comfy\.timeoutMs/,
		);
		const zeroPoll = configText().replace(
			"    apiKey: ${COMFY_KEY}",
			"    apiKey: ${COMFY_KEY}\n    pollIntervalMs: -1",
		);
		expect(() => parseImagesConfig(zeroPoll, env)).toThrow(
			/images\.yaml\.providers\.comfy\.pollIntervalMs/,
		);
	});

	it("apiKey 不是环境变量引用或变量缺失时抛错", () => {
		const literal = configText().replace("${COMFY_KEY}", "secret-value");
		expect(() => parseImagesConfig(literal, env)).toThrow(
			/images\.yaml\.providers\.comfy\.apiKey/,
		);
		const missing = configText().replace("${COMFY_KEY}", "${NOT_SET}");
		expect(() => parseImagesConfig(missing, env)).toThrow(
			/images\.yaml\.providers\.comfy\.apiKey/,
		);
	});

	it("文件不存在时返回空配置", async () => {
		const dir = mkdtempSync(join(import.meta.dirname, ".tmp-images-"));
		onTestFinished(() => {
			rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
		});
		const config = await loadImagesConfig(join(dir, "images.yaml"), env);
		expect(config.providers.size).toBe(0);
	});
});
