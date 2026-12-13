import { TextDecoder } from "node:util";

export interface CharxExtractedAsset {
	/** 归档内归一化后的相对路径（使用 `/` 分隔）。 */
	readonly path: string;
	/** 资产类别，例如 `icon`、`emotion`、`background`、`user_icon`、`asset`。 */
	readonly type: string;
	/** 资产名称（优先取 `card.json` 的 `assets[].name`，缺省取文件名主干）。 */
	readonly name: string;
	/** 小写扩展名（不含 `.`）。 */
	readonly ext: string;
	readonly mediaType: string;
	readonly bytes: Uint8Array;
	/** 原始 CCv3 资产 URI（如有声明），用于无损往返导出。 */
	readonly uri?: string;
}

const EXT_MEDIA_TYPES: Readonly<Record<string, string>> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	webp: "image/webp",
	gif: "image/gif",
	avif: "image/avif",
	svg: "image/svg+xml",
	bmp: "image/bmp",
	ico: "image/x-icon",
	mp3: "audio/mpeg",
	ogg: "audio/ogg",
	wav: "audio/wav",
	flac: "audio/flac",
	m4a: "audio/mp4",
	mp4: "video/mp4",
	webm: "video/webm",
	json: "application/json",
	txt: "text/plain; charset=utf-8",
	css: "text/css; charset=utf-8",
	js: "text/javascript; charset=utf-8",
};

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "avif"]);
const decoderCache = new Map<string, TextDecoder | null>();

function getDecoder(encoding: string, fatal: boolean): TextDecoder | null {
	const key = `${encoding}:${fatal ? "1" : "0"}`;
	if (decoderCache.has(key)) return decoderCache.get(key) ?? null;
	try {
		const decoder = new TextDecoder(encoding, { fatal });
		decoderCache.set(key, decoder);
		return decoder;
	} catch {
		decoderCache.set(key, null);
		return null;
	}
}

function tryDecodeStrict(bytes: Uint8Array, encoding: string): string | null {
	const decoder = getDecoder(encoding, true);
	if (decoder === null) return null;
	try {
		return decoder.decode(bytes);
	} catch {
		return null;
	}
}

function isAllAscii(bytes: Uint8Array): boolean {
	for (let i = 0; i < bytes.length; i += 1) {
		if ((bytes[i] ?? 0) >= 0x80) return false;
	}
	return true;
}

function scoreDecodedControls(text: string): number {
	let penalty = 0;
	for (let i = 0; i < text.length; i += 1) {
		const code = text.charCodeAt(i);
		if (code === 0xfffd) penalty -= 25;
		else if (code < 0x20 || code === 0x7f) penalty -= 12;
		else if (code >= 0xe000 && code <= 0xf8ff) penalty -= 12;
	}
	return penalty;
}

function scoreUtf8(bytes: Uint8Array, decoded: string): number {
	let score = scoreDecodedControls(decoded);
	let i = 0;
	let multiByte3Plus = 0;
	while (i < bytes.length) {
		const b0 = bytes[i] ?? 0;
		if (b0 < 0x80) {
			i += 1;
		} else if ((b0 & 0xe0) === 0xc0) {
			// 2 字节 UTF-8 可能与 GBK 汉字（如 D2 BB = "一" vs U+04BB）偶然碰撞，只给拉丁扩展温和加分。
			const cp = ((b0 & 0x1f) << 6) | ((bytes[i + 1] ?? 0) & 0x3f);
			if (cp >= 0x00c0 && cp <= 0x024f) score += 2;
			i += 2;
		} else if ((b0 & 0xf0) === 0xe0) {
			multiByte3Plus += 1;
			score += 10;
			i += 3;
		} else if ((b0 & 0xf8) === 0xf0) {
			multiByte3Plus += 1;
			score += 10;
			i += 4;
		} else {
			return -1000;
		}
	}
	if (multiByte3Plus > 0) score += 4;
	return score;
}

function scoreGb18030(bytes: Uint8Array, decoded: string): number {
	let score = scoreDecodedControls(decoded);
	let i = 0;
	while (i < bytes.length) {
		const b0 = bytes[i] ?? 0;
		if (b0 < 0x80) {
			i += 1;
			continue;
		}
		const b1 = bytes[i + 1] ?? 0;
		if (b1 >= 0x30 && b1 <= 0x39 && i + 3 < bytes.length) {
			score += 1;
			i += 4;
			continue;
		}
		if (b0 >= 0xb0 && b0 <= 0xd7 && b1 >= 0xa1 && b1 <= 0xfe) {
			score += 5;
		} else if (b0 >= 0xd8 && b0 <= 0xf7 && b1 >= 0xa1 && b1 <= 0xfe) {
			score += 4;
		} else if (b0 >= 0xa1 && b0 <= 0xa9 && b1 >= 0xa1 && b1 <= 0xfe) {
			score += 2;
		} else if (b0 >= 0x81 && b0 <= 0xa0) {
			score -= 1;
		} else if (b0 >= 0xaa && b0 <= 0xfe && b1 >= 0x40 && b1 <= 0xa0) {
			score += 1;
		} else {
			score -= 2;
		}
		i += 2;
	}
	return score;
}

function scoreShiftJis(bytes: Uint8Array, decoded: string): number {
	let score = scoreDecodedControls(decoded);
	for (let i = 0; i < decoded.length; i += 1) {
		const code = decoded.charCodeAt(i);
		if (code >= 0x3040 && code <= 0x30ff) {
			score += 6;
		} else if (code >= 0xff61 && code <= 0xff9f) {
			score -= 5;
		}
	}
	let i = 0;
	while (i < bytes.length) {
		const b0 = bytes[i] ?? 0;
		if (b0 < 0x80) {
			i += 1;
			continue;
		}
		if (b0 >= 0xa1 && b0 <= 0xdf) {
			i += 1;
			continue;
		}
		const b1 = bytes[i + 1] ?? 0;
		const pair = (b0 << 8) | b1;
		if (pair >= 0x889f && pair <= 0x9872) {
			score += 3;
		} else if (pair >= 0x8140 && pair <= 0x81ac) {
			score += 2;
		} else if ((b0 >= 0x98 && b0 <= 0x9f) || (b0 >= 0xe0 && b0 <= 0xea)) {
			score += 1;
		}
		i += 2;
	}
	return score;
}

function scoreBig5(bytes: Uint8Array, decoded: string): number {
	let score = scoreDecodedControls(decoded);
	let i = 0;
	while (i < bytes.length) {
		const b0 = bytes[i] ?? 0;
		if (b0 < 0x80) {
			i += 1;
			continue;
		}
		const b1 = bytes[i + 1] ?? 0;
		if (
			b0 >= 0xa4 &&
			b0 <= 0xc6 &&
			((b1 >= 0x40 && b1 <= 0x7e) || (b1 >= 0xa1 && b1 <= 0xfe))
		) {
			score += 2;
		} else if (b0 >= 0xa1 && b0 <= 0xa3) {
			score += 1;
		} else {
			score -= 1;
		}
		i += 2;
	}
	return score;
}

/**
 * 容错解码 ZIP 条目文件名：
 * 1. 优先采纳 Info-ZIP `0x7075` Unicode Path 与 UTF-8 标志位（bit 11）；
 * 2. 未标 UTF-8 且含非 ASCII 字节时，按 UTF-8 / GB18030 / Shift_JIS / Big5 候选评分，
 *    并在提供预期路径集合（如 `card.json` 的 `assets[].uri`）时直接命中精确解码，防止中日韩资源名乱码。
 */
export function decodeZipEntryName(
	rawBytes: Uint8Array,
	options: {
		readonly utf8Flag?: boolean;
		readonly unicodeExtraName?: string | null;
		readonly expectedPaths?: ReadonlySet<string>;
	} = {},
): string {
	if (options.unicodeExtraName && options.unicodeExtraName.length > 0) {
		return options.unicodeExtraName;
	}
	if (isAllAscii(rawBytes)) {
		return Buffer.from(rawBytes).toString("ascii");
	}
	if (options.utf8Flag === true) {
		const strictUtf8 = tryDecodeStrict(rawBytes, "utf-8");
		if (strictUtf8 !== null) return strictUtf8;
	}

	const candidates: {
		readonly encoding: "utf-8" | "gb18030" | "shift_jis" | "big5";
		readonly text: string;
		readonly score: number;
	}[] = [];

	const utf8Text = tryDecodeStrict(rawBytes, "utf-8");
	if (utf8Text !== null) {
		candidates.push({
			encoding: "utf-8",
			text: utf8Text,
			score: scoreUtf8(rawBytes, utf8Text),
		});
	}
	const gbText = tryDecodeStrict(rawBytes, "gb18030");
	if (gbText !== null) {
		candidates.push({
			encoding: "gb18030",
			text: gbText,
			score: scoreGb18030(rawBytes, gbText),
		});
	}
	const sjisText = tryDecodeStrict(rawBytes, "shift_jis");
	if (sjisText !== null) {
		candidates.push({
			encoding: "shift_jis",
			text: sjisText,
			score: scoreShiftJis(rawBytes, sjisText),
		});
	}
	const big5Text = tryDecodeStrict(rawBytes, "big5");
	if (big5Text !== null) {
		candidates.push({
			encoding: "big5",
			text: big5Text,
			score: scoreBig5(rawBytes, big5Text),
		});
	}

	if (options.expectedPaths && options.expectedPaths.size > 0) {
		for (const candidate of candidates) {
			const normalized = normalizeZipEntryPath(candidate.text);
			if (
				normalized !== null &&
				(options.expectedPaths.has(normalized) ||
					options.expectedPaths.has(normalized.toLowerCase()))
			) {
				return candidate.text;
			}
		}
	}

	if (candidates.length > 0) {
		let best = candidates[0] as (typeof candidates)[number];
		for (let i = 1; i < candidates.length; i += 1) {
			const cur = candidates[i];
			if (cur === undefined) continue;
			if (cur.score > best.score) {
				best = cur;
			} else if (cur.score === best.score && cur.encoding === "gb18030") {
				best = cur;
			}
		}
		return best.text;
	}

	for (const fallback of ["gb18030", "shift_jis", "utf-8"]) {
		const decoder = getDecoder(fallback, false);
		if (decoder !== null) return decoder.decode(rawBytes);
	}
	return Buffer.from(rawBytes).toString("utf8");
}

/**
 * 还原 `fflate` 解出的条目名：
 * `fflate` 在未置 bit 11 时以 Latin-1 逐字节映射到 codeUnit 0x00..0xFF；
 * 若条目名含 >0xFF 字符则已按 UTF-8 解码，否则回收原始字节交由 `decodeZipEntryName` 容错解码。
 */
export function decodeFflateEntryName(
	fflateName: string,
	expectedPaths?: ReadonlySet<string>,
): string {
	let hasHighByte = false;
	for (let i = 0; i < fflateName.length; i += 1) {
		const code = fflateName.charCodeAt(i);
		if (code > 0xff) return fflateName;
		if (code >= 0x80) hasHighByte = true;
	}
	if (!hasHighByte) return fflateName;
	const rawBytes = new Uint8Array(fflateName.length);
	for (let i = 0; i < fflateName.length; i += 1) {
		rawBytes[i] = fflateName.charCodeAt(i) & 0xff;
	}
	return decodeZipEntryName(rawBytes, {
		utf8Flag: false,
		...(expectedPaths ? { expectedPaths } : {}),
	});
}

export function normalizeZipEntryPath(rawPath: string): string | null {
	if (rawPath.includes("\0")) return null;
	let normalized = rawPath.replaceAll("\\", "/").trim();
	while (normalized.startsWith("./")) normalized = normalized.slice(2);
	while (normalized.startsWith("/")) normalized = normalized.slice(1);
	if (normalized.length === 0 || normalized.endsWith("/")) return null;
	if (/^[A-Za-z]:/.test(normalized)) return null;
	const segments = normalized.split("/");
	if (
		segments.some(
			(segment) => segment.length === 0 || segment === "." || segment === "..",
		)
	) {
		return null;
	}
	if (
		segments[0] === "__MACOSX" ||
		segments[segments.length - 1] === ".DS_Store"
	) {
		return null;
	}
	return segments.join("/");
}

export function sniffImageMediaType(bytes: Uint8Array): string | null {
	if (
		bytes.length >= 8 &&
		bytes[0] === 0x89 &&
		bytes[1] === 0x50 &&
		bytes[2] === 0x4e &&
		bytes[3] === 0x47 &&
		bytes[4] === 0x0d &&
		bytes[5] === 0x0a &&
		bytes[6] === 0x1a &&
		bytes[7] === 0x0a
	) {
		return "image/png";
	}
	if (
		bytes.length >= 3 &&
		bytes[0] === 0xff &&
		bytes[1] === 0xd8 &&
		bytes[2] === 0xff
	) {
		return "image/jpeg";
	}
	if (
		bytes.length >= 6 &&
		bytes[0] === 0x47 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x38
	) {
		return "image/gif";
	}
	if (
		bytes.length >= 12 &&
		bytes[0] === 0x52 &&
		bytes[1] === 0x49 &&
		bytes[2] === 0x46 &&
		bytes[3] === 0x46 &&
		bytes[8] === 0x57 &&
		bytes[9] === 0x45 &&
		bytes[10] === 0x42 &&
		bytes[11] === 0x50
	) {
		return "image/webp";
	}
	if (
		bytes.length >= 12 &&
		bytes[4] === 0x66 &&
		bytes[5] === 0x74 &&
		bytes[6] === 0x79 &&
		bytes[7] === 0x70
	) {
		const brand = Buffer.from(bytes.subarray(8, 12)).toString("ascii");
		if (brand === "avif" || brand === "avis") return "image/avif";
	}
	return null;
}

export function extFromPath(path: string): string {
	const file = path.split("/").pop() ?? "";
	const dot = file.lastIndexOf(".");
	return dot > 0 ? file.slice(dot + 1).toLowerCase() : "";
}

export function stemFromPath(path: string): string {
	const file = path.split("/").pop() ?? path;
	const dot = file.lastIndexOf(".");
	return dot > 0 ? file.slice(0, dot) : file;
}

export function resolveAssetMediaType(
	bytes: Uint8Array,
	ext: string,
): { readonly mediaType: string; readonly ext: string } {
	const sniffed = sniffImageMediaType(bytes);
	if (sniffed !== null) {
		const normalizedExt =
			ext.length > 0
				? ext
				: sniffed === "image/jpeg"
					? "jpg"
					: sniffed.slice("image/".length);
		return { mediaType: sniffed, ext: normalizedExt };
	}
	const cleanExt = ext.toLowerCase().replace(/^\./, "");
	return {
		mediaType: EXT_MEDIA_TYPES[cleanExt] ?? "application/octet-stream",
		ext: cleanExt,
	};
}

export function isImageMediaType(mediaType: string, ext: string): boolean {
	return (
		(mediaType.startsWith("image/") && mediaType !== "image/svg+xml") ||
		IMAGE_EXTS.has(ext)
	);
}

export function embeddedPathFromUri(uri: string): string | null {
	// CCv3 规范存在历史拼写 `embeded://`，同时兼容 `embedded://`、`__asset:` 与相对路径。
	const stripped = uri.replace(/^(?:embedd?ed:\/\/|__asset:)/i, "");
	if (/^[a-z][a-z0-9+.-]*:/i.test(stripped)) return null;
	return normalizeZipEntryPath(stripped);
}

export function parseDataImageUri(
	uri: string,
	fallbackName: string,
	fallbackType: string,
): CharxExtractedAsset | null {
	const match =
		/^data:(image\/(?:png|jpeg|jpg|webp|gif|avif));base64,([A-Za-z0-9+/=\s]+)$/i.exec(
			uri.trim(),
		);
	if (match === null) return null;
	const rawMime = (match[1] ?? "image/png").toLowerCase();
	const mediaType = rawMime === "image/jpg" ? "image/jpeg" : rawMime;
	const bytes = new Uint8Array(
		Buffer.from((match[2] ?? "").replace(/\s+/g, ""), "base64"),
	);
	if (bytes.byteLength === 0) return null;
	const resolved = resolveAssetMediaType(
		bytes,
		mediaType === "image/jpeg" ? "jpg" : mediaType.slice("image/".length),
	);
	return {
		path: `assets/${fallbackType}/${fallbackName || "main"}.${resolved.ext || "png"}`,
		type: fallbackType,
		name: fallbackName || "main",
		ext: resolved.ext || "png",
		mediaType: resolved.mediaType,
		bytes,
		uri,
	};
}
