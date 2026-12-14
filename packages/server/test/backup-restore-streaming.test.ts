import { closeSync, createWriteStream, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { finished } from "node:stream/promises";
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
