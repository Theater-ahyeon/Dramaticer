// server 路由：各路由文件共用的参数校验、错误响应与视图转换（refactor/06 从 routes.ts 拆出）。
import type { IncomingMessage } from "node:http";
import {
	CasConflictError,
	DIRECTOR_CONFIG_KEYS,
	type HeadCasGuard,
	STORY_SETTINGS_UPDATE_KEYS,
	type Story,
	type StoryStore,
	type TimelineNode,
	isCasConflictError,
	isGlobalPluginEnabled,
	isJsonObject,
	isReplayConflictError,
} from "@dramaticer/core";
import { HttpError, readJsonBody } from "./http.js";

export function requireNode(store: StoryStore, nodeId: string): TimelineNode {
	const node = store.getNode(nodeId);
	if (node === null) {
		throw new HttpError(404, "not_found", `楼层节点不存在：${nodeId}`);
	}
	return node;
}

/** 故事级接口里的节点必须属于路径里的故事，跨故事一律按不存在处理。 */
export function requireStoryNode(
	store: StoryStore,
	storyId: string,
	nodeId: string,
): TimelineNode {
	const node = store.getNode(nodeId);
	if (node === null || node.storyId !== storyId) {
		throw new HttpError(404, "not_found", `楼层节点不存在：${nodeId}`);
	}
	return node;
}

export function queryInteger(
	url: URL,
	name: string,
	min: number,
	max: number,
): number | undefined {
	const raw = url.searchParams.get(name);
	if (raw === null) return undefined;
	if (!/^\d+$/.test(raw)) {
		throw fieldError(name, `${name} 必须是非负整数`);
	}
	const value = Number(raw);
	if (value < min || value > max) {
		throw fieldError(name, `${name} 必须在 ${min} 到 ${max} 之间`);
	}
	return value;
}

export const IMAGE_MEDIA_TYPES: Readonly<Record<string, true>> = {
	"image/png": true,
	"image/jpeg": true,
	"image/webp": true,
	"image/gif": true,
};

export function requireStory(store: StoryStore, storyId: string): Story {
	const story = store.getStory(storyId);
	if (story === null) {
		throw new HttpError(404, "not_found", `故事不存在：${storyId}`);
	}
	return story;
}

export function requireExtensionCodec<T>(
	codec: T | null | undefined,
	label: string,
	store?: StoryStore,
): T {
	if (codec === null || codec === undefined) {
		throw new HttpError(
			501,
			"not_implemented",
			`未安装支持「${label}」的内容编解码扩展`,
		);
	}
	if (
		store !== undefined &&
		!isGlobalPluginEnabled(store, "compat.st-importer")
	) {
		throw new HttpError(
			403,
			"forbidden",
			`全局插件「经典卡与预设导入」（compat.st-importer）已停用，无法使用「${label}」导入`,
		);
	}
	return codec;
}

export async function readObjectBody(
	req: IncomingMessage,
	maxJsonBodyBytes: number,
): Promise<Record<string, unknown>> {
	const body = await readJsonBody(req, maxJsonBodyBytes);
	if (!isJsonObject(body)) {
		throw fieldError("body", "请求体必须是 JSON 对象");
	}
	return body as Record<string, unknown>;
}

export function assertKnownKeys(
	object: Record<string, unknown>,
	allowed: readonly string[],
	path = "body",
): void {
	for (const key of Object.keys(object)) {
		if (!allowed.includes(key)) {
			throw fieldError(
				path === "body" ? key : `${path}.${key}`,
				`未知字段：${key}`,
			);
		}
	}
}

export function requireObject(
	value: unknown,
	path: string,
): Record<string, unknown> {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw fieldError(path, `${path} 必须是对象`);
	}
	return value as Record<string, unknown>;
}

export function requireText(value: unknown, path: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw fieldError(path, `${path} 必须是非空字符串`);
	}
	return value.trim();
}

/** 楼层原文可以带首尾空白，只要求去掉空白后不为空。 */
export function requireRawText(value: unknown, path: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw fieldError(path, `${path} 必须是非空字符串`);
	}
	return value;
}

export function fieldError(path: string, message: string): HttpError {
	return new HttpError(400, "bad_request", message, { path });
}

export function toBadRequest(error: unknown, path: string): HttpError {
	if (error instanceof HttpError) return error;
	if (isCasConflictError(error)) {
		return new HttpError(409, "conflict", error.message, error.details);
	}
	if (isReplayConflictError(error)) {
		return new HttpError(409, "conflict", error.message);
	}
	const message = error instanceof Error ? error.message : String(error);
	return fieldError(path, message);
}

export function inferSettingsPath(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	for (const key of STORY_SETTINGS_UPDATE_KEYS) {
		if (message.includes(key)) return key;
	}
	for (const key of DIRECTOR_CONFIG_KEYS) {
		if (message.includes(key)) return `directorConfig.${key}`;
	}
	return "body";
}

/** 交互桥读状态时的路径参数：JSON 数组，省略表示整个台账。 */
export function pathFromQuery(url: URL): string[] {
	const raw = url.searchParams.get("path");
	if (raw === null) return [];
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw fieldError("path", "path 必须是 JSON 数组");
	}
	if (!Array.isArray(value) || value.length === 0) {
		throw fieldError("path", "path 必须是非空数组");
	}
	return value.map((segment, index) => {
		if (typeof segment !== "string" || segment.length === 0) {
			throw fieldError(`path[${index}]`, "路径段必须是非空字符串");
		}
		return segment;
	});
}

export function pathSegments(pathname: string): string[] {
	const body = pathname.slice("/api/".length);
	if (body.length === 0) return [];
	return body.split("/").map((segment) => {
		try {
			return decodeURIComponent(segment);
		} catch {
			throw fieldError("path", "请求路径里的编码不合法");
		}
	});
}

export function requireMethod(
	method: string,
	allowed: readonly string[],
): void {
	if (!allowed.includes(method)) {
		throw new HttpError(405, "bad_request", `不支持的请求方法：${method}`);
	}
}

/** 读取可选的乐观锁字段（expectedHeadId / expectedRevision）；非法类型返回 400。 */
export function readOptionalCasGuard(
	body: Record<string, unknown>,
): HeadCasGuard | undefined {
	const hasHead = body.expectedHeadId !== undefined;
	const hasRev = body.expectedRevision !== undefined;
	if (!hasHead && !hasRev) return undefined;
	let expectedHeadId: string | null | undefined;
	if (hasHead) {
		if (body.expectedHeadId === null) {
			expectedHeadId = null;
		} else if (
			typeof body.expectedHeadId === "string" &&
			body.expectedHeadId.trim().length > 0
		) {
			expectedHeadId = body.expectedHeadId;
		} else {
			throw fieldError(
				"expectedHeadId",
				"expectedHeadId 必须是非空字符串或 null",
			);
		}
	}
	let expectedRevision: number | undefined;
	if (hasRev) {
		if (
			typeof body.expectedRevision !== "number" ||
			!Number.isInteger(body.expectedRevision) ||
			body.expectedRevision < 0
		) {
			throw fieldError("expectedRevision", "expectedRevision 必须是非负整数");
		}
		expectedRevision = body.expectedRevision;
	}
	return {
		...(hasHead ? { expectedHeadId } : {}),
		...(hasRev ? { expectedRevision } : {}),
	};
}

/** 校验头指针乐观锁（CAS），不匹配时抛出 CasConflictError（409）。 */
export function assertHeadCas(
	store: StoryStore,
	storyId: string,
	cas: HeadCasGuard,
): void {
	const current = store.getHeadState(storyId);
	const headMismatch =
		cas.expectedHeadId !== undefined &&
		cas.expectedHeadId !== current.headNodeId;
	const revisionMismatch =
		cas.expectedRevision !== undefined &&
		cas.expectedRevision !== current.headRevision;
	if (headMismatch || revisionMismatch) {
		throw new CasConflictError({
			code: "CAS_CONFLICT",
			storyId,
			...(cas.expectedHeadId === undefined
				? {}
				: { expectedHeadId: cas.expectedHeadId }),
			actualHeadId: current.headNodeId,
			...(cas.expectedRevision === undefined
				? {}
				: { expectedRevision: cas.expectedRevision }),
			actualRevision: current.headRevision,
		});
	}
}
