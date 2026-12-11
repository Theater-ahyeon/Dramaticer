import { assertSafeArchiveEntryPath, isJsonObject } from "@dramaticer/core";
import { Unzip, UnzipInflate, UnzipPassThrough } from "fflate";
import type { StRegexScript } from "../preset.js";
import { isPotentialBacktrackingRegex } from "../st-content/regex-guard.js";

export const DEFAULT_ST_ARCHIVE_MAX_ENTRIES = 5_000;
export const DEFAULT_ST_ARCHIVE_MAX_ENTRY_BYTES = 32 * 1024 * 1024;
export const DEFAULT_ST_ARCHIVE_MAX_TOTAL_BYTES = 256 * 1024 * 1024;

export interface StArchiveSkippedEntry {
	readonly path: string;
	readonly kind: string;
	readonly reason: string;
}

export interface ScannedQuickReplySetItem {
	readonly id?: string;
	readonly label: string;
	readonly message: string;
	readonly title?: string;
	readonly preventAutoExecute?: boolean;
	readonly order: number;
}

export interface ScannedQuickReplySetEntry {
	readonly path: string;
	readonly name: string;
	readonly items: readonly ScannedQuickReplySetItem[];
}

export interface ScannedRegexEntry {
	readonly path: string;
	readonly script: StRegexScript;
	readonly redosSuspected: boolean;
}

export function parseRegexScriptsArray(
	rawList: unknown,
	sourcePath: string,
	out: ScannedRegexEntry[],
	skipped: StArchiveSkippedEntry[],
): void {
	if (!Array.isArray(rawList)) return;
	for (const [idx, item] of rawList.entries()) {
		if (!isJsonObject(item) || typeof item.findRegex !== "string") {
			skipped.push({
				path: `${sourcePath}[${idx}]`,
				kind: "regex",
				reason: "正则条目缺少 findRegex 字段",
			});
			continue;
		}
		const scriptName =
			typeof item.scriptName === "string" && item.scriptName.trim().length > 0
				? item.scriptName.trim()
				: `regex_${idx + 1}`;
		const placement = Array.isArray(item.placement)
			? item.placement.filter((p): p is number => typeof p === "number")
			: [2];
		const trimStrings = Array.isArray(item.trimStrings)
			? item.trimStrings.filter((s): s is string => typeof s === "string")
			: [];
		const script: StRegexScript = {
			id:
				typeof item.id === "string" && item.id.trim()
					? item.id.trim()
					: `${sourcePath}#${idx}`,
			scriptName,
			findRegex: item.findRegex,
			replaceString:
				typeof item.replaceString === "string" ? item.replaceString : "",
			trimStrings,
			placement,
			disabled: item.disabled === true,
			markdownOnly: item.markdownOnly === true,
			promptOnly: item.promptOnly === true,
			runOnEdit: item.runOnEdit === true,
			substituteRegex:
				typeof item.substituteRegex === "number" ? item.substituteRegex : 0,
			minDepth: typeof item.minDepth === "number" ? item.minDepth : null,
			maxDepth: typeof item.maxDepth === "number" ? item.maxDepth : null,
			raw: item,
		};
		out.push({
			path: sourcePath,
			script,
			redosSuspected: isPotentialBacktrackingRegex(script.findRegex),
		});
	}
}

export function parseQuickReplyFile(
	path: string,
	text: string,
	fallbackName: string,
): ScannedQuickReplySetEntry | null {
	const parsed: unknown = JSON.parse(text);
	if (!isJsonObject(parsed)) return null;
	const rawList = Array.isArray(parsed.qrList)
		? parsed.qrList
		: Array.isArray(parsed.items)
			? parsed.items
			: null;
	if (rawList === null) return null;
	const items = rawList
		.filter(isJsonObject)
		.map((item, idx) => ({
			...(typeof item.id === "string" && item.id.trim()
				? { id: item.id.trim() }
				: {}),
			label:
				(typeof item.label === "string" && item.label.trim()) ||
				(typeof item.title === "string" && item.title.trim()) ||
				`快捷指令 ${idx + 1}`,
			message: typeof item.message === "string" ? item.message : "",
			...(typeof item.title === "string" ? { title: item.title } : {}),
			...(typeof item.preventAutoExecute === "boolean"
				? { preventAutoExecute: item.preventAutoExecute }
				: {}),
			order: idx,
		}))
		.filter((i) => i.message.length > 0);
	const name =
		(typeof parsed.name === "string" && parsed.name.trim()) || fallbackName;
	return { path, name, items };
}

export class StArchiveSecurityError extends Error {
	readonly code = "archive_security_violation" as const;
	constructor(message: string) {
		super(message);
		this.name = "StArchiveSecurityError";
	}
}

export interface UnzipArchiveCapOptions {
	readonly maxEntries?: number;
	readonly maxEntryBytes?: number;
	readonly maxTotalBytes?: number;
}

/** 流式、限额、防 Zip-Slip 的 ZIP 解压工具（用于 ST/TauriTavern 整包归档）。 */
export function unzipStArchiveSafely(
	zipBytes: Uint8Array,
	options: UnzipArchiveCapOptions = {},
): Map<string, Uint8Array> {
	const maxEntries = options.maxEntries ?? DEFAULT_ST_ARCHIVE_MAX_ENTRIES;
	const maxEntryBytes =
		options.maxEntryBytes ?? DEFAULT_ST_ARCHIVE_MAX_ENTRY_BYTES;
	const maxTotalBytes =
		options.maxTotalBytes ?? DEFAULT_ST_ARCHIVE_MAX_TOTAL_BYTES;

	if (zipBytes.length < 4 || zipBytes[0] !== 0x50 || zipBytes[1] !== 0x4b) {
		throw new StArchiveSecurityError("归档文件不是有效的 ZIP 格式");
	}

	const files = new Map<string, Uint8Array>();
	let entryCount = 0;
	let totalBytes = 0;
	let fatalError: Error | null = null;

	const unzip = new Unzip();
	unzip.register(UnzipInflate);
	unzip.register(UnzipPassThrough);
	unzip.onfile = (file) => {
		if (fatalError !== null) return;
		const rawName = file.name;
		if (rawName.endsWith("/")) return;
		if (
			rawName.includes("..") ||
			rawName.includes("\\") ||
			rawName.startsWith("/") ||
			/^[a-zA-Z]:/.test(rawName) ||
			rawName.includes("\0")
		) {
			fatalError = new StArchiveSecurityError(
				`检测到非法归档路径（Zip-Slip 拦截）：${rawName}`,
			);
			return;
		}
		let safePath: string;
		try {
			safePath = assertSafeArchiveEntryPath(rawName);
		} catch (error) {
			fatalError = new StArchiveSecurityError(
				error instanceof Error ? error.message : `非法归档路径：${rawName}`,
			);
			return;
		}
		entryCount += 1;
		if (entryCount > maxEntries) {
			fatalError = new StArchiveSecurityError(
				`归档条目数量超过上限（${maxEntries}）`,
			);
			return;
		}
		if (files.has(safePath)) {
			fatalError = new StArchiveSecurityError(`归档包含重复路径：${safePath}`);
			return;
		}
		const chunks: Uint8Array[] = [];
		let entryBytes = 0;
		file.ondata = (err, data, final) => {
			if (fatalError !== null) return;
			if (err) {
				fatalError = new Error(`解压条目 ${safePath} 失败：${err.message}`);
				return;
			}
			entryBytes += data.byteLength;
			totalBytes += data.byteLength;
			if (entryBytes > maxEntryBytes) {
				fatalError = new StArchiveSecurityError(
					`归档条目 ${safePath} 解压后超过 ${maxEntryBytes} 字节上限`,
				);
				return;
			}
			if (totalBytes > maxTotalBytes) {
				fatalError = new StArchiveSecurityError(
					`归档总解压体积超过 ${maxTotalBytes} 字节上限`,
				);
				return;
			}
			chunks.push(data);
			if (final) {
				const out = new Uint8Array(entryBytes);
				let offset = 0;
				for (const chunk of chunks) {
					out.set(chunk, offset);
					offset += chunk.byteLength;
				}
				files.set(safePath, out);
			}
		};
		file.start();
	};

	const chunkSize = 64 * 1024;
	for (let offset = 0; offset < zipBytes.length; offset += chunkSize) {
		const end = Math.min(zipBytes.length, offset + chunkSize);
		unzip.push(zipBytes.subarray(offset, end), end === zipBytes.length);
		if (fatalError !== null) throw fatalError;
	}
	if (fatalError !== null) throw fatalError;
	return files;
}
