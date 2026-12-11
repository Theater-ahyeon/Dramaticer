import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { join, relative, sep } from "node:path";
import { Readable } from "node:stream";
import { crc32, createDeflateRaw } from "node:zlib";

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

function waitForDrainOrClose(res: ServerResponse): Promise<void> {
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

async function writeResChunk(
	res: ServerResponse,
	chunk: Buffer,
): Promise<void> {
	if (res.destroyed || res.writableEnded) {
		throw new Error("客户端已中断备份流下载");
	}
	if (!res.write(chunk)) {
		await waitForDrainOrClose(res);
	}
}

export async function streamFileToResponse(
	res: ServerResponse,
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
	res: ServerResponse,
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
		const flags = 0x0808;
		const method = 8;
		const { dosTime, dosDate } = toDosDateTime(entry.mtime);
		const localHeaderOffset = offset;

		const lfh = Buffer.allocUnsafe(30);
		lfh.writeUInt32LE(0x04034b50, 0);
		lfh.writeUInt16LE(20, 4);
		lfh.writeUInt16LE(flags, 6);
		lfh.writeUInt16LE(method, 8);
		lfh.writeUInt16LE(dosTime, 10);
		lfh.writeUInt16LE(dosDate, 12);
		lfh.writeUInt32LE(0, 14);
		lfh.writeUInt32LE(0, 18);
		lfh.writeUInt32LE(0, 22);
		lfh.writeUInt16LE(nameBytes.length, 26);
		lfh.writeUInt16LE(0, 28);
		await write(lfh);
		await write(nameBytes);

		const deflate = createDeflateRaw({ level: 6 });
		const source =
			entry.filePath !== undefined
				? createReadStream(entry.filePath, {
						highWaterMark: STREAM_CHUNK_BYTES,
					})
				: Readable.from([entry.content ?? Buffer.alloc(0)]);
		let crc = 0;
		let uncompressedSize = 0;
		let compressedSize = 0;
		source.on("data", (rawChunk: Buffer | string) => {
			const buf = Buffer.isBuffer(rawChunk)
				? rawChunk
				: Buffer.from(rawChunk, "utf8");
			crc = crc32(buf, crc);
			uncompressedSize += buf.length;
		});
		source.on("error", (err: unknown) => {
			deflate.destroy(err instanceof Error ? err : new Error(String(err)));
		});
		source.pipe(deflate);
		try {
			for await (const deflated of deflate) {
				const out = Buffer.isBuffer(deflated)
					? deflated
					: Buffer.from(deflated as Uint8Array);
				compressedSize += out.length;
				await write(out);
			}
		} finally {
			source.destroy();
			deflate.destroy();
		}

		const dd = Buffer.allocUnsafe(16);
		dd.writeUInt32LE(0x08074b50, 0);
		dd.writeUInt32LE(crc >>> 0, 4);
		dd.writeUInt32LE(compressedSize >>> 0, 8);
		dd.writeUInt32LE(uncompressedSize >>> 0, 12);
		await write(dd);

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
