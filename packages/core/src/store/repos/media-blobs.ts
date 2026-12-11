import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import type Database from "better-sqlite3";
import type {
	MediaBlobRecord,
	NewMediaBlobInput,
} from "../../domain/assets.js";
import {
	assertMediaBlobByteSize,
	assertMediaBlobFilename,
	assertMediaBlobKind,
	assertMediaBlobMimeType,
	assertMediaBlobSha256,
	mediaBlobFilePath,
	writeMediaBlob,
} from "../media-blobs.js";

interface MediaBlobRow {
	readonly id: string;
	readonly sha256: string;
	readonly mime_type: string;
	readonly byte_size: number;
	readonly kind: MediaBlobRecord["kind"];
	readonly filename: string;
	readonly created_at: string;
}

function rowToMediaBlob(row: MediaBlobRow): MediaBlobRecord {
	return {
		id: row.id,
		sha256: row.sha256,
		mimeType: row.mime_type,
		byteSize: row.byte_size,
		kind: row.kind,
		filename: row.filename,
		createdAt: row.created_at,
	};
}

function assertMediaBlobId(value: unknown): asserts value is string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error("媒体 id 必须是非空字符串");
	}
}

export class MediaBlobsRepo {
	constructor(
		private readonly db: Database.Database,
		private readonly mediaDir?: string,
	) {}

	putMediaBlob(input: NewMediaBlobInput): MediaBlobRecord {
		if (this.mediaDir === undefined || this.mediaDir.trim().length === 0) {
			throw new Error("媒体目录未配置");
		}
		if (!(input.content instanceof Uint8Array)) {
			throw new Error("content 必须是 Uint8Array");
		}
		const sha256 = createHash("sha256").update(input.content).digest("hex");
		const id = input.id ?? sha256;
		assertMediaBlobId(id);
		const mimeType = assertMediaBlobMimeType(input.mimeType);
		const kind = assertMediaBlobKind(input.kind);
		const byteSize = assertMediaBlobByteSize(input.content.byteLength);
		const filename =
			input.filename === undefined
				? ""
				: assertMediaBlobFilename(input.filename);

		const existing = this.getMediaBlobBySha256(sha256);
		if (existing !== null) return existing;

		writeMediaBlob(this.mediaDir, input.content, sha256);
		const record: MediaBlobRecord = {
			id,
			sha256,
			mimeType,
			byteSize,
			kind,
			filename,
			createdAt: new Date().toISOString(),
		};
		const filePath = mediaBlobFilePath(this.mediaDir, sha256);
		const fileExisted = existsSync(filePath);
		try {
			this.db
				.prepare(
					`INSERT INTO media_blobs
						(id, sha256, mime_type, byte_size, kind, filename, created_at)
						VALUES (?, ?, ?, ?, ?, ?, ?)`,
				)
				.run(
					record.id,
					record.sha256,
					record.mimeType,
					record.byteSize,
					record.kind,
					record.filename,
					record.createdAt,
				);
		} catch (error) {
			if (!fileExisted) rmSync(filePath, { force: true });
			throw error;
		}
		return record;
	}

	getMediaBlob(id: string): MediaBlobRecord | null {
		assertMediaBlobId(id);
		const row = this.db
			.prepare("SELECT * FROM media_blobs WHERE id = ?")
			.get(id) as MediaBlobRow | undefined;
		return row === undefined ? null : rowToMediaBlob(row);
	}

	getMediaBlobBySha256(sha256: string): MediaBlobRecord | null {
		const sha = assertMediaBlobSha256(sha256);
		const row = this.db
			.prepare("SELECT * FROM media_blobs WHERE sha256 = ?")
			.get(sha) as MediaBlobRow | undefined;
		return row === undefined ? null : rowToMediaBlob(row);
	}

	listMediaBlobsByIds(ids: readonly string[]): MediaBlobRecord[] {
		if (!Array.isArray(ids) || ids.some((id) => typeof id !== "string")) {
			throw new Error("媒体 id 列表必须是字符串数组");
		}
		if (ids.length === 0) return [];
		for (const id of ids) assertMediaBlobId(id);
		const records = new Map<string, MediaBlobRecord>();
		for (let offset = 0; offset < ids.length; offset += 500) {
			const batch = ids.slice(offset, offset + 500);
			const placeholders = batch.map(() => "?").join(", ");
			const rows = this.db
				.prepare(`SELECT * FROM media_blobs WHERE id IN (${placeholders})`)
				.all(...batch) as MediaBlobRow[];
			for (const row of rows) records.set(row.id, rowToMediaBlob(row));
		}
		return ids.flatMap((id) => {
			const record = records.get(id);
			return record === undefined ? [] : [record];
		});
	}

	deleteMediaBlob(id: string): boolean {
		assertMediaBlobId(id);
		const record = this.getMediaBlob(id);
		if (record === null) return false;
		this.db.prepare("DELETE FROM media_blobs WHERE id = ?").run(id);
		if (this.mediaDir !== undefined && this.mediaDir.trim().length > 0) {
			rmSync(mediaBlobFilePath(this.mediaDir, record.sha256), {
				force: true,
			});
		}
		return true;
	}

	readMediaBlobContent(id: string): Uint8Array {
		if (this.mediaDir === undefined || this.mediaDir.trim().length === 0) {
			throw new Error("媒体目录未配置");
		}
		assertMediaBlobId(id);
		const record = this.getMediaBlob(id);
		if (record === null) throw new Error(`媒体不存在：${id}`);
		return readFileSync(mediaBlobFilePath(this.mediaDir, record.sha256));
	}
}
