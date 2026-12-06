#!/usr/bin/env node
// 程序化生成 Dramaticer 原创桌面图标（32x32.png、128x128.png、icon.png、icon.ico），零外部依赖。
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const iconsDir = join(repoRoot, "apps", "desktop", "icons");
mkdirSync(iconsDir, { recursive: true });

function crc32(buf) {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i += 1) {
		c ^= buf[i];
		for (let k = 0; k < 8; k += 1) {
			c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
		}
	}
	return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
	const typeBuf = Buffer.from(type, "ascii");
	const lenBuf = Buffer.alloc(4);
	lenBuf.writeUInt32BE(data.length, 0);
	const crcBuf = Buffer.alloc(4);
	crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
	return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y += 1) {
		const dst = y * (stride + 1);
		raw[dst] = 0;
		rgba.copy(raw, dst + 1, y * stride, (y + 1) * stride);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 6; // RGBA
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		pngChunk("IHDR", ihdr),
		pngChunk("IDAT", deflateSync(raw, { level: 9 })),
		pngChunk("IEND", Buffer.alloc(0)),
	]);
}

function renderDramaticerRgba(size) {
	const buf = Buffer.alloc(size * size * 4);
	const setPx = (x, y, r, g, b, a) => {
		const idx = (y * size + x) * 4;
		buf[idx] = r;
		buf[idx + 1] = g;
		buf[idx + 2] = b;
		buf[idx + 3] = a;
	};
	const radius = size * 0.22;
	for (let y = 0; y < size; y += 1) {
		for (let x = 0; x < size; x += 1) {
			const nx = (x + 0.5) / size;
			const ny = (y + 0.5) / size;
			// 圆角矩形外轮廓
			const cx = Math.min(Math.max(x + 0.5, radius), size - radius);
			const cy = Math.min(Math.max(y + 0.5, radius), size - radius);
			const dist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
			if (dist > radius) {
				setPx(x, y, 0, 0, 0, 0);
				continue;
			}
			// 暖黑底色 #141312 + 柔和金边
			const edge = radius - dist;
			if (edge < Math.max(1.5, size * 0.03)) {
				setPx(x, y, 172, 133, 72, 255);
				continue;
			}
			// 金色几何 "D" 徽章
			const inLeftBar = nx >= 0.28 && nx <= 0.40 && ny >= 0.23 && ny <= 0.77;
			const inTopBar = nx >= 0.28 && nx <= 0.52 && ny >= 0.23 && ny <= 0.34;
			const inBotBar = nx >= 0.28 && nx <= 0.52 && ny >= 0.66 && ny <= 0.77;
			const arcDx = nx - 0.50;
			const arcDy = ny - 0.50;
			const arcR = Math.hypot(arcDx, arcDy);
			const inArc = arcDx >= 0 && arcR >= 0.16 && arcR <= 0.27;
			const starDist = Math.hypot(nx - 0.74, ny - 0.26);
			if (inLeftBar || inTopBar || inBotBar || inArc) {
				setPx(x, y, 229, 193, 123, 255);
			} else if (starDist <= 0.05) {
				setPx(x, y, 200, 157, 84, 255);
			} else {
				setPx(x, y, 20, 19, 18, 255);
			}
		}
	}
	return buf;
}

function buildIcoFromPngs(entries) {
	const header = Buffer.alloc(6);
	header.writeUInt16LE(0, 0); // reserved
	header.writeUInt16LE(1, 2); // ICO type
	header.writeUInt16LE(entries.length, 4);

	const dirEntries = [];
	let offset = 6 + entries.length * 16;
	for (const { size, png } of entries) {
		const entry = Buffer.alloc(16);
		entry[0] = size >= 256 ? 0 : size;
		entry[1] = size >= 256 ? 0 : size;
		entry[2] = 0;
		entry[3] = 0;
		entry.writeUInt16LE(1, 4); // planes
		entry.writeUInt16LE(32, 6); // bpp
		entry.writeUInt32LE(png.length, 8);
		entry.writeUInt32LE(offset, 12);
		dirEntries.push(entry);
		offset += png.length;
	}
	return Buffer.concat([header, ...dirEntries, ...entries.map((e) => e.png)]);
}

const png32 = encodeRgbaPng(32, 32, renderDramaticerRgba(32));
const png128 = encodeRgbaPng(128, 128, renderDramaticerRgba(128));
const png256 = encodeRgbaPng(256, 256, renderDramaticerRgba(256));
const ico = buildIcoFromPngs([
	{ size: 32, png: png32 },
	{ size: 128, png: png128 },
	{ size: 256, png: png256 },
]);

writeFileSync(join(iconsDir, "32x32.png"), png32);
writeFileSync(join(iconsDir, "128x128.png"), png128);
writeFileSync(join(iconsDir, "icon.png"), png256);
writeFileSync(join(iconsDir, "icon.ico"), ico);
console.log(`已生成桌面图标至 ${iconsDir}`);
