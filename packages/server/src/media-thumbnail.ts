import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { crc32, deflateSync, inflateSync } from "node:zlib";
import { isInsideDirectory } from "./story-media.js";

export const MIN_THUMBNAIL_WIDTH = 64;
export const MAX_THUMBNAIL_WIDTH = 1024;

const THUMBS_DIR_NAME = ".thumbs";
const MAX_DECODE_DIMENSION = 16_384;
const MAX_DECODE_PIXELS = 25_000_000;
const PNG_SIGNATURE = Uint8Array.from([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export type ThumbnailStatus = "resized" | "passthrough";

export interface ResolvedThumbnail {
	readonly bytes: Buffer;
	readonly mediaType: string;
	readonly status: ThumbnailStatus;
}

export function sha256Hex(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/** 解析 `?w=` 缩略图宽度参数；缺失或非法返回 null，合法正数钳位到 [64, 1024]。 */
export function parseThumbnailWidth(url: URL): number | null {
	const raw = url.searchParams.get("w");
	if (raw === null) return null;
	const trimmed = raw.trim();
	if (trimmed.length === 0) return null;
	const parsed = Number(trimmed);
	if (!Number.isFinite(parsed) || parsed <= 0) return null;
	return Math.min(
		MAX_THUMBNAIL_WIDTH,
		Math.max(MIN_THUMBNAIL_WIDTH, Math.round(parsed)),
	);
}

/** 生成内容寻址强 ETag（原图 `"sha256-<hex>"`，缩略图 `"sha256-<hex>-w<width>"`）。 */
export function computeStrongEtag(
	sourceSha256: string,
	width: number | null,
): string {
	return width === null
		? `"sha256-${sourceSha256}"`
		: `"sha256-${sourceSha256}-w${width}"`;
}

/** 按 RFC 9110 §13.1.2（弱比较）校验 If-None-Match 请求头是否命中当前 ETag。 */
export function matchesIfNoneMatch(
	headerValue: string | string[] | undefined,
	etag: string,
): boolean {
	if (headerValue === undefined) return false;
	const raw = Array.isArray(headerValue) ? headerValue.join(",") : headerValue;
	const targetOpaque = stripWeakPrefix(etag.trim());
	for (const part of splitEntityTags(raw)) {
		const candidate = part.trim();
		if (candidate.length === 0) continue;
		if (candidate === "*") return true;
		if (stripWeakPrefix(candidate) === targetOpaque) return true;
	}
	return false;
}

/** 仅读取 PNG IHDR 头的宽高，不解压像素数据。 */
export function readPngDimensions(
	bytes: Uint8Array,
): { readonly width: number; readonly height: number } | null {
	if (!hasPngSignature(bytes) || bytes.byteLength < 33) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const ihdrLen = view.getUint32(8, false);
	if (ihdrLen < 13) return null;
	if (
		bytes[12] !== 0x49 ||
		bytes[13] !== 0x48 ||
		bytes[14] !== 0x44 ||
		bytes[15] !== 0x52
	) {
		return null;
	}
	const width = view.getUint32(16, false);
	const height = view.getUint32(20, false);
	if (width === 0 || height === 0) return null;
	return { width, height };
}

/**
 * 解析缩略图：对超出目标宽度的 PNG 离线等比缩放并写入 `<cacheRootDir>/.thumbs/` 磁盘缓存；
 * 已不大于目标宽度或非 PNG 格式安全透传原字节，绝不崩溃。
 */
export async function resolveThumbnailMedia(options: {
	readonly cacheRootDir: string;
	readonly sourceBytes: Buffer;
	readonly sourceMediaType: string;
	readonly sourceSha256: string;
	readonly width: number;
}): Promise<ResolvedThumbnail> {
	const { cacheRootDir, sourceBytes, sourceMediaType, sourceSha256, width } =
		options;
	if (!isPngCandidate(sourceMediaType, sourceBytes)) {
		return {
			bytes: sourceBytes,
			mediaType: sourceMediaType,
			status: "passthrough",
		};
	}
	const dims = readPngDimensions(sourceBytes);
	if (dims === null || dims.width <= width) {
		return {
			bytes: sourceBytes,
			mediaType: sourceMediaType,
			status: "passthrough",
		};
	}
	const cachePath = resolveThumbCachePath(cacheRootDir, sourceSha256, width);
	if (cachePath !== null) {
		const cached = await readFile(cachePath).catch(() => null);
		if (cached !== null && cached.byteLength > 0) {
			return { bytes: cached, mediaType: "image/png", status: "resized" };
		}
	}
	const resized = downscalePng(sourceBytes, width);
	if (resized === null) {
		return {
			bytes: sourceBytes,
			mediaType: sourceMediaType,
			status: "passthrough",
		};
	}
	if (cachePath !== null) {
		await writeThumbCacheAtomic(cachePath, resized);
	}
	return { bytes: resized, mediaType: "image/png", status: "resized" };
}

/** 纯 TypeScript 零依赖 PNG 等比降采样（基于 Node 内置 zlib）。 */
export function downscalePng(
	bytes: Uint8Array,
	targetWidth: number,
): Buffer | null {
	const decoded = decodePng(bytes, targetWidth);
	if (decoded === null) return null;
	const { width: srcW, height: srcH, channels, pixels } = decoded;
	const dstW = targetWidth;
	const dstH = Math.max(1, Math.round((srcH * targetWidth) / srcW));
	const dst = resampleAreaAverage(pixels, srcW, srcH, dstW, dstH, channels);
	return encodePng(dst, dstW, dstH, channels);
}

interface DecodedPng {
	readonly width: number;
	readonly height: number;
	readonly channels: 3 | 4;
	readonly pixels: Uint8Array;
}

function decodePng(bytes: Uint8Array, targetWidth: number): DecodedPng | null {
	if (!hasPngSignature(bytes) || bytes.byteLength < 33) return null;
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = -1;
	let interlace = 0;
	let palette: Uint8Array | null = null;
	let transparency: Uint8Array | null = null;
	const idatParts: Uint8Array[] = [];

	while (offset + 12 <= bytes.byteLength) {
		const len = view.getUint32(offset, false);
		const dataStart = offset + 8;
		const dataEnd = dataStart + len;
		if (dataEnd + 4 > bytes.byteLength) return null;
		const type = String.fromCharCode(
			bytes[offset + 4] ?? 0,
			bytes[offset + 5] ?? 0,
			bytes[offset + 6] ?? 0,
			bytes[offset + 7] ?? 0,
		);
		if (type === "IHDR") {
			if (len < 13) return null;
			width = view.getUint32(dataStart, false);
			height = view.getUint32(dataStart + 4, false);
			bitDepth = bytes[dataStart + 8] ?? 0;
			colorType = bytes[dataStart + 9] ?? -1;
			const compression = bytes[dataStart + 10] ?? -1;
			const filterMethod = bytes[dataStart + 11] ?? -1;
			interlace = bytes[dataStart + 12] ?? -1;
			if (
				width === 0 ||
				height === 0 ||
				width <= targetWidth ||
				width > MAX_DECODE_DIMENSION ||
				height > MAX_DECODE_DIMENSION ||
				width * height > MAX_DECODE_PIXELS ||
				compression !== 0 ||
				filterMethod !== 0 ||
				interlace !== 0 ||
				(bitDepth !== 8 && bitDepth !== 16)
			) {
				return null;
			}
		} else if (type === "PLTE") {
			palette = bytes.subarray(dataStart, dataEnd);
		} else if (type === "tRNS") {
			transparency = bytes.subarray(dataStart, dataEnd);
		} else if (type === "IDAT") {
			idatParts.push(bytes.subarray(dataStart, dataEnd));
		} else if (type === "IEND") {
			break;
		}
		offset = dataEnd + 4;
	}

	if (width === 0 || height === 0 || idatParts.length === 0) return null;
	const samplesPerPixel = samplesForColorType(colorType);
	if (samplesPerPixel === null) return null;
	if (colorType === 3 && (bitDepth !== 8 || palette === null)) return null;

	const bytesPerSample = bitDepth === 16 ? 2 : 1;
	const bpp = samplesPerPixel * bytesPerSample;
	const stride = width * bpp;
	const expectedRawLen = height * (1 + stride);
	let inflated: Buffer;
	try {
		inflated = inflateSync(Buffer.concat(idatParts), {
			maxOutputLength: expectedRawLen + 1024,
		});
	} catch {
		return null;
	}
	if (inflated.byteLength < expectedRawLen) return null;

	const raw = unfilterScanlines(inflated, height, stride, bpp);
	if (raw === null) return null;

	const hasAlpha =
		colorType === 4 ||
		colorType === 6 ||
		(colorType === 3 && transparency !== null);
	const outChannels: 3 | 4 = hasAlpha ? 4 : 3;
	const pixels = new Uint8Array(width * height * outChannels);
	const pixelCount = width * height;
	for (let i = 0; i < pixelCount; i += 1) {
		const dst = i * outChannels;
		const src = i * bpp;
		if (colorType === 2) {
			pixels[dst] = raw[src] ?? 0;
			pixels[dst + 1] = raw[src + bytesPerSample] ?? 0;
			pixels[dst + 2] = raw[src + bytesPerSample * 2] ?? 0;
		} else if (colorType === 6) {
			pixels[dst] = raw[src] ?? 0;
			pixels[dst + 1] = raw[src + bytesPerSample] ?? 0;
			pixels[dst + 2] = raw[src + bytesPerSample * 2] ?? 0;
			pixels[dst + 3] = raw[src + bytesPerSample * 3] ?? 255;
		} else if (colorType === 0) {
			const g = raw[src] ?? 0;
			pixels[dst] = g;
			pixels[dst + 1] = g;
			pixels[dst + 2] = g;
		} else if (colorType === 4) {
			const g = raw[src] ?? 0;
			pixels[dst] = g;
			pixels[dst + 1] = g;
			pixels[dst + 2] = g;
			pixels[dst + 3] = raw[src + bytesPerSample] ?? 255;
		} else if (colorType === 3 && palette !== null) {
			const idx = raw[src] ?? 0;
			const pOff = idx * 3;
			pixels[dst] = palette[pOff] ?? 0;
			pixels[dst + 1] = palette[pOff + 1] ?? 0;
			pixels[dst + 2] = palette[pOff + 2] ?? 0;
			if (outChannels === 4) {
				pixels[dst + 3] = transparency?.[idx] ?? 255;
			}
		}
	}
	return { width, height, channels: outChannels, pixels };
}

function unfilterScanlines(
	inflated: Buffer,
	height: number,
	stride: number,
	bpp: number,
): Uint8Array | null {
	const out = new Uint8Array(height * stride);
	for (let y = 0; y < height; y += 1) {
		const rowStart = y * (stride + 1);
		const filter = inflated[rowStart] ?? 255;
		const dstRow = y * stride;
		const prevRow = (y - 1) * stride;
		if (filter === 0) {
			out.set(inflated.subarray(rowStart + 1, rowStart + 1 + stride), dstRow);
		} else if (filter === 1) {
			for (let x = 0; x < stride; x += 1) {
				const raw = inflated[rowStart + 1 + x] ?? 0;
				const left = x >= bpp ? (out[dstRow + x - bpp] ?? 0) : 0;
				out[dstRow + x] = (raw + left) & 0xff;
			}
		} else if (filter === 2) {
			for (let x = 0; x < stride; x += 1) {
				const raw = inflated[rowStart + 1 + x] ?? 0;
				const up = y > 0 ? (out[prevRow + x] ?? 0) : 0;
				out[dstRow + x] = (raw + up) & 0xff;
			}
		} else if (filter === 3) {
			for (let x = 0; x < stride; x += 1) {
				const raw = inflated[rowStart + 1 + x] ?? 0;
				const left = x >= bpp ? (out[dstRow + x - bpp] ?? 0) : 0;
				const up = y > 0 ? (out[prevRow + x] ?? 0) : 0;
				out[dstRow + x] = (raw + ((left + up) >> 1)) & 0xff;
			}
		} else if (filter === 4) {
			for (let x = 0; x < stride; x += 1) {
				const raw = inflated[rowStart + 1 + x] ?? 0;
				const left = x >= bpp ? (out[dstRow + x - bpp] ?? 0) : 0;
				const up = y > 0 ? (out[prevRow + x] ?? 0) : 0;
				const upLeft = y > 0 && x >= bpp ? (out[prevRow + x - bpp] ?? 0) : 0;
				out[dstRow + x] = (raw + paethPredictor(left, up, upLeft)) & 0xff;
			}
		} else {
			return null;
		}
	}
	return out;
}

function paethPredictor(a: number, b: number, c: number): number {
	const p = a + b - c;
	const pa = Math.abs(p - a);
	const pb = Math.abs(p - b);
	const pc = Math.abs(p - c);
	if (pa <= pb && pa <= pc) return a;
	return pb <= pc ? b : c;
}

/** 区域平均（box filter）降采样，避免大幅缩图时的锯齿与摩尔纹。 */
function resampleAreaAverage(
	src: Uint8Array,
	srcW: number,
	srcH: number,
	dstW: number,
	dstH: number,
	channels: 3 | 4,
): Uint8Array {
	const dst = new Uint8Array(dstW * dstH * channels);
	const scaleX = srcW / dstW;
	const scaleY = srcH / dstH;
	for (let dy = 0; dy < dstH; dy += 1) {
		const sy0 = dy * scaleY;
		const sy1 = Math.min(srcH, (dy + 1) * scaleY);
		const iy0 = Math.floor(sy0);
		const iy1 = Math.min(srcH - 1, Math.ceil(sy1) - 1);
		for (let dx = 0; dx < dstW; dx += 1) {
			const sx0 = dx * scaleX;
			const sx1 = Math.min(srcW, (dx + 1) * scaleX);
			const ix0 = Math.floor(sx0);
			const ix1 = Math.min(srcW - 1, Math.ceil(sx1) - 1);
			let r = 0;
			let g = 0;
			let b = 0;
			let a = 0;
			let totalWeight = 0;
			for (let iy = iy0; iy <= iy1; iy += 1) {
				const wy = Math.min(iy + 1, sy1) - Math.max(iy, sy0);
				if (wy <= 0) continue;
				const rowBase = iy * srcW * channels;
				for (let ix = ix0; ix <= ix1; ix += 1) {
					const wx = Math.min(ix + 1, sx1) - Math.max(ix, sx0);
					if (wx <= 0) continue;
					const w = wx * wy;
					const off = rowBase + ix * channels;
					r += (src[off] ?? 0) * w;
					g += (src[off + 1] ?? 0) * w;
					b += (src[off + 2] ?? 0) * w;
					if (channels === 4) a += (src[off + 3] ?? 255) * w;
					totalWeight += w;
				}
			}
			const inv = totalWeight > 0 ? 1 / totalWeight : 0;
			const dstOff = (dy * dstW + dx) * channels;
			dst[dstOff] = Math.round(r * inv);
			dst[dstOff + 1] = Math.round(g * inv);
			dst[dstOff + 2] = Math.round(b * inv);
			if (channels === 4) dst[dstOff + 3] = Math.round(a * inv);
		}
	}
	return dst;
}

function encodePng(
	pixels: Uint8Array,
	width: number,
	height: number,
	channels: 3 | 4,
): Buffer {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = channels === 4 ? 6 : 2;
	const stride = width * channels;
	const scanlines = Buffer.alloc(height * (1 + stride));
	for (let y = 0; y < height; y += 1) {
		const srcRow = y * stride;
		const dstRow = y * (1 + stride);
		// Sub 滤波器对平滑渐变与立绘色块压缩率显著优于 None
		scanlines[dstRow] = 1;
		for (let x = 0; x < stride; x += 1) {
			const cur = pixels[srcRow + x] ?? 0;
			const left = x >= channels ? (pixels[srcRow + x - channels] ?? 0) : 0;
			scanlines[dstRow + 1 + x] = (cur - left) & 0xff;
		}
	}
	const compressed = deflateSync(scanlines, { level: 6 });
	return Buffer.concat([
		PNG_SIGNATURE,
		makePngChunk("IHDR", ihdr),
		makePngChunk("IDAT", compressed),
		makePngChunk("IEND", Buffer.alloc(0)),
	]);
}

function makePngChunk(name: string, data: Uint8Array): Buffer {
	const type = Buffer.from(name, "ascii");
	const body = Buffer.from(data);
	const out = Buffer.alloc(12 + body.length);
	out.writeUInt32BE(body.length, 0);
	type.copy(out, 4);
	body.copy(out, 8);
	out.writeUInt32BE(crc32(Buffer.concat([type, body])) >>> 0, 8 + body.length);
	return out;
}

function samplesForColorType(colorType: number): number | null {
	switch (colorType) {
		case 0:
		case 3:
			return 1;
		case 2:
			return 3;
		case 4:
			return 2;
		case 6:
			return 4;
		default:
			return null;
	}
}

function hasPngSignature(bytes: Uint8Array): boolean {
	if (bytes.byteLength < PNG_SIGNATURE.byteLength) return false;
	for (let i = 0; i < PNG_SIGNATURE.byteLength; i += 1) {
		if (bytes[i] !== PNG_SIGNATURE[i]) return false;
	}
	return true;
}

function isPngCandidate(mediaType: string, bytes: Uint8Array): boolean {
	return (
		mediaType.toLowerCase().startsWith("image/png") || hasPngSignature(bytes)
	);
}

function resolveThumbCachePath(
	cacheRootDir: string,
	sourceSha256: string,
	width: number,
): string | null {
	if (!/^[a-f0-9]{64}$/i.test(sourceSha256)) return null;
	const thumbsDir = resolve(cacheRootDir, THUMBS_DIR_NAME);
	const candidate = resolve(
		thumbsDir,
		`${sourceSha256.toLowerCase()}-w${width}.png`,
	);
	return isInsideDirectory(cacheRootDir, candidate) ? candidate : null;
}

async function writeThumbCacheAtomic(
	targetPath: string,
	bytes: Buffer,
): Promise<void> {
	const dir = resolve(targetPath, "..");
	const tmpPath = join(
		dir,
		`.thumb.${process.pid}.${randomBytes(6).toString("hex")}.tmp`,
	);
	try {
		await mkdir(dir, { recursive: true });
		await writeFile(tmpPath, bytes);
		await rename(tmpPath, targetPath);
	} catch {
		await rm(tmpPath, { force: true }).catch(() => {});
	}
}

function stripWeakPrefix(tag: string): string {
	return tag.startsWith("W/") ? tag.slice(2).trim() : tag;
}

function splitEntityTags(raw: string): string[] {
	const result: string[] = [];
	let current = "";
	let inQuotes = false;
	for (let i = 0; i < raw.length; i += 1) {
		const ch = raw[i] ?? "";
		if (ch === '"' && raw[i - 1] !== "\\") {
			inQuotes = !inQuotes;
			current += ch;
		} else if (ch === "," && !inQuotes) {
			result.push(current);
			current = "";
		} else {
			current += ch;
		}
	}
	if (current.length > 0) result.push(current);
	return result;
}
