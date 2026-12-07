import { zlibSync } from "fflate";

const PNG_SIGNATURE = new Uint8Array([
	0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i += 1) {
		let c = i;
		for (let k = 0; k < 8; k += 1) {
			c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

function crc32(bytes: Uint8Array): number {
	let crc = 0xffffffff;
	for (let i = 0; i < bytes.length; i += 1) {
		const b = bytes[i] ?? 0;
		crc = (CRC32_TABLE[(crc ^ b) & 0xff] ?? 0) ^ (crc >>> 8);
	}
	return (crc ^ 0xffffffff) >>> 0;
}

function writeU32Be(target: Uint8Array, offset: number, value: number): void {
	target[offset] = (value >>> 24) & 0xff;
	target[offset + 1] = (value >>> 16) & 0xff;
	target[offset + 2] = (value >>> 8) & 0xff;
	target[offset + 3] = value & 0xff;
}

function readU32Be(source: Uint8Array, offset: number): number {
	return (
		(((source[offset] ?? 0) << 24) |
			((source[offset + 1] ?? 0) << 16) |
			((source[offset + 2] ?? 0) << 8) |
			(source[offset + 3] ?? 0)) >>>
		0
	);
}

function buildPngChunk(type: string, data: Uint8Array): Uint8Array {
	const out = new Uint8Array(12 + data.byteLength);
	writeU32Be(out, 0, data.byteLength);
	for (let i = 0; i < 4; i += 1) {
		out[4 + i] = type.charCodeAt(i) & 0xff;
	}
	out.set(data, 8);
	const crc = crc32(out.subarray(4, 8 + data.byteLength));
	writeU32Be(out, 8 + data.byteLength, crc);
	return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.byteLength;
	}
	return out;
}

export function isPngBytes(bytes: Uint8Array): boolean {
	if (bytes.byteLength < PNG_SIGNATURE.byteLength + 12) return false;
	for (let i = 0; i < PNG_SIGNATURE.byteLength; i += 1) {
		if (bytes[i] !== PNG_SIGNATURE[i]) return false;
	}
	return true;
}

let cachedFallbackPng: Uint8Array | null = null;

/** 生成内置最小有效 PNG（64×64 暖纸底色），用于无封面故事导出 `.png`/`.charx`。 */
export function buildDefaultCardPng(): Uint8Array {
	if (cachedFallbackPng !== null) return new Uint8Array(cachedFallbackPng);
	const width = 64;
	const height = 64;
	const ihdr = new Uint8Array(13);
	writeU32Be(ihdr, 0, width);
	writeU32Be(ihdr, 4, height);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 2; // RGB color type
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;

	const rowBytes = 1 + width * 3;
	const raw = new Uint8Array(rowBytes * height);
	for (let y = 0; y < height; y += 1) {
		const rowStart = y * rowBytes;
		raw[rowStart] = 0; // filter None
		for (let x = 0; x < width; x += 1) {
			const px = rowStart + 1 + x * 3;
			const isBorder = x < 4 || y < 4 || x >= width - 4 || y >= height - 4;
			raw[px] = isBorder ? 0xc6 : 0xf4;
			raw[px + 1] = isBorder ? 0x5c : 0xee;
			raw[px + 2] = isBorder ? 0x45 : 0xe3;
		}
	}
	const compressed = zlibSync(raw, { level: 6 });
	const png = concatBytes([
		PNG_SIGNATURE,
		buildPngChunk("IHDR", ihdr),
		buildPngChunk("IDAT", compressed),
		buildPngChunk("IEND", new Uint8Array(0)),
	]);
	cachedFallbackPng = png;
	return new Uint8Array(png);
}

function encodePngTextChunk(keyword: string, text: string): Uint8Array {
	const data = Buffer.from(`${keyword}\0${text}`, "latin1");
	return buildPngChunk("tEXt", data);
}

function readTextChunkKeyword(data: Uint8Array): string | null {
	const sep = data.indexOf(0);
	if (sep <= 0) return null;
	return Buffer.from(data.subarray(0, sep)).toString("latin1");
}

/**
 * 向有效 PNG 注入双写 `chara`（CCv2）与 `ccv3`（CCv3）`tEXt` 块；
 * 若原 PNG 已携带旧 `chara`/`ccv3` 块则先剥离，避免重复冲突。
 */
export function injectPngCharacterCardChunks(
	basePng: Uint8Array,
	ccv2Json: string,
	ccv3Json: string,
): Uint8Array {
	const source = isPngBytes(basePng) ? basePng : buildDefaultCardPng();
	const keptChunks: Uint8Array[] = [PNG_SIGNATURE];
	let offset = PNG_SIGNATURE.byteLength;
	let sawIend = false;

	while (offset + 12 <= source.byteLength) {
		const length = readU32Be(source, offset);
		const end = offset + 12 + length;
		if (end > source.byteLength) {
			return injectPngCharacterCardChunks(
				buildDefaultCardPng(),
				ccv2Json,
				ccv3Json,
			);
		}
		const type = String.fromCharCode(
			source[offset + 4] ?? 0,
			source[offset + 5] ?? 0,
			source[offset + 6] ?? 0,
			source[offset + 7] ?? 0,
		);
		const data = source.subarray(offset + 8, offset + 8 + length);
		if (type === "IEND") {
			sawIend = true;
			break;
		}
		if (type === "tEXt") {
			const keyword = readTextChunkKeyword(data);
			if (keyword === "chara" || keyword === "ccv3") {
				offset = end;
				continue;
			}
		}
		keptChunks.push(source.subarray(offset, end));
		offset = end;
	}

	if (!sawIend) {
		return injectPngCharacterCardChunks(
			buildDefaultCardPng(),
			ccv2Json,
			ccv3Json,
		);
	}

	const charaB64 = Buffer.from(ccv2Json, "utf8").toString("base64");
	const ccv3B64 = Buffer.from(ccv3Json, "utf8").toString("base64");
	keptChunks.push(encodePngTextChunk("chara", charaB64));
	keptChunks.push(encodePngTextChunk("ccv3", ccv3B64));
	keptChunks.push(buildPngChunk("IEND", new Uint8Array(0)));
	return concatBytes(keptChunks);
}
