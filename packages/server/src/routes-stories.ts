// server 路由：故事生命周期、归档、故事包导入导出与示例故事（导入与只读视图拆入同目录子模块）。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	DEFAULT_CORE_STORY_PACK_CODEC,
	type StoryArchiveFilter,
	StoryNotArchivedError,
	StoryNotFoundError,
	createDemoStory,
	enqueueOpeningBackgroundJobs,
	isJsonObject,
	isReplayConflictError,
	readStoryFeatureView,
	readStoryPluginScopeState,
} from "@dramaticer/core";
import type {
	CreateDemoStoryResponse,
	CreateStoryRequest,
	ImportStoryPackResult,
	StoryArchivedView,
	StoryAssistantSummaryView,
	StoryBootstrapView,
	StoryMetaView,
	StoryPurgedView,
	StoryView,
} from "@dramaticer/protocol";
import { HttpError, readOptionalJsonBody, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	queryInteger,
	readObjectBody,
	requireMethod,
	requireStory,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import { buildDirectionView } from "./routes-direction.js";
import { dockView } from "./routes-memory.js";
import { backgroundHealthView, storyFloors } from "./routes-next.js";
import { resolveRequestedPersona } from "./routes-personas.js";
import { buildStoryPluginsView } from "./routes-plugins.js";
import {
	applyResolvedStoryPreset,
	resolveRequestedPreset,
} from "./routes-presets.js";
import {
	buildStoryGreetingsView,
	buildStorySettingsView,
} from "./routes-setup.js";
import { CARD_IMPORT_MAX_BODY_BYTES } from "./routes-stories-import.js";
import {
	PATH_DEFAULT_LIMIT,
	PATH_MAX_LIMIT,
	buildPathPage,
	toStoryView,
} from "./routes-stories-views.js";
import type { ApiRouteOptions } from "./routes.js";
import {
	buildStoryListViews,
	resolveStoryHasCardFrontend,
	resolveStorySourceKind,
	validateStoryTagsInput,
	writeStoryLibraryMeta,
} from "./story-library-meta.js";

export {
	CARD_IMPORT_MAX_BODY_BYTES,
	applyImportInTransaction,
	decodePngBase64,
	handleCreateFromCard,
	handleImport,
	parseCardAndWorlds,
	parseCardPayload,
	parseWorldPayload,
	toImportedCounts,
} from "./routes-stories-import.js";
export {
	PATH_DEFAULT_LIMIT,
	PATH_MAX_LIMIT,
	buildPath,
	buildPathPage,
	errorTime,
	handleClueFulfill,
	handleEntities,
	handleHead,
	handleJobs,
	handleLore,
	handlePath,
	handleStoryClues,
	handleStorySerial,
	handleStorySerialExport,
	handleTree,
	toPathNodes,
	toStoryView,
	treePreview,
} from "./routes-stories-views.js";

function buildAssistantSummaryView(
	options: ApiRouteOptions,
	storyId: string,
): StoryAssistantSummaryView {
	const conversations = options.store.listAssistantConversations({
		storyId,
		limit: 100,
	});
	const runningConversation =
		conversations.find(
			(conv) =>
				conv.status === "running" ||
				options.assistantRuns.getActiveSession(conv.id) !== null,
		) ?? null;
	const latest = runningConversation ?? conversations[0] ?? null;
	const pendingActionCount = options.store.listAssistantActions({
		storyId,
		status: "pending",
		limit: 100,
	}).length;
	const pendingProposalCount = options.store.listLedgerChangeCards(storyId, {
		status: "pending",
	}).length;
	return {
		running: runningConversation !== null,
		failed: runningConversation === null && latest?.status === "failed",
		pendingActions: pendingActionCount + pendingProposalCount,
		conversationId: latest?.id ?? null,
	};
}

/** `GET /api/stories/:id/bootstrap`：在单次只读事务作用域内聚合首屏所需全部视图。 */
export async function handleStoryBootstrap(
	res: ServerResponse,
	options: ApiRouteOptions,
	url: URL,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const limit =
		queryInteger(url, "limit", 1, PATH_MAX_LIMIT) ?? PATH_DEFAULT_LIMIT;
	const scope =
		options.scopeManager !== undefined && options.scopeManager !== null
			? await options.scopeManager.getScope(storyId)
			: null;
	const backgroundHealth = await backgroundHealthView(options, storyId);
	const view: StoryBootstrapView = options.store.withReadScope(() => {
		const story = requireStory(options.store, storyId);
		return {
			story: {
				...toStoryView(story, options.store),
				sourceKind: resolveStorySourceKind(options.store, storyId),
				hasCardFrontend: resolveStoryHasCardFrontend(options, storyId),
			},
			path: buildPathPage(
				options.store,
				storyId,
				null,
				options.listNodeImagesForNodes,
				limit,
			),
			floors: storyFloors(options, storyId),
			activeTurn: options.turns.getActiveStatus(storyId),
			settings: buildStorySettingsView(options, storyId),
			features: readStoryFeatureView(options.store, storyId),
			plugins: buildStoryPluginsView(options, storyId),
			dock: dockView(options, storyId),
			greetings: buildStoryGreetingsView(options, storyId),
			direction: buildDirectionView(options, storyId, scope),
			backgroundHealth,
			assistantSummary: buildAssistantSummaryView(options, storyId),
		};
	});
	sendJson(res, 200, view);
}

export async function handleStories(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	url?: URL,
): Promise<void> {
	requireMethod(method, ["GET", "POST"]);
	if (method === "GET") {
		const rawArchived = url?.searchParams.get("archived") ?? null;
		let archived: StoryArchiveFilter = "active";
		if (rawArchived !== null) {
			if (
				rawArchived !== "active" &&
				rawArchived !== "archived" &&
				rawArchived !== "all"
			) {
				throw fieldError(
					"archived",
					'archived 必须是 "active"、"archived" 或 "all"',
				);
			}
			archived = rawArchived;
		}
		const stories: readonly StoryView[] = buildStoryListViews(
			options,
			options.store.listStories({ archived }),
		);
		sendJson(res, 200, stories);
		return;
	}
	const body = await readObjectBody(
		req,
		Math.max(options.maxJsonBodyBytes, 16 * 1024 * 1024),
	);
	assertKnownKeys(body, [
		"id",
		"title",
		"openingText",
		"personaId",
		"persona",
		"presetJson",
		"presetName",
		"presetLibraryId",
		"applyDefaultPreset",
	]);
	if (body.openingText !== undefined && typeof body.openingText !== "string") {
		throw fieldError("openingText", "openingText 必须是字符串");
	}
	const openingText =
		typeof body.openingText === "string" && body.openingText.trim().length > 0
			? body.openingText.trim()
			: null;
	const { personaText } = resolveRequestedPersona(options.store, body);
	const resolvedPreset = resolveRequestedPreset(options, body);
	if (body.id !== undefined) {
		if (typeof body.id !== "string" || body.id.trim().length === 0) {
			throw fieldError("id", "故事 id 必须是非空字符串");
		}
		if (options.store.getStory(body.id) !== null) {
			throw new HttpError(409, "conflict", `故事已存在：${body.id}`, {
				path: "id",
			});
		}
	}
	const request: CreateStoryRequest = {
		...(typeof body.id === "string" ? { id: body.id } : {}),
		title: requireText(body.title, "title"),
	};
	const story = options.store.uow.run(() => {
		const created = options.store.createStory(request);
		if (openingText !== null) {
			const openingNode = options.store.appendNode({
				storyId: created.id,
				parentId: null,
				role: "assistant",
				raw: openingText,
			});
			options.store.setHead(created.id, openingNode.id);
		}
		if (personaText !== null) {
			options.store.updateStorySettings(created.id, { persona: personaText });
		}
		applyResolvedStoryPreset(options, created.id, resolvedPreset);
		return created;
	});
	const pluginSwitches = readStoryPluginScopeState(options.store, story.id)
		.resolved.switches;
	if (pluginSwitches["native.living-world"] === true) {
		enqueueOpeningBackgroundJobs(options.store, story.id);
	}
	if (pluginSwitches["native.visual-stage"] === true) {
		options.onVisualStageStoryReady?.(story.id);
	}
	options.scheduler?.schedule(story.id);
	const view: StoryView = toStoryView(story, options.store);
	sendJson(res, 201, view);
}

export async function handleStory(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	url?: URL,
): Promise<void> {
	requireMethod(method, ["GET", "PATCH", "DELETE"]);
	if (method === "DELETE" && url?.searchParams.get("permanent") === "true") {
		const target = options.store
			.listStories({ archived: "all" })
			.find((item) => item.id === storyId);
		if (target === undefined) {
			throw new HttpError(404, "not_found", `故事不存在：${storyId}`);
		}
		const releaseExclusiveLock = options.turns.acquireExclusiveLock(target.id);
		if (releaseExclusiveLock === null) {
			throw new HttpError(
				409,
				"conflict",
				"当前故事正在执行永久删除或其他独占操作，请稍后再试",
			);
		}
		options.scheduler?.unschedule(target.id);
		try {
			await options.scheduler?.pause({ abortInFlight: true });
			for (const worker of options.backgroundWorkers ?? []) {
				await worker.pause({ abortInFlight: true });
			}
			const activeTurn = options.turns.getActiveStatus(target.id);
			if (activeTurn.active && activeTurn.runId !== null) {
				await options.turns.abortTurn(
					target.id,
					activeTurn.runId,
					new Error("故事正在永久删除"),
				);
			}
			if (options.turns.replay.isActive(target.id)) {
				await options.turns.replay.abortSession(
					target.id,
					"active",
					new Error("故事正在永久删除"),
				);
			}
			if (options.turns.correct.isActive(target.id)) {
				await options.turns.correct.abortSession(
					target.id,
					"active",
					new Error("故事正在永久删除"),
				);
			}
			if (
				options.turns.isActive(target.id) ||
				options.turns.replay.isActive(target.id) ||
				options.turns.correct.isActive(target.id)
			) {
				throw new HttpError(
					409,
					"conflict",
					"当前故事仍有未结束的回合或后台重放，无法永久删除",
				);
			}
			await options.scopeManager?.disposeStory(target.id);
			await options.runtime?.disposeStory(target.id);
			let purged: ReturnType<ApiRouteOptions["store"]["purgeStoryPermanently"]>;
			try {
				purged = options.store.purgeStoryPermanently(target.id, {
					imagesMediaDir: options.imagesMediaDir,
					...(options.mediaDir === undefined
						? {}
						: { mediaDir: options.mediaDir }),
				});
			} catch (error) {
				if (isReplayConflictError(error)) {
					throw new HttpError(409, "conflict", error.message);
				}
				throw error;
			}
			options.eventHub?.publish("story.updated", {
				storyId: target.id,
				detail: { reason: "purged" },
			});
			const result: StoryPurgedView = {
				storyId: purged.storyId,
				purged: true,
				purgedNodes: purged.purgedNodes,
				removedMediaFiles: purged.removedMediaFiles,
				garbageCollectedBlobs: purged.garbageCollectedBlobs,
			};
			sendJson(res, 200, result);
			return;
		} finally {
			releaseExclusiveLock();
			options.scheduler?.resume();
			for (const worker of options.backgroundWorkers ?? []) {
				worker.resume();
			}
		}
	}
	const story = requireStory(options.store, storyId);
	if (method === "GET") {
		const view: StoryView = toStoryView(story, options.store);
		sendJson(res, 200, view);
		return;
	}
	if (method === "DELETE") {
		options.store.tryCreateSafetySnapshot("archive", {
			coalesceWindowMs: 10_000,
			onError: (err) =>
				options.log(
					`[safety-snapshot] archive 失败: ${err instanceof Error ? err.message : String(err)}`,
				),
		});
		options.store.archiveStory(story.id);
		await options.scopeManager?.disposeStory(story.id);
		await options.runtime?.disposeStory(story.id);
		const result: StoryArchivedView = { archived: true };
		sendJson(res, 200, result);
		return;
	}
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["title"]);
	if (body.title === undefined) {
		throw fieldError("title", "更新故事至少要提供 title");
	}
	const title = requireText(body.title, "title");
	const saved = options.store.updateStoryTitle(story.id, title);
	const view: StoryView = toStoryView(saved, options.store);
	sendJson(res, 200, view);
}

/** `PATCH /api/stories/:id/meta`：持久化书架置顶与自定义标签（存入 `story_kv`）。 */
export async function handleStoryMeta(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	const story = requireStory(options.store, storyId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["pinned", "tags"]);
	if (body.pinned === undefined && body.tags === undefined) {
		throw fieldError("body", "更新书架元信息至少要提供 pinned 或 tags");
	}
	if (body.pinned !== undefined && typeof body.pinned !== "boolean") {
		throw fieldError("pinned", "pinned 必须是布尔值");
	}
	const tags =
		body.tags === undefined ? undefined : validateStoryTagsInput(body.tags);
	const saved: StoryMetaView = writeStoryLibraryMeta(options.store, story.id, {
		...(body.pinned === undefined ? {} : { pinned: body.pinned }),
		...(tags === undefined ? {} : { tags }),
	});
	sendJson(res, 200, saved);
}

export function handleRestoreStory(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): void {
	try {
		const restored = options.store.restoreStory(storyId);
		const view: StoryView = toStoryView(restored, options.store);
		sendJson(res, 200, view);
	} catch (error) {
		if (error instanceof StoryNotFoundError) {
			throw new HttpError(404, "not_found", error.message);
		}
		if (error instanceof StoryNotArchivedError) {
			throw new HttpError(409, "conflict", error.message);
		}
		throw error;
	}
}

/** `GET /api/stories/:id/export-pack`：导出开放可读的 `.dramaticer.zip` 原生无损故事包。 */
export function handleExportStoryPack(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): void {
	requireStory(options.store, storyId);
	const codec =
		options.extensions.content.storyPack ?? DEFAULT_CORE_STORY_PACK_CODEC;
	const { fileName, zipBytes } = codec.exportPack(options.store, storyId, {
		imagesMediaDir: options.imagesMediaDir,
		sections: options.extensions.storyPackSections,
	});
	const encoded = encodeURIComponent(fileName);
	res.writeHead(200, {
		"Content-Type": "application/zip",
		"Content-Length": zipBytes.byteLength,
		"Content-Disposition": `attachment; filename="story.dramaticer.zip"; filename*=UTF-8''${encoded}`,
		"X-Content-Type-Options": "nosniff",
	});
	res.end(zipBytes);
}

/** `POST /api/stories/from-pack`：导入 `.dramaticer.zip` 原生无损故事包并重建故事。 */
export async function handleCreateFromPack(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	url: URL,
): Promise<void> {
	requireMethod(method, ["POST"]);
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const buffer = Buffer.isBuffer(chunk)
			? chunk
			: Buffer.from(chunk as Uint8Array);
		size += buffer.length;
		if (size <= CARD_IMPORT_MAX_BODY_BYTES) chunks.push(buffer);
	}
	if (size > CARD_IMPORT_MAX_BODY_BYTES) {
		throw new HttpError(
			413,
			"payload_too_large",
			`故事包超过 ${CARD_IMPORT_MAX_BODY_BYTES} 字节上限`,
		);
	}
	if (size === 0) {
		throw new HttpError(400, "bad_request", "请求体不能为空");
	}
	const titleParam = url.searchParams.get("title");
	const titleOverride =
		titleParam !== null && titleParam.trim().length > 0
			? titleParam.trim()
			: undefined;
	const codec =
		options.extensions.content.storyPack ?? DEFAULT_CORE_STORY_PACK_CODEC;
	let imported: ReturnType<typeof codec.importPack>;
	try {
		imported = codec.importPack(
			options.store,
			new Uint8Array(Buffer.concat(chunks)),
			{
				imagesMediaDir: options.imagesMediaDir,
				sections: options.extensions.storyPackSections,
				...(titleOverride === undefined ? {} : { titleOverride }),
			},
		);
	} catch (error) {
		throw toBadRequest(error, "pack");
	}
	const result: ImportStoryPackResult = {
		story: toStoryView(
			requireStory(options.store, imported.storyId),
			options.store,
		),
		counts: imported.counts,
	};
	sendJson(res, 201, result);
}

/** `POST /api/stories/demo`：零私有数据、0-LLM 创建独立示例故事副本。 */
export async function handleCreateDemoStory(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
): Promise<void> {
	requireMethod(method, ["POST"]);
	const rawBody = await readOptionalJsonBody(req, options.maxJsonBodyBytes);
	let customTitle: string | undefined;
	if (rawBody !== null) {
		if (!isJsonObject(rawBody)) {
			throw fieldError("body", "请求体必须是 JSON 对象");
		}
		assertKnownKeys(rawBody, ["title"]);
		if (rawBody.title !== undefined) {
			if (typeof rawBody.title !== "string") {
				throw fieldError("title", "title 必须是字符串");
			}
			const trimmed = rawBody.title.trim();
			if (trimmed.length > 200) {
				throw fieldError("title", "故事标题不能超过 200 个字符");
			}
			if (trimmed.length > 0) customTitle = trimmed;
		}
	}
	const created = createDemoStory(options.store, {
		...(customTitle === undefined ? {} : { title: customTitle }),
		...(options.now === undefined ? {} : { now: options.now }),
	});
	const result: CreateDemoStoryResponse = {
		story: toStoryView(created.story, options.store),
		counts: created.counts,
	};
	sendJson(res, 201, result);
}
