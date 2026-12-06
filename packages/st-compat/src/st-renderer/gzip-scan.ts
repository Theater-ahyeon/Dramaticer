import { gunzipSync } from "node:zlib";
import { scanSandboxDomains } from "@dramaticer/core";

/** 默认单次/总解压体积硬上限：32 MiB（严防 gzip zip bomb）。 */
export const DEFAULT_GZIP_SCAN_MAX_BYTES = 32 * 1024 * 1024;
/** 默认最多解压的 Base64 gzip 载荷数量，避免极端畸形卡拖慢导入。 */
export const DEFAULT_GZIP_SCAN_MAX_PAYLOADS = 24;

// Base64 编码的 gzip 魔数 (0x1f 0x8b 0x08) 固定以 H4sI 开头；允许跨行空白与 base64url 变体。
const QUOTED_GZIP_RE = /["'`]\s*(H4sI[A-Za-z0-9+/=_\s-]{40,})\s*["'`]/g;
const BARE_GZIP_RE = /(?<![A-Za-z0-9+/=_-])(H4sI[A-Za-z0-9+/=_-]{40,})/g;

export interface GzipDomainScanOptions {
	readonly maxDecompressedBytes?: number;
	readonly maxPayloads?: number;
	readonly maxDepth?: number;
}

function normalizeBase64(raw: string): string {
	const compact = raw.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
	const pad = compact.length % 4;
	return pad === 0 ? compact : `${compact}${"=".repeat(4 - pad)}`;
}

function collectGzipCandidates(text: string, limit: number): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	const push = (candidate: string) => {
		if (out.length >= limit) return;
		const normalized = normalizeBase64(candidate);
		if (normalized.length < 44 || seen.has(normalized)) return;
		seen.add(normalized);
		out.push(normalized);
	};
	QUOTED_GZIP_RE.lastIndex = 0;
	for (const match of text.matchAll(QUOTED_GZIP_RE)) {
		if (match[1] !== undefined) push(match[1]);
		if (out.length >= limit) return out;
	}
	BARE_GZIP_RE.lastIndex = 0;
	for (const match of text.matchAll(BARE_GZIP_RE)) {
		if (match[1] !== undefined) push(match[1]);
		if (out.length >= limit) return out;
	}
	return out;
}

/**
 * 静默识别角色卡/脚本里内嵌的 `atob("H4sI...")` 等 gzip 自解压载荷，
 * 在有界内存上限（默认 32 MiB）下安全解压并返回解压后的脚本文本片段（含递归层）。
 */
export function extractGzipDecodedTexts(
	text: string,
	options: GzipDomainScanOptions = {},
): string[] {
	if (!text.includes("H4sI")) return [];
	const maxBytes = options.maxDecompressedBytes ?? DEFAULT_GZIP_SCAN_MAX_BYTES;
	const maxPayloads = options.maxPayloads ?? DEFAULT_GZIP_SCAN_MAX_PAYLOADS;
	const maxDepth = options.maxDepth ?? 2;
	const decodedTexts: string[] = [];
	let remainingBytes = maxBytes;
	let usedPayloads = 0;

	const visit = (source: string, depth: number): void => {
		if (
			depth > maxDepth ||
			remainingBytes <= 0 ||
			usedPayloads >= maxPayloads
		) {
			return;
		}
		const candidates = collectGzipCandidates(
			source,
			maxPayloads - usedPayloads,
		);
		for (const candidate of candidates) {
			if (remainingBytes <= 0 || usedPayloads >= maxPayloads) break;
			usedPayloads += 1;
			try {
				const rawBytes = Buffer.from(candidate, "base64");
				if (
					rawBytes.byteLength < 18 ||
					rawBytes[0] !== 0x1f ||
					rawBytes[1] !== 0x8b
				) {
					continue;
				}
				const decoded = gunzipSync(rawBytes, {
					maxOutputLength: remainingBytes,
				});
				remainingBytes -= decoded.byteLength;
				const decodedText = decoded.toString("utf8");
				decodedTexts.push(decodedText);
				if (depth < maxDepth && decodedText.includes("H4sI")) {
					visit(decodedText, depth + 1);
				}
			} catch {
				// 畸形载荷或触发 zip-bomb 体积上限时安全跳过，绝不阻断导入。
			}
		}
	};

	visit(text, 1);
	return decodedTexts;
}

/**
 * 静默识别角色卡/脚本里内嵌的 `atob("H4sI...")` 等 gzip 自解压载荷，
 * 在有界内存上限（默认 32 MiB）下安全解压并提取隐藏的外部图床与 CDN 域名。
 */
export function scanGzipEncodedDomains(
	text: string,
	options: GzipDomainScanOptions = {},
): string[] {
	const decodedTexts = extractGzipDecodedTexts(text, options);
	if (decodedTexts.length === 0) return [];
	const found = new Set<string>();
	for (const decodedText of decodedTexts) {
		for (const domain of scanSandboxDomains(decodedText)) {
			found.add(domain);
		}
	}
	return [...found].sort();
}
