import { inflateRawSync } from "node:zlib";
import {
	STAGE_CANONICAL_EMOTIONS,
	type StageCanonicalEmotion,
	type StageExpressionSkippedItem,
} from "@dramaticer/protocol";
import { Unzip, UnzipPassThrough } from "fflate";

class RawDeflate extends UnzipPassThrough {
	static override compression = 8;
}

export const EXPRESSION_PACK_MAX_BODY_BYTES = 32 * 1024 * 1024;
export const DEFAULT_MAX_EXPRESSION_ENTRIES = 128;
export const DEFAULT_MAX_EXPRESSION_ENTRY_BYTES = 8 * 1024 * 1024;
export const DEFAULT_MAX_EXPRESSION_TOTAL_BYTES = 32 * 1024 * 1024;

export interface ExpressionPackLimits {
	readonly maxEntries?: number;
	readonly maxEntryBytes?: number;
	readonly maxTotalBytes?: number;
}

export interface ExtractedExpressionImage {
	readonly fileName: string;
	readonly bytes: Uint8Array;
	readonly mediaType: string;
	readonly ext: string;
	readonly emotion?: string;
}

const EMOTION_ALIAS_WORDS: Readonly<Record<StageCanonicalEmotion, string>> = {
	happy:
		"happy smile smiling joy joyful glad cheerful laugh laughing grin excited 开心 喜悦 高兴 微笑 愉快 欣喜 大笑 欢喜 眉开眼笑 笑",
	angry:
		"angry anger mad furious annoyed irritated rage glare frown 生气 愤怒 发怒 恼火 气愤 动怒 暴怒 烦躁 不满 冷脸 怒",
	sad: "sad sadness cry crying tears tearful depressed gloomy sorrow upset hurt grief 难过 悲伤 伤心 哭泣 落泪 流泪 失落 沮丧 低落 委屈 忧伤 郁闷 哭",
	surprised:
		"surprised surprise shock shocked astonished amazed startled stunned gasp 惊讶 震惊 吃惊 惊愕 愕然 惊奇 诧异 愣住 大吃一惊",
	shy: "shy blush blushing embarrassed bashful flustered timid awkward 害羞 脸红 羞涩 羞赧 不好意思 局促 羞怯 腼腆 红着脸 娇羞",
	serious:
		"serious calm composed solemn stern focused stoic cold cool determined alert wary 严肃 冷静 沉着 冷峻 认真 庄重 凝重 平静 淡定 镇定 专注 警觉 警惕",
	neutral:
		"neutral default normal idle base main stand standing plain ordinary 默认 常态 普通 自然 日常 无表情 待机 基础 标准",
};

const ALIAS_MAP = new Map<string, StageCanonicalEmotion>();
const SUB_ALIASES: {
	readonly alias: string;
	readonly emotion: StageCanonicalEmotion;
	readonly re: RegExp | null;
}[] = [];
for (const emotion of STAGE_CANONICAL_EMOTIONS) {
	for (const raw of EMOTION_ALIAS_WORDS[emotion].split(" ")) {
		const key = raw.toLowerCase();
		ALIAS_MAP.set(key, emotion);
		if (key.length >= 2) {
			const re = /^[a-z0-9]+$/.test(key)
				? new RegExp(`(?<![a-z0-9])${key}(?![a-z0-9])`)
				: null;
			SUB_ALIASES.push({ alias: key, emotion, re });
		}
	}
}
SUB_ALIASES.sort((a, b) => b.alias.length - a.alias.length);

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const eqBytes = (b: Uint8Array, off: number, sig: readonly number[]) =>
	sig.every((v, i) => b[off + i] === v);

/** 严格按文件头魔数验证图片类型（png/jpeg/webp/gif/avif）。 */
export function sniffExpressionImage(
	bytes: Uint8Array,
): { readonly mediaType: string; readonly ext: string } | null {
	if (bytes.length >= 8 && eqBytes(bytes, 0, PNG_SIG)) {
		return { mediaType: "image/png", ext: "png" };
	}
	if (bytes.length >= 3 && eqBytes(bytes, 0, [0xff, 0xd8, 0xff])) {
		return { mediaType: "image/jpeg", ext: "jpg" };
	}
	if (
		bytes.length >= 6 &&
		eqBytes(bytes, 0, [0x47, 0x49, 0x46, 0x38]) &&
		(bytes[4] === 0x37 || bytes[4] === 0x39) &&
		bytes[5] === 0x61
	) {
		return { mediaType: "image/gif", ext: "gif" };
	}
	if (
		bytes.length >= 12 &&
		eqBytes(bytes, 0, [0x52, 0x49, 0x46, 0x46]) &&
		eqBytes(bytes, 8, [0x57, 0x45, 0x42, 0x50])
	) {
		return { mediaType: "image/webp", ext: "webp" };
	}
	if (bytes.length >= 12 && eqBytes(bytes, 4, [0x66, 0x74, 0x79, 0x70])) {
		const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		const end = Math.min(
			bytes.length,
			Math.max(12, Math.min(dv.getUint32(0, false) || 64, 64)),
		);
		const brandAt = (off: number) =>
			Buffer.from(bytes.subarray(off, off + 4)).toString("ascii");
		const major = brandAt(8);
		if (major === "avif" || major === "avis") {
			return { mediaType: "image/avif", ext: "avif" };
		}
		for (let off = 16; off + 4 <= end; off += 4) {
			const brand = brandAt(off);
			if (brand === "avif" || brand === "avis") {
				return { mediaType: "image/avif", ext: "avif" };
			}
		}
	}
	return null;
}

export function decodeBase64Payload(raw: string, label: string): Uint8Array {
	const cleaned = raw
		.trim()
		.replace(/^data:[^;,\s]+;base64,/i, "")
		.replace(/\s+/g, "");
	if (
		cleaned.length === 0 ||
		cleaned.length % 4 === 1 ||
		/[^A-Za-z0-9+/=]/.test(cleaned)
	) {
		throw new Error(`${label} 不是合法的 Base64 数据`);
	}
	const bytes = new Uint8Array(Buffer.from(cleaned, "base64"));
	if (bytes.byteLength === 0) throw new Error(`${label} 内容为空`);
	return bytes;
}

function lookupCanonicalEmotion(text: string): StageCanonicalEmotion | null {
	const lower = text.trim().toLowerCase();
	if (!lower) return null;
	const exact = ALIAS_MAP.get(lower);
	if (exact !== undefined) return exact;
	const noIdx = lower.replace(/[\s_-]*(?:\(\d+\)|\[\d+\]|\d+)$/, "").trim();
	const idxHit = noIdx ? ALIAS_MAP.get(noIdx) : undefined;
	if (idxHit !== undefined) return idxHit;
	const tokens = lower.split(/[\s_\-·.,，、!！?？/\\|()（）[\]【】]+/);
	for (let i = tokens.length - 1; i >= 0; i -= 1) {
		const hit = tokens[i] ? ALIAS_MAP.get(tokens[i] ?? "") : undefined;
		if (hit !== undefined) return hit;
	}
	for (const { alias, emotion, re } of SUB_ALIASES) {
		if (re === null ? lower.includes(alias) : re.test(lower)) return emotion;
	}
	return null;
}

function normalizeCustomSlug(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/[/\\:\0"'<>]+/g, "")
		.replace(/[\s_]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-|-$/g, "")
		.slice(0, 40);
}

/** 从文件名或标签规范化情绪名：中英文常见别名归一，其余保留规范化原标签。 */
export function normalizeEmotionLabel(
	rawInput: string,
	characterName?: string,
): string {
	const file = rawInput.replaceAll("\\", "/").split("/").pop() ?? rawInput;
	let stem = file.replace(/\.(?:png|jpe?g|webp|gif|avif)$/i, "").trim();
	const charTrim = characterName?.trim() ?? "";
	if (charTrim) {
		const esc = charTrim.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const stripped = stem
			.replace(new RegExp(`^${esc}[\\s_\\-·:：—/]+`, "i"), "")
			.replace(new RegExp(`[\\s_\\-·:：—/]+${esc}$`, "i"), "")
			.trim();
		if (stripped) stem = stripped;
	}
	stem = stem.replace(/^\d+[\s_\-.]+(?=\S)/, "").trim() || stem;
	return (
		lookupCanonicalEmotion(stem) ?? (normalizeCustomSlug(stem) || "neutral")
	);
}

/** 从神态文本提取按优先级排序的情绪匹配键（先精确自定义，再规范化情绪）。 */
export function extractMoodEmotionKeys(mood: string): readonly string[] {
	const trimmed = mood.trim();
	if (!trimmed) return [];
	const parts = [trimmed, ...trimmed.split(/[,，;；、/\n]+/)];
	const out: string[] = [];
	const push = (k: string | null) => {
		if (k && !out.includes(k)) out.push(k);
	};
	for (const part of parts) push(normalizeCustomSlug(part));
	for (const part of parts) push(lookupCanonicalEmotion(part));
	return out;
}

function checkExpressionZipEntryPath(rawName: string): string | null {
	const norm = rawName.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
	const segs = norm.replace(/^\/+/, "").split("/");
	if (
		rawName.includes("\0") ||
		/^[A-Za-z]:/.test(norm) ||
		norm.startsWith("/") ||
		segs.some((s) => !s || s === "." || s === "..")
	) {
		return "文件路径不安全，已跳过";
	}
	if (segs.some((s) => s === "__MACOSX" || s.startsWith("."))) {
		return "已跳过系统或隐藏文件";
	}
	return null;
}

/** 安全解包表情立绘 ZIP：防 Zip-Bomb、跳过 __MACOSX/目录/隐藏文件并验证图片魔数。 */
export function extractExpressionZip(
	zipBytes: Uint8Array,
	limits: ExpressionPackLimits = {},
): {
	readonly images: readonly ExtractedExpressionImage[];
	readonly skipped: readonly StageExpressionSkippedItem[];
} {
	const maxEntries = limits.maxEntries ?? DEFAULT_MAX_EXPRESSION_ENTRIES;
	const maxEntryBytes =
		limits.maxEntryBytes ?? DEFAULT_MAX_EXPRESSION_ENTRY_BYTES;
	const maxTotalBytes =
		limits.maxTotalBytes ?? DEFAULT_MAX_EXPRESSION_TOTAL_BYTES;
	const skipped: StageExpressionSkippedItem[] = [];
	const entries: { readonly name: string; readonly bytes: Uint8Array }[] = [];
	let entryCount = 0;
	let totalBytes = 0;
	const unzip = new Unzip((file) => {
		entryCount += 1;
		if (entryCount > maxEntries) {
			throw new Error(`ZIP 条目数超过安全上限（${maxEntries}）`);
		}
		if (file.name.endsWith("/")) return;
		const skipReason = checkExpressionZipEntryPath(file.name);
		if (skipReason !== null) {
			skipped.push({ fileName: file.name, reason: skipReason });
			return;
		}
		if (
			(file.originalSize ?? 0) > maxEntryBytes ||
			totalBytes + (file.originalSize ?? 0) > maxTotalBytes
		) {
			throw new Error("ZIP 解压体积超过安全上限");
		}
		const chunks: Uint8Array[] = [];
		file.ondata = (error, chunk, final) => {
			if (error) throw error;
			if (chunk !== null) chunks.push(chunk);
			if (!final) return;
			const compressed = Buffer.concat(chunks.map((part) => Buffer.from(part)));
			let bytes: Uint8Array;
			if (file.compression === 0) {
				bytes = compressed;
			} else {
				try {
					bytes = new Uint8Array(
						inflateRawSync(compressed, {
							maxOutputLength:
								Math.min(maxEntryBytes, maxTotalBytes - totalBytes) + 1,
						}),
					);
				} catch (inflateError) {
					if (
						typeof inflateError === "object" &&
						inflateError !== null &&
						"code" in inflateError &&
						inflateError.code === "ERR_BUFFER_TOO_LARGE"
					) {
						throw new Error("ZIP 解压体积超过安全上限");
					}
					throw inflateError;
				}
			}
			totalBytes += bytes.byteLength;
			if (bytes.byteLength > maxEntryBytes || totalBytes > maxTotalBytes) {
				throw new Error("ZIP 解压体积超过安全上限");
			}
			entries.push({ name: file.name, bytes });
		};
		file.start();
	});
	unzip.register(UnzipPassThrough);
	unzip.register(RawDeflate);
	unzip.push(zipBytes, true);
	const images: ExtractedExpressionImage[] = [];
	for (const entry of entries) {
		const sniffed = sniffExpressionImage(entry.bytes);
		if (!sniffed) {
			skipped.push({
				fileName: entry.name,
				reason: "文件头校验失败：仅支持 PNG/JPEG/WebP/GIF/AVIF 图片",
			});
			continue;
		}
		images.push({ fileName: entry.name, bytes: entry.bytes, ...sniffed });
	}
	return { images, skipped };
}
