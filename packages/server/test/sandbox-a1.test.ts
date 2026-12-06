import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type {
	ImportStoryResult,
	SandboxTrustPublicAssetsResult,
	StorySandboxHostBootstrapView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-sandbox-a1-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startTestServer(): Promise<RunningServer> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>应用</title>",
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
	});
	onTestFinished(() => running.close());
	return running;
}

function gzipBase64(text: string): string {
	return gzipSync(Buffer.from(text, "utf8")).toString("base64");
}

describe("A1 服务端：卡片前端摘要、离线 Vue 资产与一键放行公共资源（I18）", () => {
	it("导入含 gzip 隐藏域名的角色卡返回 cardFrontend，一键信任只放行 media/cdn 且跳过 api 与高权限能力", async () => {
		const server = await startTestServer();
		const hiddenPayload = gzipBase64(
			'const s = "//cdn.example.invalid/vue.js"; const img = "https://example.com/bg.png"; const endpoint = "//api.example.invalid/v1/data";',
		);
		const cardJson = JSON.stringify({
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "星澜",
				first_mes: '<div class="intro">开场</div>',
				extensions: {
					tavern_helper: {
						scripts: [
							{
								id: "gz-script",
								name: "压缩界面",
								enabled: true,
								type: "script",
								info: "",
								button: {},
								data: {},
								content: `const payload = atob("${hiddenPayload}");`,
							},
						],
					},
				},
			},
		});

		const importRes = await fetch(`${server.origin}/api/stories/from-card`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				card: { format: "json", data: cardJson },
			}),
		});
		expect(importRes.status).toBe(201);
		const imported = (await importRes.json()) as ImportStoryResult;
		expect(imported.cardFrontend?.hasFrontend).toBe(true);
		expect(imported.cardFrontend?.sandboxEnabled).toBe(false);
		expect(imported.cardFrontend?.detectedDomainSuggestions).toEqual([
			{ domain: "api.example.invalid", suggestedGroup: "api" },
			{ domain: "cdn.example.invalid", suggestedGroup: "cdn" },
			{ domain: "example.com", suggestedGroup: "media" },
		]);

		const storyId = imported.story.id;
		const trustRes = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/trust-public-assets`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enableSandbox: true }),
			},
		);
		expect(trustRes.status).toBe(200);
		const trusted = (await trustRes.json()) as SandboxTrustPublicAssetsResult;
		expect(trusted.sandboxEnabled).toBe(true);
		expect(trusted.allowedMedia).toEqual(["example.com"]);
		expect(trusted.allowedCdn).toEqual(["cdn.example.invalid"]);
		expect(trusted.skippedApiDomains).toEqual(["api.example.invalid"]);
		expect(trusted.sandbox.allowedDomainGroups.media).toEqual(["example.com"]);
		expect(trusted.sandbox.allowedDomainGroups.cdn).toEqual([
			"cdn.example.invalid",
		]);
		expect(trusted.sandbox.allowedDomainGroups.api).toEqual([]);
		// I18：高权限桥能力绝不被一键信任自动授予
		expect(trusted.sandbox.grantedCapabilities).toEqual([]);

		// SSRF 地址必须被硬拒绝
		const ssrfRes = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/trust-public-assets`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ domains: ["127.0.0.1"] }),
			},
		);
		expect(ssrfRes.status).toBe(400);

		// 启用后故事级宿主返回离线 Vue 3 资产地址且可正常下载
		const hostRes = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/sandbox/host`,
		);
		expect(hostRes.status).toBe(200);
		const hostView = (await hostRes.json()) as StorySandboxHostBootstrapView;
		expect(hostView.enabled).toBe(true);
		const vueUrl = hostView.vendorAssetUrls?.vueJs;
		expect(typeof vueUrl).toBe("string");
		if (vueUrl) {
			const assetRes = await fetch(`${server.origin}${vueUrl}`);
			expect(assetRes.status).toBe(200);
			const text = await assetRes.text();
			expect(text).toContain("hasInjectionContext");
		}
	});
});
