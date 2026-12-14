import {
	closeSync,
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	rmSync,
	statSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import { Readable, Transform, type Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { crc32, createDeflateRaw, deflateRawSync } from "node:zlib";
import {
	MAX_BACKUP_ARCHIVE_UNCOMPRESSED_BYTES,
	assertSafeArchiveEntryPath,
} from "@dramaticer/core";
import { Unzip, type UnzipFile, UnzipInflate, UnzipPassThrough } from "fflate";

export interface ZipStreamEntry {
	readonly archivePath: string;
	readonly filePath?: string;
	readonly content?: Buffer;
	readonly mtime: Date;
}

export function collectMediaStreamEntries(
	rootDir: string,
	archivePrefix: string,
	excludeSubdir: string,
	out: ZipStreamEntry[],
): number {
	if (!existsSync(rootDir)) return 0;
	let count = 0;
	const visit = (dir: string) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.isDirectory() && entry.name === excludeSubdir) continue;
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				visit(full);
			} else if (entry.isFile()) {
				const rel = relative(rootDir, full).split(sep).join("/");
				if (rel.length === 0) continue;
				out.push({
					archivePath: `${archivePrefix}/${rel}`,
					filePath: full,
					mtime: statSync(full).mtime,
				});
				count += 1;
			}
		}
	};
	visit(rootDir);
	return count;
}

const STREAM_CHUNK_BYTES = 64 * 1024;

function toDosDateTime(date: Date): {
	readonly dosTime: number;
	readonly dosDate: number;
} {
	const year = Math.max(1980, date.getFullYear());
	const dosTime =
		((date.getHours() & 0x1f) << 11) |
		((date.getMinutes() & 0x3f) << 5) |
		((date.getSeconds() >> 1) & 0x1f);
	const dosDate =
		(((year - 1980) & 0x7f) << 9) |
		(((date.getMonth() + 1) & 0x0f) << 5) |
		(date.getDate() & 0x1f);
	return { dosTime, dosDate };
}

function waitForDrainOrClose(res: Writable): Promise<void> {
	if (res.destroyed || res.writableEnded) {
		return Promise.reject(new Error("客户端已中断备份流下载"));
	}
	return new Promise<void>((resolve, reject) => {
		const cleanup = (): void => {
			res.off("drain", onDrain);
			res.off("close", onClose);
			res.off("error", onError);
		};
		const onDrain = (): void => {
			cleanup();
			resolve();
		};
		const onClose = (): void => {
			cleanup();
			reject(new Error("客户端已中断备份流下载"));
		};
		const onError = (err: unknown): void => {
			cleanup();
			reject(err instanceof Error ? err : new Error(String(err)));
		};
		res.once("drain", onDrain);
		res.once("close", onClose);
		res.once("error", onError);
	});
}

async function writeResChunk(res: Writable, chunk: Buffer): Promise<void> {
	if (res.destroyed || res.writableEnded) {
		throw new Error("客户端已中断备份流下载");
	}
	if (!res.write(chunk)) {
		await waitForDrainOrClose(res);
	}
}

export async function streamFileToResponse(
	res: Writable,
	filePath: string,
): Promise<void> {
	const stream = createReadStream(filePath, {
		highWaterMark: STREAM_CHUNK_BYTES,
	});
	try {
		for await (const chunk of stream) {
			await writeResChunk(
				res,
				Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
			);
		}
	} finally {
		stream.destroy();
	}
}

/**
 * 以分块流式 PKZIP（bit-3 Data Descriptor + DEFLATE）向响应写出全量备份，
 * 每次仅持有 64 KiB 读缓冲与压缩块，避免整包入内存。
 */
export async function streamZipArchive(
	res: Writable,
	entries: readonly ZipStreamEntry[],
): Promise<void> {
	let offset = 0;
	const write = async (chunk: Buffer): Promise<void> => {
		await writeResChunk(res, chunk);
		offset += chunk.length;
	};
	const centralRecords: {
		readonly nameBytes: Buffer;
		readonly flags: number;
		readonly method: number;
		readonly dosTime: number;
		readonly dosDate: number;
		readonly crc: number;
		readonly compressedSize: number;
		readonly uncompressedSize: number;
		readonly localHeaderOffset: number;
	}[] = [];

	for (const entry of entries) {
		const nameBytes = Buffer.from(entry.archivePath, "utf8");
		const flags = 0x0800;
		const method = 8;
		const { dosTime, dosDate } = toDosDateTime(entry.mtime);
		const localHeaderOffset = offset;
		let crc = 0;
		let uncompressedSize = 0;
		let compressedSize = 0;
		let compressedPath: string | null = null;
		let compressedContent: Buffer | null = null;
		let tempDir: string | null = null;
		try {
			if (entry.filePath !== undefined) {
				// 先压缩到临时文件，使本地文件头能携带真实长度，避免流式解压扫描数据描述符签名。
				tempDir = mkdtempSync(join(tmpdir(), "dramaticer-zip-"));
				compressedPath = join(tempDir, "entry.deflate");
				const source = createReadStream(entry.filePath, {
					highWaterMark: STREAM_CHUNK_BYTES,
				});
				const meter = new Transform({
					transform(chunk: Buffer, _encoding, callback) {
						crc = crc32(chunk, crc);
						uncompressedSize += chunk.length;
						callback(null, chunk);
					},
				});
				await pipeline(
					source,
					meter,
					createDeflateRaw({ level: 6 }),
					createWriteStream(compressedPath),
				);
				compressedSize = statSync(compressedPath).size;
			} else {
				compressedContent = entry.content ?? Buffer.alloc(0);
				crc = crc32(compressedContent);
				uncompressedSize = compressedContent.length;
				const deflated = deflateRawSync(compressedContent, { level: 6 });
				compressedSize = deflated.length;
				compressedContent = deflated;
			}

			const lfh = Buffer.allocUnsafe(30);
			lfh.writeUInt32LE(0x04034b50, 0);
			lfh.writeUInt16LE(20, 4);
			lfh.writeUInt16LE(flags, 6);
			lfh.writeUInt16LE(method, 8);
			lfh.writeUInt16LE(dosTime, 10);
			lfh.writeUInt16LE(dosDate, 12);
			lfh.writeUInt32LE(crc >>> 0, 14);
			lfh.writeUInt32LE(compressedSize >>> 0, 18);
			lfh.writeUInt32LE(uncompressedSize >>> 0, 22);
			lfh.writeUInt16LE(nameBytes.length, 26);
			lfh.writeUInt16LE(0, 28);
			await write(lfh);
			await write(nameBytes);
			if (compressedPath !== null) {
				await streamFileToResponse(res, compressedPath);
				offset += compressedSize;
			} else if (compressedContent !== null) {
				await write(compressedContent);
			}
		} finally {
			if (tempDir !== null) rmSync(tempDir, { recursive: true, force: true });
		}

		centralRecords.push({
			nameBytes,
			flags,
			method,
			dosTime,
			dosDate,
			crc: crc >>> 0,
			compressedSize: compressedSize >>> 0,
			uncompressedSize: uncompressedSize >>> 0,
			localHeaderOffset,
		});
	}

	const cdOffset = offset;
	let cdSize = 0;
	for (const rec of centralRecords) {
		const cd = Buffer.allocUnsafe(46);
		cd.writeUInt32LE(0x02014b50, 0);
		cd.writeUInt16LE(20, 4);
		cd.writeUInt16LE(20, 6);
		cd.writeUInt16LE(rec.flags, 8);
		cd.writeUInt16LE(rec.method, 10);
		cd.writeUInt16LE(rec.dosTime, 12);
		cd.writeUInt16LE(rec.dosDate, 14);
		cd.writeUInt32LE(rec.crc, 16);
		cd.writeUInt32LE(rec.compressedSize, 20);
		cd.writeUInt32LE(rec.uncompressedSize, 24);
		cd.writeUInt16LE(rec.nameBytes.length, 28);
		cd.writeUInt16LE(0, 30);
		cd.writeUInt16LE(0, 32);
		cd.writeUInt16LE(0, 34);
		cd.writeUInt16LE(0, 36);
		cd.writeUInt32LE(0, 38);
		cd.writeUInt32LE(rec.localHeaderOffset >>> 0, 42);
		await write(cd);
		await write(rec.nameBytes);
		cdSize += cd.length + rec.nameBytes.length;
	}

	const eocd = Buffer.allocUnsafe(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(0, 4);
	eocd.writeUInt16LE(0, 6);
	eocd.writeUInt16LE(centralRecords.length, 8);
	eocd.writeUInt16LE(centralRecords.length, 10);
	eocd.writeUInt32LE(cdSize >>> 0, 12);
	eocd.writeUInt32LE(cdOffset >>> 0, 16);
	eocd.writeUInt16LE(0, 20);
	await write(eocd);
	res.end();
}

export interface StreamingZipRestoreResult {
	readonly manifestBytes: Buffer | null;
	readonly stagedImagesDir: string | null;
	readonly stagedMediaDir: string | null;
	readonly restoredMediaFiles: number;
}

export async function extractStreamingZipArchive(
	zipPath: string,
	candidateDbPath: string,
	tmpDir: string,
	includeSecondaryMedia: boolean,
): Promise<StreamingZipRestoreResult> {
	const openFiles = new Set<number>();
	const activeFiles = new Set<UnzipFile>();

	const seenEntries = new Set<string>();
	const manifestChunks: Buffer[] = [];
	let manifestSize = 0;
	let declaredTotal = 0;
	let actualTotal = 0;
	let stagedImagesDir: string | null = null;
	let stagedMediaDir: string | null = null;
	let restoredMediaFiles = 0;

	const unzip = new Unzip();
	unzip.register(UnzipInflate);
	unzip.register(UnzipPassThrough);
	unzip.onfile = (file) => {
		const isDirectory = file.name.endsWith("/");
		const entryPath = isDirectory ? file.name.slice(0, -1) : file.name;
		assertSafeArchiveEntryPath(entryPath);
		if (seenEntries.has(entryPath)) {
			throw new Error(`恢复压缩包包含重复条目：${entryPath}`);
		}
		seenEntries.add(entryPath);
		if (file.originalSize !== undefined) {
			declaredTotal += file.originalSize;
			if (declaredTotal > MAX_BACKUP_ARCHIVE_UNCOMPRESSED_BYTES) {
				throw new Error("归档解压后体积超过安全上限");
			}
		}

		let targetPath: string | null = null;
		if (!isDirectory && entryPath === "database.sqlite") {
			targetPath = candidateDbPath;
		} else if (!isDirectory && entryPath.startsWith("images/")) {
			stagedImagesDir ??= join(tmpDir, "staged-images");
			targetPath = join(stagedImagesDir, ...entryPath.slice(7).split("/"));
			restoredMediaFiles += 1;
		} else if (
			!isDirectory &&
			includeSecondaryMedia &&
			entryPath.startsWith("media/")
		) {
			stagedMediaDir ??= join(tmpDir, "staged-media");
			targetPath = join(stagedMediaDir, ...entryPath.slice(6).split("/"));
			restoredMediaFiles += 1;
		}
		let fd: number | null = null;
		if (targetPath !== null) {
			mkdirSync(dirname(targetPath), { recursive: true });
			fd = openSync(targetPath, "wx");
			openFiles.add(fd);
		}

		activeFiles.add(file);
		file.ondata = (error, chunk, final) => {
			if (error !== null) throw error;
			actualTotal += chunk.length;
			if (actualTotal > MAX_BACKUP_ARCHIVE_UNCOMPRESSED_BYTES) {
				throw new Error("归档解压后体积超过安全上限");
			}
			if (entryPath === "backup-manifest.json" && !isDirectory) {
				manifestSize += chunk.length;
				if (manifestSize > 1024 * 1024) {
					throw new Error("backup-manifest.json 超过安全上限");
				}
				manifestChunks.push(Buffer.from(chunk));
			} else if (fd !== null) {
				for (let offset = 0; offset < chunk.length; ) {
					offset += writeSync(fd, chunk, offset, chunk.length - offset);
				}
			}
			if (final) {
				if (fd !== null) {
					closeSync(fd);
					openFiles.delete(fd);
				}
				activeFiles.delete(file);
			}
		};
		file.start();
	};

	const input = createReadStream(zipPath, { highWaterMark: 64 * 1024 });
	try {
		for await (const chunk of input) {
			unzip.push(
				Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
			);
		}
		unzip.push(Buffer.alloc(0), true);
	} finally {
		input.destroy();
		for (const file of activeFiles) file.terminate();
		for (const fd of openFiles) closeSync(fd);
	}
	if (!existsSync(candidateDbPath) || statSync(candidateDbPath).size === 0) {
		throw new Error("完整备份压缩包缺少 database.sqlite");
	}
	return {
		manifestBytes:
			manifestChunks.length > 0
				? Buffer.concat(manifestChunks, manifestSize)
				: null,
		stagedImagesDir,
		stagedMediaDir,
		restoredMediaFiles,
	};
}
