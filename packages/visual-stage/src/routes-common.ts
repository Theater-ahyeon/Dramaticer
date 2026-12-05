import { realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
	type HostExtensions,
	type Story,
	type StoryStore,
	type TimelineNode,
	isJsonObject,
	readStoryPluginScopeState,
} from "@dramaticer/core";
import {
	type ApiErrorCode,
	DEFAULT_IMAGE_CONFIG,
	type ImageConfig,
	type NodeImage,
	type NodeImageRecord,
} from "@dramaticer/protocol";
import {
	type ImagesConfig,
	emptyImagesConfig,
	loadImagesConfig,
} from "./config.js";
import { assertImageConfig } from "./domain-config.js";
import { VISUAL_STAGE_PLUGIN_ID } from "./types.js";

export class VisualStageHttpError extends Error {
	readonly status: number;
	readonly code: ApiErrorCode;
	readonly details: unknown;

	constructor(
		status: number,
		code: ApiErrorCode,
		message: string,
		details?: unknown,
	) {
		super(message);
		this.name = "HttpError";
		this.status = status;
		this.code = code;
		this.details = details;
	}
}

export interface VisualStageSchedulerPort {
	schedule(storyId: string): void;
}

export interface VisualStageRouteContext {
	readonly store: StoryStore;
	readonly maxJsonBodyBytes: number;
	readonly imagesConfig: ImagesConfig;
	readonly imagesPath: string | null;
	readonly imagesEnv: Readonly<Record<string, string | undefined>>;
	readonly imagesMediaDir: string;
	readonly extensions: HostExtensions<StoryStore>;
	readonly scheduler?: VisualStageSchedulerPort | null;
	readonly ttsEnv?: Readonly<Record<string, string | undefined>>;
	readonly ttsFetch?: typeof fetch;
	readonly serverPort?: number | (() => number | undefined);
}

export function resolveRouteServerPort(
	ctx: VisualStageRouteContext,
): number | undefined {
	if (typeof ctx.serverPort === "function") return ctx.serverPort();
	return ctx.serverPort;
}

export function requireVisualStageEnabled(
	store: StoryStore,
	storyId: string,
): void {
	requireStory(store, storyId);
	const scope = readStoryPluginScopeState(store, storyId);
	if (scope.resolved.switches[VISUAL_STAGE_PLUGIN_ID] !== true) {
		throw new VisualStageHttpError(
			409,
			"conflict",
			"本故事未启用视觉舞台插件（native.visual-stage）",
			{ pluginId: VISUAL_STAGE_PLUGIN_ID },
		);
	}
}

export const IMAGE_MEDIA_TYPES: Readonly<Record<string, true>> = {
	"image/png": true,
	"image/jpeg": true,
	"image/webp": true,
};

export function sendJson(
	res: ServerResponse,
	status: number,
	body: unknown,
	headers: Readonly<Record<string, string>> = {},
): void {
	const payload = JSON.stringify(body);
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(payload),
		"X-Content-Type-Options": "nosniff",
		...headers,
	});
	res.end(payload);
}

export function sendEmpty(
	res: ServerResponse,
	status: number,
	headers: Readonly<Record<string, string>> = {},
): void {
	res.writeHead(status, headers);
	res.end();
}

export function fieldError(
	path: string,
	message: string,
): VisualStageHttpError {
	return new VisualStageHttpError(400, "bad_request", message, { path });
}

export function toBadRequest(
	error: unknown,
	defaultPath?: string,
): VisualStageHttpError {
	if (error instanceof VisualStageHttpError) return error;
	const message = error instanceof Error ? error.message : String(error);
	return new VisualStageHttpError(
		400,
		"bad_request",
		message,
		defaultPath === undefined ? undefined : { path: defaultPath },
	);
}

export function requireMethod(
	method: string,
	allowed: readonly string[],
): void {
	if (!allowed.includes(method)) {
		throw new VisualStageHttpError(405, "bad_request", `不支持 ${method} 请求`);
	}
}

export function requireText(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw fieldError(label, `${label} 必须是非空字符串`);
	}
	return value.trim();
}

export async function readObjectBody(
	req: IncomingMessage,
	limitBytes: number,
): Promise<Record<string, unknown>> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const buffer = Buffer.isBuffer(chunk)
			? chunk
			: Buffer.from(chunk as Uint8Array);
		size += buffer.length;
		if (size <= limitBytes) chunks.push(buffer);
	}
	if (size > limitBytes) {
		throw new VisualStageHttpError(
			413,
			"payload_too_large",
			`请求体超过 ${limitBytes} 字节上限`,
			{ limitBytes, size },
		);
	}
	if (size === 0) {
		throw new VisualStageHttpError(400, "bad_request", "请求体不能为空");
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
	} catch {
		throw new VisualStageHttpError(400, "bad_request", "请求体不是合法 JSON");
	}
	if (!isJsonObject(parsed)) {
		throw fieldError("body", "请求体必须是 JSON 对象");
	}
	return parsed;
}

export function assertKnownKeys(
	body: Record<string, unknown>,
	allowed: readonly string[],
): void {
	for (const key of Object.keys(body)) {
		if (!allowed.includes(key)) {
			throw fieldError(key, `不认识的字段：${key}`);
		}
	}
}

export function requireStory(store: StoryStore, storyId: string): Story {
	const story = store.getStory(storyId);
	if (story === null) {
		throw new VisualStageHttpError(404, "not_found", `故事不存在：${storyId}`);
	}
	return story;
}

export function requireNode(store: StoryStore, nodeId: string): TimelineNode {
	const node = store.getNode(nodeId);
	if (node === null) {
		throw new VisualStageHttpError(404, "not_found", `楼层不存在：${nodeId}`);
	}
	return node;
}

export function toNodeImage(record: NodeImageRecord): NodeImage {
	return {
		id: record.id,
		nodeId: record.nodeId,
		ordinal: record.ordinal,
		status: record.status,
		url:
			record.status === "done"
				? `/api/images/${encodeURIComponent(record.id)}/file?v=${encodeURIComponent(record.updatedAt)}`
				: null,
		width: record.width,
		height: record.height,
		error: record.error,
		insertAfterParagraph: record.insertAfterParagraph,
		title: record.title,
		prompt: record.prompt,
		negativePrompt: record.negativePrompt,
		workflowId: record.workflowId,
		seed: record.seed,
	};
}

export function readStoryImageConfigView(
	store: StoryStore,
	storyId: string,
): ImageConfig {
	const raw = store.getStorySettings(storyId).imageConfig;
	if (raw === null) return DEFAULT_IMAGE_CONFIG;
	return assertImageConfig({ ...DEFAULT_IMAGE_CONFIG, ...raw });
}

export async function loadRouteImagesConfig(
	ctx: VisualStageRouteContext,
): Promise<ImagesConfig> {
	if (ctx.imagesPath !== null) {
		return loadImagesConfig(ctx.imagesPath, ctx.imagesEnv);
	}
	return ctx.imagesConfig ?? emptyImagesConfig();
}

export function isInsideDirectory(root: string, candidate: string): boolean {
	const relativePath = relative(root, candidate);
	return (
		relativePath.length > 0 &&
		relativePath !== ".." &&
		!relativePath.startsWith(`..${sep}`) &&
		!isAbsolute(relativePath)
	);
}

export async function resolveMediaFile(
	mediaDir: string,
	fileName: string,
): Promise<string | null> {
	const target = resolve(mediaDir, fileName);
	if (!isInsideDirectory(mediaDir, target)) return null;
	let realRoot: string;
	let realTarget: string;
	try {
		realRoot = await realpath(mediaDir);
		realTarget = await realpath(target);
	} catch {
		return null;
	}
	if (!isInsideDirectory(realRoot, realTarget)) return null;
	const info = await stat(realTarget).catch(() => null);
	if (info === null || !info.isFile()) return null;
	return realTarget;
}
