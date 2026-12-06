import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type {
	ImportStoryResult,
	SandboxTrustPublicAssetsResult,
	StoryRenderView,
	StorySandboxHostBootstrapView,
	StorySandboxView,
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
		const yamlUrl = hostView.vendorAssetUrls?.yamlJs;
		expect(typeof yamlUrl).toBe("string");
		if (yamlUrl) {
			const yamlRes = await fetch(`${server.origin}${yamlUrl}`);
			expect(yamlRes.status).toBe(200);
			const yamlText = await yamlRes.text();
			expect(yamlText).toContain("parseDocument");
		}
	});

	it("纯直出 HTML 卡（无正则无脚本）含 fonts.googleapis.com 与非 api. 前缀 fetch 时正确分级并可渲染", async () => {
		const server = await startTestServer();
		const cardJson = JSON.stringify({
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "直出卡",
				first_mes:
					'<link rel="stylesheet" href="//fonts.googleapis.com/css2?family=Noto+Serif"><div class="panel"><img src="https://example.com/a.png"></div><script>fetch("https://example.org/save")</script>',
			},
		});
		const importRes = await fetch(`${server.origin}/api/stories/from-card`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ card: { format: "json", data: cardJson } }),
		});
		expect(importRes.status).toBe(201);
		const imported = (await importRes.json()) as ImportStoryResult;
		expect(imported.cardFrontend?.hasFrontend).toBe(true);
		expect(imported.cardFrontend?.detectedDomainSuggestions).toEqual([
			{ domain: "example.com", suggestedGroup: "media" },
			{ domain: "example.org", suggestedGroup: "api" },
			{ domain: "fonts.googleapis.com", suggestedGroup: "cdn" },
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
		expect(trusted.allowedMedia).toEqual(["example.com"]);
		expect(trusted.allowedCdn).toEqual(["fonts.googleapis.com"]);
		expect(trusted.skippedApiDomains).toEqual(["example.org"]);

		const pathRes = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(storyId)}/path`,
		);
		const pathData = (await pathRes.json()) as {
			readonly nodes: readonly { readonly id: string }[];
		};
		const firstNodeId = pathData.nodes[0]?.id;
		expect(typeof firstNodeId).toBe("string");
		if (firstNodeId) {
			const renderRes = await fetch(
				`${server.origin}/api/stories/${encodeURIComponent(storyId)}/render`,
				{
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ nodeIds: [firstNodeId] }),
				},
			);
			expect(renderRes.status).toBe(200);
			const rendered = (await renderRes.json()) as StoryRenderView;
			expect(rendered.floors[0]?.renderer).toBe("st-content-regex");
			expect(rendered.floors[0]?.html).toContain('<div class="panel">');
			expect(rendered.floors[0]?.html).not.toContain("&lt;div");
		}
	});

	it("未启用 compat.st-card-sandbox 时 GET /sandbox 仍返回 hasCardFrontend=true 与 sandboxEnabled=false，常规卡返回 false", async () => {
		const server = await startTestServer();
		const heavyCard = JSON.stringify({
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "未启用前端卡",
				first_mes:
					'<div class="hud"><img src="https://example.com/a.png"></div>',
				extensions: {
					tavern_helper: {
						scripts: [
							{
								id: "s1",
								name: "面板脚本",
								enabled: true,
								type: "script",
								info: "",
								button: {},
								data: {},
								content: 'console.log("hi");',
							},
						],
					},
				},
			},
		});
		const importHeavy = await fetch(`${server.origin}/api/stories/from-card`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ card: { format: "json", data: heavyCard } }),
		});
		expect(importHeavy.status).toBe(201);
		const heavyStoryId = ((await importHeavy.json()) as ImportStoryResult).story
			.id;

		const beforeEnable = (await (
			await fetch(
				`${server.origin}/api/stories/${encodeURIComponent(heavyStoryId)}/sandbox`,
			)
		).json()) as StorySandboxView;
		expect(beforeEnable.sandboxEnabled).toBe(false);
		expect(beforeEnable.hasCardFrontend).toBe(true);
		expect(beforeEnable.renderers).toEqual([]);
		expect(beforeEnable.detectedDomainSuggestions).toEqual([
			{ domain: "example.com", suggestedGroup: "media" },
		]);

		const enabledRes = await fetch(
			`${server.origin}/api/stories/${encodeURIComponent(heavyStoryId)}/sandbox/trust-public-assets`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ enableSandbox: true }),
			},
		);
		expect(enabledRes.status).toBe(200);
		const afterEnable = (await (
			await fetch(
				`${server.origin}/api/stories/${encodeURIComponent(heavyStoryId)}/sandbox`,
			)
		).json()) as StorySandboxView;
		expect(afterEnable.sandboxEnabled).toBe(true);
		expect(afterEnable.hasCardFrontend).toBe(true);
		expect(afterEnable.renderers.length).toBeGreaterThan(0);

		const plainCard = JSON.stringify({
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "常规纯文本卡",
				first_mes: "雾气漫过港口的木栈道。",
			},
		});
		const importPlain = await fetch(`${server.origin}/api/stories/from-card`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ card: { format: "json", data: plainCard } }),
		});
		expect(importPlain.status).toBe(201);
		const plainStoryId = ((await importPlain.json()) as ImportStoryResult).story
			.id;
		const plainSandbox = (await (
			await fetch(
				`${server.origin}/api/stories/${encodeURIComponent(plainStoryId)}/sandbox`,
			)
		).json()) as StorySandboxView;
		expect(plainSandbox.sandboxEnabled).toBe(false);
		expect(plainSandbox.hasCardFrontend).toBe(false);
		expect(plainSandbox.renderers).toEqual([]);
	});
});
