import { closeSync, createWriteStream, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { finished, pipeline } from "node:stream/promises";
import { createDeflateRaw } from "node:zlib";
import {
	MAX_BACKUP_ARCHIVE_UNCOMPRESSED_BYTES,
	createBackupArchive,
} from "@dramaticer/core";
import { describe, expect, it } from "vitest";
import {
	extractStreamingZipArchive,
	streamZipArchive,
} from "../src/zip-stream.js";
import {
	makeTempDir,
	startBackupTestServer,
} from "./backup-restore-test-helpers.js";

describe("Ticket 05 Server：流式备份格式与文件占用", () => {
	it("按实际解压字节数拒绝零声明大小的压缩炸弹", async () => {
		const dir = makeTempDir(".tmp-backup-zip-");
		const compressed: Buffer[] = [];
		const source = Readable.from(
			(async function* () {
				const chunk = Buffer.alloc(64 * 1024);
				for (
					let written = 0;
					written <= MAX_BACKUP_ARCHIVE_UNCOMPRESSED_BYTES;
					written += chunk.length
				) {
					yield chunk;
				}
			})(),
		);
		await pipeline(
			source,
			createDeflateRaw(),
			new Writable({
				write(chunk, _encoding, callback) {
					compressed.push(Buffer.from(chunk));
					callback();
				},
			}),
		);
		const body = Buffer.concat(compressed);
		const name = Buffer.from("database.sqlite");
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(8, 8);
		local.writeUInt32LE(body.length, 18);
		local.writeUInt16LE(name.length, 26);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(20, 4);
		central.writeUInt16LE(20, 6);
		central.writeUInt16LE(8, 10);
		central.writeUInt32LE(body.length, 20);
		central.writeUInt16LE(name.length, 28);
		const end = Buffer.alloc(22);
		end.writeUInt32LE(0x06054b50, 0);
		end.writeUInt16LE(1, 8);
		end.writeUInt16LE(1, 10);
		end.writeUInt32LE(central.length + name.length, 12);
		end.writeUInt32LE(local.length + name.length + body.length, 16);
		const zipPath = join(dir, "bomb.zip");
		await finished(
			createWriteStream(zipPath).end(
				Buffer.concat([local, name, body, central, name, end]),
			),
		);
		await expect(
			extractStreamingZipArchive(zipPath, join(dir, "bomb.sqlite"), dir, false),
		).rejects.toThrow(/超过安全上限/);
	});

	it("拒绝重复条目与伪造的超限解压声明", async () => {
		const dir = makeTempDir(".tmp-backup-zip-");
		const duplicatePath = join(dir, "duplicate.zip");
		const duplicateOutput = createWriteStream(duplicatePath);
		await streamZipArchive(duplicateOutput, [
			{
				archivePath: "database.sqlite",
				content: Buffer.from("one"),
				mtime: new Date(),
			},
			{
				archivePath: "database.sqlite",
				content: Buffer.from("two"),
				mtime: new Date(),
			},
		]);
		await finished(duplicateOutput);
		await expect(
			extractStreamingZipArchive(
				duplicatePath,
				join(dir, "duplicate.sqlite"),
				dir,
				false,
			),
		).rejects.toThrow(/重复条目/);

		const archive = Buffer.from(
			createBackupArchive({ "database.sqlite": Buffer.from("small") }),
		);
		const localNameLength = archive.readUInt16LE(26);
		const central = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
		expect(central).toBeGreaterThan(0);
		archive.writeUInt32LE(MAX_BACKUP_ARCHIVE_UNCOMPRESSED_BYTES + 1, 22);
		archive.writeUInt32LE(
			MAX_BACKUP_ARCHIVE_UNCOMPRESSED_BYTES + 1,
			central + 24,
		);
		expect(archive.readUInt16LE(central + 28)).toBe(localNameLength);
		const oversizedPath = join(dir, "oversized.zip");
		await finished(createWriteStream(oversizedPath).end(archive));
		await expect(
			extractStreamingZipArchive(
				oversizedPath,
				join(dir, "oversized.sqlite"),
				dir,
				false,
			),
		).rejects.toThrow(/超过安全上限/);
	});

	it("流式 ZIP 在本地文件头写入真实长度并可重新展开", async () => {
		const dir = makeTempDir(".tmp-backup-zip-");
		const zipPath = join(dir, "backup.zip");
		const payload = Buffer.from("synthetic-backup-payload");
		const output = createWriteStream(zipPath);
		await streamZipArchive(output, [
			{
				archivePath: "database.sqlite",
				content: payload,
				mtime: new Date(),
			},
		]);
		await finished(output);
		const header = readFileSync(zipPath).subarray(0, 30);
		expect(header.readUInt16LE(6) & 0x08).toBe(0);
		expect(header.readUInt32LE(18)).toBeGreaterThan(0);
		expect(header.readUInt32LE(22)).toBe(payload.length);
		const workDir = join(dir, "work");
		const restored = await extractStreamingZipArchive(
			zipPath,
			join(workDir, "database.sqlite"),
			workDir,
			false,
		);
		expect(restored.restoredMediaFiles).toBe(0);
		expect(readFileSync(join(workDir, "database.sqlite"))).toEqual(payload);
	});

	it.skipIf(process.platform !== "win32")(
		"Windows 数据库文件被占用时恢复返回带原因的 500",
		async () => {
			const { dbPath, url } = await startBackupTestServer();
			const backupRes = await fetch(`${url}/api/backup?mode=light`);
			expect(backupRes.status).toBe(200);
			const backupBytes = Buffer.from(await backupRes.arrayBuffer());
			const fd = openSync(dbPath, "r+");
			try {
				const restoreRes = await fetch(`${url}/api/restore`, {
					method: "POST",
					body: backupBytes,
				});
				const body = (await restoreRes.json()) as {
					error: { code: string; message: string };
				};
				expect(restoreRes.status, JSON.stringify(body)).toBe(500);
				expect(body.error.code).toBe("internal");
				expect(body.error.message).toMatch(/EPERM|EBUSY|EACCES/);
			} finally {
				closeSync(fd);
			}
		},
	);
});
