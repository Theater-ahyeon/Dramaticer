import { readFile, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type BackgroundJob,
	type JsonObject,
	readWritingEntries,
} from "@dramaticer/core";
import {
	assertImageConfig,
	enqueueIllustrateBackgroundJob,
	requestImageOrganization,
	validateImagePromptRequest,
	visualStageStore,
} from "@dramaticer/media-runtime";
import {
	EXPRESSION_PACK_MAX_BODY_BYTES,
	listStoryStageExpressions,
} from "@dramaticer/media-runtime";
import type {
	ImagePromptRequest,
	ImageProvidersView,
	NodeImage,
	NodeImageDeleteResult,
	NodeImageRecord,
	NodeImageRedrawOptions,
	NodeImagesView,
	StageExpressionImportResult,
	StageExpressionsView,
	StoryImageImportResult,
	StoryImageOrganizeResult,
	StoryImageOrganizerEntriesView,
	StoryImageOrganizerRulesView,
} from "@dramaticer/protocol";
import {
	importStoryStageExpressions,
	parseStageExpressionImportBody,
} from "./expression-import.js";
import {
	IMAGE_MEDIA_TYPES,
	VisualStageHttpError,
	type VisualStageRouteContext,
	assertKnownKeys,
	fieldError,
	loadRouteImagesConfig,
	readObjectBody,
	readStoryImageConfigView,
	requireNode,
	requireStory,
	requireText,
	resolveMediaFile,
	sendJson,
	toBadRequest,
	toNodeImage,
} from "./routes-common.js";

export async function handleImageProviders(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
): Promise<void> {
	const config = await loadRouteImagesConfig(ctx);
	const view: ImageProvidersView = {
		providers: [...config.providers.values()].map((provider) => ({
			id: provider.id,
			api: provider.api,
			baseUrl: provider.baseUrl,
			configured: true,
			timeoutMs: provider.timeoutMs,
			pollIntervalMs: provider.api === "comfyui" ? provider.pollIntervalMs : 0,
		})),
	};
	sendJson(res, 200, view);
}

export function handleStoryImageOrganizerEntries(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): void {
	requireStory(ctx.store, storyId);
	const view: StoryImageOrganizerEntriesView = {
		storyId,
		entries: readWritingEntries(ctx.store, storyId).filter(
			(entry) => entry.scope === "image_organizer",
		),
	};
	sendJson(res, 200, view);
}

export function handleStoryImageOrganizerRules(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): void {
	requireStory(ctx.store, storyId);
	const config = readStoryImageConfigView(ctx.store, storyId);
	const view: StoryImageOrganizerRulesView = {
		storyId,
		trigger: config.trigger,
		recentPromptHistory: config.recentPromptHistory,
		replacementRules: config.replacementRules,
	};
	sendJson(res, 200, view);
}

export async function handleStoryImageOrganizerRulesSave(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): Promise<void> {
	requireStory(ctx.store, storyId);
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["trigger", "recentPromptHistory", "replacementRules"]);
	const current = readStoryImageConfigView(ctx.store, storyId);
	try {
		const next = assertImageConfig({ ...current, ...body }, "画面整理配置");
		ctx.store.updateStorySettings(storyId, {
			imageConfig: JSON.parse(JSON.stringify(next)) as JsonObject,
		});
	} catch (error) {
		throw toBadRequest(error, "imageConfig");
	}
	const config = readStoryImageConfigView(ctx.store, storyId);
	const view: StoryImageOrganizerRulesView = {
		storyId,
		trigger: config.trigger,
		recentPromptHistory: config.recentPromptHistory,
		replacementRules: config.replacementRules,
	};
	sendJson(res, 200, view);
}

export function handleNodeOrganizeImages(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
	nodeId: string,
): void {
	requireStory(ctx.store, storyId);
	const node = requireNode(ctx.store, nodeId);
	if (node.storyId !== storyId) {
		throw new VisualStageHttpError(
			404,
			"not_found",
			`楼层 ${nodeId} 不属于故事 ${storyId}`,
		);
	}
	if (node.role !== "assistant") {
		throw fieldError("nodeId", `楼层 ${nodeId} 不是助手楼层，不能整理插图`);
	}
	const pathIds = new Set(
		ctx.store.getPathToHead(storyId).map((item) => item.id),
	);
	if (!pathIds.has(nodeId)) {
		throw new VisualStageHttpError(
			409,
			"conflict",
			`楼层 ${nodeId} 不在当前路径上`,
		);
	}
	const imageConfig = readStoryImageConfigView(ctx.store, storyId);
	if (imageConfig.mode === "off") {
		throw new VisualStageHttpError(409, "conflict", "生图模式已关闭");
	}
	const workflowId = imageConfig.workflowId.trim();
	const workflow =
		workflowId.length === 0
			? null
			: visualStageStore(ctx.store.extensionDb).getImageWorkflow(workflowId);
	if (workflow === null) {
		throw new VisualStageHttpError(
			409,
			"conflict",
			"故事没有选择可用的生图 workflow",
		);
	}
	if (!ctx.imagesConfig.providers.has(workflow.provider)) {
		throw new VisualStageHttpError(
			409,
			"conflict",
			`生图 workflow 的 provider 没有配置：${workflow.provider}`,
		);
	}
	let job: BackgroundJob;
	try {
		job = requestImageOrganization(ctx.store, storyId, nodeId);
	} catch (error) {
		throw toBadRequest(error, "nodeId");
	}
	ctx.scheduler?.schedule(storyId);
	const view: StoryImageOrganizeResult = {
		storyId,
		nodeId,
		jobId: job.id,
		kind: job.kind,
	};
	sendJson(res, 202, view);
}

export async function handleStoryImageImport(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): Promise<void> {
	requireStory(ctx.store, storyId);
	const imageCodec = ctx.extensions.content.imageImport;
	if (imageCodec === undefined || imageCodec === null) {
		throw new VisualStageHttpError(
			501,
			"not_implemented",
			"当前未加载 ST 画面预设兼容扩展",
		);
	}
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["kind", "data"]);
	if (body.kind !== "characters" && body.kind !== "preset") {
		throw fieldError("kind", "kind 只能是 characters 或 preset");
	}
	if (!Object.hasOwn(body, "data")) {
		throw fieldError("data", "data 必须提供");
	}
	let result: StoryImageImportResult;
	try {
		if (body.kind === "characters") {
			const imported = imageCodec.importCharacters(
				ctx.store,
				storyId,
				body.data,
			);
			result = {
				storyId,
				profiles: imported.profiles,
				outfits: imported.outfits,
				tagEntries: 0,
				writingEntries: 0,
			};
		} else {
			const imported = imageCodec.importPreset(ctx.store, storyId, body.data);
			result = {
				storyId,
				profiles: 0,
				outfits: 0,
				tagEntries: imported.tagEntries,
				writingEntries: imported.writingEntries,
			};
		}
	} catch (error) {
		throw toBadRequest(error, "data");
	}
	sendJson(res, 200, result);
}

export function handleImageRetry(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	imageId: string,
): void {
	const vsStore = visualStageStore(ctx.store.extensionDb);
	const image = vsStore.getNodeImage(imageId);
	if (image === null) {
		throw new VisualStageHttpError(
			404,
			"not_found",
			`图片记录不存在：${imageId}`,
		);
	}
	if (image.status !== "failed") {
		throw new VisualStageHttpError(
			409,
			"conflict",
			`图片记录 ${imageId} 的状态是 ${image.status}，只有 failed 可以重试`,
		);
	}
	const retried = vsStore.retryNodeImage(imageId);
	enqueueIllustrateBackgroundJob(ctx.store, image.storyId);
	ctx.scheduler?.schedule(image.storyId);
	const view: NodeImageRecord = retried;
	sendJson(res, 200, view);
}

export async function handleImageRedraw(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	imageId: string,
): Promise<void> {
	const vsStore = visualStageStore(ctx.store.extensionDb);
	const image = vsStore.getNodeImage(imageId);
	if (image === null) {
		throw new VisualStageHttpError(
			404,
			"not_found",
			`图片记录不存在：${imageId}`,
		);
	}
	if (image.status === "running") {
		throw new VisualStageHttpError(
			409,
			"conflict",
			`图片记录 ${imageId} 正在出图`,
		);
	}
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, [
		"mode",
		"prompt",
		"negativePrompt",
		"workflowId",
		"seed",
	]);
	let redraw: NodeImageRedrawOptions;
	if (body.mode === "new_seed") {
		redraw = { mode: "new_seed" };
	} else if (body.mode === "edit_prompt") {
		const prompt = requireText(body.prompt, "prompt");
		let negativePrompt: string | null | undefined;
		if (Object.hasOwn(body, "negativePrompt")) {
			if (body.negativePrompt === null) negativePrompt = null;
			else if (typeof body.negativePrompt === "string") {
				negativePrompt = body.negativePrompt;
			} else {
				throw fieldError(
					"negativePrompt",
					"negativePrompt 必须是字符串或 null",
				);
			}
		}
		let seed: number | undefined;
		if (Object.hasOwn(body, "seed")) {
			if (
				typeof body.seed !== "number" ||
				!Number.isInteger(body.seed) ||
				body.seed < 0 ||
				body.seed > Number.MAX_SAFE_INTEGER
			) {
				throw fieldError("seed", "seed 必须是非负整数");
			}
			seed = body.seed;
		}
		redraw = {
			mode: "edit_prompt",
			prompt,
			...(negativePrompt === undefined ? {} : { negativePrompt }),
			...(seed === undefined ? {} : { seed }),
		};
	} else if (body.mode === "switch_workflow") {
		const workflowId = requireText(body.workflowId, "workflowId");
		const workflow = vsStore.getImageWorkflow(workflowId);
		if (workflow === null) {
			throw fieldError("workflowId", `图片 workflow 不存在：${workflowId}`);
		}
		if (!ctx.imagesConfig.providers.has(workflow.provider)) {
			throw new VisualStageHttpError(
				409,
				"conflict",
				`图片 workflow 的 provider 没有配置：${workflow.provider}`,
			);
		}
		redraw = { mode: "switch_workflow", workflowId: workflow.id };
	} else {
		throw fieldError(
			"mode",
			"mode 只能是 new_seed、edit_prompt 或 switch_workflow",
		);
	}
	let updated: NodeImageRecord;
	try {
		updated = vsStore.redrawNodeImage(imageId, redraw);
	} catch (error) {
		throw toBadRequest(error, "mode");
	}
	await removeImageFile(ctx.imagesMediaDir, image);
	enqueueIllustrateBackgroundJob(ctx.store, image.storyId);
	ctx.scheduler?.schedule(image.storyId);
	const view: NodeImage = toNodeImage(updated);
	sendJson(res, 200, view);
}

export async function handleImageDelete(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	imageId: string,
): Promise<void> {
	const vsStore = visualStageStore(ctx.store.extensionDb);
	const image = vsStore.getNodeImage(imageId);
	if (image === null) {
		throw new VisualStageHttpError(
			404,
			"not_found",
			`图片记录不存在：${imageId}`,
		);
	}
	if (image.status === "running") {
		throw new VisualStageHttpError(
			409,
			"conflict",
			`图片记录 ${imageId} 正在出图`,
		);
	}
	vsStore.deleteNodeImage(imageId);
	await removeImageFile(ctx.imagesMediaDir, image);
	const view: NodeImageDeleteResult = { deleted: true, id: imageId };
	sendJson(res, 200, view);
}

async function removeImageFile(
	mediaDir: string,
	image: NodeImageRecord,
): Promise<void> {
	if (image.fileName === null) return;
	const filePath = await resolveMediaFile(mediaDir, image.fileName);
	if (filePath === null) return;
	await rm(filePath, { force: true });
}

export async function handleNodeImages(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	nodeId: string,
): Promise<void> {
	const vsStore = visualStageStore(ctx.store.extensionDb);
	const node = requireNode(ctx.store, nodeId);
	if (node.role !== "assistant") {
		throw fieldError("nodeId", `楼层 ${nodeId} 不是助手楼层，不能登记插图`);
	}
	const pathIds = new Set(
		ctx.store.getPathToHead(node.storyId).map((item) => item.id),
	);
	if (!pathIds.has(nodeId)) {
		throw new VisualStageHttpError(
			409,
			"conflict",
			`楼层 ${nodeId} 不在当前路径上，不能登记插图`,
		);
	}
	const imageConfig = readStoryImageConfigView(ctx.store, node.storyId);
	if (imageConfig.mode === "off") {
		throw new VisualStageHttpError(409, "conflict", "生图模式已关闭");
	}
	const workflowId = imageConfig.workflowId.trim();
	if (workflowId.length === 0) {
		throw new VisualStageHttpError(
			409,
			"conflict",
			"故事没有选择生图 workflow",
		);
	}
	const workflow = vsStore.getImageWorkflow(workflowId);
	if (workflow === null) {
		throw new VisualStageHttpError(
			409,
			"conflict",
			`图片 workflow 不存在：${workflowId}`,
		);
	}
	if (!ctx.imagesConfig.providers.has(workflow.provider)) {
		throw new VisualStageHttpError(
			409,
			"conflict",
			`生图 workflow 的 provider 没有配置：${workflow.provider}`,
		);
	}
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	let request: ImagePromptRequest;
	try {
		request = validateImagePromptRequest(body);
	} catch (error) {
		throw toBadRequest(error, "request");
	}
	const image = vsStore.insertNodeImage({
		storyId: node.storyId,
		nodeId,
		request,
		workflowId,
		seed: Math.floor(Math.random() * 2_147_483_648),
	});
	enqueueIllustrateBackgroundJob(ctx.store, node.storyId);
	ctx.scheduler?.schedule(node.storyId);
	const view: NodeImageRecord = image;
	sendJson(res, 201, view);
}

export function handleNodeImageList(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	nodeId: string,
): void {
	const node = requireNode(ctx.store, nodeId);
	const view: NodeImagesView = {
		nodeId: node.id,
		images: visualStageStore(ctx.store.extensionDb)
			.listNodeImages(node.id)
			.map(toNodeImage),
	};
	sendJson(res, 200, view);
}

export async function handleImageFile(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	imageId: string,
): Promise<void> {
	const image = visualStageStore(ctx.store.extensionDb).getNodeImage(imageId);
	if (
		image === null ||
		image.status !== "done" ||
		image.fileName === null ||
		image.mediaType === null ||
		IMAGE_MEDIA_TYPES[image.mediaType] !== true
	) {
		throw new VisualStageHttpError(404, "not_found", "图片文件不存在");
	}
	const filePath = await resolveMediaFile(ctx.imagesMediaDir, image.fileName);
	if (filePath === null) {
		throw new VisualStageHttpError(404, "not_found", "图片文件不存在");
	}
	let bytes: Buffer;
	try {
		bytes = await readFile(filePath);
	} catch {
		throw new VisualStageHttpError(404, "not_found", "图片文件不存在");
	}
	res.writeHead(200, {
		"Content-Type": image.mediaType,
		"Content-Length": bytes.length,
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "private, max-age=31536000, immutable",
	});
	res.end(bytes);
}

export function handleStoryStageExpressionsList(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): void {
	requireStory(ctx.store, storyId);
	const view: StageExpressionsView = listStoryStageExpressions(
		ctx.store,
		storyId,
		visualStageStore(ctx.store.extensionDb)
			.listCharacterVisualProfiles(storyId)
			.map((record) => record.profile),
	);
	sendJson(res, 200, view);
}

export async function handleStoryStageExpressionsImport(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): Promise<void> {
	requireStory(ctx.store, storyId);
	const body = await readObjectBody(
		req,
		Math.max(ctx.maxJsonBodyBytes, EXPRESSION_PACK_MAX_BODY_BYTES),
	);
	const request = parseStageExpressionImportBody(body);
	let result: StageExpressionImportResult;
	try {
		result = await importStoryStageExpressions({
			store: ctx.store,
			mediaDir: ctx.imagesMediaDir,
			storyId,
			request,
		});
	} catch (error) {
		throw toBadRequest(error, "expressions");
	}
	sendJson(res, 200, result);
}
