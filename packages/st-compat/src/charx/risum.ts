import { type JsonObject, isJsonObject } from "@dramaticer/core";
import { unzipSync } from "fflate";
import {
	type CharxExtractedAsset,
	extFromPath,
	resolveAssetMediaType,
	stemFromPath,
} from "./encoding.js";

/** RisuAI `.risum` 二进制魔数：`0x6f` (111) + version `0x00`。 */
export const RISUM_MAGIC = 0x6f;
export const RISUM_VERSION = 0;

/**
 * RisuAI `rpack` 字节置换表（与 RisuAI `rpack_map.bin` 兼容的 256 字节双射表）。
 * 同时兼容未混淆的明文 JSON `.risum` 载荷，确保双源均能无损解码。
 */
const RPACK_ENCODE_MAP: readonly number[] = [
	0x2c, 0xf6, 0x35, 0x05, 0xcd, 0x45, 0x6f, 0x99, 0x6b, 0x73, 0x89, 0x16, 0x57,
	0x15, 0x1d, 0x70, 0xda, 0x4e, 0x80, 0xf0, 0x0d, 0x88, 0x42, 0x9a, 0x5c, 0x74,
	0xa7, 0x17, 0x52, 0xfe, 0x9b, 0x55, 0xd4, 0x8c, 0x1e, 0xa8, 0x20, 0xdf, 0x62,
	0xd7, 0x04, 0x4b, 0x31, 0x3e, 0xdc, 0x9e, 0x30, 0x2e, 0xb9, 0x7f, 0x13, 0xf8,
	0x5e, 0x97, 0x14, 0x41, 0xec, 0x39, 0x3c, 0xc3, 0x50, 0xd2, 0xb7, 0x6a, 0x40,
	0x00, 0x0b, 0x1a, 0xe8, 0x23, 0x01, 0xa6, 0xbb, 0xaa, 0x63, 0x5a, 0xfb, 0x2f,
	0xc2, 0x33, 0xa9, 0x18, 0x54, 0x43, 0x7a, 0x06, 0x61, 0x0c, 0xe0, 0x22, 0x82,
	0x0a, 0x7b, 0x21, 0x7d, 0x8e, 0x27, 0x66, 0x6c, 0x79, 0x4f, 0x92, 0x96, 0x12,
	0x95, 0x91, 0xf3, 0x3a, 0x5f, 0x51, 0x29, 0x11, 0x3f, 0xe5, 0x85, 0xbd, 0x60,
	0x49, 0xde, 0x58, 0x4c, 0x02, 0xd6, 0xb1, 0xf2, 0x6e, 0x72, 0x38, 0x94, 0x25,
	0x1c, 0x81, 0x9c, 0x34, 0xc4, 0x8d, 0x76, 0xa2, 0xc0, 0x9d, 0x2b, 0x07, 0x47,
	0x86, 0x98, 0xa4, 0xd5, 0xef, 0xd8, 0x5b, 0x2d, 0x87, 0x9f, 0x65, 0x8b, 0xb8,
	0xb5, 0x48, 0x1b, 0xb2, 0x59, 0x56, 0x28, 0xe1, 0x6d, 0xc7, 0xf9, 0x0e, 0x19,
	0x24, 0xb3, 0x78, 0xce, 0xf1, 0x71, 0x2a, 0x4a, 0xa1, 0xe2, 0xe6, 0xd1, 0xb4,
	0xc9, 0xab, 0x93, 0xb0, 0x68, 0x32, 0xe4, 0xa3, 0x26, 0x09, 0x8a, 0xeb, 0x53,
	0x08, 0xc5, 0x64, 0x36, 0x67, 0xbc, 0x10, 0x0f, 0x90, 0x37, 0x7c, 0xea, 0x83,
	0x7e, 0x44, 0x3b, 0xae, 0xd9, 0x84, 0x69, 0xc1, 0x4d, 0xbe, 0x46, 0x77, 0xad,
	0x1f, 0xcf, 0x5d, 0xc6, 0xfa, 0xba, 0xca, 0xfc, 0xd0, 0x75, 0xcb, 0x03, 0x3d,
	0xe3, 0xed, 0x8f, 0xc8, 0xdd, 0xa0, 0xdb, 0xf5, 0xac, 0xaf, 0xf7, 0xb6, 0xbf,
	0xe9, 0xf4, 0xe7, 0xd3, 0xee, 0xa5, 0xfd, 0xcc, 0xff,
];

const RPACK_DECODE_MAP: Uint8Array = (() => {
	const inv = new Uint8Array(256);
	for (let i = 0; i < 256; i += 1) {
		inv[RPACK_ENCODE_MAP[i] ?? 0] = i;
	}
	return inv;
})();

export function rpackEncode(input: Uint8Array): Uint8Array {
	const out = new Uint8Array(input.byteLength);
	for (let i = 0; i < input.byteLength; i += 1) {
		out[i] = RPACK_ENCODE_MAP[input[i] ?? 0] ?? 0;
	}
	return out;
}

export function rpackDecode(input: Uint8Array): Uint8Array {
	const out = new Uint8Array(input.byteLength);
	for (let i = 0; i < input.byteLength; i += 1) {
		out[i] = RPACK_DECODE_MAP[input[i] ?? 0] ?? 0;
	}
	return out;
}

export interface ParsedRisumModule {
	readonly name: string;
	readonly description: string;
	readonly id: string;
	readonly namespace?: string;
	readonly lorebook: readonly JsonObject[];
	readonly regex: readonly JsonObject[];
	readonly trigger: readonly JsonObject[];
	readonly cjs?: string;
	readonly assets: readonly CharxExtractedAsset[];
	/** 完整原始模块对象，无损保留未知扩展字段。 */
	readonly rawModule: JsonObject;
	/** 原始外层容器对象（含 `type` 与任意未知顶层键）。 */
	readonly rawEnvelope: JsonObject;
}

export interface PackRisumModuleOptions {
	/** 是否使用 rpack 编码；默认 true（与 RisuAI `.risum` 二进制规范一致）。 */
	readonly useRpack?: boolean;
}

/** 检测字节流是否为 `.risum` 二进制模块（魔数 `0x6f 0x00`）。 */
export function isRisumData(data: Uint8Array): boolean {
	return (
		data.byteLength >= 7 && data[0] === RISUM_MAGIC && data[1] === RISUM_VERSION
	);
}

function readU32LE(data: Uint8Array, offset: number): number {
	return (
		((data[offset] ?? 0) |
			((data[offset + 1] ?? 0) << 8) |
			((data[offset + 2] ?? 0) << 16) |
			((data[offset + 3] ?? 0) << 24)) >>>
		0
	);
}

function writeU32LE(value: number): Uint8Array {
	const out = new Uint8Array(4);
	out[0] = value & 0xff;
	out[1] = (value >>> 8) & 0xff;
	out[2] = (value >>> 16) & 0xff;
	out[3] = (value >>> 24) & 0xff;
	return out;
}

function decodeRisumJsonPayload(payload: Uint8Array): {
	readonly envelope: JsonObject;
	readonly usedRpack: boolean;
} {
	const tryParse = (bytes: Uint8Array): JsonObject | null => {
		try {
			const text = Buffer.from(bytes).toString("utf8").trim();
			if (!text.startsWith("{")) return null;
			const parsed: unknown = JSON.parse(text);
			return isJsonObject(parsed) ? parsed : null;
		} catch {
			return null;
		}
	};
	const decoded = tryParse(rpackDecode(payload));
	if (decoded !== null) return { envelope: decoded, usedRpack: true };
	const plain = tryParse(payload);
	if (plain !== null) return { envelope: plain, usedRpack: false };
	throw new Error("不是合法的 .risum 模块：主元数据块 JSON 解码失败");
}

function extractRisumObjectArray(value: unknown): JsonObject[] {
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is JsonObject => isJsonObject(item));
}

function buildParsedRisum(
	envelope: JsonObject,
	assetBlobs: readonly Uint8Array[],
): ParsedRisumModule {
	const moduleNode = isJsonObject(envelope.module) ? envelope.module : envelope;
	const declaredAssets = Array.isArray(moduleNode.assets)
		? moduleNode.assets
		: [];
	const assets: CharxExtractedAsset[] = [];
	for (let i = 0; i < assetBlobs.length; i += 1) {
		const bytes = assetBlobs[i];
		if (bytes === undefined || bytes.byteLength === 0) continue;
		const tuple = declaredAssets[i];
		const declaredName =
			Array.isArray(tuple) && typeof tuple[0] === "string"
				? tuple[0].trim()
				: `asset-${i}`;
		const declaredExt =
			Array.isArray(tuple) && typeof tuple[2] === "string"
				? tuple[2].trim().toLowerCase().replace(/^\./, "")
				: extFromPath(declaredName);
		const resolved = resolveAssetMediaType(bytes, declaredExt);
		const stem = stemFromPath(declaredName) || `asset-${i}`;
		const ext = resolved.ext || "bin";
		assets.push({
			path: `assets/risum/${stem}.${ext}`,
			type: "risum_asset",
			name: declaredName || stem,
			ext,
			mediaType: resolved.mediaType,
			bytes,
		});
	}
	return {
		name: typeof moduleNode.name === "string" ? moduleNode.name : "",
		description:
			typeof moduleNode.description === "string" ? moduleNode.description : "",
		id: typeof moduleNode.id === "string" ? moduleNode.id : "",
		...(typeof moduleNode.namespace === "string"
			? { namespace: moduleNode.namespace }
			: {}),
		lorebook: extractRisumObjectArray(moduleNode.lorebook),
		regex: extractRisumObjectArray(moduleNode.regex),
		trigger: extractRisumObjectArray(moduleNode.trigger),
		...(typeof moduleNode.cjs === "string" ? { cjs: moduleNode.cjs } : {}),
		assets,
		rawModule: moduleNode,
		rawEnvelope: envelope,
	};
}

/**
 * 解析 RisuAI `.risum` 模块文件：
 * - 支持标准二进制 `.risum`（`0x6f 0x00` + `rpack` 或明文 JSON + `0x01` 资产块 + `0x00` 结束符）；
 * - 也兼容直接 JSON 或 ZIP 封装的 `.risum` 模块。
 */
export function parseRisumModule(data: Uint8Array): ParsedRisumModule {
	if (isRisumData(data)) {
		const mainLen = readU32LE(data, 2);
		const mainEnd = 6 + mainLen;
		if (mainLen === 0 || mainEnd > data.byteLength) {
			throw new Error("不是合法的 .risum 模块：主数据块越界");
		}
		const { envelope, usedRpack } = decodeRisumJsonPayload(
			data.subarray(6, mainEnd),
		);
		const assetBlobs: Uint8Array[] = [];
		let cursor = mainEnd;
		while (cursor < data.byteLength) {
			const marker = data[cursor] ?? 0;
			cursor += 1;
			if (marker === 0x00) break;
			if (marker !== 0x01) {
				throw new Error(
					`不是合法的 .risum 模块：未知块标记 0x${marker.toString(16)}`,
				);
			}
			if (cursor + 4 > data.byteLength) {
				throw new Error("不是合法的 .risum 模块：资产块长度字段截断");
			}
			const blobLen = readU32LE(data, cursor);
			cursor += 4;
			if (cursor + blobLen > data.byteLength) {
				throw new Error("不是合法的 .risum 模块：资产块内容越界");
			}
			const rawBlob = data.subarray(cursor, cursor + blobLen);
			cursor += blobLen;
			assetBlobs.push(
				usedRpack ? rpackDecode(rawBlob) : new Uint8Array(rawBlob),
			);
		}
		return buildParsedRisum(envelope, assetBlobs);
	}

	// 兼容 ZIP 封装或纯 JSON 形态的 .risum
	if (
		data.byteLength >= 4 &&
		data[0] === 0x50 &&
		data[1] === 0x4b &&
		data[2] === 0x03 &&
		data[3] === 0x04
	) {
		const unzipped = unzipSync(data);
		const jsonEntry = unzipped["module.json"] ?? unzipped["risum.json"];
		if (jsonEntry === undefined) {
			throw new Error("ZIP 封装的 .risum 缺少 module.json");
		}
		const parsed: unknown = JSON.parse(Buffer.from(jsonEntry).toString("utf8"));
		if (!isJsonObject(parsed)) {
			throw new Error(".risum module.json 必须是对象");
		}
		const blobs: Uint8Array[] = [];
		for (const [name, bytes] of Object.entries(unzipped)) {
			if (name === "module.json" || name === "risum.json") continue;
			if (bytes.byteLength > 0) blobs.push(bytes);
		}
		return buildParsedRisum(parsed, blobs);
	}

	const text = Buffer.from(data).toString("utf8").trim();
	if (text.startsWith("{")) {
		const parsed: unknown = JSON.parse(text);
		if (isJsonObject(parsed)) {
			return buildParsedRisum(parsed, []);
		}
	}
	throw new Error("不是合法的 .risum 模块文件");
}

/** 将 `.risum` 模块与内嵌资产无损打包回标准 RisuAI `.risum` 二进制字节流。 */
export function packRisumModule(
	moduleInput: {
		readonly rawEnvelope?: JsonObject;
		readonly rawModule?: JsonObject;
		readonly assets?: readonly CharxExtractedAsset[];
	},
	options: PackRisumModuleOptions = {},
): Uint8Array {
	const useRpack = options.useRpack !== false;
	const envelope: JsonObject = moduleInput.rawEnvelope
		? { ...moduleInput.rawEnvelope }
		: {
				type: "risuModule",
				module: moduleInput.rawModule ?? {},
			};
	const jsonBytes = new Uint8Array(
		Buffer.from(JSON.stringify(envelope), "utf8"),
	);
	const mainBlock = useRpack ? rpackEncode(jsonBytes) : jsonBytes;

	const chunks: Uint8Array[] = [
		Uint8Array.from([RISUM_MAGIC, RISUM_VERSION]),
		writeU32LE(mainBlock.byteLength),
		mainBlock,
	];

	for (const asset of moduleInput.assets ?? []) {
		const blob = useRpack ? rpackEncode(asset.bytes) : asset.bytes;
		chunks.push(Uint8Array.from([0x01]), writeU32LE(blob.byteLength), blob);
	}
	chunks.push(Uint8Array.from([0x00]));

	const total = chunks.reduce((sum, item) => sum + item.byteLength, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		out.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return out;
}
