import { TextDecoder } from "node:util";
import { isJsonObject } from "@dramaticer/core";
import { Inflate } from "fflate";

/** 默认单张 `.charx` 解压总字节上限（64 MiB，防 ZIP 炸弹）。 */
export const DEFAULT_CHARX_MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
/** 默认单文件解压字节上限（32 MiB）。 */
export const DEFAULT_CHARX_MAX_ENTRY_BYTES = 32 * 1024 * 1024;
/** 默认最大归档条目数。 */
export const DEFAULT_CHARX_MAX_ENTRIES = 1024;

export interface ParseCharxOptions {
	readonly maxDecompressedBytes?: number;
	readonly maxEntryBytes?: number;
	readonly maxEntries?: number;
}

export interface CharxExtractedAsset {
	/** 归档内归一化后的相对路径（使用 `/` 分隔）。 */
	readonly path: string;
	/** 资产类别，例如 `icon`、`emotion`、`background`、`asset`。 */
	readonly type: string;
	/** 资产名称（优先取 `card.json` 的 `assets[].name`，缺省取文件名主干）。 */
	readonly name: string;
	/** 小写扩展名（不含 `.`）。 */
	readonly ext: string;
	readonly mediaType: string;
	readonly bytes: Uint8Array;
}

export interface ExtractedCharxArchive {
	readonly cardJsonText: string;
	/** 提取出的主封面图（`icon/main` 优先），无封面图时为 null。 */
	readonly cover: CharxExtractedAsset | null;
	/** 归档内提取出的 `assets/` 及 `data.assets` 引用静态资源。 */
	readonly assets: readonly CharxExtractedAsset[];
}

interface ZipCentralEntry {
	readonly rawNameBytes: Uint8Array;
	readonly utf8Flag: boolean;
	readonly unicodeExtraName: string | null;
	readonly compression: number;
	readonly compressedSize: number;
	readonly uncompressedSize: number;
	readonly localHeaderOffset: number;
}

interface DeclaredCharxAsset {
	readonly type: string;
	readonly uri: string;
	readonly name: string;
	readonly ext: string;
}

const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_CENTRAL_SIG = 0x02014b50;
const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_EOCD64_LOCATOR_SIG = 0x07064b50;
const ZIP_EOCD64_SIG = 0x06064b50;
const ZIP_FLAG_UTF8 = 0x0800;

const EXT_MEDIA_TYPES: Readonly<Record<string, string>> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	webp: "image/webp",
	gif: "image/gif",
	avif: "image/avif",
	svg: "image/svg+xml",
	bmp: "image/bmp",
	ico: "image/x-icon",
	mp3: "audio/mpeg",
	ogg: "audio/ogg",
	wav: "audio/wav",
	flac: "audio/flac",
	m4a: "audio/mp4",
	mp4: "video/mp4",
	webm: "video/webm",
	json: "application/json",
	txt: "text/plain; charset=utf-8",
	css: "text/css; charset=utf-8",
	js: "text/javascript; charset=utf-8",
};

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "avif"]);

const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i += 1) {
		let c = i;
		for (let k = 0; k < 8; k += 1) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i += 1) {
		const b = bytes[i] ?? 0;
		crc = (CRC32_TABLE[(crc ^ b) & 0xff] ?? 0) ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

/** 检测字节流是否以标准 ZIP 魔数开头。 */
export function isZipData(data: Uint8Array): boolean {
	if (data.length < 4) return false;
	if (data[0] !== 0x50 || data[1] !== 0x4b) return false;
	return (
		(data[2] === 0x03 && data[3] === 0x04) ||
		(data[2] === 0x05 && data[3] === 0x06) ||
		(data[2] === 0x07 && data[3] === 0x08)
	);
}

function readU16(data: Uint8Array, offset: number): number {
	return (data[offset] ?? 0) | ((data[offset + 1] ?? 0) << 8);
}

function readU32(data: Uint8Array, offset: number): number {
	return (
		((data[offset] ?? 0) |
			((data[offset + 1] ?? 0) << 8) |
			((data[offset + 2] ?? 0) << 16) |
			((data[offset + 3] ?? 0) << 24)) >>>
		0
	);
}

function readU64Safe(data: Uint8Array, offset: number): number {
	const lo = readU32(data, offset);
	const hi = readU32(data, offset + 4);
	return hi * 0x100000000 + lo;
}

const decoderCache = new Map<string, TextDecoder | null>();

function getDecoder(encoding: string, fatal: boolean): TextDecoder | null {
	const key = `${encoding}:${fatal ? "1" : "0"}`;
	if (decoderCache.has(key)) return decoderCache.get(key) ?? null;
	try {
		const decoder = new TextDecoder(encoding, { fatal });
		decoderCache.set(key, decoder);
		return decoder;
	} catch {
		decoderCache.set(key, null);
		return null;
	}
}

function tryDecodeStrict(bytes: Uint8Array, encoding: string): string | null {
	const decoder = getDecoder(encoding, true);
	if (decoder === null) return null;
	try {
		return decoder.decode(bytes);
	} catch {
		return null;
	}
}

function isAllAscii(bytes: Uint8Array): boolean {
	for (let i = 0; i < bytes.length; i += 1) {
		if ((bytes[i] ?? 0) >= 0x80) return false;
	}
	return true;
}

function scoreDecodedControls(text: string): number {
	let penalty = 0;
	for (let i = 0; i < text.length; i += 1) {
		const code = text.charCodeAt(i);
		if (code === 0xfffd) penalty -= 25;
		else if (code < 0x20 || code === 0x7f) penalty -= 12;
		else if (code >= 0xe000 && code <= 0xf8ff) penalty -= 12;
	}
	return penalty;
}

function scoreUtf8(bytes: Uint8Array, decoded: string): number {
	let score = scoreDecodedControls(decoded);
	let i = 0;
	let multiByte3Plus = 0;
	while (i < bytes.length) {
		const b0 = bytes[i] ?? 0;
		if (b0 < 0x80) {
			i += 1;
		} else if ((b0 & 0xe0) === 0xc0) {
			// 2 字节 UTF-8 可能与 GBK 汉字（如 D2 BB = "一" vs U+04BB）偶然碰撞，只给拉丁扩展温和加分。
			const cp = ((b0 & 0x1f) << 6) | ((bytes[i + 1] ?? 0) & 0x3f);
			if (cp >= 0x00c0 && cp <= 0x024f) score += 2;
			else score += 0;
			i += 2;
		} else if ((b0 & 0xf0) === 0xe0) {
			multiByte3Plus += 1;
			score += 10;
			i += 3;
		} else if ((b0 & 0xf8) === 0xf0) {
			multiByte3Plus += 1;
			score += 10;
			i += 4;
		} else {
			return -1000;
		}
	}
	if (multiByte3Plus > 0) score += 4;
	return score;
}

function scoreGb18030(bytes: Uint8Array, decoded: string): number {
	let score = scoreDecodedControls(decoded);
	let i = 0;
	while (i < bytes.length) {
		const b0 = bytes[i] ?? 0;
		if (b0 < 0x80) {
			i += 1;
			continue;
		}
		const b1 = bytes[i + 1] ?? 0;
		if (b1 >= 0x30 && b1 <= 0x39 && i + 3 < bytes.length) {
			score += 1;
			i += 4;
			continue;
		}
		if (b0 >= 0xb0 && b0 <= 0xd7 && b1 >= 0xa1 && b1 <= 0xfe) {
			// GB2312 一级常用简体汉字
			score += 5;
		} else if (b0 >= 0xd8 && b0 <= 0xf7 && b1 >= 0xa1 && b1 <= 0xfe) {
			// GB2312 二级简体汉字
			score += 4;
		} else if (b0 >= 0xa1 && b0 <= 0xa9 && b1 >= 0xa1 && b1 <= 0xfe) {
			// GB2312 标点与全角符号
			score += 2;
		} else if (b0 >= 0x81 && b0 <= 0xa0) {
			// GBK/3 生僻字与 Shift_JIS 假名/常用汉字字节段重叠，扣分避免误吞 Shift_JIS
			score -= 1;
		} else if (b0 >= 0xaa && b0 <= 0xfe && b1 >= 0x40 && b1 <= 0xa0) {
			score += 1;
		} else {
			score -= 2;
		}
		i += 2;
	}
	return score;
}

function scoreShiftJis(bytes: Uint8Array, decoded: string): number {
	let score = scoreDecodedControls(decoded);
	for (let i = 0; i < decoded.length; i += 1) {
		const code = decoded.charCodeAt(i);
		if (code >= 0x3040 && code <= 0x30ff) {
			// 平假名与全角片假名是 Shift_JIS 最强特征
			score += 6;
		} else if (code >= 0xff61 && code <= 0xff9f) {
			// 半角片假名通常是 GBK 字节误解为 Shift_JIS 的乱码特征
			score -= 5;
		}
	}
	let i = 0;
	while (i < bytes.length) {
		const b0 = bytes[i] ?? 0;
		if (b0 < 0x80) {
			i += 1;
			continue;
		}
		if (b0 >= 0xa1 && b0 <= 0xdf) {
			// 半角片假名单字节，已在 decoded 循环中扣分
			i += 1;
			continue;
		}
		const b1 = bytes[i + 1] ?? 0;
		const pair = (b0 << 8) | b1;
		if (pair >= 0x889f && pair <= 0x9872) {
			// JIS X 0208 一级汉字
			score += 3;
		} else if (pair >= 0x8140 && pair <= 0x81ac) {
			// JIS 全角标点
			score += 2;
		} else if ((b0 >= 0x98 && b0 <= 0x9f) || (b0 >= 0xe0 && b0 <= 0xea)) {
			// JIS 二级汉字
			score += 1;
		}
		i += 2;
	}
	return score;
}

function scoreBig5(bytes: Uint8Array, decoded: string): number {
	let score = scoreDecodedControls(decoded);
	let i = 0;
	while (i < bytes.length) {
		const b0 = bytes[i] ?? 0;
		if (b0 < 0x80) {
			i += 1;
			continue;
		}
		const b1 = bytes[i + 1] ?? 0;
		if (
			b0 >= 0xa4 &&
			b0 <= 0xc6 &&
			((b1 >= 0x40 && b1 <= 0x7e) || (b1 >= 0xa1 && b1 <= 0xfe))
		) {
			score += 2;
		} else if (b0 >= 0xa1 && b0 <= 0xa3) {
			score += 1;
		} else {
			score -= 1;
		}
		i += 2;
	}
	return score;
}

/**
 * 容错解码 ZIP 条目文件名：
 * 1. 优先采纳 Info-ZIP `0x7075` Unicode Path 扩展字段与 UTF-8 标志位（bit 11）；
 * 2. 未标 UTF-8 且含非 ASCII 字节时，按 UTF-8 / GB18030 / Shift_JIS / Big5 候选评分，
 *    并在提供预期路径集合（如 `card.json` 的 `assets[].uri`）时直接命中精确解码，防止中日韩资源名乱码。
 */
export function decodeZipEntryName(
	rawBytes: Uint8Array,
	options: {
		readonly utf8Flag?: boolean;
		readonly unicodeExtraName?: string | null;
		readonly expectedPaths?: ReadonlySet<string>;
	} = {},
): string {
	if (options.unicodeExtraName && options.unicodeExtraName.length > 0) {
		return options.unicodeExtraName;
	}
	if (isAllAscii(rawBytes)) {
		return Buffer.from(rawBytes).toString("ascii");
	}
	if (options.utf8Flag === true) {
		const strictUtf8 = tryDecodeStrict(rawBytes, "utf-8");
		if (strictUtf8 !== null) return strictUtf8;
	}

	const candidates: {
		readonly encoding: "utf-8" | "gb18030" | "shift_jis" | "big5";
		readonly text: string;
		readonly score: number;
	}[] = [];

	const utf8Text = tryDecodeStrict(rawBytes, "utf-8");
	if (utf8Text !== null) {
		candidates.push({
			encoding: "utf-8",
			text: utf8Text,
			score: scoreUtf8(rawBytes, utf8Text),
		});
	}
	const gbText = tryDecodeStrict(rawBytes, "gb18030");
	if (gbText !== null) {
		candidates.push({
			encoding: "gb18030",
			text: gbText,
			score: scoreGb18030(rawBytes, gbText),
		});
	}
	const sjisText = tryDecodeStrict(rawBytes, "shift_jis");
	if (sjisText !== null) {
		candidates.push({
			encoding: "shift_jis",
			text: sjisText,
			score: scoreShiftJis(rawBytes, sjisText),
		});
	}
	const big5Text = tryDecodeStrict(rawBytes, "big5");
	if (big5Text !== null) {
		candidates.push({
			encoding: "big5",
			text: big5Text,
			score: scoreBig5(rawBytes, big5Text),
		});
	}

	if (options.expectedPaths && options.expectedPaths.size > 0) {
		for (const candidate of candidates) {
			const normalized = normalizeZipEntryPath(candidate.text);
			if (
				normalized !== null &&
				(options.expectedPaths.has(normalized) ||
					options.expectedPaths.has(normalized.toLowerCase()))
			) {
				return candidate.text;
			}
		}
	}

	if (candidates.length > 0) {
		// 分数相同时优先顺序：utf-8（仅当高分）> gb18030 > shift_jis > big5
		let best = candidates[0] as (typeof candidates)[number];
		for (let i = 1; i < candidates.length; i += 1) {
			const cur = candidates[i];
			if (cur === undefined) continue;
			if (cur.score > best.score) {
				best = cur;
			} else if (cur.score === best.score && cur.encoding === "gb18030") {
				best = cur;
			}
		}
		return best.text;
	}

	for (const fallback of ["gb18030", "shift_jis", "utf-8"]) {
		const decoder = getDecoder(fallback, false);
		if (decoder !== null) return decoder.decode(rawBytes);
	}
	return Buffer.from(rawBytes).toString("utf8");
}

function normalizeZipEntryPath(rawPath: string): string | null {
	if (rawPath.includes("\0")) return null;
	let normalized = rawPath.replaceAll("\\", "/").trim();
	while (normalized.startsWith("./")) normalized = normalized.slice(2);
	while (normalized.startsWith("/")) normalized = normalized.slice(1);
	if (normalized.length === 0 || normalized.endsWith("/")) return null;
	if (/^[A-Za-z]:/.test(normalized)) return null;
	const segments = normalized.split("/");
	if (
		segments.some(
			(segment) => segment.length === 0 || segment === "." || segment === "..",
		)
	) {
		return null;
	}
	if (
		segments[0] === "__MACOSX" ||
		segments[segments.length - 1] === ".DS_Store"
	) {
		return null;
	}
	return segments.join("/");
}

function parseCentralDirectory(
	data: Uint8Array,
	maxEntries: number,
): ZipCentralEntry[] {
	if (data.length < 22) {
		throw new Error("不是合法的 CharX（ZIP）文件：长度不足");
	}
	let eocdOffset = data.length - 22;
	const minOffset = Math.max(0, data.length - 65558);
	while (
		eocdOffset >= minOffset &&
		readU32(data, eocdOffset) !== ZIP_EOCD_SIG
	) {
		eocdOffset -= 1;
	}
	if (eocdOffset < minOffset || readU32(data, eocdOffset) !== ZIP_EOCD_SIG) {
		throw new Error("不是合法的 CharX（ZIP）文件：缺少目录结束标记");
	}

	let entryCount = readU16(data, eocdOffset + 10);
	let cdOffset = readU32(data, eocdOffset + 16);

	if (
		eocdOffset >= 20 &&
		readU32(data, eocdOffset - 20) === ZIP_EOCD64_LOCATOR_SIG
	) {
		const eocd64Offset = readU64Safe(data, eocdOffset - 12);
		if (
			eocd64Offset + 56 <= data.length &&
			readU32(data, eocd64Offset) === ZIP_EOCD64_SIG
		) {
			entryCount = readU64Safe(data, eocd64Offset + 32);
			cdOffset = readU64Safe(data, eocd64Offset + 48);
		}
	}

	if (entryCount > maxEntries) {
		throw new Error(
			`CharX 归档文件数量（${entryCount}）超过安全上限（${maxEntries}）`,
		);
	}

	const entries: ZipCentralEntry[] = [];
	let cursor = cdOffset;
	for (let i = 0; i < entryCount; i += 1) {
		if (
			cursor + 46 > data.length ||
			readU32(data, cursor) !== ZIP_CENTRAL_SIG
		) {
			throw new Error("CharX（ZIP）中央目录损坏");
		}
		const gpFlag = readU16(data, cursor + 8);
		const compression = readU16(data, cursor + 10);
		let compressedSize = readU32(data, cursor + 20);
		let uncompressedSize = readU32(data, cursor + 24);
		const nameLen = readU16(data, cursor + 28);
		const extraLen = readU16(data, cursor + 30);
		const commentLen = readU16(data, cursor + 32);
		let localHeaderOffset = readU32(data, cursor + 42);

		const nameStart = cursor + 46;
		const extraStart = nameStart + nameLen;
		const nextCursor = extraStart + extraLen + commentLen;
		if (nextCursor > data.length) {
			throw new Error("CharX（ZIP）中央目录条目越界");
		}
		const rawNameBytes = data.subarray(nameStart, extraStart);
		let unicodeExtraName: string | null = null;

		let exPos = extraStart;
		const exEnd = extraStart + extraLen;
		while (exPos + 4 <= exEnd) {
			const headerId = readU16(data, exPos);
			const fieldLen = readU16(data, exPos + 2);
			const fieldStart = exPos + 4;
			const fieldEnd = fieldStart + fieldLen;
			if (fieldEnd > exEnd) break;
			if (headerId === 0x0001) {
				let p = fieldStart;
				if (uncompressedSize === 0xffffffff && p + 8 <= fieldEnd) {
					uncompressedSize = readU64Safe(data, p);
					p += 8;
				}
				if (compressedSize === 0xffffffff && p + 8 <= fieldEnd) {
					compressedSize = readU64Safe(data, p);
					p += 8;
				}
				if (localHeaderOffset === 0xffffffff && p + 8 <= fieldEnd) {
					localHeaderOffset = readU64Safe(data, p);
				}
			} else if (headerId === 0x7075 && fieldLen >= 5) {
				const version = data[fieldStart] ?? 0;
				const expectedCrc = readU32(data, fieldStart + 1);
				if (version === 1 && expectedCrc === crc32(rawNameBytes)) {
					const utf8Bytes = data.subarray(fieldStart + 5, fieldEnd);
					unicodeExtraName = tryDecodeStrict(utf8Bytes, "utf-8");
				}
			}
			exPos = fieldEnd;
		}

		entries.push({
			rawNameBytes,
			utf8Flag: (gpFlag & ZIP_FLAG_UTF8) !== 0,
			unicodeExtraName,
			compression,
			compressedSize,
			uncompressedSize,
			localHeaderOffset,
		});
		cursor = nextCursor;
	}
	return entries;
}

function extractEntryBytes(
	archive: Uint8Array,
	entry: ZipCentralEntry,
	limits: {
		readonly maxEntryBytes: number;
		readonly remainingBytes: number;
	},
): Uint8Array {
	const allowed = Math.min(limits.maxEntryBytes, limits.remainingBytes);
	if (entry.uncompressedSize > allowed) {
		throw new Error(
			`CharX 解压体积超过安全上限（单文件限制 ${limits.maxEntryBytes} 字节，总剩余 ${limits.remainingBytes} 字节）`,
		);
	}
	const loc = entry.localHeaderOffset;
	if (loc + 30 > archive.length || readU32(archive, loc) !== ZIP_LOCAL_SIG) {
		throw new Error("CharX（ZIP）本地文件头损坏");
	}
	const localNameLen = readU16(archive, loc + 26);
	const localExtraLen = readU16(archive, loc + 28);
	const dataStart = loc + 30 + localNameLen + localExtraLen;
	const dataEnd = dataStart + entry.compressedSize;
	if (dataEnd > archive.length) {
		throw new Error("CharX（ZIP）压缩数据越界");
	}
	const compressed = archive.subarray(dataStart, dataEnd);
	if (entry.compression === 0) {
		if (compressed.byteLength > allowed) {
			throw new Error("CharX 解压体积超过安全上限");
		}
		return new Uint8Array(compressed);
	}
	if (entry.compression !== 8) {
		throw new Error(`CharX 使用了不支持的压缩方式：${entry.compression}`);
	}
	const chunks: Uint8Array[] = [];
	let total = 0;
	const inflator = new Inflate((chunk) => {
		total += chunk.byteLength;
		if (total > allowed) {
			throw new Error("CharX 解压实际体积超过安全上限（疑似压缩炸弹）");
		}
		chunks.push(chunk);
	});
	try {
		inflator.push(compressed, true);
	} catch (error) {
		if (error instanceof Error && error.message.includes("安全上限")) {
			throw error;
		}
		throw new Error("CharX 条目解压失败", { cause: error });
	}
	if (chunks.length === 1) return chunks[0] as Uint8Array;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

function sniffImageMediaType(bytes: Uint8Array): string | null {
	if (
		bytes.length >= 8 &&
		bytes[0] === 0x89 &&
		bytes[1] === 0x50 &&
		bytes[2] === 0x4e &&
		bytes[3] === 0x47 &&
		bytes[4] === 0x0d &&
		bytes[5] === 0x0a &&
		bytes[6] === 0x1a &&
		bytes[7] === 0x0a
	) {
		return "image/png";
	}
	if (
		bytes.length >= 3 &&
		bytes[0] === 0xff &&
		bytes[1] === 0xd8 &&
		bytes[2] === 0xff
	) {
		return "image/jpeg";
	}
	if (
		bytes.length >= 6 &&
		bytes[0] === 0x47 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x38
	) {
		return "image/gif";
	}
	if (
		bytes.length >= 12 &&
		bytes[0] === 0x52 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x46 &&
		bytes[8] === 0x57 &&
		bytes[9] === 0x45 &&
		bytes[10] === 0x42 &&
		bytes[11] === 0x50
	) {
		return "image/webp";
	}
	if (
		bytes.length >= 12 &&
		bytes[4] === 0x66 &&
		bytes[5] === 0x74 &&
		bytes[6] === 0x79 &&
		bytes[7] === 0x70
	) {
		const brand = Buffer.from(bytes.subarray(8, 12)).toString("ascii");
		if (brand === "avif" || brand === "avis") return "image/avif";
	}
	return null;
}

function extFromPath(path: string): string {
	const file = path.split("/").pop() ?? "";
	const dot = file.lastIndexOf(".");
	return dot > 0 ? file.slice(dot + 1).toLowerCase() : "";
}

function stemFromPath(path: string): string {
	const file = path.split("/").pop() ?? path;
	const dot = file.lastIndexOf(".");
	return dot > 0 ? file.slice(0, dot) : file;
}

function resolveAssetMediaType(
	bytes: Uint8Array,
	ext: string,
): { readonly mediaType: string; readonly ext: string } {
	const sniffed = sniffImageMediaType(bytes);
	if (sniffed !== null) {
		const normalizedExt =
			ext.length > 0
				? ext
				: sniffed === "image/jpeg"
					? "jpg"
					: sniffed.slice("image/".length);
		return { mediaType: sniffed, ext: normalizedExt };
	}
	const cleanExt = ext.toLowerCase().replace(/^\./, "");
	return {
		mediaType: EXT_MEDIA_TYPES[cleanExt] ?? "application/octet-stream",
		ext: cleanExt,
	};
}

function isImageMediaType(mediaType: string, ext: string): boolean {
	return (
		(mediaType.startsWith("image/") && mediaType !== "image/svg+xml") ||
		IMAGE_EXTS.has(ext)
	);
}

function readDeclaredAssetsFromJson(
	cardJsonText: string,
): DeclaredCharxAsset[] {
	const body =
		cardJsonText.charCodeAt(0) === 0xfeff
			? cardJsonText.slice(1)
			: cardJsonText;
	let parsed: unknown;
	try {
		parsed = JSON.parse(body);
	} catch {
		return [];
	}
	if (!isJsonObject(parsed)) return [];
	const dataNode = isJsonObject(parsed.data) ? parsed.data : parsed;
	const rawAssets = dataNode.assets;
	if (!Array.isArray(rawAssets)) return [];
	const out: DeclaredCharxAsset[] = [];
	for (const item of rawAssets) {
		if (!isJsonObject(item)) continue;
		const uri = typeof item.uri === "string" ? item.uri.trim() : "";
		if (uri.length === 0) continue;
		out.push({
			type:
				typeof item.type === "string" && item.type.trim().length > 0
					? item.type.trim()
					: "asset",
			uri,
			name: typeof item.name === "string" ? item.name.trim() : "",
			ext:
				typeof item.ext === "string"
					? item.ext.trim().toLowerCase().replace(/^\./, "")
					: "",
		});
	}
	return out;
}

function embeddedPathFromUri(uri: string): string | null {
	// CCv3 规范存在历史拼写 `embeded://`，同时兼容 `embedded://` 与相对路径。
	const stripped = uri.replace(/^embedd?ed:\/\//i, "");
	if (/^[a-z][a-z0-9+.-]*:/i.test(stripped)) return null;
	return normalizeZipEntryPath(stripped);
}

function parseDataImageUri(
	uri: string,
	fallbackName: string,
	fallbackType: string,
): CharxExtractedAsset | null {
	const match =
		/^data:(image\/(?:png|jpeg|jpg|webp|gif|avif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
			uri.trim(),
		);
	if (match === null) return null;
	const rawMime = (match[1] ?? "image/png").toLowerCase();
	const mediaType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
	const bytes = new Uint8Array(
		Buffer.from((match[2] ?? "").replace(/\s+/g, ""), "base64"),
	);
	if (bytes.byteLength === 0) return null;
	const resolved = resolveAssetMediaType(
		bytes,
		mediaType === "image/jpeg" ? "jpg" : mediaType.slice("image/".length),
	);
	return {
		path: `assets/${fallbackType}/${fallbackName || "main"}.${resolved.ext || "png"}`,
		type: fallbackType,
		name: fallbackName || "main",
		ext: resolved.ext || "png",
		mediaType: resolved.mediaType,
		bytes,
	};
}

/**
 * 解包 `.charx`（CCv3 ZIP）归档：
 * - 提取 `card.json` 原始文本；
 * - 容错解码非 UTF-8（GB18030 / Shift_JIS / Big5）归档文件名；
 * - 提取内嵌封面图（`icon/main` 优先）与 `assets/` 静态资源，强制防 zip-slip 与解压体积护栏。
 */
export function extractCharxArchive(
	data: Uint8Array,
	options: ParseCharxOptions = {},
): ExtractedCharxArchive {
	if (!isZipData(data)) {
		throw new Error("不是合法的 CharX（ZIP）角色卡文件");
	}
	const maxDecompressedBytes =
		options.maxDecompressedBytes ?? DEFAULT_CHARX_MAX_DECOMPRESSED_BYTES;
	const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_CHARX_MAX_ENTRY_BYTES;
	const maxEntries = options.maxEntries ?? DEFAULT_CHARX_MAX_ENTRIES;

	const rawEntries = parseCentralDirectory(data, maxEntries);
	if (rawEntries.length === 0) {
		throw new Error("CharX 归档为空，缺少 card.json");
	}

	// 第一遍：先找 card.json（ASCII 文件名），读取其中声明的 assets URI 作为编码消歧线索。
	let cardEntry: ZipCentralEntry | null = null;
	let wrapperPrefix = "";
	for (const entry of rawEntries) {
		const preliminary = normalizeZipEntryPath(
			decodeZipEntryName(entry.rawNameBytes, {
				utf8Flag: entry.utf8Flag,
				unicodeExtraName: entry.unicodeExtraName,
			}),
		);
		if (preliminary === null) continue;
		const lower = preliminary.toLowerCase();
		if (lower === "card.json") {
			cardEntry = entry;
			wrapperPrefix = "";
			break;
		}
		if (
			cardEntry === null &&
			lower.endsWith("/card.json") &&
			preliminary.split("/").length === 2
		) {
			cardEntry = entry;
			wrapperPrefix = `${preliminary.slice(0, preliminary.indexOf("/") + 1)}`;
		}
	}
	if (cardEntry === null) {
		throw new Error("CharX 归档内缺少 card.json");
	}

	let remainingBytes = maxDecompressedBytes;
	const cardJsonBytes = extractEntryBytes(data, cardEntry, {
		maxEntryBytes,
		remainingBytes,
	});
	remainingBytes -= cardJsonBytes.byteLength;
	const cardJsonText = Buffer.from(cardJsonBytes).toString("utf8");

	const declaredAssets = readDeclaredAssetsFromJson(cardJsonText);
	const expectedPaths = new Set<string>();
	const declaredByPath = new Map<string, DeclaredCharxAsset>();
	for (const declared of declaredAssets) {
		const relPath = embeddedPathFromUri(declared.uri);
		if (relPath === null) continue;
		expectedPaths.add(relPath);
		expectedPaths.add(relPath.toLowerCase());
		if (wrapperPrefix.length > 0) {
			expectedPaths.add(`${wrapperPrefix}${relPath}`);
			expectedPaths.add(`${wrapperPrefix}${relPath}`.toLowerCase());
		}
		declaredByPath.set(relPath.toLowerCase(), declared);
	}

	const extractedByPath = new Map<string, CharxExtractedAsset>();
	const assets: CharxExtractedAsset[] = [];

	for (const entry of rawEntries) {
		if (entry === cardEntry) continue;
		const decodedName = decodeZipEntryName(entry.rawNameBytes, {
			utf8Flag: entry.utf8Flag,
			unicodeExtraName: entry.unicodeExtraName,
			expectedPaths,
		});
		let normalized = normalizeZipEntryPath(decodedName);
		if (normalized === null) continue;
		if (
			wrapperPrefix.length > 0 &&
			normalized.toLowerCase().startsWith(wrapperPrefix.toLowerCase())
		) {
			normalized = normalized.slice(wrapperPrefix.length);
		}
		if (normalized.length === 0) continue;
		const lowerPath = normalized.toLowerCase();
		const declared = declaredByPath.get(lowerPath);
		const isUnderAssets = lowerPath.startsWith("assets/");
		const isRootIcon =
			!lowerPath.includes("/") &&
			/^(?:icon|cover|avatar)\.(?:png|jpe?g|webp|gif|avif)$/i.test(lowerPath);
		if (!isUnderAssets && declared === undefined && !isRootIcon) {
			continue;
		}
		const bytes = extractEntryBytes(data, entry, {
			maxEntryBytes,
			remainingBytes,
		});
		remainingBytes -= bytes.byteLength;
		if (bytes.byteLength === 0) continue;

		const rawExt = declared?.ext || extFromPath(normalized);
		const { mediaType, ext } = resolveAssetMediaType(bytes, rawExt);
		const segments = normalized.split("/");
		const inferredType =
			declared?.type ??
			(isRootIcon
				? "icon"
				: segments[0]?.toLowerCase() === "assets" && segments.length >= 3
					? (segments[1] ?? "asset")
					: "asset");
		const inferredName =
			declared !== undefined && declared.name.length > 0
				? declared.name
				: stemFromPath(normalized);

		const asset: CharxExtractedAsset = {
			path: normalized,
			type: inferredType,
			name: inferredName,
			ext,
			mediaType,
			bytes,
		};
		extractedByPath.set(lowerPath, asset);
		assets.push(asset);
	}

	const cover = selectCharxCover(declaredAssets, extractedByPath, assets);
	return { cardJsonText, cover, assets };
}

function selectCharxCover(
	declaredAssets: readonly DeclaredCharxAsset[],
	extractedByPath: ReadonlyMap<string, CharxExtractedAsset>,
	assets: readonly CharxExtractedAsset[],
): CharxExtractedAsset | null {
	const resolveDeclared = (
		declared: DeclaredCharxAsset,
	): CharxExtractedAsset | null => {
		const embedded = embeddedPathFromUri(declared.uri);
		if (embedded !== null) {
			const hit = extractedByPath.get(embedded.toLowerCase());
			if (hit !== undefined && isImageMediaType(hit.mediaType, hit.ext)) {
				return hit;
			}
		}
		if (declared.uri.startsWith("data:")) {
			return parseDataImageUri(
				declared.uri,
				declared.name || "main",
				declared.type || "icon",
			);
		}
		return null;
	};

	const mainDeclared = declaredAssets.find(
		(item) =>
			item.type.toLowerCase() === "icon" && item.name.toLowerCase() === "main",
	);
	if (mainDeclared !== undefined) {
		const hit = resolveDeclared(mainDeclared);
		if (hit !== null) return hit;
	}

	for (const declared of declaredAssets) {
		if (declared.type.toLowerCase() !== "icon") continue;
		const hit = resolveDeclared(declared);
		if (hit !== null) return hit;
	}

	const imageAssets = assets.filter((item) =>
		isImageMediaType(item.mediaType, item.ext),
	);
	const iconMain = imageAssets.find(
		(item) =>
			item.type.toLowerCase() === "icon" &&
			(item.name.toLowerCase() === "main" ||
				/(?:^|\/)main\.[^/]+$/i.test(item.path)),
	);
	if (iconMain !== undefined) return iconMain;

	const anyIcon = imageAssets.find(
		(item) =>
			item.type.toLowerCase() === "icon" || /^assets\/icon\//i.test(item.path),
	);
	if (anyIcon !== undefined) return anyIcon;

	return imageAssets[0] ?? null;
}
