import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	ApiErrorResponse,
	RetractNodeResponse,
	StoryPurgedView,
	StoryView,
	SyncApplyDeltaResponse,
	SyncExportDeltaResponse,
} from "@dramaticer/protocol";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startNode(
	tag: string,
	driver: "better-sqlite3" | "node" = "better-sqlite3",
): Promise<RunningServer> {
	process.env.DRAMATICER_SQLITE_DRIVER = driver;
	const dir = tempDir(`.tmp-w1m4-${tag}-`);
	const webRoot = join(dir, "web");
	const mediaDir = join(dir, "media");
	mkdirSync(webRoot, { recursive: true });
	mkdirSync(mediaDir, { recursive: true });
	writeFileSync(join(webRoot, "index.html"), "<!doctype html><title>D</title>");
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

afterEach(() => {
	Reflect.deleteProperty(process.env, "DRAMATICER_SQLITE_DRIVER");
});

describe("W1-M4 永久删除故事、撤回尾楼与跨驱动加密同步路由", () => {
	it("DELETE /api/stories/:id?permanent=true 彻底物理清除已归档故事，未知故事返回 404", async () => {
		const srv = await startNode("purge");
		const story = srv.store.createStory({ title: "归档后彻底删除" });
		const f1 = srv.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "首楼",
		});
		srv.store.archiveStory(story.id);

		const res = await fetch(
			`${srv.origin}/api/stories/${encodeURIComponent(story.id)}?permanent=true`,
			{ method: "DELETE" },
		);
		expect(res.status).toBe(200);
		const payload = (await res.json()) as StoryPurgedView;
		expect(payload).toMatchObject({
			storyId: story.id,
			purged: true,
			purgedNodes: 1,
		});
		expect(srv.store.getNode(f1.id)).toBeNull();

		const listRes = await fetch(`${srv.origin}/api/stories?archived=all`);
		const stories = (await listRes.json()) as StoryView[];
		expect(stories.find((s) => s.id === story.id)).toBeUndefined();

		const notFoundRes = await fetch(
			`${srv.origin}/api/stories/${encodeURIComponent(story.id)}?permanent=true`,
			{ method: "DELETE" },
		);
		expect(notFoundRes.status).toBe(404);
	});

	it("POST /api/stories/:id/nodes/:nodeId/retract 回退主线尾楼、保留原文并校验 409 CAS", async () => {
		const srv = await startNode("retract");
		const story = srv.store.createStory({ title: "撤回尾楼测试" });
		const f1 = srv.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "开场白",
		});
		const f2 = srv.store.appendNode({
			storyId: story.id,
			parentId: f1.id,
			role: "assistant",
			raw: "准备撤回的尾楼",
		});
		const headState = srv.store.getHeadState(story.id);

		const staleRes = await fetch(
			`${srv.origin}/api/stories/${encodeURIComponent(story.id)}/nodes/${encodeURIComponent(f2.id)}/retract`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					expectedHeadRevision: headState.headRevision + 5,
				}),
			},
		);
		expect(staleRes.status).toBe(409);

		const okRes = await fetch(
			`${srv.origin}/api/stories/${encodeURIComponent(story.id)}/nodes/${encodeURIComponent(f2.id)}/retract`,
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					expectedHeadId: headState.headNodeId,
					expectedHeadRevision: headState.headRevision,
				}),
			},
		);
		expect(okRes.status).toBe(200);
		const retracted = (await okRes.json()) as RetractNodeResponse;
		expect(retracted.headNodeId).toBe(f1.id);
		expect(retracted.headRevision).toBe(headState.headRevision + 1);
		expect(srv.store.getNode(f2.id)?.raw).toBe("准备撤回的尾楼");
		expect(srv.store.getNodeFlags(f2.id)?.branchArchived).toBe(true);
	});

	it("across better-sqlite3 & node:sqlite 端到端加密同步往返与活跃重放 409 冲突", async () => {
		const nodeA = await startNode("driver-better", "better-sqlite3");
		const nodeB = await startNode("driver-node", "node");

		const story = nodeA.store.createStory({ title: "双驱动同步" });
		const f1 = nodeA.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "雾港的钟声响起。",
		});

		const exportRes = await fetch(`${nodeA.origin}/api/sync/export-delta`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passphrase: "sync-secret-passphrase" }),
		});
		expect(exportRes.status).toBe(200);
		const exported = (await exportRes.json()) as SyncExportDeltaResponse;

		const applyRes = await fetch(`${nodeB.origin}/api/sync/apply-delta`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				passphrase: "sync-secret-passphrase",
				envelope: exported.envelope,
			}),
		});
		expect(applyRes.status).toBe(200);
		const applied = (await applyRes.json()) as SyncApplyDeltaResponse;
		expect(applied.ok).toBe(true);
		expect(applied.summary.nodesInserted).toBeGreaterThanOrEqual(1);
		expect(nodeB.store.getNode(f1.id)?.raw).toBe("雾港的钟声响起。");

		// 活跃重放暂存态期间导入触发 409 conflict
		const gen = nodeB.store.allocateNextGeneration(story.id);
		nodeB.store.createReplayRun({
			storyId: story.id,
			branchPathHash: "hash-sync-test",
			startNodeId: f1.id,
			endNodeId: f1.id,
			replayGeneration: gen,
			mode: "llm",
		});
		const conflictRes = await fetch(`${nodeB.origin}/api/sync/apply-delta`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				passphrase: "sync-secret-passphrase",
				envelope: exported.envelope,
			}),
		});
		expect(conflictRes.status).toBe(409);
		const errBody = (await conflictRes.json()) as ApiErrorResponse;
		expect(errBody.error.code).toBe("conflict");
	});
});
