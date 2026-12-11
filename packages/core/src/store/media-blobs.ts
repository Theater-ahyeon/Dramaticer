import { randomUUID } from "node:crypto";
import {
	linkSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { MediaBlobKind } from "../domain/assets.js";

const MEDIA_BLOB_KINDS: readonly MediaBlobKind[] = [
	"avatar",
	"wallpaper",
	"font",
	"attachment",
	"card_asset",
	"source_archive",
];

export function assertMediaBlobSha256(
	value: unknown,
	label = "sha256",
): string {
	if (typeof value !== "string" || !/^[0-9a-f]{64}$/i.test(value)) {
		throw new Error(`${label} 必须是 64 位十六进制字符串`);
	}
	return value.toLowerCase();
}

export function assertMediaBlobMimeType(value: unknown): string {
	if (
		typeof value !== "string" ||
		!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i.test(
			value.trim(),
		)
	) {
		throw new Error("mimeType 必须合法");
	}
	return value.trim();
}

export function assertMediaBlobKind(value: unknown): MediaBlobKind {
	if (
		typeof value !== "string" ||
		!MEDIA_BLOB_KINDS.includes(value as MediaBlobKind)
	) {
		throw new Error(`媒体类型不合法：${String(value)}`);
	}
	return value as MediaBlobKind;
}

export function assertMediaBlobFilename(value: unknown): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error("filename 必须是非空字符串");
	}
	return value.trim();
}

export function assertMediaBlobByteSize(value: unknown): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
		throw new Error("byteSize 必须是非负安全整数");
	}
	return value;
}

export function mediaBlobRelativePath(sha256: string): string {
	const sha = assertMediaBlobSha256(sha256);
	return `blobs/${sha.slice(0, 2)}/${sha}`;
}

/** 同目录临时文件写完后以硬链接发布，已有目标保持原内容。 */
export function writeMediaBlob(
	mediaDir: string,
	content: Uint8Array,
	sha256: string,
): string {
	if (typeof mediaDir !== "string" || mediaDir.trim().length === 0) {
		throw new Error("媒体目录未配置");
	}
	if (!(content instanceof Uint8Array)) {
		throw new Error("content 必须是 Uint8Array");
	}
	const sha = assertMediaBlobSha256(sha256);
	const relativePath = mediaBlobRelativePath(sha);
	const target = join(mediaDir, ...relativePath.split("/"));
	mkdirSync(join(target, ".."), { recursive: true });

	const publish = (): void => {
		try {
			linkSync(tempPath, target);
		} catch (error) {
			if (
				typeof error === "object" &&
				error !== null &&
				"code" in error &&
				error.code === "EEXIST"
			) {
				if (!readFileSync(target).equals(Buffer.from(content))) {
					throw new Error(`媒体文件内容与 sha256 不一致：${sha}`);
				}
				return;
			}
			throw error;
		}
	};

	const tempPath = join(target, "..", `.${sha}.${randomUUID()}.tmp`);
	try {
		writeFileSync(tempPath, content, { flag: "wx" });
		publish();
	} finally {
		rmSync(tempPath, { force: true });
	}
	return relativePath;
}

export function mediaBlobFilePath(mediaDir: string, sha256: string): string {
	if (typeof mediaDir !== "string" || mediaDir.trim().length === 0) {
		throw new Error("媒体目录未配置");
	}
	return join(mediaDir, ...mediaBlobRelativePath(sha256).split("/"));
}
