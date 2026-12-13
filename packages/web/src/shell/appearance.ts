import type { MediaBlobUploadResponse } from "@dramaticer/protocol";
import { api } from "../api";

/**
 * 双轨外观运行时（Paper & Ink 默认 + 后端媒体块持久化头像/壁纸/字体 + 自定义 CSS）：
 * - 头像/壁纸/字体二进制严禁写入 `localStorage`（防配额爆掉与静默丢失），统一上传至 `/api/media/blobs` 并仅存轻量 URL 引用；
 * - 自定义 CSS 挂载到 `<style id="dramaticer-user-css">`；
 * - 检测到 `?safe_css=1` 时立即跳过并移除自定义样式，作为应急逃生舱；
 * - 任何读写与上传失败均显式上报（事件 + 回调 + 日志），绝不空 catch 静默吞错。
 */

export const USER_CSS_STYLE_ID = "dramaticer-user-css";
export const APPEARANCE_STORAGE_KEY = "dramaticer.next.appearance";
export const APPEARANCE_ERROR_EVENT = "dramaticer:appearance-error";
export const APPEARANCE_UPDATED_EVENT = "dramaticer:appearance-updated";

export type AppearanceMediaKind = "avatar" | "wallpaper" | "font";
export type AppearanceErrorPhase = "load" | "save" | "upload";

export interface AppearanceErrorEvent {
	readonly phase: AppearanceErrorPhase;
	readonly error: Error;
	readonly message: string;
}

export interface UserAppearanceConfig {
	readonly avatarDataUrl: string | null;
	readonly wallpaperDataUrl: string | null;
	readonly customFontDataUrl: string | null;
	readonly customFontName: string | null;
	readonly customCss: string;
	readonly avatarBlobId?: string | null;
	readonly wallpaperBlobId?: string | null;
	readonly customFontBlobId?: string | null;
}

export const DEFAULT_USER_APPEARANCE: UserAppearanceConfig = Object.freeze({
	avatarDataUrl: null,
	wallpaperDataUrl: null,
	customFontDataUrl: null,
	customFontName: null,
	customCss: "",
	avatarBlobId: null,
	wallpaperBlobId: null,
	customFontBlobId: null,
});

const errorListeners = new Set<(event: AppearanceErrorEvent) => void>();

export function subscribeAppearanceErrors(
	listener: (event: AppearanceErrorEvent) => void,
): () => void {
	errorListeners.add(listener);
	return () => {
		errorListeners.delete(listener);
	};
}

export function reportAppearanceError(
	err: unknown,
	phase: AppearanceErrorPhase,
): Error {
	const error = err instanceof Error ? err : new Error(String(err));
	const detail: AppearanceErrorEvent = {
		phase,
		error,
		message: error.message || `外观配置 ${phase} 失败`,
	};
	console.error(`[appearance:${phase}]`, error);
	for (const listener of errorListeners) {
		listener(detail);
	}
	if (typeof window !== "undefined" && typeof CustomEvent === "function") {
		window.dispatchEvent(
			new CustomEvent<AppearanceErrorEvent>(APPEARANCE_ERROR_EVENT, {
				detail,
			}),
		);
	}
	return error;
}

export function isInlineDataUri(value: string | null | undefined): boolean {
	return typeof value === "string" && /^data:/i.test(value.trim());
}

function sanitizePersistedUrl(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed || isInlineDataUri(trimmed)) return null;
	return trimmed;
}

function sanitizeOptionalId(value: unknown): string | null {
	return typeof value === "string" && value.trim().length > 0
		? value.trim()
		: null;
}

function normalizePersistedConfig(
	raw: Partial<UserAppearanceConfig>,
): UserAppearanceConfig {
	return {
		avatarDataUrl: sanitizePersistedUrl(raw.avatarDataUrl),
		wallpaperDataUrl: sanitizePersistedUrl(raw.wallpaperDataUrl),
		customFontDataUrl: sanitizePersistedUrl(raw.customFontDataUrl),
		customFontName:
			typeof raw.customFontName === "string" && raw.customFontName.trim()
				? raw.customFontName.trim()
				: null,
		customCss: typeof raw.customCss === "string" ? raw.customCss : "",
		avatarBlobId: sanitizeOptionalId(raw.avatarBlobId),
		wallpaperBlobId: sanitizeOptionalId(raw.wallpaperBlobId),
		customFontBlobId: sanitizeOptionalId(raw.customFontBlobId),
	};
}

export function isSafeCssMode(
	search: string = typeof window !== "undefined" ? window.location.search : "",
): boolean {
	if (!search) return false;
	const params = new URLSearchParams(
		search.startsWith("?") ? search : `?${search}`,
	);
	return params.get("safe_css") === "1";
}

export function loadUserAppearance(): UserAppearanceConfig {
	if (typeof localStorage === "undefined") return DEFAULT_USER_APPEARANCE;
	try {
		const raw = localStorage.getItem(APPEARANCE_STORAGE_KEY);
		if (!raw) return DEFAULT_USER_APPEARANCE;
		const parsed = JSON.parse(raw) as Partial<UserAppearanceConfig>;
		return normalizePersistedConfig(parsed);
	} catch (err) {
		reportAppearanceError(err, "load");
		return DEFAULT_USER_APPEARANCE;
	}
}

function inferMimeFromDataUrl(
	dataUrl: string,
	kind: AppearanceMediaKind,
	filename?: string,
): { readonly mimeType: string; readonly contentBase64: string } {
	const match = /^data:([^;,]+)?;base64,([\s\S]+)$/i.exec(dataUrl.trim());
	if (!match?.[2]) {
		throw new Error("无效的媒体数据格式，需为 base64 Data URL");
	}
	let mimeType = (match[1] ?? "").trim().toLowerCase();
	if (!mimeType || mimeType === "application/octet-stream") {
		if (kind === "font") {
			const lower = (filename ?? "").toLowerCase();
			if (lower.endsWith(".ttf")) mimeType = "font/ttf";
			else if (lower.endsWith(".otf")) mimeType = "font/otf";
			else mimeType = "font/woff2";
		} else {
			mimeType = "image/png";
		}
	}
	return { mimeType, contentBase64: match[2].trim() };
}

/** 将 Data URL 上传到后端内容寻址媒体块 `/api/media/blobs`，失败显式抛错。 */
export async function uploadDataUrlAsAppearanceMedia(
	dataUrl: string,
	kind: AppearanceMediaKind,
	filename?: string,
): Promise<MediaBlobUploadResponse> {
	const { mimeType, contentBase64 } = inferMimeFromDataUrl(
		dataUrl,
		kind,
		filename,
	);
	try {
		return await api.uploadMediaBlob({
			contentBase64,
			mimeType,
			kind,
			...(filename ? { filename } : {}),
		});
	} catch (err) {
		throw reportAppearanceError(err, "upload");
	}
}

/** 上传头像/壁纸/字体文件至后端媒体库并持久化轻量 URL 引用（零 localStorage 二进制膨胀）。 */
export async function uploadAppearanceMedia(
	file: File,
	kind: AppearanceMediaKind,
	search?: string,
): Promise<{
	readonly blobId: string;
	readonly url: string;
	readonly config: UserAppearanceConfig;
}> {
	const dataUrl = await readFileAsDataUrl(file);
	const uploaded = await uploadDataUrlAsAppearanceMedia(
		dataUrl,
		kind,
		file.name || undefined,
	);
	const patch: Partial<UserAppearanceConfig> =
		kind === "avatar"
			? { avatarDataUrl: uploaded.url, avatarBlobId: uploaded.blob.id }
			: kind === "wallpaper"
				? { wallpaperDataUrl: uploaded.url, wallpaperBlobId: uploaded.blob.id }
				: {
						customFontDataUrl: uploaded.url,
						customFontBlobId: uploaded.blob.id,
						customFontName:
							file.name.replace(/\.[^.]+$/, "") || "UserCustomFont",
					};
	const config = saveUserAppearance(patch, search);
	return { blobId: uploaded.blob.id, url: uploaded.url, config };
}

function writePersistedConfig(config: UserAppearanceConfig): void {
	if (typeof localStorage === "undefined") return;
	const safe = normalizePersistedConfig(config);
	try {
		localStorage.setItem(APPEARANCE_STORAGE_KEY, JSON.stringify(safe));
	} catch (err) {
		reportAppearanceError(err, "save");
	}
}

function scheduleLegacyDataUriUpload(
	kind: AppearanceMediaKind,
	dataUrl: string,
	filename: string | undefined,
	search?: string,
): void {
	const run = async () => {
		try {
			const uploaded = await uploadDataUrlAsAppearanceMedia(
				dataUrl,
				kind,
				filename,
			);
			const patch: Partial<UserAppearanceConfig> =
				kind === "avatar"
					? { avatarDataUrl: uploaded.url, avatarBlobId: uploaded.blob.id }
					: kind === "wallpaper"
						? {
								wallpaperDataUrl: uploaded.url,
								wallpaperBlobId: uploaded.blob.id,
							}
						: {
								customFontDataUrl: uploaded.url,
								customFontBlobId: uploaded.blob.id,
							};
			const saved = saveUserAppearance(patch, search);
			if (typeof window !== "undefined" && typeof CustomEvent === "function") {
				window.dispatchEvent(
					new CustomEvent<UserAppearanceConfig>(APPEARANCE_UPDATED_EVENT, {
						detail: saved,
					}),
				);
			}
		} catch (err) {
			reportAppearanceError(err, "upload");
		}
	};
	void run();
}

export function saveUserAppearance(
	patch: Partial<UserAppearanceConfig>,
	search?: string,
): UserAppearanceConfig {
	const current = loadUserAppearance();
	const nextApplied: UserAppearanceConfig = {
		...current,
		...patch,
	};
	// 严禁把 base64 Data URL 塞进 localStorage；若旧调用方传入 Data URL，立即异步迁往后端媒体库。
	if (isInlineDataUri(patch.avatarDataUrl)) {
		scheduleLegacyDataUriUpload(
			"avatar",
			patch.avatarDataUrl as string,
			"avatar",
			search,
		);
	}
	if (isInlineDataUri(patch.wallpaperDataUrl)) {
		scheduleLegacyDataUriUpload(
			"wallpaper",
			patch.wallpaperDataUrl as string,
			"wallpaper",
			search,
		);
	}
	if (isInlineDataUri(patch.customFontDataUrl)) {
		scheduleLegacyDataUriUpload(
			"font",
			patch.customFontDataUrl as string,
			patch.customFontName ?? "custom-font.woff2",
			search,
		);
	}
	const persisted = normalizePersistedConfig(nextApplied);
	writePersistedConfig(persisted);
	applyUserAppearance(nextApplied, search);
	return persisted;
}

export function applyUserAppearance(
	config: UserAppearanceConfig,
	search?: string,
): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	if (config.wallpaperDataUrl) {
		root.style.setProperty(
			"--next-user-wallpaper",
			`url("${config.wallpaperDataUrl.replace(/"/g, '\\"')}")`,
		);
		root.dataset.hasWallpaper = "1";
	} else {
		root.style.removeProperty("--next-user-wallpaper");
		delete root.dataset.hasWallpaper;
	}

	const existing = document.getElementById(USER_CSS_STYLE_ID);
	if (isSafeCssMode(search)) {
		existing?.remove();
		return;
	}

	const fontRule =
		config.customFontDataUrl && config.customFontName
			? `@font-face { font-family: "${config.customFontName.replace(/"/g, "")}"; src: url("${config.customFontDataUrl}"); font-display: swap; }\n.next-shell { --f-prose: "${config.customFontName.replace(/"/g, "")}", var(--f-ui); }\n`
			: "";
	const combinedCss = `${fontRule}${config.customCss}`.trim();
	if (!combinedCss) {
		existing?.remove();
		return;
	}
	const styleEl =
		existing instanceof HTMLStyleElement
			? existing
			: document.createElement("style");
	styleEl.id = USER_CSS_STYLE_ID;
	styleEl.textContent = combinedCss;
	if (!styleEl.isConnected) {
		document.head.appendChild(styleEl);
	}
}

export function readFileAsDataUrl(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			if (typeof reader.result === "string") resolve(reader.result);
			else reject(new Error("无法读取文件内容"));
		};
		reader.onerror = () => reject(new Error("文件读取失败"));
		reader.readAsDataURL(file);
	});
}
