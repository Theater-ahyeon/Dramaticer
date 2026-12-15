// server 路由：故事封面、角色立绘与内容寻址媒体块（含 ETag 304 与零依赖 `?w=` 缩略图）。
import type { IncomingMessage, ServerResponse } from "node:http";
import { renderCoverPlaceholder } from "./cover-placeholder.js";
import { HttpError } from "./http.js";
import {
	computeStrongEtag,
	matchesIfNoneMatch,
	parseThumbnailWidth,
	resolveThumbnailMedia,
	sha256Hex,
} from "./media-thumbnail.js";
import { requireMethod, requireStory } from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";
import { readStoryMediaFile } from "./story-media.js";

const REVALIDATE_CACHE_CONTROL = "private, max-age=0, must-revalidate";
const IMMUTABLE_BLOB_CACHE_CONTROL = "public, max-age=31536000, immutable";

/** 分发内容寻址媒体块路由：`/api/media/blobs/:id`。 */
export async function handleMediaBlobRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	parts: readonly string[],
): Promise<boolean> {
	if (
		parts[0] !== "media" ||
		parts[1] !== "blobs" ||
		parts[2] === undefined ||
		parts.length !== 3
	) {
		return false;
	}
	requireMethod(method, ["GET", "HEAD"]);
	await handleMediaBlob(req, res, url, options, parts[2]);
	return true;
}

/** 分发故事级封面与立绘路由：`/api/stories/:id/{media/cover,cover,media/portrait/:name,portrait/:name}`。 */
export async function handleStoryMediaRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
): Promise<boolean> {
	const third = parts[2];
	if (
		(third === "cover" && parts.length === 3) ||
		(third === "media" && parts.length === 4 && parts[3] === "cover")
	) {
		requireMethod(method, ["GET", "HEAD"]);
		await handleStoryCover(req, res, url, options, storyId);
		return true;
	}
	const portraitName =
		third === "portrait" && parts.length === 4
			? parts[3]
			: third === "media" && parts.length === 5 && parts[3] === "portrait"
				? parts[4]
				: undefined;
	if (portraitName !== undefined) {
		requireMethod(method, ["GET", "HEAD"]);
		await handleStoryPortrait(req, res, url, options, storyId, portraitName);
		return true;
	}
	return false;
}

/** 封面：有导入的卡面图时返回（支持 `?w=` 缩略图与 ETag 304），否则按标题生成 2:3 占位图。 */
export async function handleStoryCover(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	// 归档故事仍会出现在书架「归档」筛选里（routes-stories.ts:200），其封面不得 404。
	const story =
		options.store.getStory(storyId) ??
		options.store
			.listStories({ archived: "archived" })
			.find((item) => item.id === storyId) ??
		requireStory(options.store, storyId);
	const record = options.store.getStoryMedia(storyId, "cover", "cover");
	if (record !== null) {
		const media = await readStoryMediaFile(options.imagesMediaDir, record);
		if (media !== null) {
			await sendMediaResponse({
				req,
				res,
				url,
				sourceBytes: media.bytes,
				sourceMediaType: media.mediaType,
				sourceSha256: sha256Hex(media.bytes),
				cacheControl: REVALIDATE_CACHE_CONTROL,
				cacheRootDir: options.imagesMediaDir,
			});
			return;
		}
	}
	const placeholder = Buffer.from(renderCoverPlaceholder(story.title), "utf8");
	await sendMediaResponse({
		req,
		res,
		url,
		sourceBytes: placeholder,
		sourceMediaType: "image/svg+xml; charset=utf-8",
		sourceSha256: sha256Hex(placeholder),
		cacheControl: REVALIDATE_CACHE_CONTROL,
		cacheRootDir: options.imagesMediaDir,
	});
}

/** 人物立绘；没有导入过这个人物时返回 404，前端不显示图片。 */
export async function handleStoryPortrait(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	options: ApiRouteOptions,
	storyId: string,
	name: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const record = options.store.getStoryMedia(storyId, "portrait", name);
	const media =
		record === null
			? null
			: await readStoryMediaFile(options.imagesMediaDir, record);
	if (media === null) {
		throw new HttpError(404, "not_found", "人物立绘不存在");
	}
	await sendMediaResponse({
		req,
		res,
		url,
		sourceBytes: media.bytes,
		sourceMediaType: media.mediaType,
		sourceSha256: sha256Hex(media.bytes),
		cacheControl: REVALIDATE_CACHE_CONTROL,
		cacheRootDir: options.imagesMediaDir,
	});
}

/** 内容寻址媒体块只读路由：`GET /api/media/blobs/:id`（不可变长期缓存 + ETag 304 + SVG/HTML 沙箱隔离）。 */
export async function handleMediaBlob(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	options: ApiRouteOptions,
	blobId: string,
): Promise<void> {
	const record = options.store.getMediaBlob(blobId);
	if (record === null) {
		throw new HttpError(404, "not_found", "媒体资源不存在");
	}
	const width = parseThumbnailWidth(url);
	const etag = computeStrongEtag(record.sha256, width);
	if (matchesIfNoneMatch(req.headers["if-none-match"], etag)) {
		writeNotModified(res, {
			etag,
			cacheControl: IMMUTABLE_BLOB_CACHE_CONTROL,
			mediaType: record.mimeType,
			varyAccept: width !== null,
		});
		return;
	}
	let rawBytes: Uint8Array;
	try {
		rawBytes = options.store.readMediaBlobContent(blobId);
	} catch {
		throw new HttpError(404, "not_found", "媒体文件不存在");
	}
	await sendMediaResponse({
		req,
		res,
		url,
		sourceBytes: Buffer.from(rawBytes),
		sourceMediaType: record.mimeType,
		sourceSha256: record.sha256,
		cacheControl: IMMUTABLE_BLOB_CACHE_CONTROL,
		cacheRootDir: options.mediaDir ?? options.imagesMediaDir,
	});
}

async function sendMediaResponse(params: {
	readonly req: IncomingMessage;
	readonly res: ServerResponse;
	readonly url: URL;
	readonly sourceBytes: Buffer;
	readonly sourceMediaType: string;
	readonly sourceSha256: string;
	readonly cacheControl: string;
	readonly cacheRootDir: string;
}): Promise<void> {
	const {
		req,
		res,
		url,
		sourceBytes,
		sourceMediaType,
		sourceSha256,
		cacheControl,
		cacheRootDir,
	} = params;
	const width = parseThumbnailWidth(url);
	const etag = computeStrongEtag(sourceSha256, width);
	if (matchesIfNoneMatch(req.headers["if-none-match"], etag)) {
		writeNotModified(res, {
			etag,
			cacheControl,
			mediaType: sourceMediaType,
			varyAccept: width !== null,
		});
		return;
	}
	let body = sourceBytes;
	let mediaType = sourceMediaType;
	let thumbStatus: "resized" | "passthrough" | null = null;
	if (width !== null) {
		const resolved = await resolveThumbnailMedia({
			cacheRootDir,
			sourceBytes,
			sourceMediaType,
			sourceSha256,
			width,
		});
		body = resolved.bytes;
		mediaType = resolved.mediaType;
		thumbStatus = resolved.status;
	}
	const headers: Record<string, string | number> = {
		"Content-Type": mediaType,
		"Content-Length": body.length,
		ETag: etag,
		"Cache-Control": cacheControl,
		"X-Content-Type-Options": "nosniff",
	};
	if (width !== null) {
		headers.Vary = "Accept";
	}
	if (thumbStatus !== null) {
		headers["X-Dramaticer-Thumbnail"] = thumbStatus;
	}
	if (requiresSandboxCsp(mediaType)) {
		headers["Content-Security-Policy"] = "sandbox";
	}
	res.writeHead(200, headers);
	res.end(req.method === "HEAD" ? undefined : body);
}

function writeNotModified(
	res: ServerResponse,
	params: {
		readonly etag: string;
		readonly cacheControl: string;
		readonly mediaType: string;
		readonly varyAccept: boolean;
	},
): void {
	const headers: Record<string, string> = {
		ETag: params.etag,
		"Cache-Control": params.cacheControl,
		"X-Content-Type-Options": "nosniff",
	};
	if (params.varyAccept) {
		headers.Vary = "Accept";
	}
	if (requiresSandboxCsp(params.mediaType)) {
		headers["Content-Security-Policy"] = "sandbox";
	}
	res.writeHead(304, headers);
	res.end();
}

function requiresSandboxCsp(mediaType: string): boolean {
	return /^image\/svg\+xml\b|^text\/html\b|^application\/xhtml\+xml\b/i.test(
		mediaType.trim(),
	);
}
