import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
	ApiErrorResponse,
	CasConflictErrorDetails,
	StoryPath,
	StoryView,
} from "@dramaticer/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

const tempDirs: string[] = [];
const servers: RunningServer[] = [];

async function startTestServer(): Promise<RunningServer> {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-cas-http-"));
	tempDirs.push(dir);
	const server = await startServer({
		dbPath: join(dir, "story.sqlite"),
		webRoot: dir,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
	});
	servers.push(server);
	return server;
}

afterEach(async () => {
	while (servers.length > 0) {
		const s = servers.pop();
		if (s) await s.close();
	}
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, {
				recursive: true,
				force: true,
				maxRetries: 5,
				retryDelay: 50,
			});
		}
	}
});

describe("HTTP 409 CAS 乐观锁路由契约", () => {
	it("setHead / swipe / edit 携带过期 expectedHeadId 或 expectedRevision 返回标准 409 且不修改分支", async () => {
		const running = await startTestServer();
		const createRes = await fetch(`${running.origin}/api/stories`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ id: "s1", title: "并发故事" }),
		});
		expect(createRes.status).toBe(201);
		const created = (await createRes.json()) as StoryView;
		expect(created.headRevision).toBe(0);

		const n1 = running.store.appendNode({
			id: "n1",
			storyId: "s1",
			parentId: null,
			role: "user",
			raw: "玩家发言",
		});
		const n2 = running.store.appendNode({
			id: "n2",
			storyId: "s1",
			parentId: n1.id,
			role: "assistant",
			raw: "初始回复",
		});
		expect(running.store.getHeadState("s1").headRevision).toBe(2);

		// 1. POST /api/stories/:id/head 带过期 revision -> 409
		const staleHead = await fetch(`${running.origin}/api/stories/s1/head`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ nodeId: n1.id, expectedRevision: 1 }),
		});
		expect(staleHead.status).toBe(409);
		const staleHeadBody = (await staleHead.json()) as ApiErrorResponse;
		expect(staleHeadBody.error.code).toBe("conflict");
		const details = staleHeadBody.error.details as CasConflictErrorDetails;
		expect(details).toEqual({
			code: "CAS_CONFLICT",
			storyId: "s1",
			actualHeadId: n2.id,
			expectedRevision: 1,
			actualRevision: 2,
		});
		expect(running.store.getHead("s1")?.id).toBe(n2.id);

		// 2. POST /api/nodes/:id/swipe 带过期 expectedHeadId -> 409
		const staleSwipe = await fetch(
			`${running.origin}/api/nodes/${n2.id}/swipe`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					text: "冲突候选",
					expectedHeadId: n1.id,
				}),
			},
		);
		expect(staleSwipe.status).toBe(409);
		expect(running.store.listStoryNodes("s1")).toHaveLength(2);

		// 3. POST /api/nodes/:id/edit 带正确 expectedRevision -> 201 且 headRevision 递增
		const okEdit = await fetch(`${running.origin}/api/nodes/${n2.id}/edit`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				text: "编辑后回复",
				expectedHeadId: n2.id,
				expectedRevision: 2,
			}),
		});
		expect(okEdit.status).toBe(201);
		const editResult = (await okEdit.json()) as {
			readonly path: StoryPath;
		};
		expect(editResult.path.headRevision).toBe(3);

		// 4. POST /api/stories/:id/turns 带过期 expectedRevision -> 409（SSE 未开启）
		const staleTurn = await fetch(`${running.origin}/api/stories/s1/turns`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				text: "过期回合",
				expectedRevision: 2,
			}),
		});
		expect(staleTurn.status).toBe(409);
		const staleTurnBody = (await staleTurn.json()) as ApiErrorResponse;
		expect(staleTurnBody.error.code).toBe("conflict");
		expect((staleTurnBody.error.details as CasConflictErrorDetails).code).toBe(
			"CAS_CONFLICT",
		);
	});
});
