import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { scanTemplateForI2Poison, unzipEntriesSync } from "@dramaticer/core";
import type {
	DeleteStoryCastMemberResponse,
	DiagnosticsBundleView,
	NextGroupChatSpeakerResponse,
	StoryCastMembersResponse,
	UpsertStoryCastMemberResponse,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-w3-moat-routes-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startTestServer(): Promise<RunningServer> {
	const dir = tempDir();
	const webRoot = join(dir, "web");
	const mediaDir = join(dir, "media");
	mkdirSync(webRoot, { recursive: true });
	mkdirSync(mediaDir, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>Dramaticer</title>",
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		mediaDir,
		webRoot,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
	});
	onTestFinished(() => running.close());
	return running;
}

async function reqJson(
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

describe("W3-B 服务端护城河路由（群聊演职员、轻量热备、脱敏诊断包、模板导出与 Wiki-Diff 自动加锁）", () => {
	it("群聊演职员 CRUD 与 next-speaker 路由", async () => {
		const server = await startTestServer();
		const story = server.store.createStory({ title: "群聊路由测试" });
		const p1 = server.store.createCharacterProfile({
			id: "cast-p1",
			name: "林晚",
			format: "dramaticer",
			payloadJson: "{}",
		});
		const p2 = server.store.createCharacterProfile({
			id: "cast-p2",
			name: "陈墨",
			format: "dramaticer",
			payloadJson: "{}",
		});
		const e1 = server.store.upsertEntity({
			storyId: story.id,
			kind: "character",
			name: "林晚",
			source: "card",
		});

		const putRes = await reqJson(
			server.origin,
			"PUT",
			`/api/stories/${story.id}/cast`,
			{
				profileId: p1.id,
				entityId: e1.id,
				talkativeness: 0.9,
				sortOrder: 0,
				triggerKeywords: ["灯塔"],
			},
		);
		expect(putRes.status).toBe(200);
		const putBody = (await putRes.json()) as UpsertStoryCastMemberResponse;
		expect(putBody.member.profileId).toBe(p1.id);
		expect(putBody.member.entityId).toBe(e1.id);

		const putRes2 = await reqJson(
			server.origin,
			"PUT",
			`/api/stories/${story.id}/cast/${p2.id}`,
			{ talkativeness: 0.4, sortOrder: 1 },
		);
		expect(putRes2.status).toBe(200);

		const listRes = await fetch(
			`${server.origin}/api/stories/${story.id}/cast`,
		);
		expect(listRes.status).toBe(200);
		const listBody = (await listRes.json()) as StoryCastMembersResponse;
		expect(listBody.members).toHaveLength(2);

		const nextRes = await reqJson(
			server.origin,
			"POST",
			`/api/stories/${story.id}/cast/next-speaker`,
			{ strategy: "natural", recentText: "远处灯塔亮起了微光。" },
		);
		expect(nextRes.status).toBe(200);
		const nextBody = (await nextRes.json()) as NextGroupChatSpeakerResponse;
		expect(nextBody.member.profileId).toBe(p1.id);
		expect(nextBody.promptCacheKey).toBe(`${story.id}:${p1.id}`);

		const delRes = await fetch(
			`${server.origin}/api/stories/${story.id}/cast/${p2.id}`,
			{ method: "DELETE" },
		);
		expect(delRes.status).toBe(200);
		const delBody = (await delRes.json()) as DeleteStoryCastMemberResponse;
		expect(delBody.deleted).toBe(true);
	});

	it("GET /api/backup/light 仅导出 sqlite-table-classification.json 中的 fact 表，排除 derived/diagnostic", async () => {
		const server = await startTestServer();
		const story = server.store.createStory({ title: "轻量热备验证" });
		const n1 = server.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "user",
			raw: "事实表应完整保留。",
		});
		server.store.setHead(story.id, n1.id);

		const classificationPath = resolve(
			import.meta.dirname,
			"../../../scripts/sqlite-table-classification.json",
		);
		const classificationJson = JSON.parse(
			readFileSync(classificationPath, "utf8"),
		) as {
			readonly SQLITE_TABLE_CLASSIFICATION: Record<string, string>;
		};

		const zipRes = await fetch(`${server.origin}/api/backup/light`);
		expect(zipRes.status).toBe(200);
		expect(zipRes.headers.get("content-type")).toContain("application/zip");
		const zipBuf = new Uint8Array(await zipRes.arrayBuffer());
		const entries = unzipEntriesSync(zipBuf);
		const decoder = new TextDecoder("utf-8");
		expect(entries["manifest.json"]).toBeDefined();
		expect(entries["facts.json"]).toBeDefined();

		const manifest = JSON.parse(decoder.decode(entries["manifest.json"])) as {
			readonly format: string;
			readonly includedTables: readonly string[];
			readonly excludedDerivedTables: readonly string[];
			readonly excludedDiagnosticTables: readonly string[];
		};
		const facts = JSON.parse(decoder.decode(entries["facts.json"])) as Record<
			string,
			readonly Record<string, unknown>[]
		>;

		expect(manifest.format).toBe("dramaticer-light-backup");
		expect(manifest.includedTables.length).toBeGreaterThan(20);
		for (const table of manifest.includedTables) {
			expect(classificationJson.SQLITE_TABLE_CLASSIFICATION[table]).toBe(
				"fact",
			);
		}
		for (const forbidden of [
			"chunks",
			"chunks_fts",
			"state_snapshots",
			"context_packs",
			"traces",
			"background_jobs",
		]) {
			expect(manifest.includedTables).not.toContain(forbidden);
			expect(facts[forbidden]).toBeUndefined();
		}
		expect(facts.stories?.some((row) => row.id === story.id)).toBe(true);
		expect(facts.nodes?.some((row) => row.id === n1.id)).toBe(true);
	});

	it("GET /api/diagnostics/bundle 返回脱敏诊断包（含健康计数、Trace 摘要、活跃插件，0 敏感泄漏）", async () => {
		const server = await startTestServer();
		const PRIVATE_PROSE = "绝密私聊正文-DIAG-PROSE-771";
		const POISON_KEY = "sk-diag-secret-998877";
		const PRIVATE_DIR = ["eval", "private"].join("-");
		const story = server.store.createStory({
			title: `私人故事 ${POISON_KEY}`,
		});
		const n1 = server.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: `${PRIVATE_PROSE} C:\\Users\\alice\\.env ${PRIVATE_DIR}/a.json`,
		});
		server.store.setHead(story.id, n1.id);

		const res = await fetch(`${server.origin}/api/diagnostics/bundle`);
		expect(res.status).toBe(200);
		const rawText = await res.text();
		const bundle = JSON.parse(rawText) as DiagnosticsBundleView;

		expect(bundle.format).toBe("dramaticer-diagnostics-bundle");
		expect(bundle.sanitized).toBe(true);
		expect(bundle.app.schemaVersion).toBeGreaterThanOrEqual(107);
		expect(bundle.healthCounts).toBeDefined();
		expect(Array.isArray(bundle.recentTraceSummaries)).toBe(true);
		expect(Array.isArray(bundle.plugins.activePluginIds)).toBe(true);

		for (const secret of [
			PRIVATE_PROSE,
			POISON_KEY,
			"C:\\Users\\alice\\.env",
			PRIVATE_DIR,
			".env",
		]) {
			expect(rawText).not.toContain(secret);
		}
	});

	it("GET /api/stories/:id/export/template 导出脱敏模板（JSON 与 ZIP）且通过 I2 毒药检查", async () => {
		const server = await startTestServer();
		const story = server.store.createStory({
			title: "模板导出测试 sk-route-poison-12345",
		});
		const opening = server.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "开场白：雾色弥漫。",
		});
		const PRIVATE_DIR = ["eval", "private"].join("-");
		const privateChat = server.store.appendNode({
			storyId: story.id,
			parentId: opening.id,
			role: "user",
			raw: `绝对私密聊天内容 ${PRIVATE_DIR}/hidden.json C:\\Users\\alice\\.env`,
		});
		server.store.setHead(story.id, privateChat.id);

		const jsonRes = await fetch(
			`${server.origin}/api/stories/${story.id}/export/template`,
		);
		expect(jsonRes.status).toBe(200);
		const jsonText = await jsonRes.text();
		expect(scanTemplateForI2Poison(jsonText)).toEqual([]);
		expect(jsonText).not.toContain("绝对私密聊天内容");
		expect(jsonText).not.toContain("sk-route-poison-12345");

		const zipRes = await fetch(
			`${server.origin}/api/stories/${story.id}/export/template?format=zip`,
		);
		expect(zipRes.status).toBe(200);
		const entries = unzipEntriesSync(
			new Uint8Array(await zipRes.arrayBuffer()),
		);
		expect(entries["manifest.json"]).toBeDefined();
		expect(entries["template.json"]).toBeDefined();
	});

	it("POST /api/stories/:id/import/wiki-diff 解析 Obsidian 百科差异并经 editState 自动加锁（I12）", async () => {
		const server = await startTestServer();
		const story = server.store.createStory({ title: "百科回导测试" });
		const n1 = server.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "林晚站在白鹿港灯塔下。",
		});
		server.store.setHead(story.id, n1.id);
		server.store.appendStateDiffs([
			{
				storyId: story.id,
				nodeId: n1.id,
				path: ["characters", "林晚", "location"],
				op: "set",
				value: "白鹿港灯塔",
				source: "model",
			},
			{
				storyId: story.id,
				nodeId: n1.id,
				path: ["characters", "林晚", "mood"],
				op: "set",
				value: "平静",
				source: "model",
			},
		]);

		const editedMarkdown = `---
title: "林晚"
type: "character"
---

# 林晚

## 档案设定

- **位置**：[[旧码头仓库]]（第 1 楼 · 后台结算）
- **情绪**：平静
- **状态**：警惕
`;

		const res = await reqJson(
			server.origin,
			"POST",
			`/api/stories/${story.id}/import/wiki-diff`,
			{
				pages: [{ path: "人物/林晚.md", content: editedMarkdown }],
			},
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			readonly appliedCount: number;
			readonly skippedUnchangedCount: number;
			readonly diffs: readonly {
				readonly path: readonly string[];
				readonly nextValue: unknown;
				readonly locked: boolean;
			}[];
		};

		// 情绪未变跳过 1 项；位置与状态变更应用 2 项
		expect(body.skippedUnchangedCount).toBe(1);
		expect(body.appliedCount).toBe(2);
		expect(body.diffs.every((d) => d.locked === true)).toBe(true);

		// 验证台账快照更新 + I12 玩家锁生效
		const snap = server.store.getStateSnapshot(n1.id).state as {
			characters?: Record<string, Record<string, unknown>>;
		};
		expect(snap.characters?.林晚?.location).toBe("旧码头仓库");
		expect(snap.characters?.林晚?.status).toBe("警惕");
		const lockedPaths = server.store.ports.playerEdits.listLockedStatePaths(
			story.id,
			n1.id,
		);
		expect(lockedPaths).toContainEqual(["characters", "林晚", "location"]);
		expect(lockedPaths).toContainEqual(["characters", "林晚", "status"]);
	});
});
