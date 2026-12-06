import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import {
	createStCardContentCodec,
	decodeZipEntryName,
	isZipData,
	parseCharacterCardCharx,
	parseCharacterCardFile,
} from "../src/index.js";

const MINI_PNG = Uint8Array.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
	0x48, 0x44, 0x52,
]);

const MINI_WEBP = Uint8Array.from([
	0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56,
	0x50, 0x38, 0x20,
]);

const MINI_JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

/** 构造原始 ZIP 字节流，可精确控制文件名原始字节、bit 11 UTF-8 标志与额外字段。 */
function buildRawZip(
	entries: readonly {
		readonly nameBytes: Uint8Array;
		readonly data: Uint8Array;
		readonly utf8Flag?: boolean;
		readonly compress?: boolean;
		readonly extra?: Uint8Array;
	}[],
): Uint8Array {
	const localChunks: Buffer[] = [];
	const centralChunks: Buffer[] = [];
	let offset = 0;

	for (const entry of entries) {
		const gpFlag = entry.utf8Flag === true ? 0x0800 : 0;
		const method = entry.compress ? 8 : 0;
		const payload = entry.compress
			? deflateRawSync(Buffer.from(entry.data))
			: Buffer.from(entry.data);
		const nameBuf = Buffer.from(entry.nameBytes);
		const extraBuf = Buffer.from(entry.extra ?? new Uint8Array(0));

		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(gpFlag, 6);
		local.writeUInt16LE(method, 8);
		local.writeUInt32LE(payload.length, 18);
		local.writeUInt32LE(entry.data.length, 22);
		local.writeUInt16LE(nameBuf.length, 26);
		local.writeUInt16LE(extraBuf.length, 28);
		localChunks.push(local, nameBuf, extraBuf, payload);

		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(gpFlag, 8);
		central.writeUInt16LE(method, 10);
		central.writeUInt32LE(payload.length, 20);
		central.writeUInt32LE(entry.data.length, 24);
		central.writeUInt16LE(nameBuf.length, 28);
		central.writeUInt16LE(extraBuf.length, 30);
		central.writeUInt32LE(offset, 42);
		centralChunks.push(central, nameBuf, extraBuf);

		offset += local.length + nameBuf.length + extraBuf.length + payload.length;
	}

	const centralBuf = Buffer.concat(centralChunks);
	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(centralBuf.length, 12);
	eocd.writeUInt32LE(offset, 16);

	return new Uint8Array(Buffer.concat([...localChunks, centralBuf, eocd]));
}

describe("CharX V3 ZIP 角色卡解析与非 UTF-8 文件名容错解码", () => {
	it("解析标准 CCv3 .charx（兼容 embeded:// 与 embedded://），提取封面与 assets/ 静态资源", async () => {
		const cardJson = JSON.stringify({
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "星澜",
				description: "来自归档的 V3 角色",
				first_mes: "夜色正好。",
				assets: [
					{
						type: "icon",
						uri: "embeded://assets/icon/images/main.webp",
						name: "main",
						ext: "webp",
					},
					{
						type: "emotion",
						uri: "embedded://assets/emotion/smile.png",
						name: "微笑",
						ext: "png",
					},
					{
						type: "background",
						uri: "embeded://assets/background/hall.jpg",
						name: "大厅",
						ext: "jpg",
					},
				],
			},
		});

		const zipBytes = zipSync({
			"card.json": Buffer.from(cardJson, "utf8"),
			"assets/icon/images/main.webp": MINI_WEBP,
			"assets/emotion/smile.png": MINI_PNG,
			"assets/background/hall.jpg": MINI_JPEG,
			"__MACOSX/._card.json": Buffer.from("junk"),
		});

		expect(isZipData(zipBytes)).toBe(true);
		const parsed = parseCharacterCardCharx(zipBytes);
		expect(parsed.card.spec).toBe("chara_card_v3");
		expect(parsed.card.name).toBe("星澜");
		expect(parsed.cover).not.toBeNull();
		expect(parsed.cover?.path).toBe("assets/icon/images/main.webp");
		expect(parsed.cover?.mediaType).toBe("image/webp");
		expect(parsed.cover?.bytes).toEqual(MINI_WEBP);
		expect(parsed.assets).toHaveLength(3);
		expect(
			parsed.assets.map((a) => `${a.type}:${a.name}:${a.mediaType}`),
		).toEqual([
			"icon:main:image/webp",
			"emotion:微笑:image/png",
			"background:大厅:image/jpeg",
		]);

		// cardCodec 支持 format: "charx"（base64）并携带封面与内嵌资产
		const codec = createStCardContentCodec();
		const handle = codec.parseCard({
			format: "charx",
			data: Buffer.from(zipBytes).toString("base64"),
		});
		expect(handle.name).toBe("星澜");
		expect(handle.coverMedia?.mediaType).toBe("image/webp");
		expect(handle.coverMedia?.bytes).toEqual(MINI_WEBP);
		expect(handle.embeddedAssets).toHaveLength(3);

		// parseCharacterCardFile 自动按 ZIP 魔数识别 .charx
		const dir = await mkdtemp(
			join(dirname(fileURLToPath(import.meta.url)), ".tmp-charx-"),
		);
		try {
			const filePath = join(dir, "sample.charx");
			await writeFile(filePath, zipBytes);
			const fromFile = await parseCharacterCardFile(filePath);
			expect(fromFile.name).toBe("星澜");
			expect(fromFile.spec).toBe("chara_card_v3");
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("非 UTF-8（GB18030 / Shift_JIS）及未置 bit 11 的 UTF-8 文件名均能容错正确解码不乱码", () => {
		// GB18030: "assets/立绘/角色一.png"
		const gbBytes = Uint8Array.from([
			...Buffer.from("assets/", "ascii"),
			0xc1,
			0xa2,
			0xbb,
			0xe6, // 立绘
			0x2f, // /
			0xbd,
			0xc7,
			0xc9,
			0xab, // 角色
			0xd2,
			0xbb, // 一
			...Buffer.from(".png", "ascii"),
		]);
		expect(decodeZipEntryName(gbBytes, { utf8Flag: false })).toBe(
			"assets/立绘/角色一.png",
		);

		// 单字 GB18030 "一"（D2 BB 与 2 字节 UTF-8 U+04BB 冲突时仍优先识别为中文）
		expect(
			decodeZipEntryName(Uint8Array.from([0xd2, 0xbb]), { utf8Flag: false }),
		).toBe("一");

		// Shift_JIS: "assets/キャラ/立ち絵.png"
		const sjisBytes = Uint8Array.from([
			...Buffer.from("assets/", "ascii"),
			0x83,
			0x4c,
			0x83,
			0x83,
			0x83,
			0x89, // キャラ
			0x2f, // /
			0x97,
			0xa7,
			0x82,
			0xbf,
			0x8a,
			0x47, // 立ち絵
			...Buffer.from(".png", "ascii"),
		]);
		expect(decodeZipEntryName(sjisBytes, { utf8Flag: false })).toBe(
			"assets/キャラ/立ち絵.png",
		);

		// 未置 bit 11 但实际是 UTF-8 编码的中文路径
		const utf8NoFlag = new TextEncoder().encode("assets/立绘/晴空.png");
		expect(decodeZipEntryName(utf8NoFlag, { utf8Flag: false })).toBe(
			"assets/立绘/晴空.png",
		);

		// 实际打包为 bit 11 = 0 的 .charx，含 GB18030 与 Shift_JIS 资源名
		const cardJson = JSON.stringify({
			spec: "chara_card_v3",
			spec_version: "3.0",
			data: {
				name: "双语卡",
				first_mes: "欢迎。",
				assets: [
					{
						type: "icon",
						uri: "embeded://assets/立绘/角色一.png",
						name: "main",
						ext: "png",
					},
					{
						type: "emotion",
						uri: "embeded://assets/キャラ/立ち絵.png",
						name: "立ち絵",
						ext: "png",
					},
				],
			},
		});
		const rawZip = buildRawZip([
			{
				nameBytes: Buffer.from("card.json", "ascii"),
				data: Buffer.from(cardJson, "utf8"),
				utf8Flag: false,
				compress: true,
			},
			{
				nameBytes: gbBytes,
				data: MINI_PNG,
				utf8Flag: false,
				compress: true,
			},
			{
				nameBytes: sjisBytes,
				data: MINI_WEBP,
				utf8Flag: false,
				compress: true,
			},
		]);

		const parsed = parseCharacterCardCharx(rawZip);
		expect(parsed.card.name).toBe("双语卡");
		expect(parsed.cover?.path).toBe("assets/立绘/角色一.png");
		expect(parsed.cover?.bytes).toEqual(MINI_PNG);
		expect(parsed.assets.map((a) => a.path)).toEqual([
			"assets/立绘/角色一.png",
			"assets/キャラ/立ち絵.png",
		]);
	});

	it("拒绝非 ZIP、缺 card.json、zip-slip 路径穿越与超限压缩炸弹", () => {
		expect(() => parseCharacterCardCharx(Buffer.from("not a zip"))).toThrow(
			/不是合法的 CharX/,
		);

		const noCard = zipSync({ "assets/icon/main.png": MINI_PNG });
		expect(() => parseCharacterCardCharx(noCard)).toThrow(/缺少 card\.json/);

		// zip-slip 条目被安全跳过，不影响合法资产
		const withTraversal = zipSync({
			"card.json": Buffer.from(
				JSON.stringify({
					spec: "chara_card_v3",
					data: { name: "安全卡", first_mes: "你好" },
				}),
				"utf8",
			),
			"../escape.png": MINI_PNG,
			"assets/../../evil.png": MINI_PNG,
			"assets/icon/main.png": MINI_PNG,
		});
		const safe = parseCharacterCardCharx(withTraversal);
		expect(safe.assets.map((a) => a.path)).toEqual(["assets/icon/main.png"]);

		// 压缩炸弹：解压体积超过上限直接阻断
		const bombZip = zipSync({
			"card.json": Buffer.from(
				JSON.stringify({
					spec: "chara_card_v3",
					data: { name: "炸弹", first_mes: "x" },
				}),
				"utf8",
			),
			"assets/icon/main.png": new Uint8Array(64 * 1024),
		});
		expect(() =>
			parseCharacterCardCharx(bombZip, { maxDecompressedBytes: 8 * 1024 }),
		).toThrow(/安全上限/);
	});
});
