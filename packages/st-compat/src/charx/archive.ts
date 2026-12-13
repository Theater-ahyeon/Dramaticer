import { type JsonObject, isJsonObject } from "@dramaticer/core";
import { Unzip, UnzipInflate, type Zippable, zipSync } from "fflate";
import {
	type CharxEntryDecorators,
	extractCardDecorators,
} from "./decorators.js";
import {
	type CharxExtractedAsset,
	decodeFflateEntryName,
	embeddedPathFromUri,
	extFromPath,
	isImageMediaType,
	normalizeZipEntryPath,
	parseDataImageUri,
	resolveAssetMediaType,
	stemFromPath,
} from "./encoding.js";
import {
	type ParsedRisumModule,
	packRisumModule,
	parseRisumModule,
} from "./risum.js";

/** 默认单张 `.charx` 解压总字节上限（64 MiB，防 ZIP 炸弹）。 */
export const DEFAULT_CHARX_MAX_DECOMPRESSED_BYTES = 64 * 1024 * 1024;
/** 默认单文件解压字节上限（32 MiB）。 */
export const DEFAULT_CHARX_MAX_ENTRY_BYTES = 32 * 1024 * 1024;
/** 默认最大归档条目数。 */
export const DEFAULT_CHARX_MAX_ENTRIES = 1024;

export interface ParseCharxOptions {
	readonly maxDecompressedBytes?: number;
	readonly maxEntryBytes?: number;
	readonly maxEntries?: number;
}

export interface ExtractedCharxArchive {
	readonly cardJsonText: string;
	/** 提取出的主封面图（`icon/main` 优先），无封面图时为 null。 */
	readonly cover: CharxExtractedAsset | null;
	/** 归档内提取出的 `assets/` 及 `data.assets` 引用静态资源。 */
	readonly assets: readonly CharxExtractedAsset[];
	/** 若归档内嵌 `module.risum`，一并解析返回。 */
	readonly risumModule?: ParsedRisumModule | null;
	/** 归档 `card.json` 内嵌世界书条目的 CCv3 Decorators 列表。 */
	readonly decorators?: readonly CharxEntryDecorators[];
	/** 归档 `card.json` 原始解析对象（完整保留未知 `extensions` 与任意自定义顶层字段）。 */
	readonly rawCardJson?: JsonObject;
}

export interface PackCharxArchiveInput {
	/** 完整 CCv3 `card.json` 对象或原始 JSON 文本；所有未知字段与 `extensions` 原样保留。 */
	readonly cardJson: JsonObject | string;
	/** 需要写入归档的静态资源（路径如 `assets/icon/main.png`）。 */
	readonly assets?: readonly CharxExtractedAsset[];
	/** 可选内嵌 `.risum` 模块（写入 `module.risum`）。 */
	readonly risumModule?: ParsedRisumModule | Uint8Array | null;
	/** ZIP 压缩等级 0..9，默认 6。 */
	readonly compressionLevel?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
}

interface DeclaredCharxAsset {
	readonly type: string;
	readonly uri: string;
	readonly name: string;
	readonly ext: string;
}

interface RawUnzippedEntry {
	readonly rawName: string;
	readonly bytes: Uint8Array;
}

/** 检测字节流是否以标准 ZIP 魔数开头。 */
export function isZipData(data: Uint8Array): boolean {
	if (data.length < 4) return false;
	if (data[0] !== 0x50 || data[1] !== 0x4b) return false;
	return (
		(data[2] === 0x03 && data[3] === 0x04) ||
		(data[2] === 0x05 && data[3] === 0x06) ||
		(data[2] === 0x07 && data[3] === 0x08)
	);
}

function readDeclaredAssetsFromObject(parsed: unknown): DeclaredCharxAsset[] {
	if (!isJsonObject(parsed)) return [];
	const dataNode = isJsonObject(parsed.data) ? parsed.data : parsed;
	const rawAssets = dataNode.assets;
	if (!Array.isArray(rawAssets)) return [];
	const out: DeclaredCharxAsset[] = [];
	for (const item of rawAssets) {
		if (!isJsonObject(item)) continue;
		const uri = typeof item.uri === "string" ? item.uri.trim() : "";
		if (uri.length === 0) continue;
		out.push({
			type:
				typeof item.type === "string" && item.type.trim().length > 0
					? item.type.trim()
					: "asset",
			uri,
			name: typeof item.name === "string" ? item.name.trim() : "",
			ext:
				typeof item.ext === "string"
					? item.ext.trim().toLowerCase().replace(/^\./, "")
					: "",
		});
	}
	return out;
}

function concatChunks(
	chunks: readonly Uint8Array[],
	total: number,
): Uint8Array {
	if (chunks.length === 0) return new Uint8Array(0);
	if (chunks.length === 1) return chunks[0] as Uint8Array;
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}

/**
 * 基于 `fflate.Unzip` + `UnzipInflate` 流式解包 ZIP：
 * 彻底移除手写 ZIP 中央目录与 CRC32，按流式分片实时执行条目数、单文件体积与总解压体积护栏。
 */
function streamUnzipWithLimits(
	data: Uint8Array,
	limits: {
		readonly maxDecompressedBytes: number;
		readonly maxEntryBytes: number;
		readonly maxEntries: number;
	},
): RawUnzippedEntry[] {
	const entries: RawUnzippedEntry[] = [];
	let entryCount = 0;
	let totalBytes = 0;
	let fatalError: Error | null = null;

	const unzipper = new Unzip((file) => {
		if (fatalError !== null) return;
		entryCount += 1;
		if (entryCount > limits.maxEntries) {
			fatalError = new Error(
				`CharX 归档文件数量（${entryCount}）超过安全上限（${limits.maxEntries}）`,
			);
			return;
		}
		if (file.name.endsWith("/")) return;
		const preliminary = normalizeZipEntryPath(decodeFflateEntryName(file.name));
		if (preliminary === null) return;

		if (
			typeof file.originalSize === "number" &&
			(file.originalSize > limits.maxEntryBytes ||
				totalBytes + file.originalSize > limits.maxDecompressedBytes)
		) {
			fatalError = new Error(
				`CharX 解压体积超过安全上限（单文件限制 ${limits.maxEntryBytes} 字节，总上限 ${limits.maxDecompressedBytes} 字节）`,
			);
			return;
		}
		if (file.compression !== 0 && file.compression !== 8) {
			fatalError = new Error(
				`CharX 使用了不支持的压缩方式：${file.compression}`,
			);
			return;
		}

		const chunks: Uint8Array[] = [];
		let entryBytes = 0;
		file.ondata = (err, chunk, final) => {
			if (fatalError !== null) return;
			if (err !== null) {
				fatalError = new Error("CharX 条目解压失败", { cause: err });
				return;
			}
			if (chunk.byteLength > 0) {
				entryBytes += chunk.byteLength;
				totalBytes += chunk.byteLength;
				if (
					entryBytes > limits.maxEntryBytes ||
					totalBytes > limits.maxDecompressedBytes
				) {
					fatalError = new Error(
						"CharX 解压实际体积超过安全上限（疑似压缩炸弹）",
					);
					file.terminate();
					return;
				}
				chunks.push(chunk);
			}
			if (final) {
				entries.push({
					rawName: file.name,
					bytes: concatChunks(chunks, entryBytes),
				});
			}
		};
		file.start();
	});

	unzipper.register(UnzipInflate);
	try {
		unzipper.push(data, true);
	} catch (error) {
		if (fatalError !== null) throw fatalError;
		throw new Error("不是合法的 CharX（ZIP）角色卡文件", { cause: error });
	}
	if (fatalError !== null) throw fatalError;
	return entries;
}

/**
 * 解包 `.charx`（CCv3 ZIP）归档（由 `fflate` 驱动）：
 * - 提取 `card.json`、CCv3 多资产（`embedded://` / `embeded://` / `data:`）、可选 `module.risum` 与 CCv3 Decorators；
 * - 容错解码非 UTF-8（GB18030 / Shift_JIS / Big5）归档文件名；
 * - 强制防 zip-slip 与流式解压体积护栏，完整保留未知 `extensions`。
 */
export function extractCharxArchive(
	data: Uint8Array,
	options: ParseCharxOptions = {},
): ExtractedCharxArchive {
	if (!isZipData(data)) {
		throw new Error("不是合法的 CharX（ZIP）角色卡文件");
	}
	const maxDecompressedBytes =
		options.maxDecompressedBytes ?? DEFAULT_CHARX_MAX_DECOMPRESSED_BYTES;
	const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_CHARX_MAX_ENTRY_BYTES;
	const maxEntries = options.maxEntries ?? DEFAULT_CHARX_MAX_ENTRIES;

	const rawEntries = streamUnzipWithLimits(data, {
		maxDecompressedBytes,
		maxEntryBytes,
		maxEntries,
	});
	if (rawEntries.length === 0) {
		throw new Error("CharX 归档为空，缺少 card.json");
	}

	let cardEntry: RawUnzippedEntry | null = null;
	let wrapperPrefix = "";
	for (const entry of rawEntries) {
		const preliminary = normalizeZipEntryPath(
			decodeFflateEntryName(entry.rawName),
		);
		if (preliminary === null) continue;
		const lower = preliminary.toLowerCase();
		if (lower === "card.json") {
			cardEntry = entry;
			wrapperPrefix = "";
			break;
		}
		if (
			cardEntry === null &&
			lower.endsWith("/card.json") &&
			preliminary.split("/").length === 2
		) {
			cardEntry = entry;
			wrapperPrefix = preliminary.slice(0, preliminary.indexOf("/") + 1);
		}
	}
	if (cardEntry === null) {
		throw new Error("CharX 归档内缺少 card.json");
	}

	const cardJsonText = Buffer.from(cardEntry.bytes).toString("utf8");
	let parsedCardObj: JsonObject | undefined;
	try {
		const cleanText =
			cardJsonText.charCodeAt(0) === 0xfeff
				? cardJsonText.slice(1)
				: cardJsonText;
		const parsed: unknown = JSON.parse(cleanText);
		if (isJsonObject(parsed)) parsedCardObj = parsed;
	} catch {
		parsedCardObj = undefined;
	}

	const declaredAssets = readDeclaredAssetsFromObject(parsedCardObj);
	const expectedPaths = new Set<string>();
	const declaredByPath = new Map<string, DeclaredCharxAsset>();
	for (const declared of declaredAssets) {
		const relPath = embeddedPathFromUri(declared.uri);
		if (relPath === null) continue;
		expectedPaths.add(relPath);
		expectedPaths.add(relPath.toLowerCase());
		if (wrapperPrefix.length > 0) {
			expectedPaths.add(`${wrapperPrefix}${relPath}`);
			expectedPaths.add(`${wrapperPrefix}${relPath}`.toLowerCase());
		}
		declaredByPath.set(relPath.toLowerCase(), declared);
	}

	const extractedByPath = new Map<string, CharxExtractedAsset>();
	const assets: CharxExtractedAsset[] = [];
	let risumModule: ParsedRisumModule | null = null;

	for (const entry of rawEntries) {
		if (entry === cardEntry) continue;
		let normalized = normalizeZipEntryPath(
			decodeFflateEntryName(entry.rawName, expectedPaths),
		);
		if (normalized === null) continue;
		if (
			wrapperPrefix.length > 0 &&
			normalized.toLowerCase().startsWith(wrapperPrefix.toLowerCase())
		) {
			normalized = normalized.slice(wrapperPrefix.length);
		}
		if (normalized.length === 0) continue;
		const lowerPath = normalized.toLowerCase();
		if (lowerPath === "module.risum" || lowerPath.endsWith(".risum")) {
			risumModule = parseRisumModule(entry.bytes);
			continue;
		}
		const declared = declaredByPath.get(lowerPath);
		const isUnderAssets = lowerPath.startsWith("assets/");
		const isRootIcon =
			!lowerPath.includes("/") &&
			/^(?:icon|cover|avatar)\.(?:png|jpe?g|webp|gif|avif)$/i.test(lowerPath);
		if (!isUnderAssets && declared === undefined && !isRootIcon) {
			continue;
		}
		if (entry.bytes.byteLength === 0) continue;

		const rawExt = declared?.ext || extFromPath(normalized);
		const { mediaType, ext } = resolveAssetMediaType(entry.bytes, rawExt);
		const segments = normalized.split("/");
		const inferredType =
			declared?.type ??
			(isRootIcon
				? "icon"
				: segments[0]?.toLowerCase() === "assets" && segments.length >= 3
					? (segments[1] ?? "asset")
					: "asset");
		const inferredName =
			declared !== undefined && declared.name.length > 0
				? declared.name
				: stemFromPath(normalized);

		const asset: CharxExtractedAsset = {
			path: normalized,
			type: inferredType,
			name: inferredName,
			ext,
			mediaType,
			bytes: entry.bytes,
			...(declared?.uri ? { uri: declared.uri } : {}),
		};
		extractedByPath.set(lowerPath, asset);
		assets.push(asset);
	}

	const cover = selectCharxCover(declaredAssets, extractedByPath, assets);
	const decorators = parsedCardObj ? extractCardDecorators(parsedCardObj) : [];
	return {
		cardJsonText,
		cover,
		assets,
		risumModule,
		decorators,
		...(parsedCardObj ? { rawCardJson: parsedCardObj } : {}),
	};
}

/**
 * 基于 `fflate.zipSync` 将 CCv3 角色卡、`embedded://` 多资产与可选 `.risum` 模块
 * 双向无损打包为 `.charx` 归档：
 * - 完整保留 `cardJson` 全部未知顶层字段与 `data.extensions`；
 * - 自动确保 `data.assets` 中每个内嵌资产对应 `embedded://<path>` 路径一致。
 */
export function packCharxArchive(input: PackCharxArchiveInput): Uint8Array {
	const cardObj: JsonObject =
		typeof input.cardJson === "string"
			? (JSON.parse(input.cardJson) as JsonObject)
			: (JSON.parse(JSON.stringify(input.cardJson)) as JsonObject);
	if (!isJsonObject(cardObj)) {
		throw new Error("packCharxArchive 的 cardJson 必须是对象");
	}

	const files: Zippable = {};
	const assets = input.assets ?? [];
	const dataNode = isJsonObject(cardObj.data) ? cardObj.data : null;

	if (dataNode !== null && assets.length > 0) {
		const existingAssets = Array.isArray(dataNode.assets)
			? dataNode.assets.filter((item): item is JsonObject => isJsonObject(item))
			: [];
		const declaredPaths = new Set<string>();
		for (const item of existingAssets) {
			if (typeof item.uri === "string") {
				const rel = embeddedPathFromUri(item.uri);
				if (rel !== null) declaredPaths.add(rel.toLowerCase());
			}
		}
		const mergedAssets: JsonObject[] = [...existingAssets];
		for (const asset of assets) {
			const normalized = normalizeZipEntryPath(asset.path);
			if (normalized === null) {
				throw new Error(`CharX 导出拒绝非法资产路径：${asset.path}`);
			}
			files[normalized] = asset.bytes;
			if (!declaredPaths.has(normalized.toLowerCase())) {
				declaredPaths.add(normalized.toLowerCase());
				mergedAssets.push({
					type: asset.type || "asset",
					uri: asset.uri ?? `embedded://${normalized}`,
					name: asset.name || stemFromPath(normalized),
					ext: asset.ext || extFromPath(normalized),
				});
			}
		}
		dataNode.assets = mergedAssets;
	} else {
		for (const asset of assets) {
			const normalized = normalizeZipEntryPath(asset.path);
			if (normalized === null) {
				throw new Error(`CharX 导出拒绝非法资产路径：${asset.path}`);
			}
			files[normalized] = asset.bytes;
		}
	}

	files["card.json"] = new Uint8Array(
		Buffer.from(JSON.stringify(cardObj, null, 2), "utf8"),
	);

	if (input.risumModule !== undefined && input.risumModule !== null) {
		files["module.risum"] =
			input.risumModule instanceof Uint8Array
				? input.risumModule
				: packRisumModule(input.risumModule);
	}

	return zipSync(files, { level: input.compressionLevel ?? 6 });
}

function selectCharxCover(
	declaredAssets: readonly DeclaredCharxAsset[],
	extractedByPath: ReadonlyMap<string, CharxExtractedAsset>,
	assets: readonly CharxExtractedAsset[],
): CharxExtractedAsset | null {
	const resolveDeclared = (
		declared: DeclaredCharxAsset,
	): CharxExtractedAsset | null => {
		const embedded = embeddedPathFromUri(declared.uri);
		if (embedded !== null) {
			const hit = extractedByPath.get(embedded.toLowerCase());
			if (hit !== undefined && isImageMediaType(hit.mediaType, hit.ext)) {
				return hit;
			}
		}
		if (declared.uri.startsWith("data:")) {
			return parseDataImageUri(
				declared.uri,
				declared.name || "main",
				declared.type || "icon",
			);
		}
		return null;
	};

	const mainDeclared = declaredAssets.find(
		(item) =>
			item.type.toLowerCase() === "icon" && item.name.toLowerCase() === "main",
	);
	if (mainDeclared !== undefined) {
		const hit = resolveDeclared(mainDeclared);
		if (hit !== null) return hit;
	}

	for (const declared of declaredAssets) {
		if (declared.type.toLowerCase() !== "icon") continue;
		const hit = resolveDeclared(declared);
		if (hit !== null) return hit;
	}

	const imageAssets = assets.filter((item) =>
		isImageMediaType(item.mediaType, item.ext),
	);
	const iconMain = imageAssets.find(
		(item) =>
			item.type.toLowerCase() === "icon" &&
			(item.name.toLowerCase() === "main" ||
				/(?:^|\/)main\.[^/]+$/i.test(item.path)),
	);
	if (iconMain !== undefined) return iconMain;

	const anyIcon = imageAssets.find(
		(item) =>
			item.type.toLowerCase() === "icon" || /^assets\/icon\//i.test(item.path),
	);
	if (anyIcon !== undefined) return anyIcon;

	return imageAssets[0] ?? null;
}
