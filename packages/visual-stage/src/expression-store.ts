import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import {
	type Entity,
	type StoryMediaRecord,
	type StoryStore,
	normalizeEntityName,
} from "@dramaticer/core";
import {
	STAGE_CANONICAL_EMOTIONS,
	type StageExpressionCharacterGroupView,
	type StageExpressionImportFileInput,
	type StageExpressionImportRequest,
	type StageExpressionImportResult,
	type StageExpressionItemView,
	type StageExpressionSkippedItem,
	type StageExpressionsView,
} from "@dramaticer/protocol";
import {
	DEFAULT_MAX_EXPRESSION_ENTRIES,
	DEFAULT_MAX_EXPRESSION_ENTRY_BYTES,
	DEFAULT_MAX_EXPRESSION_TOTAL_BYTES,
	type ExpressionPackLimits,
	type ExtractedExpressionImage,
	decodeBase64Payload,
	extractExpressionZip,
	extractMoodEmotionKeys,
	normalizeEmotionLabel,
	sniffExpressionImage,
} from "./expression-pack.js";
import {
	assertKnownKeys,
	fieldError,
	isInsideDirectory,
	requireText,
} from "./routes-common.js";
import { visualStageStore } from "./visual-stage-store.js";

export const EXPRESSION_MEDIA_SEPARATOR = "::";
const STORY_MEDIA_ROOT = "story-media";
const CANONICAL_ORDER = new Map<string, number>(
	STAGE_CANONICAL_EMOTIONS.map((e, i) => [e, i]),
);

const portraitUrl = (storyId: string, name: string) =>
	`/api/stories/${encodeURIComponent(storyId)}/media/portrait/${encodeURIComponent(name)}`;

interface ExpressionGroupBucket {
	readonly characterName: string;
	defaultPortrait: StoryMediaRecord | null;
	readonly expressions: StageExpressionItemView[];
}

export interface StoryExpressionIndex {
	readonly groupsByNorm: ReadonlyMap<string, ExpressionGroupBucket>;
	readonly portraitByName: ReadonlyMap<string, StoryMediaRecord>;
}

/** 建立故事内表情立绘索引（兼容表情包 `角色::情绪` 与 `.charx` 附带立绘）。 */
export function buildStoryExpressionIndex(
	store: StoryStore,
	storyId: string,
	options: { readonly characterEntities?: readonly Entity[] } = {},
): StoryExpressionIndex {
	const portraits = store.listStoryMedia(storyId, "portrait");
	const cover = store.getStoryMedia(storyId, "cover", "cover");
	const portraitByName = new Map(portraits.map((r) => [r.name, r]));
	const cardName = store.getStorySettings(storyId).cardName?.trim() || null;
	const entities =
		options.characterEntities ??
		store.listEntities(storyId, { kind: "character" });
	const profiles = visualStageStore(
		store.extensionDb,
	).listCharacterVisualProfiles(storyId);
	const known = new Map<string, string>();
	const addKnown = (name: string, aliases: readonly string[] = []) => {
		const clean = name.trim();
		const norm = normalizeEntityName(clean);
		if (!norm) return;
		if (!known.has(norm)) known.set(norm, clean);
		for (const alias of aliases) {
			const an = normalizeEntityName(alias);
			if (an && !known.has(an)) known.set(an, clean);
		}
	};
	if (cardName) addKnown(cardName);
	for (const e of entities) addKnown(e.name, e.aliases);
	for (const vp of profiles) addKnown(vp.character);
	for (const rec of portraits) {
		const sep = rec.name.lastIndexOf(EXPRESSION_MEDIA_SEPARATOR);
		if (sep > 0) addKnown(rec.name.slice(0, sep));
	}
	const uniqueKnown = [...new Set(known.values())].sort(
		(a, b) => b.length - a.length,
	);
	const primary =
		cardName ?? (uniqueKnown.length === 1 ? (uniqueKnown[0] ?? null) : null);
	const groupsByNorm = new Map<string, ExpressionGroupBucket>();
	const getGroup = (name: string) => {
		const canonical = known.get(normalizeEntityName(name)) ?? name.trim();
		const key = normalizeEntityName(canonical);
		let bucket = groupsByNorm.get(key);
		if (bucket === undefined) {
			bucket = {
				characterName: canonical,
				defaultPortrait: null,
				expressions: [],
			};
			groupsByNorm.set(key, bucket);
		}
		return bucket;
	};
	for (const rec of portraits) {
		const sep = rec.name.lastIndexOf(EXPRESSION_MEDIA_SEPARATOR);
		if (sep > 0 && sep + 2 < rec.name.length) {
			const group = getGroup(rec.name.slice(0, sep));
			group.expressions.push({
				characterName: group.characterName,
				emotion: normalizeEmotionLabel(
					rec.name.slice(sep + 2),
					group.characterName,
				),
				mediaName: rec.name,
				url: portraitUrl(storyId, rec.name),
				mediaType: rec.mediaType,
				byteSize: rec.byteSize,
				source: "pack",
				createdAt: rec.createdAt,
			});
			continue;
		}
		const matchedKnown = known.get(normalizeEntityName(rec.name));
		if (matchedKnown !== undefined) {
			getGroup(matchedKnown).defaultPortrait = rec;
			continue;
		}
		if (cover !== null && rec.fileName === cover.fileName) {
			continue;
		}
		let prefixHit: { readonly charName: string; readonly rest: string } | null =
			null;
		for (const k of uniqueKnown) {
			const esc = k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			const m = new RegExp(`^${esc}[\\s_\\-·:：]+(.+)$`, "i").exec(rec.name);
			if (m?.[1]) {
				prefixHit = { charName: k, rest: m[1] };
				break;
			}
		}
		const target = prefixHit?.charName ?? primary;
		if (!target) continue;
		const group = getGroup(target);
		group.expressions.push({
			characterName: group.characterName,
			emotion: normalizeEmotionLabel(
				prefixHit?.rest ?? rec.name,
				group.characterName,
			),
			mediaName: rec.name,
			url: portraitUrl(storyId, rec.name),
			mediaType: rec.mediaType,
			byteSize: rec.byteSize,
			source: "charx",
			createdAt: rec.createdAt,
		});
	}
	for (const group of groupsByNorm.values()) {
		group.expressions.sort((a, b) => {
			const oa = CANONICAL_ORDER.get(a.emotion) ?? 99;
			const ob = CANONICAL_ORDER.get(b.emotion) ?? 99;
			return oa !== ob ? oa - ob : a.emotion.localeCompare(b.emotion, "zh-CN");
		});
	}
	return { groupsByNorm, portraitByName };
}

export function listStoryStageExpressions(
	store: StoryStore,
	storyId: string,
): StageExpressionsView {
	const index = buildStoryExpressionIndex(store, storyId);
	const characters: StageExpressionCharacterGroupView[] = [
		...index.groupsByNorm.values(),
	]
		.filter((g) => g.expressions.length > 0)
		.sort((a, b) => a.characterName.localeCompare(b.characterName, "zh-CN"))
		.map((g) => ({
			characterName: g.characterName,
			defaultPortraitUrl: g.defaultPortrait
				? portraitUrl(storyId, g.defaultPortrait.name)
				: null,
			expressions: g.expressions,
		}));
	const totalExpressions = characters.reduce(
		(sum, g) => sum + g.expressions.length,
		0,
	);
	return { storyId, characters, totalExpressions };
}

/** 按角色当前 `mood` 精确匹配表情立绘，无匹配时平滑回退默认立绘。 */
export function resolveStageCharacterPortraitUrl(
	index: StoryExpressionIndex,
	input: {
		readonly storyId: string;
		readonly characterName: string;
		readonly aliases?: readonly string[];
		readonly mood?: string | null;
	},
): string | null {
	const norms = [input.characterName, ...(input.aliases ?? [])]
		.map(normalizeEntityName)
		.filter((n) => n.length > 0);
	const group = norms
		.map((n) => index.groupsByNorm.get(n))
		.find((g) => g !== undefined);
	if (group && input.mood?.trim() && group.expressions.length > 0) {
		for (const key of extractMoodEmotionKeys(input.mood)) {
			const hit =
				group.expressions.find(
					(e) => e.emotion === key && e.source === "pack",
				) ?? group.expressions.find((e) => e.emotion === key);
			if (hit) return hit.url;
		}
	}
	const direct =
		group?.defaultPortrait ??
		index.portraitByName.get(input.characterName) ??
		null;
	if (direct) return portraitUrl(input.storyId, direct.name);
	const neutral =
		group?.expressions.find(
			(e) => e.emotion === "neutral" && e.source === "pack",
		) ?? group?.expressions.find((e) => e.emotion === "neutral");
	return neutral?.url ?? null;
}

/** 校验并解析表情立绘批量导入请求体。 */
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
		if (!Array.isArray(body.files)) {
			throw fieldError("files", "files 必须是数组");
		}
		files = body.files.map((item, idx) => {
			if (typeof item !== "object" || item === null || Array.isArray(item)) {
				throw fieldError(`files[${idx}]`, "图片条目必须是对象");
			}
			const obj = item as Record<string, unknown>;
			assertKnownKeys(obj, ["fileName", "dataBase64", "emotion"]);
			const fileName = requireText(obj.fileName, `files[${idx}].fileName`);
			const dataBase64 = requireText(
				obj.dataBase64,
				`files[${idx}].dataBase64`,
			);
			const emotion =
				obj.emotion === undefined
					? undefined
					: requireText(obj.emotion, `files[${idx}].emotion`);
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

/** 解析 ZIP 或多图上传并安全落盘至媒体目录与 `story_media(slot="portrait")`。 */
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
		const res = extractExpressionZip(
			decodeBase64Payload(options.request.zipBase64, "zipBase64"),
			{ maxEntries, maxEntryBytes, maxTotalBytes },
		);
		candidates.push(...res.images);
		skipped.push(...res.skipped);
	}
	let totalBytes = candidates.reduce((s, item) => s + item.bytes.byteLength, 0);
	const files = options.request.files ?? [];
	if (candidates.length + files.length > maxEntries) {
		throw new Error(`单次导入图片数量超过安全上限（${maxEntries}）`);
	}
	for (const file of files) {
		let bytes: Uint8Array;
		try {
			bytes = decodeBase64Payload(file.dataBase64, file.fileName);
		} catch {
			skipped.push({ fileName: file.fileName, reason: "Base64 内容不合法" });
			continue;
		}
		if (bytes.byteLength > maxEntryBytes) {
			throw new Error(`文件「${file.fileName}」大小超过单图安全上限`);
		}
		totalBytes += bytes.byteLength;
		if (totalBytes > maxTotalBytes) {
			throw new Error("单次导入总图片体积超过安全上限");
		}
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
			const buf = Buffer.from(item.bytes);
			const digest = createHash("sha256")
				.update(buf)
				.digest("hex")
				.slice(0, 32);
			const fileName = `${STORY_MEDIA_ROOT}/${storyDigest}/${digest}.${item.ext}`;
			const target = resolve(options.mediaDir, ...fileName.split("/"));
			if (!isInsideDirectory(options.mediaDir, target)) {
				throw new Error(`媒体路径越界：${fileName}`);
			}
			await mkdir(dirname(target), { recursive: true });
			try {
				await writeFile(target, buf, { flag: "wx" });
				created.push(target);
			} catch (err) {
				if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") throw err;
			}
			prepared.push({
				emotion,
				mediaName: `${characterName}${EXPRESSION_MEDIA_SEPARATOR}${emotion}`,
				fileName,
				mediaType: item.mediaType,
				byteSize: buf.length,
			});
		}
		const imported: StageExpressionItemView[] = prepared.map((item) => {
			const rec = options.store.insertStoryMedia(options.storyId, {
				slot: "portrait",
				name: item.mediaName,
				fileName: item.fileName,
				mediaType: item.mediaType,
				byteSize: item.byteSize,
			});
			return {
				characterName,
				emotion: item.emotion,
				mediaName: rec.name,
				url: portraitUrl(options.storyId, rec.name),
				mediaType: rec.mediaType,
				byteSize: rec.byteSize,
				source: "pack",
				createdAt: rec.createdAt,
			};
		});
		return { storyId: options.storyId, characterName, imported, skipped };
	} catch (err) {
		await Promise.all(
			created.map((t) => rm(t, { force: true }).catch(() => {})),
		);
		throw err;
	}
}
