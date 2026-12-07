import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { upsertStoryCheckpoint } from "@dramaticer/core";
import type { ApiErrorResponse, BranchCompareView } from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";
import {
	diffStructuredStates,
	isIgnoredStateMetaKey,
} from "../src/routes-branches.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-branch-cmp-"));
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

async function errorBody(response: Response): Promise<ApiErrorResponse> {
	return (await response.json()) as ApiErrorResponse;
}

describe("双分支对比接口 GET /api/stories/:id/branches/compare", () => {
	it("准确计算共同祖先 LCA、双侧分叉楼层与字数、存档点标签及结构化台账 Diff（屏蔽元数据且确定性排序）", async () => {
		const running = await startTestServer();
		running.store.createStory({ id: "s1", title: "分叉故事" });

		const r1 = running.store.appendNode({
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "雾港的钟楼敲响午夜。",
		});
		const u1 = running.store.appendNode({
			storyId: "s1",
			parentId: r1.id,
			role: "user",
			raw: "我站在岔路口抉择。",
		});

		// 共享主干写入台账
		running.store.appendStateDiffs([
			{
				storyId: "s1",
				nodeId: u1.id,
				path: ["character", "林雪", "hp"],
				op: "set",
				value: 100,
				source: "settler",
			},
			{
				storyId: "s1",
				nodeId: u1.id,
				path: ["character", "林雪", "location"],
				op: "set",
				value: "门厅",
				source: "settler",
			},
			{
				storyId: "s1",
				nodeId: u1.id,
				path: ["scene", "weather"],
				op: "set",
				value: "夜雨",
				source: "settler",
			},
		]);

		// 左分支：2 步分叉
		const left1 = running.store.appendNode({
			storyId: "s1",
			parentId: u1.id,
			role: "assistant",
			raw: "你登上钟楼顶层，拾起青铜钥匙。",
		});
		const left2 = running.store.appendNode({
			storyId: "s1",
			parentId: left1.id,
			role: "user",
			raw: "顺着窄梯检查钟摆。",
		});
		running.store.appendStateDiffs([
			{
				storyId: "s1",
				nodeId: left1.id,
				path: ["character", "林雪", "location"],
				op: "set",
				value: "钟楼",
				source: "settler",
			},
			{
				storyId: "s1",
				nodeId: left1.id,
				path: ["item", "青铜钥匙"],
				op: "set",
				value: true,
				source: "settler",
			},
			{
				storyId: "s1",
				nodeId: left2.id,
				path: ["character", "林雪", "_updatedAt"],
				op: "set",
				value: "2026-12-07T01:00:00Z",
				source: "settler",
			},
			{
				storyId: "s1",
				nodeId: left2.id,
				path: ["mvu", "$meta", "version"],
				op: "set",
				value: 1,
				source: "settler",
			},
		]);

		// 右分支：1 步分叉
		const right1 = running.store.appendNode({
			storyId: "s1",
			parentId: u1.id,
			role: "assistant",
			raw: "你潜入潮湿地窖，与陈默汇合。",
		});
		running.store.appendStateDiffs([
			{
				storyId: "s1",
				nodeId: right1.id,
				path: ["character", "林雪", "location"],
				op: "set",
				value: "地窖",
				source: "settler",
			},
			{
				storyId: "s1",
				nodeId: right1.id,
				path: ["character", "陈默", "trust"],
				op: "set",
				value: 80,
				source: "settler",
			},
			{
				storyId: "s1",
				nodeId: right1.id,
				path: ["character", "林雪", "_updatedAt"],
				op: "set",
				value: "2026-12-07T02:00:00Z",
				source: "settler",
			},
			{
				storyId: "s1",
				nodeId: right1.id,
				path: ["mvu", "$meta", "version"],
				op: "set",
				value: 2,
				source: "settler",
			},
			{
				storyId: "s1",
				nodeId: right1.id,
				path: ["character", "林雪", "__internal"],
				op: "set",
				value: "hidden",
				source: "settler",
			},
		]);

		upsertStoryCheckpoint(running.store, "s1", u1.id, "岔路口");
		upsertStoryCheckpoint(running.store, "s1", left2.id, "钟楼线");
		upsertStoryCheckpoint(running.store, "s1", right1.id, "地窖线");

		const res = await fetch(
			`${running.origin}/api/stories/s1/branches/compare?left=${encodeURIComponent(left2.id)}&right=${encodeURIComponent(right1.id)}`,
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as BranchCompareView;

		expect(body.storyId).toBe("s1");
		expect(body.lca).toMatchObject({
			nodeId: u1.id,
			floorNo: 2,
			role: "user",
			excerpt: "我站在岔路口抉择。",
			checkpointLabel: "岔路口",
		});

		expect(body.leftBranch).toMatchObject({
			targetNodeId: left2.id,
			targetFloorNo: 4,
			checkpointLabel: "钟楼线",
			divergedSteps: 2,
			totalChars: left1.raw.length + left2.raw.length,
		});
		expect(body.leftBranch.floors.map((f) => [f.floorNo, f.nodeId])).toEqual([
			[3, left1.id],
			[4, left2.id],
		]);

		expect(body.rightBranch).toMatchObject({
			targetNodeId: right1.id,
			targetFloorNo: 3,
			checkpointLabel: "地窖线",
			divergedSteps: 1,
			totalChars: right1.raw.length,
		});
		expect(body.rightBranch.floors.map((f) => [f.floorNo, f.nodeId])).toEqual([
			[3, right1.id],
		]);

		// 结构化台账差异：自动屏蔽 _updatedAt / $meta / __internal，并按路径确定性排序
		expect(body.stateDiffs).toEqual([
			{
				key: "character.林雪.location",
				path: ["character", "林雪", "location"],
				namespace: "character",
				kind: "changed",
				leftValue: "钟楼",
				rightValue: "地窖",
			},
			{
				key: "character.陈默.trust",
				path: ["character", "陈默", "trust"],
				namespace: "character",
				kind: "added",
				rightValue: 80,
			},
			{
				key: "item.青铜钥匙",
				path: ["item", "青铜钥匙"],
				namespace: "item",
				kind: "removed",
				leftValue: true,
			},
		]);
		expect(body.stateSummary).toEqual({
			total: 3,
			added: 1,
			removed: 1,
			changed: 1,
			unchangedKeys: 2,
		});
		expect(body.unchangedStates?.map((item) => item.key)).toEqual([
			"character.林雪.hp",
			"scene.weather",
		]);
	});

	it("支持祖先与后代、同一节点及无共同祖先的双根节点对比", async () => {
		const running = await startTestServer();
		running.store.createStory({ id: "s1", title: "边界对比" });
		const r1 = running.store.appendNode({
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场甲",
		});
		const c1 = running.store.appendNode({
			storyId: "s1",
			parentId: r1.id,
			role: "user",
			raw: "推进甲",
		});
		const r2 = running.store.appendNode({
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "开场乙",
		});

		const ancRes = await fetch(
			`${running.origin}/api/stories/s1/branches/compare?left=${r1.id}&right=${c1.id}`,
		);
		expect(ancRes.status).toBe(200);
		const anc = (await ancRes.json()) as BranchCompareView;
		expect(anc.lca?.nodeId).toBe(r1.id);
		expect(anc.leftBranch.divergedSteps).toBe(0);
		expect(anc.leftBranch.floors).toEqual([]);
		expect(anc.rightBranch.divergedSteps).toBe(1);

		const sameRes = await fetch(
			`${running.origin}/api/stories/s1/branches/compare?left=${c1.id}&right=${c1.id}`,
		);
		expect(sameRes.status).toBe(200);
		const same = (await sameRes.json()) as BranchCompareView;
		expect(same.lca?.nodeId).toBe(c1.id);
		expect(same.stateDiffs).toEqual([]);

		const disjointRes = await fetch(
			`${running.origin}/api/stories/s1/branches/compare?left=${c1.id}&right=${r2.id}`,
		);
		expect(disjointRes.status).toBe(200);
		const disjoint = (await disjointRes.json()) as BranchCompareView;
		expect(disjoint.lca).toBeNull();
		expect(disjoint.leftBranch.divergedSteps).toBe(2);
		expect(disjoint.rightBranch.divergedSteps).toBe(1);
	});

	it("校验缺参返回 400、跨故事或不存在节点返回 404、非法方法返回 405", async () => {
		const running = await startTestServer();
		running.store.createStory({ id: "s1", title: "故事一" });
		running.store.createStory({ id: "s2", title: "故事二" });
		const n1 = running.store.appendNode({
			storyId: "s1",
			parentId: null,
			role: "assistant",
			raw: "故事一开场",
		});
		const n2 = running.store.appendNode({
			storyId: "s2",
			parentId: null,
			role: "assistant",
			raw: "故事二开场",
		});

		const missLeft = await fetch(
			`${running.origin}/api/stories/s1/branches/compare?right=${n1.id}`,
		);
		expect(missLeft.status).toBe(400);
		expect((await errorBody(missLeft)).error.details).toEqual({ path: "left" });

		const missRight = await fetch(
			`${running.origin}/api/stories/s1/branches/compare?left=${n1.id}`,
		);
		expect(missRight.status).toBe(400);
		expect((await errorBody(missRight)).error.details).toEqual({
			path: "right",
		});

		const crossStory = await fetch(
			`${running.origin}/api/stories/s1/branches/compare?left=${n1.id}&right=${n2.id}`,
		);
		expect(crossStory.status).toBe(404);

		const missingNode = await fetch(
			`${running.origin}/api/stories/s1/branches/compare?left=${n1.id}&right=no-such-node`,
		);
		expect(missingNode.status).toBe(404);

		const badMethod = await fetch(
			`${running.origin}/api/stories/s1/branches/compare?left=${n1.id}&right=${n1.id}`,
			{ method: "POST" },
		);
		expect(badMethod.status).toBe(405);
	});

	it("diffStructuredStates 屏蔽所有元数据键并保证不同键插入顺序下输出一致", () => {
		expect(isIgnoredStateMetaKey("$meta")).toBe(true);
		expect(isIgnoredStateMetaKey("__internal")).toBe(true);
		expect(isIgnoredStateMetaKey("updatedAt")).toBe(true);
		expect(isIgnoredStateMetaKey("hp")).toBe(false);

		const d1 = diffStructuredStates(
			{ z: 1, a: { b: 2, updatedAt: "t1" }, $schema: "v1" },
			{ a: { updatedAt: "t2", b: 3 }, z: 1, m: [1, 2] },
		);
		const d2 = diffStructuredStates(
			{ $schema: "v9", a: { updatedAt: "t9", b: 2 }, z: 1 },
			{ m: [1, 2], z: 1, a: { b: 3, updatedAt: "t0" } },
		);
		expect(d1.stateDiffs).toEqual(d2.stateDiffs);
		expect(d1.stateDiffs.map((item) => [item.key, item.kind])).toEqual([
			["a.b", "changed"],
			["m", "added"],
		]);
		expect(d1.stateSummary.unchangedKeys).toBe(1);
	});
});
