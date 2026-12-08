import type { Stats } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, isAbsolute, relative, resolve, sep } from "node:path";
import {
	HttpError,
	type SupportedEncoding,
	compressBuffer,
	selectContentEncoding,
} from "./http.js";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".wasm": "application/wasm",
	".txt": "text/plain; charset=utf-8",
	".webmanifest": "application/manifest+json",
};

const HTML_CONTENT_TYPE = "text/html; charset=utf-8";
const DEFAULT_CONTENT_TYPE = "application/octet-stream";

const COMPRESSIBLE_EXTS: ReadonlySet<string> = new Set([
	".html",
	".js",
	".mjs",
	".css",
	".json",
	".map",
	".svg",
	".txt",
	".webmanifest",
	".wasm",
]);
const STATIC_COMPRESS_MIN_BYTES = 1_024;
const STATIC_CACHE_MAX_ENTRIES = 64;
const compressedStaticCache = new Map<string, Buffer>();

export interface StaticFile {
	readonly path: string;
	readonly contentType: string;
	readonly immutable?: boolean;
}

/**
 * 把 URL 路径映射到 web 构建目录里的文件。找不到文件时回退到 index.html，
 * 交给前端路由处理；越界路径与逃出目录的符号链接一律拒绝。
 */
export async function resolveStaticFile(
	webRoot: string,
	pathname: string,
): Promise<StaticFile | null> {
	const segments = decodePath(pathname)
		.split("/")
		.filter((segment) => segment.length > 0);
	if (segments.some((segment) => segment === "..")) {
		throw new HttpError(403, "forbidden", "路径不允许包含上级目录");
	}
	const root = await realpathOrNull(resolve(webRoot));
	if (root === null) return null;
	const target = resolve(root, segments.join("/") || "index.html");
	if (!isInside(root, target)) {
		throw new HttpError(403, "forbidden", "路径越界");
	}
	const file = await resolveFile(root, target);
	if (file !== null) {
		const isHashedAsset = segments[0] === "assets" && segments.length >= 2;
		return {
			path: file,
			contentType:
				CONTENT_TYPES[extname(file).toLowerCase()] ?? DEFAULT_CONTENT_TYPE,
			immutable: isHashedAsset,
		};
	}
	const fallback = await resolveFile(root, resolve(root, "index.html"));
	return fallback === null
		? null
		: { path: fallback, contentType: HTML_CONTENT_TYPE, immutable: false };
}

export async function serveStaticFile(
	res: ServerResponse,
	file: StaticFile,
	headOnly: boolean,
	req?: IncomingMessage,
): Promise<void> {
	const info = await stat(file.path);
	const etag = `W/"${info.size}-${Math.trunc(info.mtimeMs)}"`;
	const cacheControl = file.immutable
		? "public, max-age=31536000, immutable"
		: "no-cache";
	const ifNoneMatch = req?.headers?.["if-none-match"];
	if (
		typeof ifNoneMatch === "string" &&
		ifNoneMatch
			.split(",")
			.some((token) => token.trim() === etag || token.trim() === "*")
	) {
		res.writeHead(304, {
			ETag: etag,
			"Cache-Control": cacheControl,
			"X-Content-Type-Options": "nosniff",
			Vary: "Accept-Encoding",
		});
		res.end();
		return;
	}
	const ext = extname(file.path).toLowerCase();
	const encoding: SupportedEncoding =
		COMPRESSIBLE_EXTS.has(ext) && info.size >= STATIC_COMPRESS_MIN_BYTES
			? selectContentEncoding(req?.headers?.["accept-encoding"])
			: null;
	let payload: Buffer;
	if (encoding !== null) {
		const cacheKey = `${file.path}\u0000${info.size}\u0000${Math.trunc(info.mtimeMs)}\u0000${encoding}`;
		const cached = compressedStaticCache.get(cacheKey);
		if (cached !== undefined) {
			payload = cached;
		} else {
			const raw = await readFile(file.path);
			payload = compressBuffer(raw, encoding);
			if (compressedStaticCache.size >= STATIC_CACHE_MAX_ENTRIES) {
				const oldest = compressedStaticCache.keys().next().value;
				if (oldest !== undefined) compressedStaticCache.delete(oldest);
			}
			compressedStaticCache.set(cacheKey, payload);
		}
	} else {
		payload = await readFile(file.path);
	}
	const headers: Record<string, string | number> = {
		"Content-Type": file.contentType,
		"Content-Length": payload.length,
		ETag: etag,
		"Cache-Control": cacheControl,
		"X-Content-Type-Options": "nosniff",
		Vary: "Accept-Encoding",
	};
	if (encoding !== null) {
		headers["Content-Encoding"] = encoding;
	}
	res.writeHead(200, headers);
	res.end(headOnly ? undefined : payload);
}

function decodePath(pathname: string): string {
	let decoded: string;
	try {
		decoded = decodeURIComponent(pathname);
	} catch {
		throw new HttpError(400, "bad_request", "路径编码不合法");
	}
	if (decoded.includes("\0") || decoded.includes("\\")) {
		throw new HttpError(403, "forbidden", "路径不合法");
	}
	return decoded;
}

async function resolveFile(
	root: string,
	target: string,
): Promise<string | null> {
	const real = await realpathOrNull(target);
	if (real === null) return null;
	if (!isInside(root, real)) {
		throw new HttpError(403, "forbidden", "路径越界");
	}
	const stats = await statOrNull(real);
	if (stats === null) return null;
	if (!stats.isDirectory()) return real;
	const index = await realpathOrNull(resolve(real, "index.html"));
	if (index === null) return null;
	if (!isInside(root, index)) {
		throw new HttpError(403, "forbidden", "路径越界");
	}
	return index;
}

async function realpathOrNull(target: string): Promise<string | null> {
	try {
		return await realpath(target);
	} catch (error) {
		if (isMissingPathError(error)) return null;
		throw error;
	}
}

async function statOrNull(target: string): Promise<Stats | null> {
	try {
		return await stat(target);
	} catch (error) {
		if (isMissingPathError(error)) return null;
		throw error;
	}
}

function isMissingPathError(error: unknown): boolean {
	const code = (error as NodeJS.ErrnoException).code;
	return code === "ENOENT" || code === "ENOTDIR";
}

function isInside(root: string, candidate: string): boolean {
	const rel = relative(root, candidate);
	return (
		rel === "" ||
		(!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel))
	);
}
