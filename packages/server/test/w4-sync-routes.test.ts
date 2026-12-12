import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	SyncApplyDeltaResponse,
	SyncExportDeltaResponse,
	SyncOplogListResponse,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

async function startSyncNode(tag: string): Promise<RunningServer> {
	const dir = tempDir(`.tmp-w4-sync-${tag}-`);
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

describe("W4-A /api/sync 端到端加密增量同步路由", () => {
	it("完成 GET /api/sync/oplog → POST /api/sync/export-delta → POST /api/sync/apply-delta 往返与幂等合并", async () => {
		const nodeA = await startSyncNode("a");
		const nodeB = await startSyncNode("b");

		// 设备 A 写入故事、楼层与玩家编辑
		const storyA = nodeA.store.createStory({ title: "海岛日记" });
		const floor1 = nodeA.store.appendNode({
			storyId: storyA.id,
			parentId: null,
			role: "assistant",
			raw: "潮水退去后，礁石间露出一只铜盒。",
		});
		nodeA.store.savePlayerEdit({
			storyId: storyA.id,
			nodeId: floor1.id,
			kind: "state",
			target: "item.bronze_box",
			value: "locked",
			locked: true,
			syncUid: "route-sync-edit-1",
		});

		// 1. 查询设备 A 的 oplog
		const oplogRes = await fetch(`${nodeA.origin}/api/sync/oplog?sinceSeq=0`);
		expect(oplogRes.status).toBe(200);
		const oplog = (await oplogRes.json()) as SyncOplogListResponse;
		expect(oplog.entries.length).toBeGreaterThanOrEqual(3);
		expect(oplog.latestSeq).toBeGreaterThanOrEqual(3);

		// 2. 导出加密增量信封
		const passphrase = "island-diary-passphrase";
		const exportRes = await fetch(`${nodeA.origin}/api/sync/export-delta`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passphrase, sinceSeq: 0 }),
		});
		expect(exportRes.status).toBe(200);
		const exported = (await exportRes.json()) as SyncExportDeltaResponse;
		expect(exported.envelope.cipher).toBe("aes-256-gcm");
		expect(exported.summary.storyCount).toBe(1);
		expect(exported.summary.nodeCount).toBe(1);
		expect(exported.summary.playerEditCount).toBe(1);

		// 3. 错误口令应用到设备 B 必须返回 400
		const badApplyRes = await fetch(`${nodeB.origin}/api/sync/apply-delta`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				passphrase: "wrong-password",
				envelope: exported.envelope,
			}),
		});
		expect(badApplyRes.status).toBe(400);

		// 4. 正确口令应用到设备 B 成功合并
		const applyRes = await fetch(`${nodeB.origin}/api/sync/apply-delta`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				passphrase,
				envelope: exported.envelope,
			}),
		});
		expect(applyRes.status).toBe(200);
		const applied = (await applyRes.json()) as SyncApplyDeltaResponse;
		expect(applied.ok).toBe(true);
		expect(applied.summary.storiesMerged).toBe(1);
		expect(applied.summary.nodesInserted).toBe(1);
		expect(applied.summary.playerEditsInserted).toBe(1);
		expect(applied.summary.branchCount).toBe(1);

		expect(nodeB.store.getStory(storyA.id)?.title).toBe("海岛日记");
		expect(nodeB.store.getNode(floor1.id)?.raw).toBe(
			"潮水退去后，礁石间露出一只铜盒。",
		);
		expect(nodeB.store.listPlayerEdits(storyA.id)).toHaveLength(1);

		// 5. 二次应用相同信封幂等跳过
		const applyAgainRes = await fetch(`${nodeB.origin}/api/sync/apply-delta`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				passphrase,
				envelope: exported.envelope,
			}),
		});
		expect(applyAgainRes.status).toBe(200);
		const appliedAgain = (await applyAgainRes.json()) as SyncApplyDeltaResponse;
		expect(appliedAgain.summary.applied).toBe(0);
		expect(appliedAgain.summary.skipped).toBeGreaterThanOrEqual(3);
	});

	it("存在活跃重放暂存态时 POST /api/sync/apply-delta 返回 409 冲突", async () => {
		const nodeA = await startSyncNode("conflict-a");
		const nodeB = await startSyncNode("conflict-b");
		const story = nodeA.store.createStory({ title: "重放互斥校验" });
		const f1 = nodeA.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "首楼",
		});
		const passphrase = "conflict-pass";
		const exp1 = await fetch(`${nodeA.origin}/api/sync/export-delta`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passphrase, sinceSeq: 0 }),
		});
		const { envelope: env1 } = (await exp1.json()) as SyncExportDeltaResponse;
		const app1 = await fetch(`${nodeB.origin}/api/sync/apply-delta`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passphrase, envelope: env1 }),
		});
		expect(app1.status).toBe(200);

		const gen = nodeB.store.allocateNextGeneration(story.id);
		nodeB.store.createReplayRun({
			storyId: story.id,
			branchPathHash: "hash-route-sync-test",
			startNodeId: f1.id,
			endNodeId: f1.id,
			replayGeneration: gen,
			mode: "llm",
		});

		const blocked = await fetch(`${nodeB.origin}/api/sync/apply-delta`, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ passphrase, envelope: env1 }),
		});
		expect(blocked.status).toBe(409);
	});
});
