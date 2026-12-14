import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ApiErrorResponse, StoryPluginsView } from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-safe-mode-plugins-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startTestServer(logs: string[]): Promise<RunningServer> {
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
		log: (line) => logs.push(line),
	});
	onTestFinished(() => running.close());
	return running;
}

async function jsonRequest(
	origin: string,
	method: string,
	path: string,
	body?: unknown,
): Promise<Response> {
	return fetch(`${origin}${path}`, {
		method,
		headers: { "Content-Type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

async function readPlugins(
	origin: string,
	storyId: string,
): Promise<StoryPluginsView> {
	const response = await jsonRequest(
		origin,
		"GET",
		`/api/stories/${storyId}/plugins`,
	);
	expect(response.status).toBe(200);
	return (await response.json()) as StoryPluginsView;
}

function useSafeMode(value: string): void {
	vi.stubEnv("DRAMATICER_SAFE_MODE", value);
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
}

describe("服务端安全模式下的故事插件覆写", () => {
	it("拒绝故事级开关重新启用插件并记录日志", async () => {
		useSafeMode("1");
		const logs: string[] = [];
		const { origin, store } = await startTestServer(logs);
		store.createStory({ id: "s-safe-switch", title: "安全模式开关" });

		const response = await jsonRequest(
			origin,
			"PUT",
			"/api/stories/s-safe-switch/plugins",
			{ switches: { "compat.st-card-sandbox": true } },
		);
		expect(response.status).toBe(403);
		const body = (await response.json()) as ApiErrorResponse;
		expect(body.error.code).toBe("forbidden");
		expect(body.error.message).toContain("安全模式");

		const view = await readPlugins(origin, "s-safe-switch");
		expect(view.scopeRevision).toBe(0);
		expect(
			view.plugins.find((plugin) => plugin.id === "compat.st-card-sandbox")
				?.enabled,
		).toBe(false);
		expect(
			logs.some(
				(line) =>
					line.includes("安全模式") && line.includes("compat.st-card-sandbox"),
			),
		).toBe(true);
	});

	it("拒绝故事级组合切换重新启用插件", async () => {
		useSafeMode("1");
		const logs: string[] = [];
		const { origin, store } = await startTestServer(logs);
		store.createStory({ id: "s-safe-profile", title: "安全模式组合" });

		const response = await jsonRequest(
			origin,
			"PUT",
			"/api/stories/s-safe-profile/plugins",
			{ profileId: "native-brain-card-ui" },
		);
		expect(response.status).toBe(403);
		const body = (await response.json()) as ApiErrorResponse;
		expect(body.error.code).toBe("forbidden");

		const view = await readPlugins(origin, "s-safe-profile");
		expect(view.profileId).toBe("next-gen-native");
		expect(view.scopeRevision).toBe(0);
		expect(
			view.plugins.find((plugin) => plugin.id === "compat.st-card-sandbox")
				?.enabled,
		).toBe(false);
		expect(logs.some((line) => line.includes("安全模式"))).toBe(true);
	});

	it("沙箱一键信任接口不能绕过安全模式启用插件", async () => {
		useSafeMode("1");
		const logs: string[] = [];
		const { origin, store } = await startTestServer(logs);
		store.createStory({ id: "s-safe-sandbox", title: "安全模式沙箱" });

		const response = await jsonRequest(
			origin,
			"POST",
			"/api/stories/s-safe-sandbox/sandbox/trust-public-assets",
			{ enableSandbox: true },
		);
		expect(response.status).toBe(403);
		const view = await readPlugins(origin, "s-safe-sandbox");
		expect(
			view.plugins.find((plugin) => plugin.id === "compat.st-card-sandbox")
				?.enabled,
		).toBe(false);
		expect(logs.some((line) => line.includes("安全模式"))).toBe(true);
	});

	it("安全模式仍允许关闭插件和只关闭插件的组合切换", async () => {
		useSafeMode("1");
		const { origin, store } = await startTestServer([]);
		store.createStory({ id: "s-safe-disable", title: "安全模式关闭" });

		const disableResponse = await jsonRequest(
			origin,
			"PUT",
			"/api/stories/s-safe-disable/plugins",
			{ switches: { "native.memory-scene": false } },
		);
		expect(disableResponse.status).toBe(200);
		const disabled = (await disableResponse.json()) as StoryPluginsView;
		expect(
			disabled.plugins.find((plugin) => plugin.id === "native.memory-scene")
				?.enabled,
		).toBe(false);

		const profileResponse = await jsonRequest(
			origin,
			"PUT",
			"/api/stories/s-safe-disable/plugins",
			{ profileId: "minimalist-pure-write" },
		);
		expect(profileResponse.status).toBe(200);
		const profileView = (await profileResponse.json()) as StoryPluginsView;
		expect(profileView.profileId).toBe("minimalist-pure-write");
		expect(
			profileView.plugins.find((plugin) => plugin.id === "native.memory-scene")
				?.enabled,
		).toBe(false);
	});

	it("非安全模式保留故事级插件启用行为", async () => {
		useSafeMode("0");
		const { origin, store } = await startTestServer([]);
		store.createStory({ id: "s-normal", title: "普通模式" });

		const response = await jsonRequest(
			origin,
			"PUT",
			"/api/stories/s-normal/plugins",
			{ switches: { "compat.st-card-sandbox": true } },
		);
		expect(response.status).toBe(200);
		const view = (await response.json()) as StoryPluginsView;
		expect(view.scopeRevision).toBe(1);
		expect(
			view.plugins.find((plugin) => plugin.id === "compat.st-card-sandbox")
				?.enabled,
		).toBe(true);
	});
});
