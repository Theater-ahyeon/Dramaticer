import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_TTS_STORY_SETTINGS } from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

async function startTtsServer(): Promise<RunningServer> {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-tts-"));
	onTestFinished(() =>
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 6,
			retryDelay: 50,
		}),
	);
	const running = await startServer({
		dbPath: join(dir, "story.db"),
		webRoot: dir,
		host: "127.0.0.1",
		port: 0,
		password: null,
		log: () => {},
	});
	onTestFinished(() => running.close());
	running.store.createStory({ id: "story-1", title: "朗读测试" });
	const character = running.store.upsertEntity({
		storyId: "story-1",
		kind: "character",
		name: "林雪",
		source: "test",
	});
	return running;
}

function request(
	origin: string,
	path: string,
	method: string,
	body?: unknown,
): Promise<Response> {
	return fetch(`${origin}${path}`, {
		method,
		headers: { "Content-Type": "application/json" },
		...(body === undefined ? {} : { body: JSON.stringify(body) }),
	});
}

describe("未启用视觉舞台时的故事 TTS", () => {
	it("读取默认设置、保存角色音色并在刷新后读回", async () => {
		const running = await startTtsServer();
		const base = "/api/stories/story-1/tts";
		const initial = await request(running.origin, base, "GET");
		expect(initial.status).toBe(200);
		const initialView = await initial.json();
		expect(initialView.settings).toEqual(DEFAULT_TTS_STORY_SETTINGS);
		expect(initialView.characters).toEqual([
			expect.objectContaining({ name: "林雪" }),
		]);

		const settings = {
			...DEFAULT_TTS_STORY_SETTINGS,
			enabled: true,
			narrator: {
				voice: "narrator-voice",
				rate: 1,
				pitch: 1,
				lang: "zh-CN",
			},
			characters: [
				{
					entityId: initialView.characters[0].entityId,
					characterName: "林雪",
					config: {
						voice: "linxue-voice",
						rate: 1.1,
						pitch: 0.9,
						lang: "zh-CN",
					},
				},
			],
		};
		const saved = await request(running.origin, base, "PUT", { settings });
		expect(saved.status).toBe(200);
		expect((await saved.json()).settings).toEqual(settings);

		const reread = await request(running.origin, base, "GET");
		expect(reread.status).toBe(200);
		expect((await reread.json()).settings).toEqual(settings);
	});

	it("归因与朗读接口不依赖视觉舞台，缺失故事仍返回 404", async () => {
		const running = await startTtsServer();
		const attributed = await request(
			running.origin,
			"/api/stories/story-1/tts/attribute",
			"POST",
			{ raw: "林雪说道：「走吧。」" },
		);
		expect(attributed.status).toBe(200);
		expect(await attributed.json()).toMatchObject({
			storyId: "story-1",
			paragraphs: [expect.objectContaining({ speakerName: "林雪" })],
		});

		const speak = await request(
			running.origin,
			"/api/stories/story-1/tts/speak",
			"POST",
			{ text: "你好" },
		);
		expect(speak.status).toBe(409);
		expect(await speak.json()).toMatchObject({
			error: { message: "当前未开启兼容语音接口朗读模式" },
		});

		for (const suffix of ["", "/attribute", "/speak"]) {
			const missing = await request(
				running.origin,
				`/api/stories/missing/tts${suffix}`,
				suffix === "" ? "GET" : "POST",
				suffix === "" ? undefined : { raw: "你好", text: "你好" },
			);
			expect(missing.status).toBe(404);
		}
	});
});
