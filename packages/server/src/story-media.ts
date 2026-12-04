import { createHash } from "node:crypto";
import {
	mkdir,
	readFile,
	realpath,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { StoryMediaRecord, StoryStore } from "@dramaticer/core";

const STORY_MEDIA_ROOT = "story-media";

export interface StoryMediaFile {
	readonly bytes: Buffer;
	readonly mediaType: string;
}

export interface PreparedCardMediaFile {
	readonly fileName: string;
	readonly byteSize: number;
	readonly target: string;
	readonly created: boolean;
}

/**
 * 在事务外准备角色卡 PNG 媒体文件（目录创建与写盘），避免 SQLite 事务跨越 await。
 * 同一张卡重复导入按内容哈希复用同一个文件；若 `pngBytes === null` 则返回 `null`。
 */
export async function prepareImportedCardMediaFile(options: {
	readonly storyId: string;
	readonly mediaDir: string;
	readonly pngBytes: Uint8Array | null;
}): Promise<PreparedCardMediaFile | null> {
	const { storyId, mediaDir, pngBytes } = options;
	if (pngBytes === null) return null;
	const bytes = Buffer.from(pngBytes);
	const digest = createHash("sha256").update(bytes).digest("hex");
	// 目录取故事 id 的摘要：故事 id 可以包含任何字符，不能直接拼进路径。
	const storyDigest = createHash("sha256")
		.update(storyId, "utf8")
		.digest("hex")
		.slice(0, 16);
	const fileName = `${STORY_MEDIA_ROOT}/${storyDigest}/${digest.slice(0, 32)}.png`;
	const target = resolve(mediaDir, ...fileName.split("/"));
	if (!isInsideDirectory(mediaDir, target)) {
		throw new Error(`故事媒体路径越界：${fileName}`);
	}
	await mkdir(dirname(target), { recursive: true });
	let created = false;
	try {
		await writeFile(target, bytes, { flag: "wx" });
		created = true;
	} catch (error) {
		const code =
			error instanceof Error && "code" in error
				? (error as NodeJS.ErrnoException).code
				: undefined;
		if (code !== "EEXIST") throw error;
	}
	return { fileName, byteSize: bytes.length, target, created };
}

/** 在同步事务内提交已准备好的媒体记录（先清理旧记录，再写入封面与人物立绘）。 */
export function commitImportedCardMediaRecords(options: {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly cardName: string;
	readonly prepared: PreparedCardMediaFile | null;
}): void {
	const { store, storyId, cardName, prepared } = options;
	store.clearStoryMedia(storyId);
	if (prepared === null) return;
	store.insertStoryMedia(storyId, {
		slot: "cover",
		name: "cover",
		fileName: prepared.fileName,
		mediaType: "image/png",
		byteSize: prepared.byteSize,
	});
	const portraitName = cardName.trim();
	if (portraitName.length > 0) {
		store.insertStoryMedia(storyId, {
			slot: "portrait",
			name: portraitName,
			fileName: prepared.fileName,
			mediaType: "image/png",
			byteSize: prepared.byteSize,
		});
	}
}

/** 事务失败时回收本次新落盘的媒体文件（已存在复用的文件不动）。 */
export async function cleanupPreparedCardMediaFile(
	prepared: PreparedCardMediaFile | null,
): Promise<void> {
	if (prepared?.created) {
		await rm(prepared.target, { force: true }).catch(() => {});
	}
}

/**
 * 把导入的角色卡 PNG 存进媒体目录，并登记封面与人物立绘。
 * 同一张卡重复导入按内容哈希复用同一个文件；JSON 卡清空旧图片。
 */
export async function saveImportedCardMedia(options: {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly mediaDir: string;
	readonly cardName: string;
	readonly pngBytes: Uint8Array | null;
}): Promise<void> {
	const prepared = await prepareImportedCardMediaFile(options);
	try {
		commitImportedCardMediaRecords({
			store: options.store,
			storyId: options.storyId,
			cardName: options.cardName,
			prepared,
		});
	} catch (error) {
		await cleanupPreparedCardMediaFile(prepared);
		throw error;
	}
}

/** 读取一条媒体记录指向的文件；记录在但文件缺失时返回 null。 */
export async function readStoryMediaFile(
	mediaDir: string,
	record: StoryMediaRecord,
): Promise<StoryMediaFile | null> {
	const filePath = await resolveMediaFile(mediaDir, record.fileName);
	if (filePath === null) return null;
	try {
		return { bytes: await readFile(filePath), mediaType: record.mediaType };
	} catch {
		return null;
	}
}

/**
 * 解析媒体目录里的文件。解析后必须仍在 `mediaDir` 里，软链接也要通过
 * 真实路径检查。
 */
export async function resolveMediaFile(
	mediaDir: string,
	fileName: string,
): Promise<string | null> {
	const target = resolve(mediaDir, fileName);
	if (!isInsideDirectory(mediaDir, target)) return null;
	let realTarget: string;
	let realRoot: string;
	try {
		realRoot = await realpath(mediaDir);
		realTarget = await realpath(target);
	} catch {
		return null;
	}
	if (!isInsideDirectory(realRoot, realTarget)) return null;
	const info = await stat(realTarget).catch(() => null);
	if (info === null || !info.isFile()) return null;
	return realTarget;
}

export function isInsideDirectory(root: string, candidate: string): boolean {
	const relativePath = relative(root, candidate);
	return (
		relativePath.length > 0 &&
		relativePath !== ".." &&
		!relativePath.startsWith(`..${sep}`) &&
		!isAbsolute(relativePath)
	);
}
