import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
	type RemoteSegmentRef,
	isValidSegmentFileName,
	isValidSha256Hex,
	isValidSyncDeviceId,
	parseRemoteSegmentKey,
} from "./types.js";

/**
 * 零知识本地密文保险库（供 LAN Peer 中继端点存储不可变分段日志与加密媒体块）：
 * - 仅落盘密文，不接触明文与口令；
 * - 按设备目录隔离分段日志，所有写入原子落盘。
 */
export class LocalSyncVault {
	readonly rootDir: string;

	constructor(baseDir: string) {
		this.rootDir = resolve(baseDir, "sync-vault");
	}

	#segmentPath(deviceId: string, fileName: string): string {
		if (!isValidSyncDeviceId(deviceId)) {
			throw new Error(`非法同步设备标识：${deviceId}`);
		}
		if (!isValidSegmentFileName(fileName)) {
			throw new Error(`非法同步分段文件名：${fileName}`);
		}
		return join(this.rootDir, "segments", deviceId, fileName);
	}

	#blobPath(sha256: string): string {
		const normalized = sha256.trim().toLowerCase();
		if (!isValidSha256Hex(normalized)) {
			throw new Error(`非法媒体块 SHA-256：${sha256}`);
		}
		return join(
			this.rootDir,
			"blobs",
			normalized.slice(0, 2),
			`${normalized}.enc.bin`,
		);
	}

	listSegments(): RemoteSegmentRef[] {
		const segmentsRoot = join(this.rootDir, "segments");
		if (!existsSync(segmentsRoot)) return [];
		const out: RemoteSegmentRef[] = [];
		for (const devEntry of readdirSync(segmentsRoot, { withFileTypes: true })) {
			if (!devEntry.isDirectory() || !isValidSyncDeviceId(devEntry.name)) {
				continue;
			}
			const devDir = join(segmentsRoot, devEntry.name);
			for (const fileEntry of readdirSync(devDir, { withFileTypes: true })) {
				if (!fileEntry.isFile()) continue;
				const parsed = parseRemoteSegmentKey(
					`segments/${devEntry.name}/${fileEntry.name}`,
				);
				if (parsed !== null) out.push(parsed);
			}
		}
		out.sort(
			(a, b) =>
				a.fromSeq - b.fromSeq ||
				a.toSeq - b.toSeq ||
				a.key.localeCompare(b.key),
		);
		return out;
	}

	putSegment(deviceId: string, fileName: string, payload: string): void {
		const target = this.#segmentPath(deviceId, fileName);
		mkdirSync(dirname(target), { recursive: true });
		if (existsSync(target)) return;
		const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
		writeFileSync(tmp, payload, "utf8");
		renameSync(tmp, target);
	}

	getSegment(deviceId: string, fileName: string): string | null {
		const target = this.#segmentPath(deviceId, fileName);
		if (!existsSync(target)) return null;
		return readFileSync(target, "utf8");
	}

	hasBlob(sha256: string): boolean {
		return existsSync(this.#blobPath(sha256));
	}

	putBlob(sha256: string, payload: Uint8Array): void {
		const target = this.#blobPath(sha256);
		mkdirSync(dirname(target), { recursive: true });
		if (existsSync(target)) return;
		const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
		writeFileSync(tmp, payload);
		renameSync(tmp, target);
	}

	getBlob(sha256: string): Uint8Array | null {
		const target = this.#blobPath(sha256);
		if (!existsSync(target)) return null;
		return new Uint8Array(readFileSync(target));
	}
}
