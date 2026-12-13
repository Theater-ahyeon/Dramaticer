import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { saveStoryGreetings } from "@dramaticer/core";
import {
	buildDefaultCardPng,
	parseCharacterCardCharx,
	parseCharacterCardPng,
} from "@dramaticer/st-compat";
import { unzipSync } from "fflate";
import { decode as decodeText } from "png-chunk-text";
import extractChunks from "png-chunks-extract";
import { describe, expect, it, onTestFinished } from "vitest";
import { startServer } from "../src/index.js";

function tempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "dramaticer-w2m2-export-"));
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

describe("W2-M2 角色卡导出格式（.png / .charx）与故事包往返校验", () => {
	it("PNG 导出含合法魔数与双写 chara/ccv3 块，且可经 /api/stories/from-card 往返导入", async () => {
		const dir = tempDir();
		const mediaDir = join(dir, "images");
		const coverPng = buildDefaultCardPng();
		mkdirSync(join(mediaDir, "story-media", "s-png"), { recursive: true });
		writeFileSync(
			join(mediaDir, "story-media", "s-png", "cover.png"),
			coverPng,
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
			id: "s-png",
			title: "星图司档案",
		});
		running.store.updateStorySettings(story.id, {
			cardName: "叶青",
			characterPrompt: "你扮演星图司的值夜观测员叶青。",
		});
		running.store.upsertWorldAxiom({
			storyId: story.id,
			title: "星图律",
			content: "子时后星象仪指针不得逆转。",
			enabled: true,
		});
		saveStoryGreetings(running.store, story.id, [
			"铜制星象仪在子夜发出轻响。",
			"值夜室门外传来三声敲门。",
		]);
		running.store.insertStoryMedia(story.id, {
			slot: "cover",
			name: "cover",
			fileName: "story-media/s-png/cover.png",
			mediaType: "image/png",
			byteSize: coverPng.byteLength,
		});

		const res = await fetch(
			`${running.origin}/api/stories/${story.id}/export-card?format=png`,
		);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("image/png");
		const pngBytes = new Uint8Array(await res.arrayBuffer());
		// PNG 文件头魔数 89 50 4E 47 0D 0A 1A 0A
		expect(Array.from(pngBytes.subarray(0, 8))).toEqual([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		]);

		const chunks = extractChunks(pngBytes);
		const textMap = new Map<string, string>();
		for (const chunk of chunks) {
			if (chunk.name === "tEXt") {
				const decoded = decodeText(chunk);
				textMap.set(decoded.keyword, decoded.text);
			}
		}
		expect(textMap.has("chara")).toBe(true);
		expect(textMap.has("ccv3")).toBe(true);

		const parsed = parseCharacterCardPng(pngBytes);
		expect(parsed.name).toBe("叶青");
		expect(parsed.scenario).toContain("星图律");
		expect(parsed.firstMessage).toBe("铜制星象仪在子夜发出轻响。");
		expect(parsed.alternateGreetings).toEqual(["值夜室门外传来三声敲门。"]);

		// 经 HTTP 导入端点往返导入
		const reimportRes = await fetch(`${running.origin}/api/stories/from-card`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				card: {
					format: "png",
					data: Buffer.from(pngBytes).toString("base64"),
				},
			}),
		});
		expect(reimportRes.status).toBe(201);
		const reimported = (await reimportRes.json()) as {
			readonly story: { readonly id: string };
			readonly cardName: string;
		};
		expect(reimported.cardName).toBe("叶青");
	});

	it("CharX 与 .dramaticer.zip 导出包含合法 ZIP 条目并支持无损往返", async () => {
		const dir = tempDir();
		const mediaDir = join(dir, "images");
		const coverPng = buildDefaultCardPng();
		const portraitPng = new Uint8Array([
			0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4,
		]);
		mkdirSync(join(mediaDir, "story-media", "s-charx"), { recursive: true });
		writeFileSync(
			join(mediaDir, "story-media", "s-charx", "cover.png"),
			coverPng,
		);
		writeFileSync(
			join(mediaDir, "story-media", "s-charx", "portrait.png"),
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
			id: "s-charx",
			title: "雾港旧书店",
		});
		running.store.updateStorySettings(story.id, {
			cardName: "顾舟",
			characterPrompt: "你扮演旧书店老板顾舟。",
		});
		running.store.appendNode({
			storyId: story.id,
			parentId: null,
			role: "assistant",
			raw: "雨点敲打在书店玻璃橱窗上。",
		});
		running.store.insertStoryMedia(story.id, {
			slot: "cover",
			name: "cover",
			fileName: "story-media/s-charx/cover.png",
			mediaType: "image/png",
			byteSize: coverPng.byteLength,
		});
		running.store.insertStoryMedia(story.id, {
			slot: "portrait",
			name: "顾舟立绘",
			fileName: "story-media/s-charx/portrait.png",
			mediaType: "image/png",
			byteSize: portraitPng.byteLength,
		});

		// CharX 检查 ZIP 条目、card.json 与立绘资产
		const charxRes = await fetch(
			`${running.origin}/api/stories/${story.id}/export-card?format=charx`,
		);
		expect(charxRes.status).toBe(200);
		expect(charxRes.headers.get("content-type")).toBe("application/zip");
		const charxBytes = new Uint8Array(await charxRes.arrayBuffer());
		expect(charxBytes[0]).toBe(0x50);
		expect(charxBytes[1]).toBe(0x4b);

		const entries = unzipSync(charxBytes);
		expect("card.json" in entries).toBe(true);
		const parsedCharx = parseCharacterCardCharx(charxBytes);
		expect(parsedCharx.card.spec).toBe("chara_card_v3");
		expect(parsedCharx.card.name).toBe("顾舟");
		expect(parsedCharx.cover).not.toBeNull();
		expect(parsedCharx.assets.some((a) => a.name === "顾舟立绘")).toBe(true);

		const reimportCharx = await fetch(
			`${running.origin}/api/stories/from-card`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					card: {
						format: "charx",
						data: Buffer.from(charxBytes).toString("base64"),
					},
				}),
			},
		);
		expect(reimportCharx.status).toBe(201);

		// .dramaticer.zip 导出与导入往返
		const packRes = await fetch(
			`${running.origin}/api/stories/${story.id}/export-pack`,
		);
		expect(packRes.status).toBe(200);
		const packBytes = new Uint8Array(await packRes.arrayBuffer());
		const packEntries = unzipSync(packBytes);
		expect("manifest.yaml" in packEntries).toBe(true);
		expect("world.yaml" in packEntries).toBe(true);

		const reimportPack = await fetch(
			`${running.origin}/api/stories/from-pack`,
			{
				method: "POST",
				headers: { "Content-Type": "application/zip" },
				body: packBytes,
			},
		);
		expect(reimportPack.status).toBe(201);
	});
});
