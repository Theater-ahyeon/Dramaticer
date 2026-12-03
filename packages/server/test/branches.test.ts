import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	ApiErrorResponse,
	NodeActionResult,
	NodeChoiceResult,
	SceneControlResult,
	StoryPath,
	StoryTree,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-branches-"));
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

function post(url: string, body?: unknown): Promise<Response> {
	return fetch(url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

async function errorBody(response: Response): Promise<ApiErrorResponse> {
	return (await response.json()) as ApiErrorResponse;
}

interface Seeded {
	readonly rootId: string;
	readonly userId: string;
	readonly replyId: string;
}

function seedStory(running: RunningServer): Seeded {
	running.store.createStory({ id: "s1", title: "分支测试" });
	const root = running.store.appendNode({
		storyId: "s1",
		parentId: null,
		role: "assistant",
		raw: "山门外的风很冷。",
	});
	const user = running.store.appendNode({
		storyId: "s1",
		parentId: root.id,
		role: "user",
		raw: "我推开山门。",
	});
	const reply = running.store.appendNode({
		storyId: "s1",
		parentId: user.id,
		role: "assistant",
		raw: "门后传来脚步声。",
	});
	return { rootId: root.id, userId: user.id, replyId: reply.id };
}

describe("分支接口", () => {
	it("树与路径接口返回楼层结构与当前 head", async () => {
		const running = await startTestServer();
		const seeded = seedStory(running);

		const treeResponse = await fetch(`${running.origin}/api/stories/s1/tree`);
		expect(treeResponse.status).toBe(200);
		const tree = (await treeResponse.json()) as StoryTree;
		expect(tree.storyId).toBe("s1");
		expect(tree.headNodeId).toBe(seeded.replyId);
		expect(tree.roots).toEqual([seeded.rootId]);
		expect(tree.nodes).toHaveLength(3);
		const root = tree.nodes.find((node) => node.id === seeded.rootId);
		expect(root?.parentId).toBeNull();
		expect(root?.preview).toBe("山门外的风很冷。");
		expect(root?.childIds).toEqual([seeded.userId]);
		const user = tree.nodes.find((node) => node.id === seeded.userId);
		expect(user?.childIds).toEqual([seeded.replyId]);

		const pathResponse = await fetch(
			`${running.origin}/api/stories/s1/path?nodeId=${seeded.userId}`,
		);
		expect(pathResponse.status).toBe(200);
		const path = (await pathResponse.json()) as StoryPath;
		expect(path.headNodeId).toBe(seeded.replyId);
		expect(path.nodes.map((node) => node.id)).toEqual([
			seeded.rootId,
			seeded.userId,
		]);
		expect(path.nodes[1]?.raw).toBe("我推开山门。");

		const headPath = (await (
			await fetch(`${running.origin}/api/stories/s1/path`)
		).json()) as StoryPath;
		expect(headPath.nodes.map((node) => node.id)).toEqual([
			seeded.rootId,
			seeded.userId,
			seeded.replyId,
		]);
	});

	it("跨故事节点与不存在的节点都返回 404", async () => {
		const running = await startTestServer();
		seedStory(running);
		running.store.createStory({ id: "s2", title: "另一个故事" });
		const foreign = running.store.appendNode({
			storyId: "s2",
			parentId: null,
			role: "assistant",
			raw: "别的故事",
		});

		const foreignPath = await fetch(
			`${running.origin}/api/stories/s1/path?nodeId=${foreign.id}`,
		);
		expect(foreignPath.status).toBe(404);
		expect((await errorBody(foreignPath)).error.code).toBe("not_found");

		const foreignHead = await post(`${running.origin}/api/stories/s1/head`, {
			nodeId: foreign.id,
		});
		expect(foreignHead.status).toBe(404);

		const missing = await fetch(`${running.origin}/api/nodes/n-missing/ledger`);
		expect(missing.status).toBe(404);
	});

	it("swipe 与 edit 生成兄弟楼层且旧楼层不变", async () => {
		const running = await startTestServer();
		const seeded = seedStory(running);

		const swipeResponse = await post(
			`${running.origin}/api/nodes/${seeded.replyId}/swipe`,
			{ text: "门后空无一人。" },
		);
		expect(swipeResponse.status).toBe(201);
		const swiped = (await swipeResponse.json()) as NodeActionResult;
		expect(swiped.node.id).not.toBe(seeded.replyId);
		expect(swiped.node.parentId).toBe(seeded.userId);
		expect(swiped.node.raw).toBe("门后空无一人。");
		expect(swiped.path.headNodeId).toBe(swiped.node.id);
		expect(running.store.getNode(seeded.replyId)?.raw).toBe("门后传来脚步声。");
		expect(
			running.store.listPreferenceEvents("s1", { kind: "swipe" }),
		).toHaveLength(1);

		const editResponse = await post(
			`${running.origin}/api/nodes/${seeded.userId}/edit`,
			{ text: "我轻轻推开门。" },
		);
		expect(editResponse.status).toBe(201);
		const edited = (await editResponse.json()) as NodeActionResult;
		expect(edited.node.parentId).toBe(seeded.rootId);
		expect(edited.node.role).toBe("user");
		expect(edited.node.raw).toBe("我轻轻推开门。");
		expect(running.store.getNode(seeded.userId)?.raw).toBe("我推开山门。");
		expect(
			running.store.listPreferenceEvents("s1", { kind: "edit" }),
		).toHaveLength(1);
		expect(running.store.getHead("s1")?.id).toBe(edited.node.id);
	});

	it("选项选择写入锚定楼层的偏好记录", async () => {
		const running = await startTestServer();
		const seeded = seedStory(running);
		const reply = running.store.appendNode({
			storyId: "s1",
			parentId: seeded.userId,
			role: "assistant",
			raw: "门后传来脚步声。\n<选项>推门\n后退</选项>",
		});

		const response = await post(
			`${running.origin}/api/nodes/${reply.id}/choice`,
			{ text: "推门" },
		);
		expect(response.status).toBe(201);
		const result = (await response.json()) as NodeChoiceResult;
		expect(result.event.kind).toBe("choice");
		expect(result.event.storyId).toBe("s1");
		expect(result.event.nodeId).toBe(reply.id);
		expect(result.event.payload).toEqual({ choiceText: "推门" });
		expect(
			running.store.listPreferenceEvents("s1", { kind: "choice" }),
		).toHaveLength(1);

		const empty = await post(`${running.origin}/api/nodes/${reply.id}/choice`, {
			text: "  ",
		});
		expect(empty.status).toBe(400);
		expect((await errorBody(empty)).error.details).toEqual({ path: "text" });

		const unknown = await post(`${running.origin}/api/nodes/n-missing/choice`, {
			text: "推门",
		});
		expect(unknown.status).toBe(404);
		expect(
			running.store.listPreferenceEvents("s1", { kind: "choice" }),
		).toHaveLength(1);
	});

	it("场面控制的三种操作写记录并重新划分场次，非法载荷不写任何东西", async () => {
		const running = await startTestServer();
		const seeded = seedStory(running);
		const second = running.store.appendNode({
			storyId: "s1",
			parentId: seeded.replyId,
			role: "user",
			raw: "我又说了一句。",
		});
		const reply = running.store.appendNode({
			storyId: "s1",
			parentId: second.id,
			role: "assistant",
			raw: "门后仍然没有人。",
		});

		const ended = await post(
			`${running.origin}/api/nodes/${seeded.replyId}/scene-control`,
			{ kind: "end-scene", note: "收在这里" },
		);
		expect(ended.status).toBe(201);
		const endedBody = (await ended.json()) as SceneControlResult;
		expect(endedBody.control).toMatchObject({
			nodeId: seeded.replyId,
			kind: "end-scene",
			payload: { note: "收在这里" },
		});
		expect(endedBody.scenes).toEqual([
			{
				startNodeId: seeded.rootId,
				endNodeId: seeded.replyId,
				floorIds: [seeded.rootId, seeded.replyId],
				boundary: "player-ends",
			},
			{
				startNodeId: reply.id,
				endNodeId: null,
				floorIds: [reply.id],
				boundary: null,
			},
		]);
		expect(endedBody.directorConfig).toBeNull();

		const jumped = await post(
			`${running.origin}/api/nodes/${reply.id}/scene-control`,
			{ kind: "jump-time", time: "三天后的清晨" },
		);
		expect(jumped.status).toBe(201);
		const jumpedBody = (await jumped.json()) as SceneControlResult;
		expect(jumpedBody.control.payload).toEqual({ time: "三天后的清晨" });
		expect(running.store.getStateDiffs(reply.id)).toEqual([
			expect.objectContaining({
				path: ["time", "current"],
				value: "三天后的清晨",
				source: "player",
			}),
		]);

		const paced = await post(
			`${running.origin}/api/nodes/${reply.id}/scene-control`,
			{ kind: "pace", pace: "fast" },
		);
		expect(paced.status).toBe(201);
		const pacedBody = (await paced.json()) as SceneControlResult;
		expect(pacedBody.control.payload).toEqual({ pace: "fast" });
		expect(pacedBody.directorConfig?.pace).toBe(1.6);

		const before = running.store.listStoryNodes("s1").length;
		const unknownKind = await post(
			`${running.origin}/api/nodes/${reply.id}/scene-control`,
			{ kind: "rewind" },
		);
		expect(unknownKind.status).toBe(400);
		expect((await errorBody(unknownKind)).error.details).toEqual({
			path: "kind",
		});

		const badPace = await post(
			`${running.origin}/api/nodes/${reply.id}/scene-control`,
			{ kind: "pace", pace: "turbo" },
		);
		expect(badPace.status).toBe(400);
		expect((await errorBody(badPace)).error.details).toEqual({ path: "pace" });
		expect(running.store.getStorySettings("s1").directorConfig.pace).toBe(1.6);

		const emptyTime = await post(
			`${running.origin}/api/nodes/${reply.id}/scene-control`,
			{ kind: "jump-time", time: "  " },
		);
		expect(emptyTime.status).toBe(400);
		expect((await errorBody(emptyTime)).error.details).toEqual({
			path: "time",
		});

		const userFloor = await post(
			`${running.origin}/api/nodes/${second.id}/scene-control`,
			{ kind: "end-scene" },
		);
		expect(userFloor.status).toBe(400);
		expect((await errorBody(userFloor)).error.details).toEqual({
			path: "nodeId",
		});
		expect(running.store.listStoryNodes("s1")).toHaveLength(before);
	});

	it("切换 head 后路径按新分支返回", async () => {
		const running = await startTestServer();
		const seeded = seedStory(running);
		const alternative = running.store.appendNode({
			storyId: "s1",
			parentId: seeded.userId,
			role: "assistant",
			raw: "另一条分支",
		});

		const response = await post(`${running.origin}/api/stories/s1/head`, {
			nodeId: seeded.replyId,
		});
		expect(response.status).toBe(200);
		const path = (await response.json()) as StoryPath;
		expect(path.headNodeId).toBe(seeded.replyId);
		expect(path.nodes.map((node) => node.id)).toEqual([
			seeded.rootId,
			seeded.userId,
			seeded.replyId,
		]);
		expect(running.store.getNode(alternative.id)?.raw).toBe("另一条分支");
	});

	it(
		"路径接口按页向上加载，页与页之间不重复不丢楼",
		{ timeout: 180_000 },
		async () => {
			const running = await startTestServer();
			running.store.createStory({ id: "long", title: "长对话" });
			const ids: string[] = [];
			let parentId: string | null = null;
			for (let i = 0; i < 2000; i += 1) {
				const node = running.store.appendNode({
					storyId: "long",
					parentId,
					role: i % 2 === 0 ? "assistant" : "user",
					raw: `第 ${i + 1} 楼`,
				});
				ids.push(node.id);
				parentId = node.id;
			}

			const first = (await (
				await fetch(`${running.origin}/api/stories/long/path`)
			).json()) as StoryPath;
			expect(first.nodes).toHaveLength(60);
			expect(first.hasMore).toBe(true);
			expect(first.nodes.map((node) => node.id)).toEqual(ids.slice(-60));

			const collected: string[] = [...first.nodes.map((node) => node.id)];
			let before = collected[0];
			let pages = 1;
			for (;;) {
				const response = await fetch(
					`${running.origin}/api/stories/long/path?before=${before}`,
				);
				expect(response.status).toBe(200);
				const page = (await response.json()) as StoryPath;
				pages += 1;
				collected.unshift(...page.nodes.map((node) => node.id));
				if (!page.hasMore) {
					expect(page.nodes).toHaveLength(ids.length - 60 * (pages - 1));
					break;
				}
				expect(page.nodes).toHaveLength(60);
				before = page.nodes[0]?.id as string;
			}
			expect(pages).toBe(34);
			expect(collected).toEqual(ids);

			const anchor = (await (
				await fetch(
					`${running.origin}/api/stories/long/path?nodeId=${ids[100]}&limit=60`,
				)
			).json()) as StoryPath;
			expect(anchor.nodes.map((node) => node.id)).toEqual(ids.slice(41, 101));
			expect(anchor.hasMore).toBe(true);

			const earliest = (await (
				await fetch(
					`${running.origin}/api/stories/long/path?nodeId=${ids[100]}&limit=200&before=${ids[40]}`,
				)
			).json()) as StoryPath;
			expect(earliest.nodes.map((node) => node.id)).toEqual(ids.slice(0, 40));
			expect(earliest.hasMore).toBe(false);
		},
	);

	it("路径分页参数越界与路径外 before 分别返回 400 与 404", async () => {
		const running = await startTestServer();
		const seeded = seedStory(running);
		const alternative = running.store.appendNode({
			storyId: "s1",
			parentId: seeded.userId,
			role: "assistant",
			raw: "另一条分支",
		});
		running.store.setHead("s1", seeded.replyId);

		for (const limit of ["0", "201", "abc"]) {
			const response = await fetch(
				`${running.origin}/api/stories/s1/path?limit=${limit}`,
			);
			expect(response.status).toBe(400);
			expect((await errorBody(response)).error.details).toEqual({
				path: "limit",
			});
		}

		const offPath = await fetch(
			`${running.origin}/api/stories/s1/path?before=${alternative.id}`,
		);
		expect(offPath.status).toBe(404);
		expect((await errorBody(offPath)).error.code).toBe("not_found");

		const belowAnchor = await fetch(
			`${running.origin}/api/stories/s1/path?nodeId=${seeded.userId}&before=${seeded.replyId}`,
		);
		expect(belowAnchor.status).toBe(404);

		const missing = await fetch(
			`${running.origin}/api/stories/s1/path?before=n-missing`,
		);
		expect(missing.status).toBe(404);

		running.store.createStory({ id: "empty", title: "空故事" });
		const empty = (await (
			await fetch(`${running.origin}/api/stories/empty/path`)
		).json()) as StoryPath;
		expect(empty.nodes).toEqual([]);
		expect(empty.hasMore).toBe(false);
		expect(empty.headNodeId).toBeNull();
	});

	it("候选分页端点支持 20+ 冷候选懒加载，Path 回填候选元数据，且支持中段非叶节点切回", async () => {
		const running = await startTestServer();
		const seeded = seedStory(running);
		const candidateIds = [seeded.replyId];
		for (let i = 2; i <= 22; i += 1) {
			const node = running.store.appendNode({
				storyId: "s1",
				parentId: seeded.userId,
				role: "assistant",
				raw: `候选版本 ${i}：${"夜雨连绵".repeat(25)}`,
			});
			candidateIds.push(node.id);
		}
		// 给第 3 个候选续写子楼层，模拟中段节点与深分支
		const midNodeId = candidateIds[2];
		if (midNodeId === undefined) throw new Error("缺少第 3 个候选");
		const midNode = running.store.getNode(midNodeId);
		if (midNode === null) throw new Error("缺少中段节点");
		const followUser = running.store.appendNode({
			storyId: "s1",
			parentId: midNode.id,
			role: "user",
			raw: "继续追问。",
		});
		const followLeaf = running.store.appendNode({
			storyId: "s1",
			parentId: followUser.id,
			role: "assistant",
			raw: "他摇了摇头。",
		});

		const pathRes = await fetch(`${running.origin}/api/stories/s1/path`);
		expect(pathRes.status).toBe(200);
		const pathView = (await pathRes.json()) as StoryPath;
		const midInPath = pathView.nodes.find((n) => n.id === midNode.id);
		expect(midInPath?.candidateCount).toBe(22);
		expect(midInPath?.candidateIndex).toBe(3);

		const page1Res = await fetch(
			`${running.origin}/api/nodes/${seeded.replyId}/candidates?offset=0&limit=10`,
		);
		expect(page1Res.status).toBe(200);
		const page1 = (await page1Res.json()) as {
			total: number;
			offset: number;
			limit: number;
			candidates: {
				id: string;
				content?: string;
				hasChildren: boolean;
				latestLeafId: string;
			}[];
		};
		expect(page1.total).toBe(22);
		expect(page1.candidates).toHaveLength(10);
		expect(page1.candidates.every((c) => c.content === undefined)).toBe(true);
		expect(page1.candidates[2]?.hasChildren).toBe(true);
		expect(page1.candidates[2]?.latestLeafId).toBe(followLeaf.id);

		const singleFullRes = await fetch(
			`${running.origin}/api/nodes/${midNode.id}/candidates?offset=2&limit=1&includeContent=1`,
		);
		expect(singleFullRes.status).toBe(200);
		const singleFull = (await singleFullRes.json()) as {
			candidates: { id: string; content?: string }[];
		};
		expect(singleFull.candidates).toHaveLength(1);
		expect(singleFull.candidates[0]?.id).toBe(midNode.id);
		expect(singleFull.candidates[0]?.content).toContain("候选版本 3");

		// 切换到中段非叶节点再切回，CAS 校验有效
		const rev = pathView.headRevision;
		if (rev === undefined) throw new Error("缺少 headRevision");
		const toMid = await post(`${running.origin}/api/stories/s1/head`, {
			nodeId: midNode.id,
			expectedHeadId: followLeaf.id,
			expectedRevision: rev,
		});
		expect(toMid.status).toBe(200);
		const midPath = (await toMid.json()) as StoryPath;
		expect(midPath.headNodeId).toBe(midNode.id);
		expect(midPath.nodes.at(-1)?.id).toBe(midNode.id);

		const backLeaf = await post(`${running.origin}/api/stories/s1/head`, {
			nodeId: followLeaf.id,
			expectedHeadId: midNode.id,
			expectedRevision: midPath.headRevision,
		});
		expect(backLeaf.status).toBe(200);

		const badLimit = await fetch(
			`${running.origin}/api/nodes/${seeded.replyId}/candidates?limit=99`,
		);
		expect(badLimit.status).toBe(400);
		const missingNode = await fetch(
			`${running.origin}/api/nodes/n-missing/candidates`,
		);
		expect(missingNode.status).toBe(404);
	});
});
