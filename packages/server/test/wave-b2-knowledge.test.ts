import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ApiErrorResponse, KnowledgeView } from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-b2-knowledge-"));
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

async function postJson(
	origin: string,
	path: string,
	body: unknown,
): Promise<Response> {
	return fetch(`${origin}${path}`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});
}

async function getKnowledge(
	origin: string,
	who: string,
): Promise<KnowledgeView> {
	const res = await fetch(
		`${origin}/api/stories/s1/knowledge?who=${encodeURIComponent(who)}`,
	);
	expect(res.status).toBe(200);
	return (await res.json()) as KnowledgeView;
}

interface MemorySecretsView {
	readonly secrets: readonly {
		readonly id: string;
		readonly knowers: readonly string[];
		readonly mistakenBeliefs: Readonly<Record<string, string>>;
		readonly unlockWhen: string | null;
		readonly locked: boolean;
	}[];
}

async function getMemorySecrets(origin: string): Promise<MemorySecretsView> {
	const res = await fetch(`${origin}/api/stories/s1/memory`);
	expect(res.status).toBe(200);
	return (await res.json()) as MemorySecretsView;
}

function seedSecretStory(running: RunningServer): string {
	running.store.createStory({ id: "s1", title: "秘密知情编辑测试" });
	const zhou = running.store.upsertEntity({
		storyId: "s1",
		kind: "character",
		name: "周明灯",
		description: "戏院掌灯",
		source: "card",
	});
	const shen = running.store.upsertEntity({
		storyId: "s1",
		kind: "character",
		name: "沈晚照",
		description: "台柱",
		source: "card",
	});
	const floor1 = running.store.appendNode({
		storyId: "s1",
		parentId: null,
		role: "assistant",
		raw: "后台灯箱下暗藏铜钥匙。",
	});
	running.store.setHead("s1", floor1.id);
	running.store.insertMemoryEvents([
		{
			id: "ev-open",
			storyId: "s1",
			sourceNodeId: floor1.id,
			ordinal: 0,
			text: "周明灯与沈晚照都在后台灯箱旁。",
			participants: ["周明灯", "沈晚照"],
			importance: 0.5,
			epistemic: "public",
			knowers: ["周明灯", "沈晚照"],
		},
	]);
	running.store.upsertEntityProfile({
		storyId: "s1",
		entityId: zhou.id,
		roleInStory: "protagonist",
		summary: "掌灯人",
		publicProfile: "老练谨慎",
		deepProfile: "",
		secrets: [
			{
				id: "sec-key",
				fact: "铜钥匙其实由周明灯亲手藏在后台灯箱里。",
				knownBy: [zhou.id],
				mistakenBeliefs: {
					[shen.id]: "以为钥匙昨晚在化妆间被偷了",
				},
				unlockWhen: "有人打开灯箱夹层",
			},
		],
		habits: [],
	});
	return floor1.id;
}

describe("wave-b2 POST /api/stories/:id/memory/knowledge", () => {
	it("supports toggling knows, editing/clearing mistaken beliefs, locking, and restoring", async () => {
		const server = await startTestServer();
		seedSecretStory(server);

		// 1. Toggle knows=true for 沈晚照 (auto-clears her mistaken belief and preserves unlockWhen)
		const knowRes = await postJson(
			server.origin,
			"/api/stories/s1/memory/knowledge",
			{
				secretId: "sec-key",
				who: "沈晚照",
				knows: true,
			},
		);
		expect(knowRes.status).toBe(200);

		let shen = await getKnowledge(server.origin, "沈晚照");
		expect(shen.selected?.known.some((k) => k.id === "sec-key")).toBe(true);
		expect(shen.selected?.mistaken).toHaveLength(0);
		let mem = await getMemorySecrets(server.origin);
		expect(mem.secrets.find((s) => s.id === "sec-key")?.unlockWhen).toBe(
			"有人打开灯箱夹层",
		);
		expect(mem.secrets.find((s) => s.id === "sec-key")?.locked).toBe(true);

		// 2. Set mistaken belief for 周明灯 (removes him from knowers, keeps 沈晚照 intact)
		const beliefRes = await postJson(
			server.origin,
			"/api/stories/s1/memory/knowledge",
			{
				secretId: "sec-key",
				who: "周明灯",
				belief: "误以为钥匙掉进井里",
				locked: false,
			},
		);
		expect(beliefRes.status).toBe(200);

		let zhou = await getKnowledge(server.origin, "周明灯");
		shen = await getKnowledge(server.origin, "沈晚照");
		mem = await getMemorySecrets(server.origin);
		expect(zhou.selected?.known.some((k) => k.id === "sec-key")).toBe(false);
		expect(zhou.selected?.mistaken[0]?.belief).toBe("误以为钥匙掉进井里");
		expect(shen.selected?.known.some((k) => k.id === "sec-key")).toBe(true);
		expect(mem.secrets.find((s) => s.id === "sec-key")?.locked).toBe(false);

		// 3. Clear belief & lock boundary without overwriting knowers
		const clearBeliefRes = await postJson(
			server.origin,
			"/api/stories/s1/memory/knowledge",
			{
				secretId: "sec-key",
				who: "周明灯",
				belief: null,
				locked: true,
			},
		);
		expect(clearBeliefRes.status).toBe(200);
		zhou = await getKnowledge(server.origin, "周明灯");
		mem = await getMemorySecrets(server.origin);
		expect(zhou.selected?.mistaken).toHaveLength(0);
		expect(mem.secrets.find((s) => s.id === "sec-key")?.locked).toBe(true);

		// 4. Reset restores original ledger state
		const resetRes = await postJson(
			server.origin,
			"/api/stories/s1/memory/knowledge",
			{
				secretId: "sec-key",
				reset: true,
			},
		);
		expect(resetRes.status).toBe(200);
		zhou = await getKnowledge(server.origin, "周明灯");
		shen = await getKnowledge(server.origin, "沈晚照");
		expect(zhou.selected?.known.some((k) => k.id === "sec-key")).toBe(true);
		expect(shen.selected?.mistaken[0]?.belief).toBe(
			"以为钥匙昨晚在化妆间被偷了",
		);
	});

	it("validates unknown keys, missing who, and missing secretId cleanly", async () => {
		const server = await startTestServer();
		seedSecretStory(server);

		const badWho = await postJson(
			server.origin,
			"/api/stories/s1/memory/knowledge",
			{
				secretId: "sec-key",
				knows: true,
			},
		);
		expect(badWho.status).toBe(400);
		const badWhoBody = (await badWho.json()) as ApiErrorResponse;
		expect(badWhoBody.error.code).toBe("bad_request");

		const missingSecret = await postJson(
			server.origin,
			"/api/stories/s1/memory/knowledge",
			{
				secretId: "not-exists",
				who: "周明灯",
				knows: false,
			},
		);
		expect(missingSecret.status).toBe(404);
	});
});
