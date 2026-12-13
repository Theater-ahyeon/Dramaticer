import type { BackupMode } from "@dramaticer/protocol";
import { api } from "../api";
import { HttpTransport, queryText, storyPath } from "../api/http";

export interface NativeDownloadBridge {
	readonly saveBase64?: (
		fileName: string,
		mimeType: string,
		dataUrlOrBase64: string,
	) => void;
	readonly downloadUrl?: (url: string, filename: string) => void;
}

declare global {
	interface Window {
		DramaticerDownload?: NativeDownloadBridge;
	}
}

export type StoryExportFileFormat = "txt" | "md-zip" | "epub";
export type StoryExportCardFormat = "png" | "charx";

export interface StoryExportFileOptions {
	/** 可选指定导出至某分支楼层；省略时导出当前主线 head。 */
	readonly nodeId?: string;
	/** 是否包含玩家楼层（默认 true）。 */
	readonly includeUser?: boolean;
	/** 服务端未返回文件名时的回退主干名称。 */
	readonly fallbackTitle?: string;
	readonly signal?: AbortSignal;
}

const exportTransport = new HttpTransport();

/**
 * 检测到 Android 原生桥 `window.DramaticerDownload?.downloadUrl` 时，
 * 直接交由原生流式落盘（保留 Cookie，避免大文件经 Base64 跨 JNI 引发 OOM）。
 */
export function tryNativeDownloadUrl(
	pathOrUrl: string,
	filename: string,
	baseUrl = "",
): boolean {
	if (typeof window === "undefined") return false;
	const bridge = window.DramaticerDownload;
	if (typeof bridge?.downloadUrl !== "function") return false;
	const rawUrl = `${baseUrl}${pathOrUrl}`;
	let resolved = rawUrl;
	const href = window.location?.href;
	if (typeof href === "string" && href.length > 0) {
		try {
			resolved = new URL(rawUrl, href).href;
		} catch {
			resolved = rawUrl;
		}
	}
	bridge.downloadUrl(resolved, filename);
	return true;
}

export async function exportBackupFile(mode: BackupMode): Promise<void> {
	const fallbackName =
		mode === "full" ? "dramaticer-backup-full.zip" : "dramaticer-backup.sqlite";
	const query = new URLSearchParams({ mode });
	if (
		tryNativeDownloadUrl(
			`/api/backup${queryText(query)}`,
			fallbackName,
			exportTransport.baseUrl,
		)
	) {
		return;
	}
	const downloaded = await api.downloadBackup(mode);
	downloadBinaryFile(
		downloaded.filename ?? fallbackName,
		downloaded.bytes,
		mode === "full" ? "application/zip" : "application/octet-stream",
	);
}

export function downloadTextFile(
	fileName: string,
	content: string,
	mimeType: string,
): void {
	const url = URL.createObjectURL(new Blob([content], { type: mimeType }));
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	link.rel = "noopener";
	document.body.appendChild(link);
	link.click();
	link.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function downloadBinaryFile(
	fileName: string,
	bytes: Uint8Array,
	mimeType: string,
): void {
	const url = URL.createObjectURL(
		new Blob([new Uint8Array(bytes)], { type: mimeType }),
	);
	const link = document.createElement("a");
	link.href = url;
	link.download = fileName;
	link.rel = "noopener";
	document.body.appendChild(link);
	link.click();
	link.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function exportStoryBookFile(storyId: string): Promise<void> {
	const book = await api.exportBook(storyId);
	downloadTextFile(book.fileName, book.markdown, "text/markdown;charset=utf-8");
}

export async function exportStoryChatFile(storyId: string): Promise<void> {
	const chat = await api.exportChat(storyId);
	downloadTextFile(
		chat.fileName,
		chat.content,
		"application/x-ndjson;charset=utf-8",
	);
}

export async function exportStoryPackFile(
	storyId: string,
	fallbackTitle?: string,
): Promise<void> {
	const safeFallback = `${(fallbackTitle ?? storyId).replace(/[^\w\u4e00-\u9fff.-]+/g, "_")}.dramaticer.zip`;
	if (
		tryNativeDownloadUrl(
			`${storyPath(storyId)}/export-pack`,
			safeFallback,
			exportTransport.baseUrl,
		)
	) {
		return;
	}
	const downloaded = await api.exportStoryPack(storyId);
	downloadBinaryFile(
		downloaded.filename ?? safeFallback,
		downloaded.bytes,
		"application/zip",
	);
}

function formatMeta(format: StoryExportFileFormat): {
	readonly ext: string;
	readonly mimeType: string;
} {
	switch (format) {
		case "txt":
			return { ext: ".txt", mimeType: "text/plain;charset=utf-8" };
		case "md-zip":
			return { ext: ".md.zip", mimeType: "application/zip" };
		case "epub":
			return { ext: ".epub", mimeType: "application/epub+zip" };
	}
}

/** 从服务端按指定阅读格式导出并触发浏览器下载（支持 TXT / 图文 Markdown ZIP / EPUB 3.0）。 */
export async function exportStoryFile(
	storyId: string,
	format: StoryExportFileFormat,
	options: StoryExportFileOptions = {},
	transport: HttpTransport = exportTransport,
): Promise<void> {
	const query = new URLSearchParams({ format });
	if (options.nodeId !== undefined && options.nodeId.trim().length > 0) {
		query.set("nodeId", options.nodeId.trim());
	}
	if (options.includeUser === false) {
		query.set("includeUser", "false");
	}
	const meta = formatMeta(format);
	const safeStem = (options.fallbackTitle ?? storyId).replace(
		/[^\w\u4e00-\u9fff.-]+/g,
		"_",
	);
	const exportPath = `${storyPath(storyId)}/export-file${queryText(query)}`;
	if (
		tryNativeDownloadUrl(
			exportPath,
			`${safeStem}${meta.ext}`,
			transport.baseUrl,
		)
	) {
		return;
	}
	const downloaded = await transport.downloadBinary(exportPath, options.signal);
	downloadBinaryFile(
		downloaded.filename ?? `${safeStem}${meta.ext}`,
		downloaded.bytes,
		meta.mimeType,
	);
}

export async function exportStoryTxtFile(
	storyId: string,
	options?: StoryExportFileOptions,
): Promise<void> {
	await exportStoryFile(storyId, "txt", options);
}

export async function exportStoryMdZipFile(
	storyId: string,
	options?: StoryExportFileOptions,
): Promise<void> {
	await exportStoryFile(storyId, "md-zip", options);
}

export async function exportStoryEpubFile(
	storyId: string,
	options?: StoryExportFileOptions,
): Promise<void> {
	await exportStoryFile(storyId, "epub", options);
}

function cardFormatMeta(format: StoryExportCardFormat): {
	readonly ext: string;
	readonly mimeType: string;
} {
	return format === "charx"
		? { ext: ".charx", mimeType: "application/zip" }
		: { ext: ".png", mimeType: "image/png" };
}

/** 从服务端导出故事为标准角色卡（`.png` 或 `.charx`），兼容 Android 原生下载桥。 */
export async function exportStoryCardFile(
	storyId: string,
	format: StoryExportCardFormat,
	options: {
		readonly fallbackTitle?: string;
		readonly signal?: AbortSignal;
	} = {},
	transport: HttpTransport = exportTransport,
): Promise<void> {
	const query = new URLSearchParams({ format });
	const meta = cardFormatMeta(format);
	const stem = sanitizeExportFileStem(
		options.fallbackTitle ?? storyId,
		"character",
	);
	const exportPath = `${storyPath(storyId)}/export-card${queryText(query)}`;
	if (
		tryNativeDownloadUrl(exportPath, `${stem}${meta.ext}`, transport.baseUrl)
	) {
		return;
	}
	const downloaded =
		transport === exportTransport
			? await api.exportStoryCard(storyId, format, options.signal)
			: await transport.downloadBinary(exportPath, options.signal);
	downloadBinaryFile(
		downloaded.filename ?? `${stem}${meta.ext}`,
		downloaded.bytes,
		meta.mimeType,
	);
}

/** 从创世工坊会话导出标准角色卡（`.png` 或 `.charx`），兼容 Android 原生下载桥。 */
export async function exportWorldsmithCardFile(
	sessionId: string,
	format: StoryExportCardFormat,
	options: {
		readonly fallbackTitle?: string;
		readonly signal?: AbortSignal;
	} = {},
	transport: HttpTransport = exportTransport,
): Promise<void> {
	const query = new URLSearchParams({ format });
	const meta = cardFormatMeta(format);
	const stem = sanitizeExportFileStem(
		options.fallbackTitle ?? "worldsmith",
		"worldsmith",
	);
	const exportPath = `/api/worldsmith/sessions/${encodeURIComponent(sessionId)}/export-card${queryText(query)}`;
	if (
		tryNativeDownloadUrl(exportPath, `${stem}${meta.ext}`, transport.baseUrl)
	) {
		return;
	}
	const downloaded = await transport.downloadBinary(exportPath, options.signal);
	downloadBinaryFile(
		downloaded.filename ?? `${stem}${meta.ext}`,
		downloaded.bytes,
		meta.mimeType,
	);
}

/** 导出故事记忆百科为 Obsidian 友好 Markdown 目录 ZIP 并触发浏览器下载。 */
export async function exportStoryWikiZipFile(
	storyId: string,
	options: {
		readonly nodeId?: string;
		readonly fallbackTitle?: string;
		readonly signal?: AbortSignal;
	} = {},
	transport: HttpTransport = exportTransport,
): Promise<void> {
	const query = new URLSearchParams();
	if (options.nodeId !== undefined && options.nodeId.trim().length > 0) {
		query.set("nodeId", options.nodeId.trim());
	}
	const safeStem = (options.fallbackTitle ?? storyId).replace(
		/[^\w\u4e00-\u9fff.-]+/g,
		"_",
	);
	const wikiPath = `${storyPath(storyId)}/export/wiki-zip${queryText(query)}`;
	if (
		tryNativeDownloadUrl(
			wikiPath,
			`${safeStem}-wiki-obsidian.zip`,
			transport.baseUrl,
		)
	) {
		return;
	}
	const downloaded = await transport.downloadBinary(wikiPath, options.signal);
	downloadBinaryFile(
		downloaded.filename ?? `${safeStem}-wiki-obsidian.zip`,
		downloaded.bytes,
		"application/zip",
	);
}

export interface ExportableLoreEntry {
	readonly id: string;
	readonly name: string;
	readonly content: string;
	readonly constant: boolean;
	readonly keywords: readonly string[];
	readonly disabled: boolean;
}

/** 规范化导出文件名主干，剔除跨平台非法字符并保留中文与常见标识。 */
export function sanitizeExportFileStem(raw: string, fallback: string): string {
	const noControl = Array.from(raw.trim(), (ch) =>
		(ch.codePointAt(0) ?? 0) < 32 ? "_" : ch,
	).join("");
	const cleaned = noControl
		.replace(/[\\/:*?"<>|]+/g, "_")
		.replace(/^_+|_+$/g, "");
	return cleaned.length > 0 ? cleaned : fallback;
}

/**
 * 将故事设定条目序列化为标准可复用世界书 JSON（纯前端拼装，不侵入 core）。
 * 与标准世界书条目结构对齐，可直接再导入本应用或兼容工具。
 */
export function buildWorldbookJson(
	entries: readonly ExportableLoreEntry[],
): string {
	const record: Record<string, Record<string, unknown>> = {};
	entries.forEach((entry, index) => {
		record[String(index)] = {
			uid: index,
			key: [...entry.keywords],
			keysecondary: [],
			comment: entry.name,
			content: entry.content,
			constant: entry.constant,
			selective: false,
			selectiveLogic: 0,
			order: 100,
			position: 0,
			disable: entry.disabled,
			probability: 100,
			useProbability: true,
			depth: 4,
			displayIndex: index,
		};
	});
	return JSON.stringify({ entries: record }, null, 2);
}

/** 导出当前故事设定条目为标准世界书 JSON 文件。 */
export function exportStoryLoreFile(
	title: string,
	entries: readonly ExportableLoreEntry[],
): void {
	const stem = sanitizeExportFileStem(title, "story");
	downloadTextFile(
		`${stem}-lore.json`,
		buildWorldbookJson(entries),
		"application/json;charset=utf-8",
	);
}

/** 导出脱敏故事模板包（`.dramaticer-template.zip` 或 JSON，走 `GET /api/stories/:id/export/template`）。 */
export async function exportStoryTemplateFile(
	storyId: string,
	options: {
		readonly format?: "zip" | "json";
		readonly includeOpening?: boolean;
		readonly fallbackTitle?: string;
		readonly signal?: AbortSignal;
	} = {},
	transport: HttpTransport = exportTransport,
): Promise<void> {
	const format = options.format ?? "zip";
	const query = new URLSearchParams({ format });
	if (options.includeOpening === false) {
		query.set("includeOpening", "false");
	}
	const stem = sanitizeExportFileStem(
		options.fallbackTitle ?? storyId,
		"story",
	);
	const ext =
		format === "zip" ? ".dramaticer-template.zip" : ".dramaticer-template.json";
	const mimeType =
		format === "zip" ? "application/zip" : "application/json;charset=utf-8";
	const exportPath = `${storyPath(storyId)}/export/template${queryText(query)}`;
	if (tryNativeDownloadUrl(exportPath, `${stem}${ext}`, transport.baseUrl)) {
		return;
	}
	const downloaded = await transport.downloadBinary(exportPath, options.signal);
	downloadBinaryFile(
		downloaded.filename ?? `${stem}${ext}`,
		downloaded.bytes,
		mimeType,
	);
}

/** 导出轻量事实表热备 ZIP（走 `GET /api/backup/light`）。 */
export async function exportLightHotBackupFile(
	options: { readonly signal?: AbortSignal } = {},
	transport: HttpTransport = exportTransport,
): Promise<void> {
	const fallbackName = "dramaticer-light-facts.zip";
	const path = "/api/backup/light";
	if (tryNativeDownloadUrl(path, fallbackName, transport.baseUrl)) {
		return;
	}
	const downloaded = await transport.downloadBinary(path, options.signal);
	downloadBinaryFile(
		downloaded.filename ?? fallbackName,
		downloaded.bytes,
		"application/zip",
	);
}

/** 导出脱敏诊断包 JSON（走 `GET /api/diagnostics/bundle?download=1`）。 */
export async function exportDiagnosticsBundleFile(
	options: { readonly signal?: AbortSignal } = {},
	transport: HttpTransport = exportTransport,
): Promise<void> {
	const fallbackName = "dramaticer-diagnostics-bundle.json";
	const path = "/api/diagnostics/bundle?download=1";
	if (tryNativeDownloadUrl(path, fallbackName, transport.baseUrl)) {
		return;
	}
	const downloaded = await transport.downloadBinary(path, options.signal);
	downloadBinaryFile(
		downloaded.filename ?? fallbackName,
		downloaded.bytes,
		"application/json;charset=utf-8",
	);
}
