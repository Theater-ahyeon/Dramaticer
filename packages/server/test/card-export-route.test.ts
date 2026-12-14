import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createWorldsmithSession,
	saveStoryGreetings,
	updateWorldsmithSession,
} from "@dramaticer/core";
import {
	buildDefaultCardPng,
	parseCharacterCardCharx,
	parseCharacterCardPng,
} from "@dramaticer/st-compat";
import { describe, expect, it, onTestFinished } from "vitest";
import { startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-card-export-"));
	onTestFinished(() =>
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 6,
			retryDelay: 50,
		}),
	);
	return dir;
}

describe("标准角色卡导出路由（stories & worldsmith）", () => {
	it("GET /api/stories/:id/export-card 支持 .png 与 .charx 导出并带出封面与人物立绘", async () => {
		const dir = tempDir();
		const mediaDir = join(dir, "images");
		const coverPng = buildDefaultCardPng();
		const portraitPng = buildDefaultCardPng();
		mkdirSync(join(mediaDir, "story-media", "s1"), { recursive: true });
		writeFileSync(join(mediaDir, "story-media", "s1", "cover.png"), coverPng);
		writeFileSync(
			join(mediaDir, "story-media", "s1", "portrait-lin.png"),
			portraitPng,
		);

		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			images: { path: join(dir, "images.yaml"), mediaDir },
			log: () => {},
		});
		onTestFinished(() => running.close());

		const story = running.store.createStory({
			id: "story-card-route",
			title: "青铜钟楼",
		});
		running.store.updateStorySettings(story.id, {
			cardName: "苏晚",
			characterPrompt: "你扮演钟楼记录员苏晚。",
		});
		running.store.upsertWorldAxiom({
			storyId: story.id,
			title: "钟声法则",
			content: "子夜钟鸣时城中所有影子都会停顿三秒。",
			enabled: true,
		});
		saveStoryGreetings(running.store, story.id, ["雨丝打在青铜钟面上。"]);
		running.store.insertStoryMedia(story.id, {
			slot: "cover",
			name: "cover",
			fileName: "story-media/s1/cover.png",
			mediaType: "image/png",
			byteSize: coverPng.byteLength,
		});
		running.store.insertStoryMedia(story.id, {
			slot: "portrait",
			name: "苏晚",
			fileName: "story-media/s1/cover.png",
			mediaType: "image/png",
			byteSize: coverPng.byteLength,
		});
		running.store.insertStoryMedia(story.id, {
			slot: "portrait",
			name: "陆沉",
			fileName: "story-media/s1/portrait-lin.png",
			mediaType: "image/png",
			byteSize: portraitPng.byteLength,
		});

		// 1. PNG
		const pngRes = await fetch(
			`${running.origin}/api/stories/${story.id}/export-card?format=png`,
		);
		expect(pngRes.status).toBe(200);
		expect(pngRes.headers.get("content-type")).toBe("image/png");
		expect(pngRes.headers.get("content-disposition")).toContain(
			"filename*=UTF-8''",
		);
		const pngBytes = new Uint8Array(await pngRes.arrayBuffer());
		const parsedPng = parseCharacterCardPng(pngBytes);
		expect(parsedPng.name).toBe("苏晚");
		expect(parsedPng.firstMessage).toBe("雨丝打在青铜钟面上。");
		expect(parsedPng.scenario).toContain("钟声法则");

		// 2. CharX（去重与封面同文件的立绘，仅额外带出陆沉立绘）
		const charxRes = await fetch(
			`${running.origin}/api/stories/${story.id}/export-card?format=charx`,
		);
		expect(charxRes.status).toBe(200);
		expect(charxRes.headers.get("content-type")).toBe("application/zip");
		const charxBytes = new Uint8Array(await charxRes.arrayBuffer());
		const parsedCharx = parseCharacterCardCharx(charxBytes);
		expect(parsedCharx.card.name).toBe("苏晚");
		expect(parsedCharx.cover).not.toBeNull();
		expect(parsedCharx.assets.some((a) => a.name === "陆沉")).toBe(true);

		// 3. 参数校验与 404
		const badFormat = await fetch(
			`${running.origin}/api/stories/${story.id}/export-card?format=json`,
		);
		expect(badFormat.status).toBe(400);

		const missingStory = await fetch(
			`${running.origin}/api/stories/missing-story/export-card?format=png`,
		);
		expect(missingStory.status).toBe(404);
	});

	it("GET /api/worldsmith/sessions/:id/export-card 支持未定稿草案直接导出 .png / .charx 且不污染书架", async () => {
		const dir = tempDir();
		const running = await startServer({
			dbPath: join(dir, "story.db"),
			webRoot: join(dir, "web"),
			host: "127.0.0.1",
			port: 0,
			password: null,
			log: () => {},
		});
		onTestFinished(() => running.close());

		const created = createWorldsmithSession(running.store, {
			title: "雪原商队",
		});
		updateWorldsmithSession(running.store, created.id, {
			title: "雪原商队",
			draft: {
				...created.draft,
				title: "雪原商队",
				worldAxioms: [
					{
						key: "ax-1",
						title: "冰原契约",
						content: "任何商队过隘口前必须向灯塔登记。",
						enabled: true,
					},
				],
				entities: [
					{
						key: "e-1",
						name: "白川",
						kind: "character",
						aliases: ["向导"],
						roleInStory: "protagonist",
						summary: "雪原向导",
						publicProfile: "戴厚毛皮兜帽",
						deepProfile: "",
						secrets: [],
						habits: ["听风辨雪"],
					},
				],
				openingGreeting: "暴风雪刚停，商队铃声从山口传来。",
			},
		});

		const beforeCount = running.store.listStories().length;

		const pngRes = await fetch(
			`${running.origin}/api/worldsmith/sessions/${encodeURIComponent(created.id)}/export-card?format=png`,
		);
		expect(pngRes.status).toBe(200);
		const parsedPng = parseCharacterCardPng(
			new Uint8Array(await pngRes.arrayBuffer()),
		);
		expect(parsedPng.name).toBe("白川");
		expect(parsedPng.creatorNotes).toContain("雪原商队");
		expect(parsedPng.scenario).toContain("冰原契约");
		expect(parsedPng.firstMessage).toContain("暴风雪刚停");

		const charxRes = await fetch(
			`${running.origin}/api/worldsmith/sessions/${encodeURIComponent(created.id)}/export-card?format=charx`,
		);
		expect(charxRes.status).toBe(200);
		const parsedCharx = parseCharacterCardCharx(
			new Uint8Array(await charxRes.arrayBuffer()),
		);
		expect(parsedCharx.card.name).toBe("白川");
		expect(parsedCharx.cover).not.toBeNull();

		// 确认未污染主库书架
		expect(running.store.listStories().length).toBe(beforeCount);
	});
});
