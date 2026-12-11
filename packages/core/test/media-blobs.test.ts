import { createHash } from "node:crypto";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import { describe, expect, it, onTestFinished } from "vitest";
import type { NewMediaBlobInput } from "../src/domain/assets.js";
import {
	assertMediaBlobByteSize,
	assertMediaBlobSha256,
	mediaBlobFilePath,
	writeMediaBlob,
} from "../src/store/media-blobs.js";
import { MediaBlobsRepo } from "../src/store/repos/media-blobs.js";

function openRepo(mediaDirEnabled = true): {
	repo: MediaBlobsRepo;
	mediaDir: string;
} {
	const dir = mkdtempSync(join(import.meta.dirname, ".tmp-media-blobs-"));
	const mediaDir = join(dir, "media");
	const db = new Database(join(dir, "story.db"));
	db.exec(`CREATE TABLE media_blobs (
		id TEXT PRIMARY KEY,
		sha256 TEXT NOT NULL UNIQUE,
		mime_type TEXT NOT NULL,
		byte_size INTEGER NOT NULL,
		kind TEXT NOT NULL,
		filename TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL
	) STRICT`);
	onTestFinished(() => {
		db.close();
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 5,
			retryDelay: 50,
		});
	});
	return {
		repo: new MediaBlobsRepo(db, mediaDirEnabled ? mediaDir : undefined),
		mediaDir,
	};
}

function input(content: Uint8Array): NewMediaBlobInput {
	return { content, mimeType: "image/png", kind: "avatar" };
}

describe("MediaBlobsRepo", () => {
	it("相同内容按 sha256 去重，保留首次写入的元数据", () => {
		const { repo, mediaDir } = openRepo();
		const content = new Uint8Array([1, 2, 3]);
		const first = repo.putMediaBlob({
			...input(content),
			filename: "头像.png",
		});
		const second = repo.putMediaBlob(input(content));

		expect(first.id).toBe(createHash("sha256").update(content).digest("hex"));
		expect(second).toEqual(first);
		expect(second.filename).toBe("头像.png");
		expect(repo.listMediaBlobsByIds([first.id])).toEqual([first]);
		expect(existsSync(mediaBlobFilePath(mediaDir, first.sha256))).toBe(true);
	});

	it("不同内容写入独立文件，并可按 id、sha256 与 ids 查询", () => {
		const { repo, mediaDir } = openRepo();
		const firstContent = new Uint8Array([4, 5, 6]);
		const secondContent = new Uint8Array([4, 5, 7]);
		const first = repo.putMediaBlob({
			...input(firstContent),
			id: "media-first",
			kind: "wallpaper",
			mimeType: "image/jpeg",
			filename: "background.jpg",
		});
		const second = repo.putMediaBlob(input(secondContent));
		expect(second.filename).toBe("");

		expect(first.id).toBe("media-first");
		expect(second.id).not.toBe(first.id);
		expect(repo.getMediaBlob(first.id)).toEqual(first);
		expect(repo.getMediaBlobBySha256(first.sha256.toUpperCase())).toEqual(
			first,
		);
		expect(repo.getMediaBlobBySha256(second.sha256)).toEqual(second);
		expect(repo.listMediaBlobsByIds([second.id, "missing", first.id])).toEqual([
			second,
			first,
		]);
		expect(repo.listMediaBlobsByIds([])).toEqual([]);
		expect(repo.getMediaBlob("missing")).toBeNull();
		expect(Array.from(repo.readMediaBlobContent(first.id))).toEqual(
			Array.from(firstContent),
		);
		expect(Array.from(repo.readMediaBlobContent(second.id))).toEqual(
			Array.from(secondContent),
		);
		expect(readFileSync(mediaBlobFilePath(mediaDir, first.sha256))).toEqual(
			Buffer.from(firstContent),
		);
	});

	it("删除记录与对应文件，重复删除返回 false", () => {
		const { repo, mediaDir } = openRepo();
		const record = repo.putMediaBlob(input(new Uint8Array([8, 9])));
		const path = mediaBlobFilePath(mediaDir, record.sha256);

		expect(repo.deleteMediaBlob(record.id)).toBe(true);
		expect(repo.getMediaBlob(record.id)).toBeNull();
		expect(repo.getMediaBlobBySha256(record.sha256)).toBeNull();
		expect(existsSync(path)).toBe(false);
		expect(() => repo.readMediaBlobContent(record.id)).toThrow("媒体不存在");
		expect(repo.deleteMediaBlob(record.id)).toBe(false);
	});

	it("未配置媒体目录时写入与读取明确报错，数据库查询仍可用", () => {
		const { repo } = openRepo(false);
		expect(() => repo.putMediaBlob(input(new Uint8Array([1])))).toThrow(
			"媒体目录未配置",
		);
		expect(() => repo.readMediaBlobContent("missing")).toThrow(
			"媒体目录未配置",
		);
		expect(repo.getMediaBlob("missing")).toBeNull();
		expect(repo.listMediaBlobsByIds(["missing"])).toEqual([]);
	});

	it("校验媒体元数据与内容类型", () => {
		const { repo } = openRepo();
		expect(() => repo.getMediaBlobBySha256("abc")).toThrow("64 位十六进制");
		expect(() => assertMediaBlobSha256("g".repeat(64))).toThrow(
			"64 位十六进制",
		);
		expect(() =>
			repo.putMediaBlob({ ...input(new Uint8Array()), mimeType: "png" }),
		).toThrow("mimeType");
		expect(() =>
			repo.putMediaBlob({
				...input(new Uint8Array()),
				kind: "video" as NewMediaBlobInput["kind"],
			}),
		).toThrow("媒体类型");
		expect(() =>
			repo.putMediaBlob({ ...input(new Uint8Array()), filename: " " }),
		).toThrow("filename");
		expect(() =>
			repo.putMediaBlob({
				...input(new Uint8Array()),
				content: "not bytes" as unknown as Uint8Array,
			}),
		).toThrow("Uint8Array");
		for (const byteSize of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
			expect(() => assertMediaBlobByteSize(byteSize)).toThrow("byteSize");
		}
	});
});

describe("writeMediaBlob", () => {
	it("原子发布到二级目录，已有文件不被覆盖", () => {
		const { mediaDir } = openRepo();
		const content = new Uint8Array([10, 11, 12]);
		const sha256 = createHash("sha256").update(content).digest("hex");
		const relativePath = writeMediaBlob(mediaDir, content, sha256);
		expect(relativePath).toBe(`blobs/${sha256.slice(0, 2)}/${sha256}`);
		expect(writeMediaBlob(mediaDir, content, sha256)).toBe(relativePath);

		const path = mediaBlobFilePath(mediaDir, sha256);
		writeFileSync(path, new Uint8Array([99]));
		expect(() => writeMediaBlob(mediaDir, content, sha256)).toThrow(
			"内容与 sha256 不一致",
		);
		expect(readFileSync(path)).toEqual(Buffer.from([99]));
	});
});
