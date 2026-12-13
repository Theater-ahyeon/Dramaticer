import { gunzipSync } from "node:zlib";
import { assertSafeArchiveEntryPath } from "@dramaticer/core";
import {
	DEFAULT_ST_ARCHIVE_MAX_ENTRIES,
	DEFAULT_ST_ARCHIVE_MAX_ENTRY_BYTES,
	DEFAULT_ST_ARCHIVE_MAX_TOTAL_BYTES,
	StArchiveSecurityError,
	type UnzipArchiveCapOptions,
} from "./archive-unzip.js";

const TAR_BLOCK_SIZE = 512;
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

export function isGzipArchive(bytes: Uint8Array): boolean {
	return bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

function isZeroBlock(block: Uint8Array, offset: number): boolean {
	for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
		if (block[offset + i] !== 0) return false;
	}
	return true;
}

function readTarString(buf: Uint8Array, start: number, length: number): string {
	let end = start;
	const limit = start + length;
	while (end < limit && buf[end] !== 0) {
		end += 1;
	}
	return utf8Decoder.decode(buf.subarray(start, end));
}

function parseTarNumber(
	buf: Uint8Array,
	start: number,
	length: number,
	label: string,
): number {
	const first = buf[start];
	if (first !== undefined && (first & 0x80) !== 0) {
		let value = first & 0x7f;
		for (let i = 1; i < length; i += 1) {
			value = value * 256 + (buf[start + i] ?? 0);
		}
		if (!Number.isSafeInteger(value) || value < 0) {
			throw new StArchiveSecurityError(`TAR ${label} 字段数值超出安全范围`);
		}
		return value;
	}
	const raw = readTarString(buf, start, length).trim();
	if (raw.length === 0) return 0;
	if (!/^[0-7]+$/.test(raw)) {
		throw new StArchiveSecurityError(`TAR ${label} 字段格式无效：${raw}`);
	}
	const parsed = Number.parseInt(raw, 8);
	if (!Number.isSafeInteger(parsed) || parsed < 0) {
		throw new StArchiveSecurityError(`TAR ${label} 字段数值无效`);
	}
	return parsed;
}

function verifyTarChecksum(buf: Uint8Array, offset: number): void {
	const expected = parseTarNumber(buf, offset + 148, 8, "checksum");
	let sum = 0;
	for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
		const b = i >= 148 && i < 156 ? 0x20 : (buf[offset + i] ?? 0);
		sum += b;
	}
	if (sum !== expected) {
		throw new StArchiveSecurityError("TAR 归档头校验和无效");
	}
}

function parsePaxHeaders(data: Uint8Array): {
	readonly path?: string;
	readonly size?: number;
} {
	let path: string | undefined;
	let size: number | undefined;
	let pos = 0;
	while (pos < data.byteLength) {
		const spaceIdx = data.indexOf(0x20, pos);
		if (spaceIdx < 0 || spaceIdx === pos) break;
		const lenText = utf8Decoder.decode(data.subarray(pos, spaceIdx));
		if (!/^\d+$/.test(lenText)) break;
		const len = Number.parseInt(lenText, 10);
		if (
			!Number.isSafeInteger(len) ||
			len <= spaceIdx - pos + 1 ||
			pos + len > data.byteLength
		) {
			break;
		}
		const record = utf8Decoder.decode(data.subarray(spaceIdx + 1, pos + len));
		pos += len;
		const trimmed = record.endsWith("\n") ? record.slice(0, -1) : record;
		const eqIdx = trimmed.indexOf("=");
		if (eqIdx < 0) continue;
		const key = trimmed.slice(0, eqIdx);
		const value = trimmed.slice(eqIdx + 1);
		if (key === "path") {
			path = value;
		} else if (key === "size") {
			const parsedSize = Number.parseInt(value, 10);
			if (Number.isSafeInteger(parsedSize) && parsedSize >= 0) {
				size = parsedSize;
			}
		}
	}
	return {
		...(path !== undefined ? { path } : {}),
		...(size !== undefined ? { size } : {}),
	};
}

function validateAndNormalizeTarPath(rawName: string): string {
	const normalized = rawName.startsWith("./") ? rawName.slice(2) : rawName;
	if (
		normalized.includes("..") ||
		normalized.includes("\\") ||
		normalized.startsWith("/") ||
		/^[a-zA-Z]:/.test(normalized) ||
		normalized.includes("\0")
	) {
		throw new StArchiveSecurityError(
			`检测到非法归档路径（Zip-Slip 拦截）：${rawName}`,
		);
	}
	try {
		return assertSafeArchiveEntryPath(normalized);
	} catch (error) {
		throw new StArchiveSecurityError(
			error instanceof Error ? error.message : `非法归档路径：${rawName}`,
		);
	}
}

/** 流式限额、防路径穿越与防炸弹的 `.tar.gz` 解包工具（用于 ST/TauriTavern 整包归档）。 */
export function extractTarGzStArchiveSafely(
	archiveBytes: Uint8Array,
	options: UnzipArchiveCapOptions = {},
): Map<string, Uint8Array> {
	const maxEntries = options.maxEntries ?? DEFAULT_ST_ARCHIVE_MAX_ENTRIES;
	const maxEntryBytes =
		options.maxEntryBytes ?? DEFAULT_ST_ARCHIVE_MAX_ENTRY_BYTES;
	const maxTotalBytes =
		options.maxTotalBytes ?? DEFAULT_ST_ARCHIVE_MAX_TOTAL_BYTES;

	if (!isGzipArchive(archiveBytes)) {
		throw new StArchiveSecurityError("归档文件不是有效的 tar.gz 格式");
	}

	const maxGunzipLength = Math.max(
		maxTotalBytes + maxEntries * 1024 + 64 * 1024,
		1024 * 1024,
	);
	let tarBytes: Uint8Array;
	try {
		tarBytes = new Uint8Array(
			gunzipSync(archiveBytes, { maxOutputLength: maxGunzipLength }),
		);
	} catch (error) {
		const code = (error as { readonly code?: unknown } | null)?.code;
		if (code === "ERR_BUFFER_TOO_LARGE") {
			throw new StArchiveSecurityError(
				`归档总解压体积超过 ${maxTotalBytes} 字节上限`,
			);
		}
		throw new StArchiveSecurityError("tar.gz 归档解压失败，文件可能已损坏");
	}

	if (
		tarBytes.length < TAR_BLOCK_SIZE ||
		tarBytes.length % TAR_BLOCK_SIZE !== 0
	) {
		throw new StArchiveSecurityError("TAR 归档长度不是有效的 512 字节块对齐");
	}

	const files = new Map<string, Uint8Array>();
	let offset = 0;
	let entryCount = 0;
	let totalBytes = 0;
	let pendingLongName: string | null = null;
	let pendingPax: { readonly path?: string; readonly size?: number } | null =
		null;

	while (offset + TAR_BLOCK_SIZE <= tarBytes.length) {
		if (isZeroBlock(tarBytes, offset)) {
			break;
		}
		verifyTarChecksum(tarBytes, offset);

		const namePart = readTarString(tarBytes, offset, 100);
		const headerSize = parseTarNumber(tarBytes, offset + 124, 12, "size");
		const typeFlag = String.fromCharCode(tarBytes[offset + 156] ?? 0);
		const magic = readTarString(tarBytes, offset + 257, 6);
		const prefixPart = magic.startsWith("ustar")
			? readTarString(tarBytes, offset + 345, 155)
			: "";

		const isMetadataHeader =
			typeFlag === "x" ||
			typeFlag === "g" ||
			typeFlag === "L" ||
			typeFlag === "K";
		const size = isMetadataHeader
			? headerSize
			: (pendingPax?.size ?? headerSize);
		const dataStart = offset + TAR_BLOCK_SIZE;
		const paddedSize = Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
		if (size > maxEntryBytes) {
			throw new StArchiveSecurityError(
				`归档条目 ${namePart} 解压后超过 ${maxEntryBytes} 字节上限`,
			);
		}
		if (dataStart + paddedSize > tarBytes.length) {
			throw new StArchiveSecurityError("TAR 归档数据截断或损坏");
		}

		const rawPath =
			pendingPax?.path ??
			pendingLongName ??
			(prefixPart.length > 0 ? `${prefixPart}/${namePart}` : namePart);
		const payload = tarBytes.subarray(dataStart, dataStart + size);
		offset = dataStart + paddedSize;

		if (typeFlag === "L") {
			pendingLongName = utf8Decoder.decode(payload).replace(/\0+$/, "");
			continue;
		}
		if (typeFlag === "x") {
			pendingPax = parsePaxHeaders(payload);
			continue;
		}
		if (typeFlag === "g" || typeFlag === "K") {
			continue;
		}

		pendingLongName = null;
		pendingPax = null;

		if (typeFlag === "1" || typeFlag === "2") {
			throw new StArchiveSecurityError(
				`检测到非法归档链接条目（安全拦截）：${rawPath}`,
			);
		}
		if (
			typeFlag === "5" ||
			rawPath === "." ||
			rawPath === "./" ||
			rawPath.endsWith("/")
		) {
			continue;
		}
		if (typeFlag !== "0" && typeFlag !== "\0") {
			continue;
		}

		const safePath = validateAndNormalizeTarPath(rawPath);
		entryCount += 1;
		if (entryCount > maxEntries) {
			throw new StArchiveSecurityError(`归档条目数量超过上限（${maxEntries}）`);
		}
		totalBytes += size;
		if (totalBytes > maxTotalBytes) {
			throw new StArchiveSecurityError(
				`归档总解压体积超过 ${maxTotalBytes} 字节上限`,
			);
		}
		if (files.has(safePath)) {
			throw new StArchiveSecurityError(`归档包含重复路径：${safePath}`);
		}
		files.set(safePath, tarBytes.slice(dataStart, dataStart + size));
	}

	return files;
}
