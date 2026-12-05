import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { extname, resolve } from "node:path";
import type {
	StageModeBackgroundActionResult,
	StageModeStateView,
} from "@dramaticer/protocol";
import {
	IMAGE_MEDIA_TYPES,
	VisualStageHttpError,
	type VisualStageRouteContext,
	assertKnownKeys,
	fieldError,
	isInsideDirectory,
	loadRouteImagesConfig,
	readObjectBody,
	readStoryImageConfigView,
	requireNode,
	requireStory,
	requireVisualStageEnabled,
	resolveMediaFile,
	sendJson,
	toBadRequest,
} from "./routes-common.js";
import { enqueueStageBackgroundTask } from "./stage-background-job.js";
import { buildStageModeStateView } from "./stage-mode.js";
import { visualStageStore } from "./visual-stage-store.js";

function readOptionalString(value: unknown, path: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string") {
		throw fieldError(path, `${path} 必须是字符串`);
	}
	return value;
}

function readNullableString(
	value: unknown,
	path: string,
): string | null | undefined {
	if (value === undefined) return undefined;
	if (value === null) return null;
	if (typeof value !== "string") {
		throw fieldError(path, `${path} 必须是字符串或 null`);
	}
	return value;
}

function mediaTypeFromExtension(filePath: string): string {
	const ext = extname(filePath).toLowerCase();
	if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
	if (ext === ".webp") return "image/webp";
	return "image/png";
}

export function handleStoryStage(
	res: ServerResponse,
	url: URL,
	ctx: VisualStageRouteContext,
	storyId: string,
): void {
	requireStory(ctx.store, storyId);
	const rawNodeId = url.searchParams.get("nodeId");
	if (rawNodeId !== null && rawNodeId.trim().length > 0) {
		const node = requireNode(ctx.store, rawNodeId.trim());
		if (node.storyId !== storyId) {
			throw new VisualStageHttpError(
				404,
				"not_found",
				`楼层不属于故事 ${storyId}：${rawNodeId}`,
			);
		}
		const view: StageModeStateView = buildStageModeStateView(
			ctx.store,
			storyId,
			{ nodeId: node.id },
		);
		sendJson(res, 200, view);
		return;
	}
	const view: StageModeStateView = buildStageModeStateView(ctx.store, storyId);
	sendJson(res, 200, view);
}

export async function handleStoryStageBackground(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): Promise<void> {
	requireVisualStageEnabled(ctx.store, storyId);
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, [
		"mode",
		"sceneKey",
		"location",
		"moodTag",
		"promptSummary",
		"mediaPath",
		"sourceNodeId",
		"workflowId",
	]);
	const mode = body.mode;
	if (mode !== "bind" && mode !== "generate") {
		throw fieldError("mode", "mode 必须是 bind 或 generate");
	}
	const sceneKey = readOptionalString(body.sceneKey, "sceneKey");
	const location = readOptionalString(body.location, "location");
	const moodTag = readOptionalString(body.moodTag, "moodTag");
	const promptSummary = readOptionalString(body.promptSummary, "promptSummary");
	const mediaPath = readNullableString(body.mediaPath, "mediaPath");
	const sourceNodeId = readNullableString(body.sourceNodeId, "sourceNodeId");
	const workflowIdOverride = readOptionalString(body.workflowId, "workflowId");

	if (typeof sourceNodeId === "string" && sourceNodeId.trim().length > 0) {
		const node = requireNode(ctx.store, sourceNodeId.trim());
		if (node.storyId !== storyId) {
			throw fieldError("sourceNodeId", "sourceNodeId 不属于当前故事");
		}
	}

	const vsStore = visualStageStore(ctx.store.extensionDb);

	if (mode === "bind") {
		if (typeof mediaPath === "string" && mediaPath.trim().length > 0) {
			const candidate = resolve(ctx.imagesMediaDir, mediaPath.trim());
			if (!isInsideDirectory(ctx.imagesMediaDir, candidate)) {
				throw fieldError("mediaPath", "媒体路径不允许超出媒体根目录");
			}
		}
		try {
			const asset = vsStore.upsertBackgroundAsset(storyId, {
				sceneKey,
				location,
				moodTag,
				promptSummary,
				mediaPath: typeof mediaPath === "string" ? mediaPath.trim() : mediaPath,
				sourceNodeId:
					typeof sourceNodeId === "string" ? sourceNodeId.trim() : sourceNodeId,
			});
			const result: StageModeBackgroundActionResult = {
				storyId,
				asset,
				jobEnqueued: false,
			};
			sendJson(res, 200, result);
			return;
		} catch (error) {
			throw toBadRequest(error, "background");
		}
	}

	const configured = readStoryImageConfigView(ctx.store, storyId);
	const workflowId = (workflowIdOverride ?? configured.workflowId).trim();
	if (workflowId.length === 0) {
		throw new VisualStageHttpError(
			409,
			"conflict",
			"请先选择可用的生图 workflow",
		);
	}
	const workflow = vsStore.getImageWorkflow(workflowId);
	if (workflow === null) {
		throw new VisualStageHttpError(
			409,
			"conflict",
			`生图 workflow 不存在：${workflowId}`,
		);
	}
	const imagesConfig = await loadRouteImagesConfig(ctx);
	if (!imagesConfig.providers.has(workflow.provider)) {
		throw new VisualStageHttpError(
			409,
			"conflict",
			`图像 provider 未配置：${workflow.provider}`,
		);
	}

	const fallbackNodeId =
		typeof sourceNodeId === "string"
			? sourceNodeId.trim()
			: sourceNodeId === null
				? null
				: (ctx.store.getHead(storyId)?.id ?? null);

	let asset = vsStore.upsertBackgroundAsset(storyId, {
		sceneKey,
		location,
		moodTag,
		promptSummary,
		sourceNodeId: fallbackNodeId,
	});
	// 补回最新位置上下文，避免请求体未传 promptSummary 时留空
	if (asset.promptSummary.length === 0 && asset.location.length > 0) {
		asset = vsStore.upsertBackgroundAsset(storyId, {
			sceneKey: asset.sceneKey,
			location: asset.location,
			moodTag: asset.moodTag,
			promptSummary: asset.moodTag
				? `${asset.location}, ${asset.moodTag}`
				: asset.location,
			sourceNodeId: asset.sourceNodeId,
		});
	}

	enqueueStageBackgroundTask(ctx.store, storyId, {
		assetId: asset.id,
		storyId,
		sceneKey: asset.sceneKey,
		location: asset.location,
		moodTag: asset.moodTag,
		promptSummary: asset.promptSummary,
		workflowId: workflow.id,
		seed: Math.floor(Math.random() * 2_000_000_000) + 1,
		requestedAt: new Date().toISOString(),
	});
	ctx.scheduler?.schedule(storyId);

	const result: StageModeBackgroundActionResult = {
		storyId,
		asset,
		jobEnqueued: true,
	};
	sendJson(res, 202, result);
}

export async function handleStoryStageBackgroundFile(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
	assetId: string,
): Promise<void> {
	requireVisualStageEnabled(ctx.store, storyId);
	const asset = visualStageStore(ctx.store.extensionDb).getBackgroundAsset(
		assetId,
	);
	if (asset === null || asset.storyId !== storyId || asset.mediaPath === null) {
		throw new VisualStageHttpError(404, "not_found", "舞台背景图不存在");
	}
	const filePath = await resolveMediaFile(ctx.imagesMediaDir, asset.mediaPath);
	if (filePath === null) {
		throw new VisualStageHttpError(404, "not_found", "舞台背景图文件不存在");
	}
	const mediaType = mediaTypeFromExtension(filePath);
	if (!IMAGE_MEDIA_TYPES[mediaType]) {
		throw new VisualStageHttpError(404, "not_found", "不支持的图片格式");
	}
	const bytes = await readFile(filePath);
	res.writeHead(200, {
		"Content-Type": mediaType,
		"Content-Length": bytes.length,
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, max-age=31536000, immutable",
	});
	res.end(bytes);
}
