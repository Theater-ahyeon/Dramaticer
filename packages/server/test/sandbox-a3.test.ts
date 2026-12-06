import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	ImportStoryResult,
	StoryPath,
	StoryRenderView,
	StorySandboxHostBootstrapView,
	StorySandboxView,
	StoryView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-sandbox-a3-"));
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

describe("A3 单故事 allowDynamicEval 路由与全链路透传", () => {
	it("默认关闭；POST /sandbox/dynamic-eval 仅对目标故事生效并透传至 sandboxView/host/render", async () => {
		const server = await startTestServer();
		const baseUrl = server.origin;

		const card = {
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "测试角色",
				description: "验证单故事 allowDynamicEval",
				first_mes: '<div class="card-box">第一楼内容</div>',
				extensions: {
					tavern_helper: {
						scripts: [
							{
								id: "script-a3",
								name: "宿主脚本",
								enabled: true,
								type: "script",
								info: "",
								button: {},
								data: {},
								content: 'window.__a3 = "ok";',
							},
						],
					},
				},
			},
		};
		const importRes = await fetch(`${baseUrl}/api/stories/from-card`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				card: { format: "json", data: JSON.stringify(card) },
			}),
		});
		expect(importRes.status).toBe(201);
		const imported = (await importRes.json()) as ImportStoryResult;
		const s1 = imported.story.id;

		const createS2 = await fetch(`${baseUrl}/api/stories`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ title: "故事二" }),
		});
		expect(createS2.status).toBe(201);
		const s2 = ((await createS2.json()) as StoryView).id;

		const enablePluginRes = await fetch(
			`${baseUrl}/api/stories/${s1}/plugins`,
			{
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ switches: { "compat.st-card-sandbox": true } }),
			},
		);
		expect(enablePluginRes.status).toBe(200);

		const pathRes = await fetch(`${baseUrl}/api/stories/${s1}/path`);
		const path = (await pathRes.json()) as StoryPath;
		const assistantNode = path.nodes.find((n) => n.role === "assistant");
		expect(assistantNode).toBeDefined();

		// 1) 默认关闭
		const initRes = await fetch(`${baseUrl}/api/stories/${s1}/sandbox`);
		expect(initRes.status).toBe(200);
		const initView = (await initRes.json()) as StorySandboxView;
		expect(initView.allowDynamicEval).toBe(false);

		const initHostRes = await fetch(
			`${baseUrl}/api/stories/${s1}/sandbox/host`,
		);
		expect(initHostRes.status).toBe(200);
		const initHost =
			(await initHostRes.json()) as StorySandboxHostBootstrapView;
		expect(initHost.allowDynamicEval).toBe(false);

		const initRenderRes = await fetch(`${baseUrl}/api/stories/${s1}/render`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ nodeIds: [assistantNode?.id ?? ""] }),
		});
		expect(initRenderRes.status).toBe(200);
		const initRender = (await initRenderRes.json()) as StoryRenderView;
		expect(initRender.floors[0]?.allowDynamicEval).toBeUndefined();

		// 2) 非法参数返回 400
		const badRes = await fetch(
			`${baseUrl}/api/stories/${s1}/sandbox/dynamic-eval`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ allowDynamicEval: "yes" }),
			},
		);
		expect(badRes.status).toBe(400);

		// 3) 仅开启 s1，s2 保持默认 false
		const enableRes = await fetch(
			`${baseUrl}/api/stories/${s1}/sandbox/dynamic-eval`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ allowDynamicEval: true }),
			},
		);
		expect(enableRes.status).toBe(200);
		const enabledView = (await enableRes.json()) as StorySandboxView;
		expect(enabledView.allowDynamicEval).toBe(true);

		const s2Res = await fetch(`${baseUrl}/api/stories/${s2}/sandbox`);
		const s2View = (await s2Res.json()) as StorySandboxView;
		expect(s2View.allowDynamicEval).toBe(false);

		const enabledHostRes = await fetch(
			`${baseUrl}/api/stories/${s1}/sandbox/host`,
		);
		const enabledHost =
			(await enabledHostRes.json()) as StorySandboxHostBootstrapView;
		expect(enabledHost.allowDynamicEval).toBe(true);

		const enabledRenderRes = await fetch(
			`${baseUrl}/api/stories/${s1}/render`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ nodeIds: [assistantNode?.id ?? ""] }),
			},
		);
		const enabledRender = (await enabledRenderRes.json()) as StoryRenderView;
		expect(enabledRender.floors[0]?.allowDynamicEval).toBe(true);

		// 4) 再次关闭后恢复 false
		const disableRes = await fetch(
			`${baseUrl}/api/stories/${s1}/sandbox/dynamic-eval`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ allowDynamicEval: false }),
			},
		);
		expect(disableRes.status).toBe(200);
		const disabledView = (await disableRes.json()) as StorySandboxView;
		expect(disabledView.allowDynamicEval).toBe(false);
	});
});
