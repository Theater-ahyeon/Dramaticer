import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { updateStoryPluginScope } from "@dramaticer/core";
import { describe, expect, it, onTestFinished } from "vitest";
import {
	VISUAL_STAGE_PLUGIN_ID,
	buildStageModeStateView,
	extractExpressionZip,
	listStoryStageExpressions,
	normalizeEmotionLabel,
	sniffExpressionImage,
} from "../../media-runtime/src/index.js";
import { importStoryStageExpressions } from "../../server/src/visual-stage/expression-import.js";
import { openTempStore } from "./temp-store.js";

const MINI_PNG = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const MINI_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const MINI_WEBP = new Uint8Array([
	0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56,
	0x50, 0x38, 0x20,
]);
const MINI_GIF = Buffer.from("GIF89a\x01\x00\x01\x00", "binary");
const MINI_AVIF = Buffer.concat([
	Buffer.from([0x00, 0x00, 0x00, 0x18]),
	Buffer.from("ftypavif\x00\x00\x00\x00mif1avif", "ascii"),
]);
const MINI_AVIF_COMPAT = Buffer.concat([
	Buffer.from([0x00, 0x00, 0x00, 0x18]),
	Buffer.from("ftypmif1\x00\x00\x00\x00miafavis", "ascii"),
]);

interface TestZipEntry {
	readonly name: string;
	readonly bytes: Uint8Array;
	readonly method?: 0 | 8;
	readonly fakeUncompressedSize?: number;
}

function buildTestZip(entries: readonly TestZipEntry[]): Uint8Array {
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	for (const entry of entries) {
		const nameBuf = Buffer.from(entry.name, "utf8");
		const raw = Buffer.from(entry.bytes);
		const method = entry.method ?? 0;
		const payload = method === 8 ? deflateRawSync(raw) : raw;
		const sum = crc32(raw) >>> 0;
		const declaredUncomp = entry.fakeUncompressedSize ?? raw.length;

		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0x0800, 6);
		local.writeUInt16LE(method, 8);
		local.writeUInt32LE(sum, 14);
		local.writeUInt32LE(payload.length, 18);
		local.writeUInt32LE(declaredUncomp, 22);
		local.writeUInt16LE(nameBuf.length, 26);
		locals.push(local, nameBuf, payload);

		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(0x0800, 8);
		central.writeUInt16LE(method, 10);
		central.writeUInt32LE(sum, 16);
		central.writeUInt32LE(payload.length, 20);
		central.writeUInt32LE(declaredUncomp, 24);
		central.writeUInt16LE(nameBuf.length, 28);
		central.writeUInt32LE(offset, 42);
		centrals.push(central, nameBuf);

		offset += local.length + nameBuf.length + payload.length;
	}
	const cdBuf = Buffer.concat(centrals);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(cdBuf.length, 12);
	eocd.writeUInt32LE(offset, 16);
	return new Uint8Array(Buffer.concat([...locals, cdBuf, eocd]));
}

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(import.meta.dirname, prefix));
	onTestFinished(() => {
		rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
	});
	return dir;
}

describe("expression-pack 表情立绘解析与情绪规范化", () => {
	it("按文件头魔数精确识别 png/jpeg/webp/gif/avif 并拒绝伪装文件", () => {
		expect(sniffExpressionImage(MINI_PNG)?.mediaType).toBe("image/png");
		expect(sniffExpressionImage(MINI_JPEG)?.mediaType).toBe("image/jpeg");
		expect(sniffExpressionImage(MINI_WEBP)?.mediaType).toBe("image/webp");
		expect(sniffExpressionImage(MINI_GIF)?.mediaType).toBe("image/gif");
		expect(sniffExpressionImage(MINI_AVIF)?.mediaType).toBe("image/avif");
		expect(sniffExpressionImage(MINI_AVIF_COMPAT)?.mediaType).toBe(
			"image/avif",
		);
		expect(
			sniffExpressionImage(Buffer.from("<svg><script/></svg>", "utf8")),
		).toBeNull();
		expect(
			sniffExpressionImage(Buffer.from("plain text fake png", "utf8")),
		).toBeNull();
	});

	it("智能规范化中英文常见情绪并保留自定义标签（避免误匹配英文子串）", () => {
		expect(normalizeEmotionLabel("happy.png")).toBe("happy");
		expect(normalizeEmotionLabel("smile_01.webp")).toBe("happy");
		expect(normalizeEmotionLabel("开心.png")).toBe("happy");
		expect(normalizeEmotionLabel("喜悦.jpg")).toBe("happy");
		expect(normalizeEmotionLabel("angry.png")).toBe("angry");
		expect(normalizeEmotionLabel("生气.png")).toBe("angry");
		expect(normalizeEmotionLabel("愤怒.png")).toBe("angry");
		expect(normalizeEmotionLabel("sad.png")).toBe("sad");
		expect(normalizeEmotionLabel("cry.gif")).toBe("sad");
		expect(normalizeEmotionLabel("难过.png")).toBe("sad");
		expect(normalizeEmotionLabel("悲伤.png")).toBe("sad");
		expect(normalizeEmotionLabel("surprised.png")).toBe("surprised");
		expect(normalizeEmotionLabel("shock.png")).toBe("surprised");
		expect(normalizeEmotionLabel("惊讶.png")).toBe("surprised");
		expect(normalizeEmotionLabel("shy.png")).toBe("shy");
		expect(normalizeEmotionLabel("blush.avif")).toBe("shy");
		expect(normalizeEmotionLabel("害羞.png")).toBe("shy");
		expect(normalizeEmotionLabel("serious.png")).toBe("serious");
		expect(normalizeEmotionLabel("calm.png")).toBe("serious");
		expect(normalizeEmotionLabel("严肃.png")).toBe("serious");
		expect(normalizeEmotionLabel("冷静.png")).toBe("serious");
		expect(normalizeEmotionLabel("neutral.png")).toBe("neutral");
		expect(normalizeEmotionLabel("default.png")).toBe("neutral");
		expect(normalizeEmotionLabel("默认.png")).toBe("neutral");
		expect(normalizeEmotionLabel("林晚_微笑_01.png", "林晚")).toBe("happy");
		expect(normalizeEmotionLabel("02_生气.webp", "林晚")).toBe("angry");
		expect(normalizeEmotionLabel("smug.png")).toBe("smug");
		expect(normalizeEmotionLabel("傲娇.webp")).toBe("傲娇");
		expect(normalizeEmotionLabel("crystal.png")).toBe("crystal");
		expect(normalizeEmotionLabel("gladiator.png")).toBe("gladiator");
	});

	it("安全解包 ZIP：支持 deflate/store、跳过 __MACOSX/目录/隐藏与伪图片，拦截 Zip-Bomb", () => {
		const validZip = buildTestZip([
			{ name: "expressions/", bytes: new Uint8Array() },
			{ name: "expressions/smile.png", bytes: MINI_PNG, method: 8 },
			{ name: "expressions/生气.webp", bytes: MINI_WEBP, method: 8 },
			{ name: "expressions/blush.avif", bytes: MINI_AVIF, method: 0 },
			{ name: "__MACOSX/expressions/._smile.png", bytes: MINI_PNG },
			{ name: "expressions/.DS_Store", bytes: Buffer.from("ds") },
			{ name: "../escape.png", bytes: MINI_PNG },
			{ name: "expressions/fake.png", bytes: Buffer.from("not-an-image") },
		]);
		const extracted = extractExpressionZip(validZip);
		expect(extracted.images.map((i) => i.fileName)).toEqual([
			"expressions/smile.png",
			"expressions/生气.webp",
			"expressions/blush.avif",
		]);
		expect(extracted.images.map((i) => i.mediaType)).toEqual([
			"image/png",
			"image/webp",
			"image/avif",
		]);
		expect(extracted.skipped).toHaveLength(4);

		// 条目数上限拦截
		const tooManyZip = buildTestZip([
			{ name: "a.png", bytes: MINI_PNG },
			{ name: "b.png", bytes: MINI_PNG },
			{ name: "c.png", bytes: MINI_PNG },
		]);
		expect(() => extractExpressionZip(tooManyZip, { maxEntries: 2 })).toThrow(
			/条目数/,
		);

		// 伪造头部大小的 Zip-Bomb（头声称 16 字节，实际解压 64 KiB）
		const bombPayload = Buffer.alloc(64 * 1024, 0x41);
		const bombZip = buildTestZip([
			{
				name: "bomb.png",
				bytes: bombPayload,
				method: 8,
				fakeUncompressedSize: 16,
			},
		]);
		expect(() =>
			extractExpressionZip(bombZip, { maxEntryBytes: 1024 }),
		).toThrow(/安全上限/);

		// 总解压体积上限拦截
		const totalLimitZip = buildTestZip([
			{ name: "a.png", bytes: Buffer.concat([MINI_PNG, Buffer.alloc(600)]) },
			{ name: "b.png", bytes: Buffer.concat([MINI_PNG, Buffer.alloc(600)]) },
		]);
		expect(() =>
			extractExpressionZip(totalLimitZip, {
				maxEntryBytes: 1024,
				maxTotalBytes: 900,
			}),
		).toThrow(/安全上限/);
	});

	it("持久化表情立绘到 story_media 并与 stage-mode 情绪自动联动（含 .charx 兼容与默认回退）", async () => {
		const mediaDir = makeTempDir(".tmp-expr-media-");
		const { store } = openTempStore();
		store.createStory({ id: "s-expr", title: "表情联动" });
		store.updateStorySettings("s-expr", { cardName: "星澜" });
		updateStoryPluginScope(store, "s-expr", {
			switches: { [VISUAL_STAGE_PLUGIN_ID]: true },
		});

		const lin = store.upsertEntity({
			storyId: "s-expr",
			kind: "character",
			name: "林晚",
			aliases: ["小晚"],
			source: "player",
		});
		store.upsertEntity({
			storyId: "s-expr",
			kind: "character",
			name: "星澜",
			aliases: [],
			source: "player",
		});

		// 模拟 .charx 导入已存的主立绘与 extraPortraits
		store.insertStoryMedia("s-expr", {
			slot: "portrait",
			name: "星澜",
			fileName: "story-media/seed/main.webp",
			mediaType: "image/webp",
			byteSize: MINI_WEBP.length,
		});
		store.insertStoryMedia("s-expr", {
			slot: "portrait",
			name: "微笑",
			fileName: "story-media/seed/smile.png",
			mediaType: "image/png",
			byteSize: MINI_PNG.length,
		});
		store.insertStoryMedia("s-expr", {
			slot: "portrait",
			name: "林晚",
			fileName: "story-media/seed/lin.png",
			mediaType: "image/png",
			byteSize: MINI_PNG.length,
		});

		// 为「林晚」通过 ZIP + 多图批量导入表情包（含同批次重复情绪跳过）
		const packZip = buildTestZip([
			{ name: "林晚_happy.png", bytes: MINI_PNG, method: 8 },
			{ name: "smile.png", bytes: MINI_PNG, method: 8 },
			{ name: "害羞.avif", bytes: MINI_AVIF, method: 0 },
		]);
		const importRes = await importStoryStageExpressions({
			store,
			mediaDir,
			storyId: "s-expr",
			request: {
				characterName: "林晚",
				zipBase64: Buffer.from(packZip).toString("base64"),
				files: [
					{
						fileName: "傲娇.webp",
						dataBase64: Buffer.from(MINI_WEBP).toString("base64"),
					},
				],
			},
		});
		expect(importRes.imported.map((item) => item.emotion)).toEqual([
			"happy",
			"shy",
			"傲娇",
		]);
		expect(importRes.skipped).toHaveLength(1);
		expect(importRes.skipped[0]?.fileName).toBe("smile.png");

		const savedRec = store.getStoryMedia("s-expr", "portrait", "林晚::shy");
		expect(savedRec).not.toBeNull();
		expect(savedRec?.mediaType).toBe("image/avif");
		expect(existsSync(join(mediaDir, savedRec?.fileName ?? ""))).toBe(true);
		expect(readFileSync(join(mediaDir, savedRec?.fileName ?? ""))).toEqual(
			MINI_AVIF,
		);

		// GET 列表同时兼容表情包与 .charx extraPortraits
		const listed = listStoryStageExpressions(store, "s-expr");
		expect(listed.totalExpressions).toBe(4);
		const xinglanGroup = listed.characters.find(
			(g) => g.characterName === "星澜",
		);
		expect(xinglanGroup?.expressions[0]).toMatchObject({
			emotion: "happy",
			mediaName: "微笑",
			source: "charx",
		});

		// 验证 stage-mode 根据角色 mood 自动切换立绘，无匹配时回退默认立绘
		const a1 = store.appendNode({
			storyId: "s-expr",
			parentId: null,
			role: "assistant",
			raw: "星澜微笑着看向微微脸红的林晚。",
		});
		store.saveSceneLog({
			nodeId: a1.id,
			storyId: "s-expr",
			present: ["星澜", "小晚"],
			beat: "重逢",
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.appendStateDiffs([
			{
				storyId: "s-expr",
				nodeId: a1.id,
				path: ["character", "星澜"],
				op: "set",
				value: { mood: "喜悦" },
				source: "scene_log",
			},
			{
				storyId: "s-expr",
				nodeId: a1.id,
				path: ["character", lin.name],
				op: "set",
				value: { mood: "有些害羞，微微脸红" },
				source: "scene_log",
			},
		]);

		const stage1 = buildStageModeStateView(store, "s-expr");
		const stageXinglan = stage1.characters.find((c) => c.name === "星澜");
		const stageLin = stage1.characters.find((c) => c.name === "林晚");
		expect(stageXinglan?.portraitUrl).toBe(
			`/api/stories/s-expr/media/portrait/${encodeURIComponent("微笑")}`,
		);
		expect(stageLin?.portraitUrl).toBe(
			`/api/stories/s-expr/media/portrait/${encodeURIComponent("林晚::shy")}`,
		);

		// 切换到自定义情绪「傲娇」与无匹配情绪回退默认立绘
		const a2 = store.appendNode({
			storyId: "s-expr",
			parentId: a1.id,
			role: "assistant",
			raw: "林晚哼了一声，星澜陷入沉思。",
		});
		store.saveSceneLog({
			nodeId: a2.id,
			storyId: "s-expr",
			present: ["星澜", "林晚"],
			beat: "拌嘴",
			sceneEnds: false,
			sceneCard: null,
			bits: [],
			conditions: [],
			states: [],
			quotes: { submitted: 0, verified: 0 },
			repairs: [],
		});
		store.appendStateDiffs([
			{
				storyId: "s-expr",
				nodeId: a2.id,
				path: ["character", "星澜"],
				op: "set",
				value: { mood: "陷入沉思" },
				source: "scene_log",
			},
			{
				storyId: "s-expr",
				nodeId: a2.id,
				path: ["character", "林晚"],
				op: "set",
				value: { mood: "傲娇" },
				source: "scene_log",
			},
		]);

		const stage2 = buildStageModeStateView(store, "s-expr");
		expect(stage2.characters.find((c) => c.name === "星澜")?.portraitUrl).toBe(
			`/api/stories/s-expr/media/portrait/${encodeURIComponent("星澜")}`,
		);
		expect(stage2.characters.find((c) => c.name === "林晚")?.portraitUrl).toBe(
			`/api/stories/s-expr/media/portrait/${encodeURIComponent("林晚::傲娇")}`,
		);
	});
});
