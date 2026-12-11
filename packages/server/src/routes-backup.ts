import {
	closeSync,
	createReadStream,
	createWriteStream,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dirname, join, resolve } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { exportLightFactBackup } from "@dramaticer/core";
import type {
	BackupManifest,
	BackupMode,
	BackupStatusView,
	LightFactBackupJsonResponse,
	RestoreResult,
	RestoreSafetySnapshotResult,
	SafetySnapshotsListView,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import { fieldError, requireMethod, toBadRequest } from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";
import { SANDBOX_ASSETS_SUBDIR } from "./sandbox-assets.js";
import {
	type StreamingZipRestoreResult,
	type ZipStreamEntry,
	collectMediaStreamEntries,
	extractStreamingZipArchive,
	streamFileToResponse,
	streamZipArchive,
} from "./zip-stream.js";

/** 二进制恢复请求体上限（512 MiB）。 */
export const BACKUP_RESTORE_MAX_BODY_BYTES = 512 * 1024 * 1024;

const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "ascii");

export interface MaintenanceState {
	restoring: boolean;
	lastBackupAt: string | null;
}

export function createMaintenanceState(): MaintenanceState {
	return { restoring: false, lastBackupAt: null };
}

function collectMediaStats(dirs: readonly string[]): {
	readonly count: number;
	readonly bytes: number;
} {
	const seen = new Set<string>();
	let count = 0;
	let bytes = 0;
	const walkDir = (dir: string) => {
		if (!existsSync(dir)) return;
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.isDirectory() && entry.name === SANDBOX_ASSETS_SUBDIR) {
				continue;
			}
			const full = join(dir, entry.name);
			if (entry.isDirectory()) {
				walkDir(full);
			} else if (entry.isFile()) {
				const st = statSync(full);
				count += 1;
				bytes += st.size;
			}
		}
	};
	for (const dir of dirs) {
		const normalized = resolve(dir);
		if (seen.has(normalized)) continue;
		seen.add(normalized);
		walkDir(normalized);
	}
	return { count, bytes };
}

async function streamBinaryBodyToFile(
	req: IncomingMessage,
	filePath: string,
	limitBytes: number,
): Promise<Buffer> {
	const contentLength = Number(req.headers["content-length"]);
	if (Number.isSafeInteger(contentLength) && contentLength > limitBytes) {
		throw new HttpError(
			413,
			"payload_too_large",
			`恢复文件超过 ${limitBytes} 字节上限`,
			{ limitBytes, size: contentLength },
		);
	}
	let size = 0;
	const limiter = new Transform({
		transform(chunk: Buffer, _encoding, callback) {
			size += chunk.length;
			if (size > limitBytes) {
				callback(
					new HttpError(
						413,
						"payload_too_large",
						`恢复文件超过 ${limitBytes} 字节上限`,
						{ limitBytes, size },
					),
				);
				return;
			}
			callback(null, chunk);
		},
	});
	await pipeline(req, limiter, createWriteStream(filePath, { flags: "wx" }));
	if (size === 0) {
		throw new HttpError(400, "bad_request", "请求体不能为空");
	}
	const header = Buffer.alloc(16);
	const fd = openSync(filePath, "r");
	try {
		readSync(fd, header, 0, header.length, 0);
		return header;
	} finally {
		closeSync(fd);
	}
}

function isSqliteBytes(buf: Buffer): boolean {
	return (
		buf.length >= SQLITE_HEADER.length &&
		buf.subarray(0, SQLITE_HEADER.length).equals(SQLITE_HEADER)
	);
}

function isZipBytes(buf: Buffer): boolean {
	return (
		buf.length >= 4 &&
		buf[0] === 0x50 &&
		buf[1] === 0x4b &&
		(buf[2] === 0x03 || buf[2] === 0x05) &&
		(buf[3] === 0x04 || buf[3] === 0x06)
	);
}

function distinctMediaDirs(options: ApiRouteOptions): string[] {
	const dirs = [resolve(options.imagesMediaDir)];
	if (
		options.mediaDir !== undefined &&
		resolve(options.mediaDir) !== resolve(options.imagesMediaDir)
	) {
		dirs.push(resolve(options.mediaDir));
	}
	return dirs;
}

interface MediaSwapHandle {
	readonly commit: () => void;
	readonly rollback: () => void;
}

function swapMediaDirectory(
	stagedDir: string,
	liveDir: string,
): MediaSwapHandle {
	const parent = dirname(liveDir);
	mkdirSync(parent, { recursive: true });
	const backupDir = join(
		parent,
		`.media-bak-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
	);
	let movedOld = false;
	if (existsSync(liveDir)) {
		renameSync(liveDir, backupDir);
		movedOld = true;
	}
	try {
		renameSync(stagedDir, liveDir);
	} catch (error) {
		if (movedOld && existsSync(backupDir) && !existsSync(liveDir)) {
			try {
				renameSync(backupDir, liveDir);
			} catch {
				// 保留原始错误。
			}
		}
		throw error;
	}
	return {
		commit: () => {
			if (movedOld && existsSync(backupDir)) {
				rmSync(backupDir, { recursive: true, force: true });
			}
		},
		rollback: () => {
			if (existsSync(liveDir)) {
				if (!existsSync(stagedDir)) {
					renameSync(liveDir, stagedDir);
				} else {
					rmSync(liveDir, { recursive: true, force: true });
				}
			}
			if (movedOld && existsSync(backupDir)) {
				renameSync(backupDir, liveDir);
			}
		},
	};
}

/** 处理 `/api/backup/status`、`GET /api/backup` 与 `POST /api/restore`。 */
export async function handleBackupRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	parts: readonly string[],
): Promise<boolean> {
	const [first, second, third, fourth] = parts;
	if (first === "backup") {
		if (second === "safety-snapshots" && parts.length === 2) {
			requireMethod(method, ["GET"]);
			const view: SafetySnapshotsListView = {
				fileBacked: options.store.isFileBacked(),
				maxKeep: 3,
				snapshots: options.store.listSafetySnapshots(),
			};
			sendJson(res, 200, view);
			return true;
		}
		if (
			second === "safety-snapshots" &&
			third !== undefined &&
			fourth === "restore" &&
			parts.length === 4
		) {
			requireMethod(method, ["POST"]);
			if (!options.store.isFileBacked()) {
				throw new HttpError(
					400,
					"bad_request",
					"当前使用内存数据库，不支持安全点回滚",
				);
			}
			if (
				options.turns.hasAnyActive() ||
				options.turns.replay.hasAnyActive() ||
				options.turns.correct.hasAnyActive() ||
				options.assistantRuns.hasAnyActive() ||
				(options.worldsmithRuns?.activeCount() ?? 0) > 0
			) {
				throw new HttpError(
					409,
					"conflict",
					"当前仍有正在进行的写作回合、助手或创世工坊运行，请等待完成后再回滚",
				);
			}
			if (options.maintenanceState?.restoring) {
				throw new HttpError(
					409,
					"conflict",
					"系统正在执行恢复操作，请勿重复提交",
				);
			}
			if (options.maintenanceState) options.maintenanceState.restoring = true;
			try {
				await options.scheduler?.pause({ abortInFlight: true });
				for (const worker of options.backgroundWorkers ?? []) {
					await worker.pause({ abortInFlight: true });
				}
				await options.scopeManager?.close();
				await options.runtime?.close();
				let result: RestoreSafetySnapshotResult;
				try {
					result = options.store.restoreSafetySnapshot(third);
				} catch (error) {
					if (
						error instanceof Error &&
						error.message.startsWith("安全点不存在")
					) {
						throw new HttpError(404, "not_found", error.message);
					}
					throw toBadRequest(error, "name");
				}
				sendJson(res, 200, result);
				return true;
			} finally {
				if (options.maintenanceState)
					options.maintenanceState.restoring = false;
				options.scheduler?.resume();
				for (const worker of options.backgroundWorkers ?? []) {
					worker.resume();
				}
			}
		}
		if (second === "light" && parts.length === 2) {
			requireMethod(method, ["GET"]);
			const createdAt = new Date(options.now?.() ?? Date.now()).toISOString();
			const light = exportLightFactBackup(options.store, { createdAt });
			if (options.maintenanceState) {
				options.maintenanceState.lastBackupAt = createdAt;
			}
			const rawFormat = url.searchParams.get("format") ?? "zip";
			if (rawFormat === "json") {
				const view: LightFactBackupJsonResponse = {
					manifest: light.manifest,
					tables: light.tables,
				};
				sendJson(res, 200, view);
				return true;
			}
			if (rawFormat !== "zip") {
				throw fieldError("format", 'format 只支持 "zip" 或 "json"');
			}
			const stamp = createdAt.replace(/[:.]/g, "-");
			res.writeHead(200, {
				"Content-Type": "application/zip",
				"Content-Length": light.zipBytes.byteLength,
				"Content-Disposition": `attachment; filename="dramaticer-light-facts-${stamp}.zip"`,
				"X-Content-Type-Options": "nosniff",
				"Cache-Control": "private, no-store",
			});
			res.end(light.zipBytes);
			return true;
		}
		if (second === "status" && parts.length === 2) {
			requireMethod(method, ["GET"]);
			const dbPath = options.store.getDatabasePath();
			const fileBacked = options.store.isFileBacked();
			const dbSizeBytes =
				fileBacked && existsSync(dbPath) ? statSync(dbPath).size : 0;
			const mediaStats = collectMediaStats(distinctMediaDirs(options));
			const view: BackupStatusView = {
				fileBacked,
				schemaVersion: options.store.getSchemaVersion(),
				dbSizeBytes,
				mediaFileCount: mediaStats.count,
				mediaSizeBytes: mediaStats.bytes,
				activeTurnCount: options.turns.activeCount(),
				activeAssistantCount: options.assistantRuns.activeCount(),
				activeWorldsmithCount: options.worldsmithRuns?.activeCount() ?? 0,
				lastBackupAt: options.maintenanceState?.lastBackupAt ?? null,
			};
			sendJson(res, 200, view);
			return true;
		}
		if (second === undefined && parts.length === 1) {
			requireMethod(method, ["GET"]);
			const rawMode = url.searchParams.get("mode") ?? "full";
			if (rawMode !== "light" && rawMode !== "full") {
				throw fieldError("mode", 'mode 只支持 "light" 或 "full"');
			}
			const mode: BackupMode = rawMode;
			const baseDir = options.store.isFileBacked()
				? dirname(options.store.getDatabasePath())
				: dirname(options.imagesMediaDir);
			mkdirSync(baseDir, { recursive: true });
			const tmpDir = mkdtempSync(join(baseDir, ".backup-tmp-"));
			const sqlitePath = join(tmpDir, "database.sqlite");
			const stamp = new Date().toISOString().replace(/[:.]/g, "-");
			try {
				const { schemaVersion } =
					await options.store.exportLightBackup(sqlitePath);
				if (options.maintenanceState) {
					options.maintenanceState.lastBackupAt = new Date().toISOString();
				}
				if (mode === "light") {
					const fileName = `dramaticer-light-${stamp}.sqlite`;
					const sqliteSize = statSync(sqlitePath).size;
					res.writeHead(200, {
						"Content-Type": "application/vnd.sqlite3",
						"Content-Length": sqliteSize,
						"Content-Disposition": `attachment; filename="${fileName}"`,
						"X-Content-Type-Options": "nosniff",
					});
					await streamFileToResponse(res, sqlitePath);
					res.end();
					return true;
				}
				const sqliteStat = statSync(sqlitePath);
				const entries: ZipStreamEntry[] = [
					{
						archivePath: "database.sqlite",
						filePath: sqlitePath,
						mtime: sqliteStat.mtime,
					},
				];
				let mediaFileCount = collectMediaStreamEntries(
					options.imagesMediaDir,
					"images",
					SANDBOX_ASSETS_SUBDIR,
					entries,
				);
				if (
					options.mediaDir !== undefined &&
					resolve(options.mediaDir) !== resolve(options.imagesMediaDir)
				) {
					mediaFileCount += collectMediaStreamEntries(
						options.mediaDir,
						"media",
						SANDBOX_ASSETS_SUBDIR,
						entries,
					);
				}
				const manifest: BackupManifest = {
					format: "dramaticer-backup",
					version: 1,
					kind: "full",
					createdAt: new Date().toISOString(),
					schemaVersion,
					includesMedia: true,
					mediaFileCount,
				};
				entries.push({
					archivePath: "backup-manifest.json",
					content: Buffer.from(JSON.stringify(manifest, null, 2), "utf8"),
					mtime: new Date(),
				});
				const fileName = `dramaticer-full-${stamp}.zip`;
				res.writeHead(200, {
					"Content-Type": "application/zip",
					"Content-Disposition": `attachment; filename="${fileName}"`,
					"X-Content-Type-Options": "nosniff",
				});
				await streamZipArchive(res, entries);
				return true;
			} finally {
				rmSync(tmpDir, { recursive: true, force: true });
			}
		}
	}

	if (first === "restore" && parts.length === 1) {
		requireMethod(method, ["POST"]);
		if (!options.store.isFileBacked()) {
			throw new HttpError(
				400,
				"bad_request",
				"当前使用内存数据库，不支持文件替换恢复",
			);
		}
		if (
			options.turns.hasAnyActive() ||
			options.turns.replay.hasAnyActive() ||
			options.turns.correct.hasAnyActive() ||
			options.assistantRuns.hasAnyActive() ||
			(options.worldsmithRuns?.activeCount() ?? 0) > 0
		) {
			throw new HttpError(
				409,
				"conflict",
				"当前仍有正在进行的写作回合、助手或创世工坊运行，请等待完成后再恢复",
			);
		}
		if (options.maintenanceState?.restoring) {
			throw new HttpError(
				409,
				"conflict",
				"系统正在执行恢复操作，请勿重复提交",
			);
		}
		if (options.maintenanceState) options.maintenanceState.restoring = true;
		let tmpDir: string | null = null;
		try {
			const dbDir = dirname(options.store.getDatabasePath());
			tmpDir = mkdtempSync(join(dbDir, ".restore-work-"));
			const uploadPath = join(tmpDir, "upload.bin");
			const header = await streamBinaryBodyToFile(
				req,
				uploadPath,
				BACKUP_RESTORE_MAX_BODY_BYTES,
			);
			await options.scheduler?.pause({ abortInFlight: true });
			for (const worker of options.backgroundWorkers ?? []) {
				await worker.pause({ abortInFlight: true });
			}
			await options.scopeManager?.close();
			await options.runtime?.close();

			let kind: BackupMode;
			const candidateDbPath = join(tmpDir, "candidate.sqlite");
			let stagedImagesDir: string | null = null;
			let stagedMediaDir: string | null = null;
			let restoredMediaFiles = 0;

			if (isSqliteBytes(header)) {
				kind = "light";
				renameSync(uploadPath, candidateDbPath);
			} else if (isZipBytes(header)) {
				kind = "full";
				let extracted: StreamingZipRestoreResult;
				try {
					extracted = await extractStreamingZipArchive(
						uploadPath,
						candidateDbPath,
						tmpDir,
						options.mediaDir !== undefined &&
							resolve(options.mediaDir) !== resolve(options.imagesMediaDir),
					);
				} catch (error) {
					throw toBadRequest(error, "backup");
				}
				stagedImagesDir = extracted.stagedImagesDir;
				stagedMediaDir = extracted.stagedMediaDir;
				restoredMediaFiles = extracted.restoredMediaFiles;
				if (extracted.manifestBytes !== null) {
					try {
						const parsed = JSON.parse(
							extracted.manifestBytes.toString("utf8"),
						) as Partial<BackupManifest>;
						if (parsed.format !== "dramaticer-backup" || parsed.version !== 1) {
							throw new Error("backup-manifest.json 格式不受支持");
						}
					} catch (error) {
						throw toBadRequest(error, "backup");
					}
				}
			} else {
				throw fieldError(
					"backup",
					"不支持的备份文件格式，请上传 .sqlite 或完整备份 .zip",
				);
			}

			const safetyPath = `${options.store.getDatabasePath()}.pre-restore-${Date.now()}.sqlite.bak`;
			let swapResult: {
				readonly schemaVersion: number;
				readonly bumpedStoryIds: readonly string[];
			};
			try {
				swapResult = options.store.replaceDatabaseFromFile(candidateDbPath, {
					preRestoreBackupPath: safetyPath,
				});
			} catch (error) {
				throw toBadRequest(error, "backup");
			}

			const swaps: MediaSwapHandle[] = [];
			try {
				if (stagedImagesDir !== null) {
					swaps.push(
						swapMediaDirectory(stagedImagesDir, options.imagesMediaDir),
					);
				}
				if (stagedMediaDir !== null && options.mediaDir !== undefined) {
					swaps.push(swapMediaDirectory(stagedMediaDir, options.mediaDir));
				}
				for (const swap of swaps) swap.commit();
			} catch (error) {
				for (let i = swaps.length - 1; i >= 0; i -= 1) {
					try {
						swaps[i]?.rollback();
					} catch {
						// 尽量回滚；保留原始异常。
					}
				}
				if (existsSync(safetyPath)) {
					try {
						options.store.replaceDatabaseFromFile(safetyPath);
					} catch {
						// 尽量回滚数据库；保留原始异常。
					}
				}
				throw error;
			}

			const result: RestoreResult = {
				ok: true,
				kind,
				schemaVersion: swapResult.schemaVersion,
				restoredStoriesCount: swapResult.bumpedStoryIds.length,
				restoredMediaFiles,
				preRestoreSafetyPath: existsSync(safetyPath) ? safetyPath : null,
			};
			sendJson(res, 200, result);
			return true;
		} finally {
			if (options.maintenanceState) options.maintenanceState.restoring = false;
			options.scheduler?.resume();
			for (const worker of options.backgroundWorkers ?? []) {
				worker.resume();
			}
			if (tmpDir !== null) {
				rmSync(tmpDir, { recursive: true, force: true });
			}
		}
	}

	return false;
}
