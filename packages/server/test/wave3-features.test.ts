import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readBackupArchive } from "@dramaticer/core";
import type {
	DeleteStoryCheckpointResponse,
	ForkStoryResponse,
	StoryCheckpointsView,
	StoryLedgerBoundsView,
	StoryPath,
	UpsertStoryCheckpointResponse,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-wave3-"));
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

function sendJsonReq(
	origin: string,
	method: string,
	path: string,
	body?: unknown,
): Promise<Response> {
	return fetch(`${origin}${path}`, {
		method,
		headers: body === undefined ? {} : { "Content-Type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

describe("Wave 3B 服务端路由：分叉故事、命名存档点、数值护栏配置与 Obsidian 百科 ZIP", () => {
	it("完整跑通 fork-story、checkpoints CRUD、ledger/bounds 校验与 export/wiki-zip", async () => {
		const running = await startTestServer();
		const created = await sendJsonReq(running.origin, "POST", "/api/stories", {
			id: "w3-story",
			title: "夜航船",
		});
		expect(created.status).toBe(201);

		const card = {
			spec: "chara_card_v2",
			spec_version: "2.0",
			data: {
				name: "沈青",
				description: "夜航船大副，熟悉雾海航线。",
				first_mes: "甲板上传来三声短促的铜铃。",
			},
		};
		const imported = await sendJsonReq(
			running.origin,
			"POST",
			"/api/stories/w3-story/import",
			{ card: { format: "json", data: JSON.stringify(card) } },
		);
		expect(imported.status).toBe(200);

		const pathRes = await fetch(`${running.origin}/api/stories/w3-story/path`);
		expect(pathRes.status).toBe(200);
		const pathBody = (await pathRes.json()) as StoryPath;
		const rootId = pathBody.nodes[0]?.id;
		expect(rootId).toBeDefined();
		if (rootId === undefined) return;

		// 1. 命名存档点 GET / PUT / DELETE
		const cpEmptyRes = await fetch(
			`${running.origin}/api/stories/w3-story/checkpoints`,
		);
		expect(cpEmptyRes.status).toBe(200);
		expect(
			((await cpEmptyRes.json()) as StoryCheckpointsView).checkpoints,
		).toEqual({});

		const cpPutRes = await sendJsonReq(
			running.origin,
			"PUT",
			"/api/stories/w3-story/checkpoints",
			{ nodeId: rootId, label: "登船开篇" },
		);
		expect(cpPutRes.status).toBe(200);
		const cpPut = (await cpPutRes.json()) as UpsertStoryCheckpointResponse;
		expect(cpPut.checkpoint.label).toBe("登船开篇");
		expect(cpPut.checkpoints[rootId]?.label).toBe("登船开篇");

		// 非法空标签 400、不存在节点 404
		expect(
			(
				await sendJsonReq(
					running.origin,
					"PUT",
					"/api/stories/w3-story/checkpoints",
					{ nodeId: rootId, label: "  " },
				)
			).status,
		).toBe(400);
		expect(
			(
				await sendJsonReq(
					running.origin,
					"PUT",
					"/api/stories/w3-story/checkpoints",
					{ nodeId: "no-such-node", label: "有效" },
				)
			).status,
		).toBe(404);

		// 2. 数值上下限 GET / PUT 与严格校验
		const boundsInit = await fetch(
			`${running.origin}/api/stories/w3-story/ledger/bounds`,
		);
		expect(boundsInit.status).toBe(200);
		expect(((await boundsInit.json()) as StoryLedgerBoundsView).bounds).toEqual(
			{},
		);

		const boundsPut = await sendJsonReq(
			running.origin,
			"PUT",
			"/api/stories/w3-story/ledger/bounds",
			{
				bounds: {
					"*.好感度": { min: 0, max: 100, maxDeltaPerTurn: 15 },
					"*.生命值": { min: 0, max: 100, maxDeltaPerTurn: 30 },
				},
			},
		);
		expect(boundsPut.status).toBe(200);
		const boundsSaved = (await boundsPut.json()) as StoryLedgerBoundsView;
		expect(boundsSaved.bounds["*.好感度"]).toEqual({
			min: 0,
			max: 100,
			maxDeltaPerTurn: 15,
		});

		// min > max、maxDeltaPerTurn <= 0、空路径均返回 400
		expect(
			(
				await sendJsonReq(
					running.origin,
					"PUT",
					"/api/stories/w3-story/ledger/bounds",
					{ bounds: { "*.好感度": { min: 80, max: 20 } } },
				)
			).status,
		).toBe(400);
		expect(
			(
				await sendJsonReq(
					running.origin,
					"PUT",
					"/api/stories/w3-story/ledger/bounds",
					{ bounds: { "*.好感度": { maxDeltaPerTurn: 0 } } },
				)
			).status,
		).toBe(400);
		expect(
			(
				await sendJsonReq(
					running.origin,
					"PUT",
					"/api/stories/w3-story/ledger/bounds",
					{ bounds: { "   ": { min: 0, max: 10 } } },
				)
			).status,
		).toBe(400);

		// 3. 从指定楼层分叉为独立故事 POST /api/stories/:id/nodes/:nodeId/fork-story
		const forkRes = await sendJsonReq(
			running.origin,
			"POST",
			`/api/stories/w3-story/nodes/${encodeURIComponent(rootId)}/fork-story`,
			{ title: "夜航船 · 支线 A" },
		);
		expect(forkRes.status).toBe(201);
		const forked = (await forkRes.json()) as ForkStoryResponse;
		expect(forked.story.title).toBe("夜航船 · 支线 A");
		expect(forked.origin.storyId).toBe("w3-story");
		expect(forked.origin.nodeId).toBe(rootId);
		expect(forked.origin.floor).toBe(1);
		expect(forked.nodeCount).toBe(1);

		// 新故事继承数值护栏与主路径楼层原文
		const forkedBoundsRes = await fetch(
			`${running.origin}/api/stories/${encodeURIComponent(forked.story.id)}/ledger/bounds`,
		);
		expect(forkedBoundsRes.status).toBe(200);
		expect(
			((await forkedBoundsRes.json()) as StoryLedgerBoundsView).bounds[
				"*.好感度"
			],
		).toEqual({ min: 0, max: 100, maxDeltaPerTurn: 15 });

		// 4. 删除原故事存档点
		const cpDelRes = await sendJsonReq(
			running.origin,
			"DELETE",
			`/api/stories/w3-story/checkpoints?nodeId=${encodeURIComponent(rootId)}`,
		);
		expect(cpDelRes.status).toBe(200);
		const cpDel = (await cpDelRes.json()) as DeleteStoryCheckpointResponse;
		expect(cpDel.deleted).toBe(true);
		expect(cpDel.checkpoints).toEqual({});

		// 5. Obsidian 百科 ZIP 导出 GET /api/stories/:id/export/wiki-zip
		const zipRes = await fetch(
			`${running.origin}/api/stories/w3-story/export/wiki-zip`,
		);
		expect(zipRes.status).toBe(200);
		expect(zipRes.headers.get("content-type")).toBe("application/zip");
		expect(zipRes.headers.get("content-disposition")).toContain("attachment");
		const zipBytes = new Uint8Array(await zipRes.arrayBuffer());
		const files = readBackupArchive(zipBytes);
		expect(Object.keys(files)).toContain("INDEX.md");
		expect(Object.keys(files)).toContain("人物/沈青.md");
		const indexMd = new TextDecoder().decode(
			files["INDEX.md"] ?? new Uint8Array(),
		);
		expect(indexMd).toContain("[[沈青]]");

		// 不存在的故事返回 404
		expect(
			(
				await fetch(
					`${running.origin}/api/stories/missing-story/export/wiki-zip`,
				)
			).status,
		).toBe(404);
		expect(
			(
				await sendJsonReq(
					running.origin,
					"POST",
					"/api/stories/w3-story/nodes/missing-node/fork-story",
				)
			).status,
		).toBe(404);
	});
});
