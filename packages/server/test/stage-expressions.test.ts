import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import type {
	StageExpressionImportResult,
	StageExpressionsView,
	StageModeStateView,
} from "@dramaticer/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { type RunningServer, startServer } from "../src/index.js";

const MINI_PNG = Buffer.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const MINI_WEBP = Buffer.from([
	0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56,
	0x50, 0x38, 0x20,
]);

function buildZip(
	entries: Readonly<Record<string, Uint8Array>>,
	deflate = true,
): Buffer {
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	const list = Object.entries(entries);
	for (const [name, content] of list) {
		const nameBuf = Buffer.from(name, "utf8");
		const raw = Buffer.from(content);
		const method = deflate ? 8 : 0;
		const body = deflate ? deflateRawSync(raw) : raw;
		const sum = crc32(raw) >>> 0;
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0x0800, 6);
		local.writeUInt16LE(method, 8);
		local.writeUInt32LE(sum, 14);
		local.writeUInt32LE(body.length, 18);
		local.writeUInt32LE(raw.length, 22);
		local.writeUInt16LE(nameBuf.length, 26);
		locals.push(local, nameBuf, body);

		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(0x0800, 8);
		central.writeUInt16LE(method, 10);
		central.writeUInt32LE(sum, 16);
		central.writeUInt32LE(body.length, 20);
		central.writeUInt32LE(raw.length, 24);
		central.writeUInt16LE(nameBuf.length, 28);
		central.writeUInt32LE(offset, 42);
		centrals.push(central, nameBuf);
		offset += local.length + nameBuf.length + body.length;
	}
	const cdBuf = Buffer.concat(centrals);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(list.length, 8);
	eocd.writeUInt16LE(list.length, 10);
	eocd.writeUInt32LE(cdBuf.length, 12);
	eocd.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, cdBuf, eocd]);
}

async function startTestServer(): Promise<RunningServer> {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-stage-expr-"));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	const webRoot = join(dir, "web");
	mkdirSync(webRoot, { recursive: true });
	writeFileSync(
		join(webRoot, "index.html"),
		"<!doctype html><title>app</title>",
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

describe("视觉舞台表情立绘导入与情绪联动 HTTP 路由", () => {
	it("支持 ZIP 与多图导入、列出 .charx 附带表情、经 /media/portrait 提供图像并驱动 /stage 情绪切换", async () => {
		const running = await startTestServer();

		// 1. 导入带内置表情立绘的 .charx 卡
		const charxCard = {
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "星澜",
				description: "观测站守望者。",
				first_mes: "星澜抬头看向夜空。",
				assets: [
					{
						type: "icon",
						uri: "embedded://assets/icon/main.webp",
						name: "main",
						ext: "webp",
					},
					{
						type: "emotion",
						uri: "embedded://assets/emotion/angry.png",
						name: "愤怒",
						ext: "png",
					},
				],
			},
		};
		const charxBytes = buildZip({
			"card.json": Buffer.from(JSON.stringify(charxCard), "utf8"),
			"assets/icon/main.webp": MINI_WEBP,
			"assets/emotion/angry.png": MINI_PNG,
		});
		const createdRes = await fetch(`${running.origin}/api/stories/from-card`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				card: { format: "charx", data: charxBytes.toString("base64") },
			}),
		});
		expect(createdRes.status).toBe(201);
		const created = (await createdRes.json()) as {
			readonly story: { readonly id: string };
		};
		const storyId = created.story.id;

		// 2. 开启 native.visual-stage
		const enableRes = await fetch(
			`${running.origin}/api/stories/${storyId}/plugins`,
			{
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ switches: { "native.visual-stage": true } }),
			},
		);
		expect(enableRes.status).toBe(200);

		// 3. 通过 POST /visual-stage/expressions/import 导入 ZIP 表情包
		const exprZip = buildZip({
			"pack/开心.png": MINI_PNG,
			"pack/default.webp": MINI_WEBP,
			"__MACOSX/._开心.png": MINI_PNG,
			"pack/readme.txt": Buffer.from("skip me", "utf8"),
		});
		const importRes = await fetch(
			`${running.origin}/api/stories/${storyId}/visual-stage/expressions/import`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					characterName: "星澜",
					zipBase64: exprZip.toString("base64"),
				}),
			},
		);
		expect(importRes.status).toBe(200);
		const imported = (await importRes.json()) as StageExpressionImportResult;
		expect(imported.characterName).toBe("星澜");
		expect(imported.imported.map((item) => item.emotion)).toEqual([
			"happy",
			"neutral",
		]);
		expect(imported.skipped).toHaveLength(2);

		// 4. 拉取导入的表情立绘实际图片字节
		const happyItem = imported.imported.find((i) => i.emotion === "happy");
		expect(happyItem).toBeDefined();
		const mediaRes = await fetch(`${running.origin}${happyItem?.url}`);
		expect(mediaRes.status).toBe(200);
		expect(mediaRes.headers.get("content-type")).toBe("image/png");
		expect(Buffer.from(await mediaRes.arrayBuffer())).toEqual(MINI_PNG);

		// 5. GET /visual-stage/expressions 同时列出表情包与 .charx 附带表情
		const listRes = await fetch(
			`${running.origin}/api/stories/${storyId}/visual-stage/expressions`,
		);
		expect(listRes.status).toBe(200);
		const listed = (await listRes.json()) as StageExpressionsView;
		expect(listed.totalExpressions).toBe(3);
		const xinglan = listed.characters.find((c) => c.characterName === "星澜");
		expect(xinglan?.expressions.map((e) => e.emotion)).toEqual([
			"happy",
			"angry",
			"neutral",
		]);

		// 6. 写入角色神态并通过 GET /stage 验证自动切换表情立绘
		const head = running.store.getHead(storyId);
		expect(head).not.toBeNull();
		const nodeId = head?.id ?? "";
		running.store.appendStateDiffs([
			{
				storyId,
				nodeId,
				path: ["character", "星澜"],
				op: "set",
				value: { mood: "生气" },
				source: "scene_log",
			},
		]);
		const stageAngry = (await (
			await fetch(`${running.origin}/api/stories/${storyId}/stage`)
		).json()) as StageModeStateView;
		expect(stageAngry.characters[0]?.portraitUrl).toBe(
			`/api/stories/${encodeURIComponent(storyId)}/media/portrait/${encodeURIComponent("愤怒")}`,
		);

		running.store.appendStateDiffs([
			{
				storyId,
				nodeId,
				path: ["character", "星澜"],
				op: "set",
				value: { mood: "微笑" },
				source: "scene_log",
			},
		]);
		const stageHappy = (await (
			await fetch(`${running.origin}/api/stories/${storyId}/stage`)
		).json()) as StageModeStateView;
		expect(stageHappy.characters[0]?.portraitUrl).toBe(happyItem?.url);

		// 7. 停用 native.visual-stage 时返回 409
		await fetch(`${running.origin}/api/stories/${storyId}/plugins`, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ switches: { "native.visual-stage": false } }),
		});
		const blockedGet = await fetch(
			`${running.origin}/api/stories/${storyId}/visual-stage/expressions`,
		);
		expect(blockedGet.status).toBe(409);
		const blockedPost = await fetch(
			`${running.origin}/api/stories/${storyId}/visual-stage/expressions/import`,
			{
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					characterName: "星澜",
					files: [
						{ fileName: "happy.png", dataBase64: MINI_PNG.toString("base64") },
					],
				}),
			},
		);
		expect(blockedPost.status).toBe(409);
	});
});
