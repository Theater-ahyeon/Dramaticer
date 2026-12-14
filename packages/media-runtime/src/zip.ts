import { inflateRawSync } from "node:zlib";

export interface ZipEntryMeta {
	readonly rawName: string;
	readonly method: number;
	readonly compressedSize: number;
	readonly uncompressedSize: number;
	readonly localHeaderOffset: number;
}

export interface SafeZipReadOptions {
	readonly maxEntries: number;
	readonly maxEntryBytes: number;
	readonly maxTotalBytes: number;
	readonly shouldSkip?: (rawName: string) => string | null;
}

export interface SafeZipReadResult {
	readonly entries: readonly {
		readonly name: string;
		readonly bytes: Uint8Array;
	}[];
	readonly skipped: readonly {
		readonly fileName: string;
		readonly reason: string;
	}[];
}

const UTF8_STRICT = new TextDecoder("utf-8", { fatal: true });
const GB_FALLBACK = new TextDecoder("gb18030", { fatal: false });

function decodeZipEntryName(
	raw: Uint8Array,
	utf8Flag: boolean,
	extra: Uint8Array,
): string {
	for (let p = 0; p + 4 <= extra.length; ) {
		const id = (extra[p] ?? 0) | ((extra[p + 1] ?? 0) << 8);
		const len = (extra[p + 2] ?? 0) | ((extra[p + 3] ?? 0) << 8);
		if (p + 4 + len > extra.length) break;
		if (id === 0x7075 && len >= 5 && extra[p + 4] === 1) {
			try {
				return UTF8_STRICT.decode(extra.subarray(p + 9, p + 4 + len));
			} catch {
				break;
			}
		}
		p += 4 + len;
	}
	try {
		return UTF8_STRICT.decode(raw);
	} catch {
		return utf8Flag
			? Buffer.from(raw).toString("utf8")
			: GB_FALLBACK.decode(raw);
	}
}

/**
 * 安全解包 ZIP 归档（支持存储与 deflate、ZIP64 与 UTF-8/GB18030 文件名），
 * 通过条目数、单文件与总解压字节上限及 `inflateRawSync({ maxOutputLength })` 防止 Zip-Bomb。
 */
export function extractZipEntriesSafe(
	zipBytes: Uint8Array,
	options: SafeZipReadOptions,
): SafeZipReadResult {
	if (zipBytes.length < 22 || zipBytes[0] !== 0x50 || zipBytes[1] !== 0x4b) {
		throw new Error("不是合法的 ZIP 压缩包");
	}
	const dv = new DataView(
		zipBytes.buffer,
		zipBytes.byteOffset,
		zipBytes.byteLength,
	);
	let eocd = -1;
	for (
		let i = zipBytes.length - 22;
		i >= Math.max(0, zipBytes.length - 65_557);
		i -= 1
	) {
		if (dv.getUint32(i, true) === 0x06054b50) {
			eocd = i;
			break;
		}
	}
	if (eocd < 0) throw new Error("ZIP 压缩包缺少目录结束标记");
	let count = dv.getUint16(eocd + 10, true);
	let cdOff = dv.getUint32(eocd + 16, true);
	if (eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064b50) {
		const z64 = Number(dv.getBigUint64(eocd - 12, true));
		if (z64 + 56 <= zipBytes.length && dv.getUint32(z64, true) === 0x06064b50) {
			count = Number(dv.getBigUint64(z64 + 32, true));
			cdOff = Number(dv.getBigUint64(z64 + 48, true));
		}
	}
	if (count > options.maxEntries) {
		throw new Error(
			`压缩包条目数（${count}）超过安全上限（${options.maxEntries}）`,
		);
	}
	const entries: { readonly name: string; readonly bytes: Uint8Array }[] = [];
	const skipped: { readonly fileName: string; readonly reason: string }[] = [];
	let totalDecompressed = 0;
	let pos = cdOff;
	for (let i = 0; i < count; i += 1) {
		if (pos + 46 > zipBytes.length || dv.getUint32(pos, true) !== 0x02014b50) {
			throw new Error("ZIP 中央目录损坏");
		}
		const utf8 = (dv.getUint16(pos + 8, true) & 0x0800) !== 0;
		const method = dv.getUint16(pos + 10, true);
		const compSize = dv.getUint32(pos + 20, true);
		const uncompSize = dv.getUint32(pos + 24, true);
		const nLen = dv.getUint16(pos + 28, true);
		const eLen = dv.getUint16(pos + 30, true);
		const cLen = dv.getUint16(pos + 32, true);
		const localOff = dv.getUint32(pos + 42, true);
		const nextPos = pos + 46 + nLen + eLen + cLen;
		if (nextPos > zipBytes.length) throw new Error("ZIP 中央目录条目越界");
		const rawName = decodeZipEntryName(
			zipBytes.subarray(pos + 46, pos + 46 + nLen),
			utf8,
			zipBytes.subarray(pos + 46 + nLen, pos + 46 + nLen + eLen),
		);
		pos = nextPos;
		const norm = rawName.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
		if (!norm || norm.endsWith("/")) continue;
		const skipReason = options.shouldSkip?.(rawName) ?? null;
		if (skipReason !== null) {
			skipped.push({ fileName: norm, reason: skipReason });
			continue;
		}
		if (method !== 0 && method !== 8) {
			skipped.push({ fileName: norm, reason: `不支持的压缩方式（${method}）` });
			continue;
		}
		const remaining = options.maxTotalBytes - totalDecompressed;
		const allowed = Math.min(options.maxEntryBytes, remaining);
		if (uncompSize > options.maxEntryBytes || uncompSize > remaining) {
			throw new Error(`压缩包条目「${norm}」解压体积超过安全上限`);
		}
		if (
			localOff + 30 > zipBytes.length ||
			dv.getUint32(localOff, true) !== 0x04034b50
		) {
			throw new Error("ZIP 本地文件头损坏");
		}
		const start =
			localOff +
			30 +
			dv.getUint16(localOff + 26, true) +
			dv.getUint16(localOff + 28, true);
		if (start + compSize > zipBytes.length) {
			throw new Error("ZIP 压缩数据越界");
		}
		const raw = zipBytes.subarray(start, start + compSize);
		let bytes: Uint8Array;
		if (method === 0) {
			if (raw.byteLength > allowed) {
				throw new Error(`压缩包条目「${norm}」体积超过安全上限`);
			}
			bytes = new Uint8Array(raw);
		} else {
			try {
				bytes = new Uint8Array(
					inflateRawSync(raw, { maxOutputLength: allowed }),
				);
			} catch {
				throw new Error(`压缩包条目「${norm}」解压体积超过安全上限或数据损坏`);
			}
		}
		totalDecompressed += bytes.byteLength;
		entries.push({ name: norm, bytes });
	}
	return { entries, skipped };
}

/**
 * 从 zip 里取出第一个以 `extension` 结尾的文件。只支持存储与 deflate 两种
 * 压缩方式，足够读取图像接口返回的单图压缩包；按中央目录定位，不依赖本地头里的大小。
 */
export function extractFirstZipEntry(
	bytes: Uint8Array,
	extension: string,
): { readonly name: string; readonly bytes: Uint8Array } | null {
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const EOCD = 0x06054b50;
	let eocd = -1;
	for (
		let i = bytes.length - 22;
		i >= Math.max(0, bytes.length - 65_557);
		i--
	) {
		if (view.getUint32(i, true) === EOCD) {
			eocd = i;
			break;
		}
	}
	if (eocd < 0) return null;
	const count = view.getUint16(eocd + 10, true);
	let offset = view.getUint32(eocd + 16, true);
	const decoder = new TextDecoder();
	const wanted = extension.toLowerCase();
	for (let n = 0; n < count; n++) {
		if (
			offset + 46 > bytes.length ||
			view.getUint32(offset, true) !== 0x02014b50
		) {
			throw new Error("zip 中央目录损坏");
		}
		const method = view.getUint16(offset + 10, true);
		const compressedSize = view.getUint32(offset + 20, true);
		const nameLength = view.getUint16(offset + 28, true);
		const extraLength = view.getUint16(offset + 30, true);
		const commentLength = view.getUint16(offset + 32, true);
		const localOffset = view.getUint32(offset + 42, true);
		const name = decoder.decode(
			bytes.subarray(offset + 46, offset + 46 + nameLength),
		);
		offset += 46 + nameLength + extraLength + commentLength;
		if (!name.toLowerCase().endsWith(wanted)) continue;
		if (
			localOffset + 30 > bytes.length ||
			view.getUint32(localOffset, true) !== 0x04034b50
		) {
			throw new Error("zip 本地文件头损坏");
		}
		const localNameLen = view.getUint16(localOffset + 26, true);
		const localExtraLen = view.getUint16(localOffset + 28, true);
		const dataStart = localOffset + 30 + localNameLen + localExtraLen;
		const dataEnd = dataStart + compressedSize;
		if (dataEnd > bytes.length) {
			throw new Error("zip 文件体越界");
		}
		const raw = bytes.subarray(dataStart, dataEnd);
		if (method === 0) return { name, bytes: new Uint8Array(raw) };
		if (method === 8) {
			return { name, bytes: new Uint8Array(inflateRawSync(raw)) };
		}
		throw new Error(`不支持的 zip 压缩方式：${method}`);
	}
	return null;
}
