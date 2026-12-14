import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { StoryStore } from "@dramaticer/core";
import { isInsideDirectory } from "@dramaticer/media-runtime";
import {
	DEFAULT_MAX_EXPRESSION_ENTRIES,
	DEFAULT_MAX_EXPRESSION_ENTRY_BYTES,
	DEFAULT_MAX_EXPRESSION_TOTAL_BYTES,
	EXPRESSION_MEDIA_SEPARATOR,
	type ExpressionPackLimits,
	type ExtractedExpressionImage,
	decodeBase64Payload,
	extractExpressionZip,
	normalizeEmotionLabel,
	sniffExpressionImage,
} from "@dramaticer/media-runtime";
import type {
	StageExpressionImportFileInput,
	StageExpressionImportRequest,
	StageExpressionImportResult,
	StageExpressionItemView,
	StageExpressionSkippedItem,
} from "@dramaticer/protocol";
import { assertKnownKeys, fieldError, requireText } from "./routes-common.js";

const STORY_MEDIA_ROOT = "story-media";
const portraitUrl = (storyId: string, name: string) =>
	`/api/stories/${encodeURIComponent(storyId)}/media/portrait/${encodeURIComponent(name)}`;

export function parseStageExpressionImportBody(
	body: Record<string, unknown>,
): StageExpressionImportRequest {
	assertKnownKeys(body, ["characterName", "zipBase64", "files"]);
	const characterName = requireText(body.characterName, "characterName");
	let zipBase64: string | undefined;
	if (body.zipBase64 !== undefined) {
		if (typeof body.zipBase64 !== "string") {
			throw fieldError("zipBase64", "zipBase64 必须是字符串");
		}
		zipBase64 = body.zipBase64;
	}
	let files: StageExpressionImportFileInput[] | undefined;
	if (body.files !== undefined) {
		if (!Array.isArray(body.files))
			throw fieldError("files", "files 必须是数组");
		files = body.files.map((item, index) => {
			if (typeof item !== "object" || item === null || Array.isArray(item)) {
				throw fieldError(`files[${index}]`, "图片条目必须是对象");
			}
			const object = item as Record<string, unknown>;
			assertKnownKeys(object, ["fileName", "dataBase64", "emotion"]);
			const fileName = requireText(object.fileName, `files[${index}].fileName`);
			const dataBase64 = requireText(
				object.dataBase64,
				`files[${index}].dataBase64`,
			);
			const emotion =
				object.emotion === undefined
					? undefined
					: requireText(object.emotion, `files[${index}].emotion`);
			return {
				fileName,
				dataBase64,
				...(emotion === undefined ? {} : { emotion }),
			};
		});
	}
	return {
		characterName,
		...(zipBase64 === undefined ? {} : { zipBase64 }),
		...(files === undefined ? {} : { files }),
	};
}

export async function importStoryStageExpressions(options: {
	readonly store: StoryStore;
	readonly mediaDir: string;
	readonly storyId: string;
	readonly request: StageExpressionImportRequest;
	readonly limits?: ExpressionPackLimits;
}): Promise<StageExpressionImportResult> {
	const characterName = options.request.characterName.trim();
	if (
		characterName.length === 0 ||
		characterName.length > 80 ||
		characterName.includes(EXPRESSION_MEDIA_SEPARATOR) ||
		characterName.includes("/")
	) {
		throw new Error("角色名不能为空，且不能超过 80 字或包含 :: /");
	}
	const maxEntries =
		options.limits?.maxEntries ?? DEFAULT_MAX_EXPRESSION_ENTRIES;
	const maxEntryBytes =
		options.limits?.maxEntryBytes ?? DEFAULT_MAX_EXPRESSION_ENTRY_BYTES;
	const maxTotalBytes =
		options.limits?.maxTotalBytes ?? DEFAULT_MAX_EXPRESSION_TOTAL_BYTES;
	const candidates: ExtractedExpressionImage[] = [];
	const skipped: StageExpressionSkippedItem[] = [];
	if (options.request.zipBase64?.trim()) {
		const result = extractExpressionZip(
			decodeBase64Payload(options.request.zipBase64, "zipBase64"),
			{ maxEntries, maxEntryBytes, maxTotalBytes },
		);
		candidates.push(...result.images);
		skipped.push(...result.skipped);
	}
	let totalBytes = candidates.reduce(
		(sum, item) => sum + item.bytes.byteLength,
		0,
	);
	const files = options.request.files ?? [];
	if (candidates.length + files.length > maxEntries) {
		throw new Error(`单次导入图片数量超过安全上限（${maxEntries}）`);
	}
	for (const file of files) {
		let bytes: Uint8Array;
		try {
			bytes = decodeBase64Payload(file.dataBase64, file.fileName);
		} catch (error) {
			if (!(error instanceof Error)) throw error;
			skipped.push({ fileName: file.fileName, reason: "Base64 内容不合法" });
			continue;
		}
		if (bytes.byteLength > maxEntryBytes) {
			throw new Error(`文件「${file.fileName}」大小超过单图安全上限`);
		}
		totalBytes += bytes.byteLength;
		if (totalBytes > maxTotalBytes)
			throw new Error("单次导入总图片体积超过安全上限");
		const sniffed = sniffExpressionImage(bytes);
		if (!sniffed) {
			skipped.push({
				fileName: file.fileName,
				reason: "文件头校验失败：仅支持 PNG/JPEG/WebP/GIF/AVIF 图片",
			});
			continue;
		}
		candidates.push({
			fileName: file.fileName,
			bytes,
			...sniffed,
			...(file.emotion ? { emotion: file.emotion } : {}),
		});
	}
	if (candidates.length === 0 && skipped.length === 0) {
		throw new Error("请提供 ZIP 压缩包或至少一张图片");
	}
	const storyDigest = createHash("sha256")
		.update(options.storyId, "utf8")
		.digest("hex")
		.slice(0, 16);
	const seen = new Set<string>();
	const created: string[] = [];
	const prepared: {
		readonly emotion: string;
		readonly mediaName: string;
		readonly fileName: string;
		readonly mediaType: string;
		readonly byteSize: number;
	}[] = [];
	try {
		for (const item of candidates) {
			const emotion = normalizeEmotionLabel(
				item.emotion ?? item.fileName,
				characterName,
			);
			if (seen.has(emotion)) {
				skipped.push({
					fileName: item.fileName,
					reason: `情绪标签「${emotion}」在本次导入中重复，已保留先前文件`,
				});
				continue;
			}
			seen.add(emotion);
			const buffer = Buffer.from(item.bytes);
			const digest = createHash("sha256")
				.update(buffer)
				.digest("hex")
				.slice(0, 32);
			const fileName = `${STORY_MEDIA_ROOT}/${storyDigest}/${digest}.${item.ext}`;
			const target = resolve(options.mediaDir, ...fileName.split("/"));
			if (!isInsideDirectory(options.mediaDir, target))
				throw new Error(`媒体路径越界：${fileName}`);
			await mkdir(dirname(target), { recursive: true });
			try {
				await writeFile(target, buffer, { flag: "wx" });
				created.push(target);
			} catch (error) {
				if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") throw error;
			}
			prepared.push({
				emotion,
				mediaName: `${characterName}${EXPRESSION_MEDIA_SEPARATOR}${emotion}`,
				fileName,
				mediaType: item.mediaType,
				byteSize: buffer.length,
			});
		}
		const imported: StageExpressionItemView[] = prepared.map((item) => {
			const record = options.store.insertStoryMedia(options.storyId, {
				slot: "portrait",
				name: item.mediaName,
				fileName: item.fileName,
				mediaType: item.mediaType,
				byteSize: item.byteSize,
			});
			return {
				characterName,
				emotion: item.emotion,
				mediaName: record.name,
				url: portraitUrl(options.storyId, record.name),
				mediaType: record.mediaType,
				byteSize: record.byteSize,
				source: "pack",
				createdAt: record.createdAt,
			};
		});
		return { storyId: options.storyId, characterName, imported, skipped };
	} catch (error) {
		await Promise.all(created.map((target) => rm(target, { force: true })));
		throw error;
	}
}
