import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	recordSandboxRejection,
	recordStorySandboxDetectedDomains,
	writeImportAuditWarnings,
} from "@dramaticer/core";
import type {
	StoryCompatDiagnosticView,
	StoryPluginsView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-w1-m2-diag-"));
	onTestFinished(() =>
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 6,
			retryDelay: 50,
		}),
	);
	return dir;
}

async function fetchJson<T>(
	url: string,
	init?: RequestInit,
): Promise<{ status: number; body: T }> {
	const res = await fetch(url, init);
	const body = (await res.json()) as T;
	return { status: res.status, body };
}

describe("W1-M2 故事三层诊断与 Cordis 档位热切换路由", () => {
	it("无渠道时返回 tier3_blocked，配置渠道并识别卡片前端资产后返回 tier2_limited，清理后返回 tier1_ok", async () => {
		const dir = tempDir();
		const channelsPath = join(dir, "channels.yaml");
		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			channels: { path: channelsPath, env: { MOCK_DIAG_KEY: "sk-mock" } },
			log: () => {},
		});
		onTestFinished(() => running.close());

		const story = running.store.createStory({
			id: "story-diag-1",
			title: "合成诊断测试卡",
		});

		// 1. 未配置模型渠道：tier3_blocked + configure-channel 提示
		const resBlocked = await fetchJson<StoryCompatDiagnosticView>(
			`${running.origin}/api/stories/${story.id}/diagnostics`,
		);
		expect(resBlocked.status).toBe(200);
		expect(resBlocked.body.tier).toBe("tier3_blocked");
		expect(resBlocked.body.channelsConfigured).toBe(false);
		expect(resBlocked.body.summaryLines).toHaveLength(3);
		expect(
			resBlocked.body.actionHints.some((h) => h.kind === "configure-channel"),
		).toBe(true);

		// 2. 写入有效合成模型渠道（不连接外网），此时无前端资产 -> tier1_ok
		writeFileSync(
			channelsPath,
			[
				"channels:",
				"  mock-ch:",
				"    api: openai-completions",
				"    baseUrl: http://127.0.0.1:19999/v1",
				"    apiKey: ${MOCK_DIAG_KEY}",
				"    timeoutMs: 15000",
				"    maxRetries: 0",
				"models:",
				"  mock-writer:",
				"    id: mock-model",
				"    contextWindow: 32768",
				"    maxTokens: 1024",
				"    reasoning: false",
				"    channels: [mock-ch]",
				"roles:",
				"  writer: mock-writer",
			].join("\n"),
			"utf8",
		);
		const resClean = await fetchJson<StoryCompatDiagnosticView>(
			`${running.origin}/api/stories/${story.id}/diagnostics`,
		);
		expect(resClean.status).toBe(200);
		expect(resClean.body.channelsConfigured).toBe(true);
		expect(resClean.body.tier).toBe("tier1_ok");
		expect(resClean.body.currentProfileId).toBe("next-gen-native");

		// 3. 注入卡片前端脚本、待放行公共域名与 xiaobaix 非阻塞告警 -> tier2_limited + 建议 st-full-compat / native-brain-st-ui
		running.store.setStoryValue(story.id, "st.compat.cardUi", {
			version: 1,
			characterName: "合成诊断测试卡",
			regexEnabled: true,
			helperEnabled: true,
			scripts: [{ id: "s1", name: "status-bar", content: "getVariables()" }],
			regexes: [],
		});
		recordStorySandboxDetectedDomains(running.store, story.id, [
			"cdn.example.org",
		]);
		writeImportAuditWarnings(running.store, story.id, [
			{
				code: "xiaobaix-tasks-not-executed",
				severity: "warning",
				title: "检测到定时任务扩展（仅记录不执行）",
				message: "定时任务扩展已标记为暂不支持",
				itemNames: ["daily-tick"],
			},
		]);

		const resLimited = await fetchJson<StoryCompatDiagnosticView>(
			`${running.origin}/api/stories/${story.id}/diagnostics`,
		);
		expect(resLimited.status, JSON.stringify(resLimited.body)).toBe(200);
		expect(resLimited.body.tier).toBe("tier2_limited");
		expect(resLimited.body.hasCardFrontend).toBe(true);
		expect(resLimited.body.recommendedProfileId).toBe("native-brain-st-ui");
		expect(resLimited.body.pendingPublicDomains).toContain("cdn.example.org");
		expect(
			resLimited.body.unsupportedItems.some(
				(i) => i.code === "xiaobaix-tasks-not-executed",
			),
		).toBe(true);
		expect(
			resLimited.body.actionHints.some((h) => h.kind === "trust-public-assets"),
		).toBe(true);

		// 4. 注入越权沙箱拒绝 -> tier3_blocked + authorize-sandbox 提示
		recordSandboxRejection(running.store, {
			storyId: story.id,
			nodeId: null,
			renderer: "status-bar",
			kind: "bridge",
			target: "writeState",
			reason: "未授予 writeState 写权限",
		});
		const resSandboxBlocked = await fetchJson<StoryCompatDiagnosticView>(
			`${running.origin}/api/stories/${story.id}/diagnostics`,
		);
		expect(resSandboxBlocked.status).toBe(200);
		expect(resSandboxBlocked.body.tier).toBe("tier3_blocked");
		expect(resSandboxBlocked.body.missingCapabilities).toContain("writeState");
		expect(
			resSandboxBlocked.body.actionHints.some(
				(h) => h.kind === "authorize-sandbox" && h.capability === "writeState",
			),
		).toBe(true);
	});

	it("支持无需重新导入的一键热切换 Cordis 档位，并递增 scopeRevision", async () => {
		const dir = tempDir();
		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => {},
		});
		onTestFinished(() => running.close());

		const story = running.store.createStory({
			id: "story-switch-1",
			title: "热切换测试卡",
		});
		const openingNode = running.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "原始开场楼层不可被切换档位破坏。",
		});

		const initial = await fetchJson<StoryCompatDiagnosticView>(
			`${running.origin}/api/stories/${story.id}/diagnostics`,
		);
		const r0 = initial.body.scopeRevision;

		const sw1 = await fetchJson<StoryCompatDiagnosticView>(
			`${running.origin}/api/stories/${story.id}/diagnostics/profile`,
			{
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ profileId: "native-brain-st-ui" }),
			},
		);
		expect(sw1.status).toBe(200);
		expect(sw1.body.currentProfileId).toBe("native-brain-st-ui");
		expect(sw1.body.rawCordisProfileId).toBe("native-brain-card-ui");
		expect(sw1.body.scopeRevision).toBeGreaterThan(r0);

		const sw2 = await fetchJson<StoryCompatDiagnosticView>(
			`${running.origin}/api/stories/${story.id}/diagnostics/profile`,
			{
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ profileId: "st-full-compat" }),
			},
		);
		expect(sw2.status).toBe(200);
		expect(sw2.body.currentProfileId).toBe("st-full-compat");
		expect(sw2.body.rawCordisProfileId).toBe("full-st-verbatim");
		expect(sw2.body.scopeRevision).toBeGreaterThan(sw1.body.scopeRevision);

		// 切回原生模式且楼层原文完好无损（I4）
		const sw3 = await fetchJson<StoryCompatDiagnosticView>(
			`${running.origin}/api/stories/${story.id}/diagnostics/profile`,
			{
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ profileId: "next-gen-native" }),
			},
		);
		expect(sw3.status).toBe(200);
		expect(sw3.body.currentProfileId).toBe("next-gen-native");
		expect(sw3.body.rawCordisProfileId).toBe("next-gen-native");
		const preserved = running.store.getNode(openingNode.id);
		expect(preserved?.raw).toBe("原始开场楼层不可被切换档位破坏。");

		// 非法 profileId 返回 400
		const bad = await fetchJson<{ error: string }>(
			`${running.origin}/api/stories/${story.id}/diagnostics/profile`,
			{
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ profileId: "invalid-mode" }),
			},
		);
		expect(bad.status).toBe(400);
	});

	it("切档响应的 resolvedPlugins 与同版本 /plugins 各 id、enabled 一致且不改其他故事", async () => {
		const dir = tempDir();
		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => {},
		});
		onTestFinished(() => running.close());

		const storyA = running.store.createStory({
			id: "story-resolved-a",
			title: "切档对照 A",
		});
		const storyB = running.store.createStory({
			id: "story-resolved-b",
			title: "保持原档 B",
		});
		const compareResolvedPlugins = (
			diagnostic: StoryCompatDiagnosticView,
			plugins: StoryPluginsView,
		): void => {
			expect(diagnostic.resolvedPlugins).toBeDefined();
			expect(plugins.scopeRevision).toBe(diagnostic.scopeRevision);
			const fromDiagnostic = [...(diagnostic.resolvedPlugins ?? [])]
				.map(({ id, enabled }) => ({ id, enabled }))
				.sort((left, right) => left.id.localeCompare(right.id));
			const fromPlugins = plugins.plugins
				.map(({ id, enabled }) => ({ id, enabled }))
				.sort((left, right) => left.id.localeCompare(right.id));
			expect(fromDiagnostic).toEqual(fromPlugins);
		};

		const beforeB = await fetchJson<StoryCompatDiagnosticView>(
			`${running.origin}/api/stories/${storyB.id}/diagnostics`,
		);
		const beforeBPlugins = await fetchJson<StoryPluginsView>(
			`${running.origin}/api/stories/${storyB.id}/plugins`,
		);
		expect(beforeB.status).toBe(200);
		expect(beforeBPlugins.status).toBe(200);
		compareResolvedPlugins(beforeB.body, beforeBPlugins.body);

		const full = await fetchJson<StoryCompatDiagnosticView>(
			`${running.origin}/api/stories/${storyA.id}/diagnostics/profile`,
			{
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ profileId: "st-full-compat" }),
			},
		);
		expect(full.status).toBe(200);
		const fullPlugins = await fetchJson<StoryPluginsView>(
			`${running.origin}/api/stories/${storyA.id}/plugins`,
		);
		expect(fullPlugins.status).toBe(200);
		compareResolvedPlugins(full.body, fullPlugins.body);
		expect(
			full.body.resolvedPlugins?.find(
				(plugin) => plugin.id === "compat.st-card-sandbox",
			)?.enabled,
		).toBe(true);

		const native = await fetchJson<StoryCompatDiagnosticView>(
			`${running.origin}/api/stories/${storyA.id}/diagnostics/profile`,
			{
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ profileId: "next-gen-native" }),
			},
		);
		expect(native.status).toBe(200);
		const nativePlugins = await fetchJson<StoryPluginsView>(
			`${running.origin}/api/stories/${storyA.id}/plugins`,
		);
		expect(nativePlugins.status).toBe(200);
		compareResolvedPlugins(native.body, nativePlugins.body);
		expect(
			native.body.resolvedPlugins?.find(
				(plugin) => plugin.id === "compat.st-card-sandbox",
			)?.enabled,
		).toBe(false);

		const afterB = await fetchJson<StoryCompatDiagnosticView>(
			`${running.origin}/api/stories/${storyB.id}/diagnostics`,
		);
		const afterBPlugins = await fetchJson<StoryPluginsView>(
			`${running.origin}/api/stories/${storyB.id}/plugins`,
		);
		expect(afterB.status).toBe(200);
		expect(afterBPlugins.status).toBe(200);
		expect(afterB.body.scopeRevision).toBe(beforeB.body.scopeRevision);
		expect(afterB.body.resolvedPlugins).toEqual(beforeB.body.resolvedPlugins);
		expect(afterBPlugins.body).toEqual(beforeBPlugins.body);
	});
});
