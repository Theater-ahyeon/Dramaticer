import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	CodexAxiomResult,
	CodexDeleteResult,
	CodexMigrateLoreResult,
	CodexProfileResult,
	CodexRelationResult,
	CodexThreadResult,
	StoryPluginsView,
	WorldCodexView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-codex-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function openServer(): Promise<RunningServer> {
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
	});
	onTestFinished(() => running.close());
	return running;
}

async function jsonReq<T>(
	origin: string,
	method: string,
	path: string,
	body?: unknown,
): Promise<{ status: number; data: T }> {
	const response = await fetch(`${origin}${path}`, {
		method,
		...(body === undefined
			? {}
			: {
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				}),
	});
	return { status: response.status, data: (await response.json()) as T };
}

describe("世界图谱与插件视图服务端接口", () => {
	it("完整支撑 /api/stories/:id/codex* CRUD、校验、迁移与 codexRevision 递进", async () => {
		const running = await openServer();
		const created = await jsonReq<{ id: string }>(
			running.origin,
			"POST",
			"/api/stories",
			{ id: "s-codex", title: "图谱故事" },
		);
		expect(created.status).toBe(201);

		const initial = await jsonReq<WorldCodexView>(
			running.origin,
			"GET",
			"/api/stories/s-codex/codex",
		);
		expect(initial.status).toBe(200);
		expect(initial.data.worldCodexEnabled).toBe(true);
		expect(initial.data.codexRevision).toBe(0);

		const ax = await jsonReq<CodexAxiomResult>(
			running.origin,
			"POST",
			"/api/stories/s-codex/codex/axioms",
			{ title: "守则", content: "黎明前不可点灯" },
		);
		expect(ax.status).toBe(201);
		expect(ax.data.codexRevision).toBe(1);

		const axUpdated = await jsonReq<CodexAxiomResult>(
			running.origin,
			"PUT",
			`/api/stories/s-codex/codex/axioms/${encodeURIComponent(ax.data.axiom.id)}`,
			{ title: "守则", content: "黎明前不可点灯", enabled: false },
		);
		expect(axUpdated.status).toBe(200);
		expect(axUpdated.data.axiom.enabled).toBe(false);

		const ent1 = await jsonReq<CodexProfileResult>(
			running.origin,
			"POST",
			"/api/stories/s-codex/codex/entities",
			{
				name: "林雪",
				kind: "character",
				roleInStory: "protagonist",
				summary: "守夜人",
				publicProfile: "手持防风灯",
				secrets: [
					{
						id: "sec-1",
						fact: "灯油里混了松香",
						knownBy: ["林雪"],
						mistakenBeliefs: { 阿宁: "以为只是普通煤油" },
					},
				],
			},
		);
		expect(ent1.status).toBe(201);
		expect(ent1.data.profile.roleInStory).toBe("protagonist");

		const ent2 = await jsonReq<CodexProfileResult>(
			running.origin,
			"POST",
			"/api/stories/s-codex/codex/entities",
			{
				name: "阿宁",
				kind: "character",
				roleInStory: "main",
				summary: "邮差",
			},
		);
		expect(ent2.status).toBe(201);

		const rel = await jsonReq<CodexRelationResult>(
			running.origin,
			"POST",
			"/api/stories/s-codex/codex/relations",
			{
				sourceEntityId: ent1.data.profile.entityId,
				relationType: "搭档",
				targetEntityId: ent2.data.profile.entityId,
				note: "雨夜共守门厅",
			},
		);
		expect(rel.status).toBe(201);
		expect(rel.data.relation.sourceName).toBe("林雪");
		expect(rel.data.relation.targetName).toBe("阿宁");

		const thr = await jsonReq<CodexThreadResult>(
			running.origin,
			"POST",
			"/api/stories/s-codex/codex/threads",
			{
				title: "阁楼传来的敲击声",
				status: "open",
				entityIds: [ent1.data.profile.entityId],
			},
		);
		expect(thr.status).toBe(201);

		const thrUpdated = await jsonReq<CodexThreadResult>(
			running.origin,
			"PUT",
			`/api/stories/s-codex/codex/threads/${encodeURIComponent(thr.data.thread.id)}`,
			{ title: "阁楼传来的敲击声", status: "resolved" },
		);
		expect(thrUpdated.status).toBe(200);
		expect(thrUpdated.data.thread.status).toBe("resolved");

		const full = await jsonReq<WorldCodexView>(
			running.origin,
			"GET",
			"/api/stories/s-codex/codex",
		);
		expect(full.data.hasNativeProfiles).toBe(true);
		expect(full.data.axioms).toHaveLength(1);
		expect(full.data.profiles).toHaveLength(2);
		expect(full.data.relations).toHaveLength(1);
		expect(full.data.threads).toHaveLength(1);

		const badRole = await jsonReq<{ error: { code: string } }>(
			running.origin,
			"PUT",
			`/api/stories/s-codex/codex/entities/${encodeURIComponent(ent1.data.profile.entityId)}/profile`,
			{ roleInStory: "invalid-role" },
		);
		expect(badRole.status).toBe(400);

		const delAx = await jsonReq<CodexDeleteResult>(
			running.origin,
			"DELETE",
			`/api/stories/s-codex/codex/axioms/${encodeURIComponent(ax.data.axiom.id)}`,
		);
		expect(delAx.status).toBe(200);

		const delRel = await jsonReq<CodexDeleteResult>(
			running.origin,
			"DELETE",
			`/api/stories/s-codex/codex/relations/${encodeURIComponent(rel.data.relation.id)}`,
		);
		expect(delRel.status).toBe(200);

		const delThr = await jsonReq<CodexDeleteResult>(
			running.origin,
			"DELETE",
			`/api/stories/s-codex/codex/threads/${encodeURIComponent(thr.data.thread.id)}`,
		);
		expect(delThr.status).toBe(200);

		const migrate = await jsonReq<CodexMigrateLoreResult>(
			running.origin,
			"POST",
			"/api/stories/s-codex/codex/migrate-lore",
		);
		expect(migrate.status).toBe(200);
		expect(migrate.data.codexRevision).toBe(delThr.data.codexRevision);
	});

	it("GET /api/stories/:id/plugins 在未写子选项时从 story_settings.gapPassEnabled 回填默认值", async () => {
		const running = await openServer();
		await jsonReq(running.origin, "POST", "/api/stories", {
			id: "s-plugins",
			title: "插件回填",
		});

		const updatedSettings = await jsonReq(
			running.origin,
			"PUT",
			"/api/stories/s-plugins/settings",
			{ gapPassEnabled: false },
		);
		expect(updatedSettings.status).toBe(200);

		const view = await jsonReq<StoryPluginsView>(
			running.origin,
			"GET",
			"/api/stories/s-plugins/plugins",
		);
		expect(view.status).toBe(200);
		expect(view.data.options["native.memory-scene"]?.gapPassEnabled).toBe(
			false,
		);
	});
});
