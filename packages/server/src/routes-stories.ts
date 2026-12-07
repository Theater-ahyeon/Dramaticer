// server 路由：故事、导入、楼层树与路径、实体、设定、后台任务、连载（refactor/06 从 routes.ts 拆出）。
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type BackgroundJobRegistry,
	type CardContentCodec,
	type CardContentImportResult,
	DEFAULT_CORE_STORY_PACK_CODEC,
	type ParsedCardHandle,
	type ParsedWorldHandle,
	type StateDiff,
	type Story,
	type StoryArchiveFilter,
	StoryNotArchivedError,
	StoryNotFoundError,
	type StoryStore,
	type TimelineNode,
	createDefaultBackgroundJobRegistry,
	createDemoStory,
	enqueueOpeningBackgroundJobs,
	exportSerialBook,
	fulfillLedgerClue,
	isJsonObject,
	listLedgerEntities,
	readBackgroundBudgetSnapshot,
	readLedger,
	readSerialView,
	readStoryFloorRenderers,
	readStoryPluginScopeState,
	readStorySandboxDetectedDomainHints,
	readStorySandboxDomains,
	resolveBackgroundBudgetCategory,
} from "@dramaticer/core";
import {
	classifySandboxDomainHint,
	mergeSandboxDomainHint,
} from "@dramaticer/core/sandbox";
import type {
	CreateDemoStoryResponse,
	CreateStoryFromCardRequest,
	CreateStoryRequest,
	FulfillClueResult,
	ImportCharacterCard,
	ImportStoryCounts,
	ImportStoryPackResult,
	ImportStoryRequest,
	ImportStoryResult,
	NodeImage,
	StoryArchivedView,
	StoryBookExport,
	StoryCluesView,
	StoryEntitiesView,
	StoryJobErrorView,
	StoryJobsView,
	StoryLoreView,
	StoryMetaView,
	StoryPath,
	StorySerialView,
	StoryTree,
	StoryTreeNode,
	StoryView,
} from "@dramaticer/protocol";
import { HttpError, readOptionalJsonBody, sendJson } from "./http.js";
import { afterCardImport } from "./routes-card.js";
import { resolveRequestedPersona } from "./routes-personas.js";
import {
	applyResolvedStoryPreset,
	resolveRequestedPreset,
} from "./routes-presets.js";
import { withWritingMode } from "./routes-turns.js";

/** 大图角色卡（40–90 MB PNG 经 base64 编码后约 55–120 MB）单独放宽请求体上限。 */
export const CARD_IMPORT_MAX_BODY_BYTES = 128 * 1024 * 1024;
import {
	assertKnownKeys,
	fieldError,
	queryInteger,
	readObjectBody,
	readOptionalCasGuard,
	requireExtensionCodec,
	requireMethod,
	requireObject,
	requireStory,
	requireStoryNode,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";
import {
	buildStoryListViews,
	validateStoryTagsInput,
	writeStoryLibraryMeta,
} from "./story-library-meta.js";
import {
	type CardCoverMediaInput,
	type CardExtraPortraitInput,
	cleanupPreparedCardMediaFile,
	commitImportedCardMediaRecords,
	prepareImportedCardMediaFile,
} from "./story-media.js";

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
		"personaId",
		"persona",
		"presetJson",
		"presetName",
		"presetLibraryId",
		"applyDefaultPreset",
	]);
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
	sendJson(res, 201, toStoryView(story, options.store));
}

export async function handleStory(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireMethod(method, ["GET", "PATCH", "DELETE"]);
	const story = requireStory(options.store, storyId);
	if (method === "GET") {
		sendJson(res, 200, toStoryView(story, options.store));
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
	sendJson(res, 200, toStoryView(saved, options.store));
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
		sendJson(res, 200, toStoryView(restored, options.store));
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

export function parseCardAndWorlds(
	request: {
		readonly card: ImportCharacterCard;
		readonly worlds?: readonly string[];
	},
	cardCodec: CardContentCodec<StoryStore>,
): {
	readonly parsedCard: ParsedCardHandle;
	readonly cardBytes: Uint8Array | null;
	readonly coverMedia: CardCoverMediaInput | null;
	readonly extraPortraits: readonly CardExtraPortraitInput[];
	readonly parsedWorlds: ParsedWorldHandle[];
} {
	let parsedCard: ParsedCardHandle;
	let coverMedia: CardCoverMediaInput | null = null;
	let extraPortraits: CardExtraPortraitInput[] = [];
	try {
		if (request.card.format === "png") {
			const pngBytes = decodePngBase64(request.card.data);
			parsedCard = cardCodec.parseCard({ format: "png", data: pngBytes });
			coverMedia = { bytes: pngBytes, mediaType: "image/png" };
		} else if (request.card.format === "charx") {
			const charxBytes = decodePngBase64(request.card.data);
			parsedCard = cardCodec.parseCard({ format: "charx", data: charxBytes });
			coverMedia = parsedCard.coverMedia ?? null;
			extraPortraits = (parsedCard.embeddedAssets ?? [])
				.filter((asset) =>
					/^image\/(?:png|jpeg|jpg|webp|gif|avif)$/i.test(asset.mediaType),
				)
				.map((asset) => ({
					name: asset.name,
					bytes: asset.bytes,
					mediaType: asset.mediaType,
				}));
		} else {
			parsedCard = cardCodec.parseCard({
				format: "json",
				data: request.card.data,
			});
		}
	} catch (error) {
		throw toBadRequest(error, "card");
	}
	const parsedWorlds =
		request.worlds?.map((text, index) => {
			try {
				return cardCodec.parseWorld(text);
			} catch (error) {
				throw toBadRequest(error, `worlds[${index}]`);
			}
		}) ?? [];
	return {
		parsedCard,
		cardBytes: coverMedia?.bytes ?? null,
		coverMedia,
		extraPortraits,
		parsedWorlds,
	};
}

export async function applyImportInTransaction(
	options: ApiRouteOptions,
	storyId: string,
	request: {
		readonly card: ImportCharacterCard;
		readonly worlds?: readonly string[];
	},
	parsed: ReturnType<typeof parseCardAndWorlds>,
	cardCodec: CardContentCodec<StoryStore>,
): Promise<CardContentImportResult> {
	let imported: CardContentImportResult;
	let preparedMedia: Awaited<ReturnType<typeof prepareImportedCardMediaFile>> =
		null;
	try {
		preparedMedia = await prepareImportedCardMediaFile({
			storyId,
			mediaDir: options.imagesMediaDir,
			coverMedia: parsed.coverMedia,
			extraPortraits: parsed.extraPortraits,
		});
		imported = options.store.uow.run(() => {
			const result = cardCodec.importContent(options.store, storyId, {
				card: parsed.parsedCard,
				worlds: parsed.parsedWorlds,
			});
			options.store.updateStorySettings(storyId, {
				cardName: result.cardName,
				characterPrompt: result.characterPrompt,
			});
			commitImportedCardMediaRecords({
				store: options.store,
				storyId,
				cardName: parsed.parsedCard.name,
				prepared: preparedMedia,
			});
			return result;
		});
	} catch (error) {
		await cleanupPreparedCardMediaFile(preparedMedia);
		throw toBadRequest(error, "card");
	}
	afterCardImport(
		options.store,
		storyId,
		parsed.parsedCard,
		request.card.data,
		cardCodec,
	);
	const pluginSwitches = readStoryPluginScopeState(options.store, storyId)
		.resolved.switches;
	if (pluginSwitches["native.living-world"] === true) {
		enqueueOpeningBackgroundJobs(options.store, storyId);
	}
	if (pluginSwitches["native.visual-stage"] === true) {
		options.onVisualStageStoryReady?.(storyId);
	}
	options.scheduler?.schedule(storyId);
	return imported;
}

export async function handleCreateFromCard(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
): Promise<void> {
	requireMethod(method, ["POST"]);
	const cardCodec = requireExtensionCodec(
		options.extensions.content.card,
		"角色卡",
		options.store,
	);
	const body = await readObjectBody(
		req,
		Math.max(options.maxJsonBodyBytes, CARD_IMPORT_MAX_BODY_BYTES),
	);
	assertKnownKeys(body, [
		"title",
		"card",
		"worlds",
		"personaId",
		"persona",
		"presetJson",
		"presetName",
		"presetLibraryId",
		"applyDefaultPreset",
	]);
	const { personaText } = resolveRequestedPersona(options.store, body);
	const resolvedPreset = resolveRequestedPreset(options, body);
	const customTitle =
		typeof body.title === "string" && body.title.trim().length > 0
			? body.title.trim()
			: null;
	if (body.title !== undefined && typeof body.title !== "string") {
		throw fieldError("title", "title 必须是字符串");
	}
	const card = parseCardPayload(body.card);
	const worlds = parseWorldPayload(body.worlds);
	const request: CreateStoryFromCardRequest = {
		...(customTitle === null ? {} : { title: customTitle }),
		card,
		worlds,
	};
	const parsed = parseCardAndWorlds(request, cardCodec);
	const initialTitle =
		customTitle ??
		(parsed.parsedCard.name.trim().length > 0
			? parsed.parsedCard.name.trim()
			: "新故事");
	const storyId = randomUUID();
	let imported: CardContentImportResult;
	let preparedMedia: Awaited<ReturnType<typeof prepareImportedCardMediaFile>> =
		null;
	try {
		preparedMedia = await prepareImportedCardMediaFile({
			storyId,
			mediaDir: options.imagesMediaDir,
			coverMedia: parsed.coverMedia,
			extraPortraits: parsed.extraPortraits,
		});
		imported = options.store.uow.run(() => {
			options.store.createStory({ id: storyId, title: initialTitle });
			const result = cardCodec.importContent(options.store, storyId, {
				card: parsed.parsedCard,
				worlds: parsed.parsedWorlds,
			});
			const finalTitle =
				customTitle ??
				(result.cardName.trim().length > 0
					? result.cardName.trim()
					: initialTitle);
			if (finalTitle !== initialTitle) {
				options.store.updateStoryTitle(storyId, finalTitle);
			}
			options.store.updateStorySettings(storyId, {
				cardName: result.cardName,
				characterPrompt: result.characterPrompt,
				...(personaText === null ? {} : { persona: personaText }),
			});
			commitImportedCardMediaRecords({
				store: options.store,
				storyId,
				cardName: parsed.parsedCard.name,
				prepared: preparedMedia,
			});
			afterCardImport(
				options.store,
				storyId,
				parsed.parsedCard,
				request.card.data,
				cardCodec,
			);
			applyResolvedStoryPreset(options, storyId, resolvedPreset);
			return result;
		});
	} catch (error) {
		await cleanupPreparedCardMediaFile(preparedMedia);
		throw toBadRequest(error, "card");
	}
	const scopeState = readStoryPluginScopeState(options.store, storyId);
	const pluginSwitches = scopeState.resolved.switches;
	if (pluginSwitches["native.living-world"] === true) {
		enqueueOpeningBackgroundJobs(options.store, storyId);
	}
	if (pluginSwitches["native.visual-stage"] === true) {
		options.onVisualStageStoryReady?.(storyId);
	}
	options.scheduler?.schedule(storyId);
	const cardFrontend = buildImportedCardFrontendSummary(options, storyId);
	const result: ImportStoryResult = {
		story: toStoryView(requireStory(options.store, storyId), options.store),
		cardName: imported.cardName,
		settings: withWritingMode(
			options.store,
			options.store.getStorySettings(storyId),
			options.extensions.validateImageConfig,
		),
		imported: toImportedCounts(imported),
		...(cardFrontend === undefined ? {} : { cardFrontend }),
	};
	sendJson(res, 201, result);
}

function buildImportedCardFrontendSummary(
	options: ApiRouteOptions,
	storyId: string,
): ImportStoryResult["cardFrontend"] {
	const scopeState = readStoryPluginScopeState(options.store, storyId);
	const detectedDomains = readStorySandboxDomains(
		options.store,
		storyId,
	).detected;
	const storedHints = readStorySandboxDetectedDomainHints(
		options.store,
		storyId,
	);
	const detectedDomainSuggestions = detectedDomains.map((domain) => ({
		domain,
		suggestedGroup: mergeSandboxDomainHint(
			storedHints[domain],
			classifySandboxDomainHint(domain),
		),
	}));
	const hasCardRenderers =
		readStoryFloorRenderers(options.store, storyId).length > 0 ||
		options.extensions.floorRenderers.providers.some(
			(provider) => provider.listSummaries(options.store, storyId).length > 0,
		) ||
		detectedDomains.length > 0;
	if (!hasCardRenderers) return undefined;
	return {
		hasFrontend: true,
		sandboxEnabled:
			scopeState.resolved.ok &&
			scopeState.resolved.enabledIds.includes("compat.st-card-sandbox"),
		detectedDomainSuggestions,
	};
}

export async function handleImport(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireMethod(method, ["POST"]);
	requireStory(options.store, storyId);
	const cardCodec = requireExtensionCodec(
		options.extensions.content.card,
		"角色卡",
		options.store,
	);
	const body = await readObjectBody(
		req,
		Math.max(options.maxJsonBodyBytes, CARD_IMPORT_MAX_BODY_BYTES),
	);
	assertKnownKeys(body, ["card", "worlds"]);
	const worlds = parseWorldPayload(body.worlds);
	if (body.card === undefined) {
		if (worlds.length === 0) {
			throw fieldError("card", "需要提供角色卡或至少一本世界书");
		}
		const parsedWorlds = worlds.map((text, index) => {
			try {
				return cardCodec.parseWorld(text);
			} catch (error) {
				throw toBadRequest(error, `worlds[${index}]`);
			}
		});
		let importedWorlds: CardContentImportResult;
		try {
			importedWorlds = options.store.uow.run(() =>
				cardCodec.importContent(options.store, storyId, {
					worlds: parsedWorlds,
				}),
			);
		} catch (error) {
			throw toBadRequest(error, "worlds");
		}
		options.scheduler?.schedule(storyId);
		const currentSettings = options.store.getStorySettings(storyId);
		const cardFrontend = buildImportedCardFrontendSummary(options, storyId);
		const worldResult: ImportStoryResult = {
			story: toStoryView(requireStory(options.store, storyId), options.store),
			cardName: currentSettings.cardName || "世界书",
			settings: withWritingMode(
				options.store,
				currentSettings,
				options.extensions.validateImageConfig,
			),
			imported: toImportedCounts(importedWorlds),
			...(cardFrontend === undefined ? {} : { cardFrontend }),
		};
		sendJson(res, 200, worldResult);
		return;
	}
	const card = parseCardPayload(body.card);
	const request: {
		readonly card: ImportCharacterCard;
		readonly worlds?: readonly string[];
	} = { card, worlds };
	const parsed = parseCardAndWorlds(request, cardCodec);
	const imported = await applyImportInTransaction(
		options,
		storyId,
		request,
		parsed,
		cardCodec,
	);
	const cardFrontend = buildImportedCardFrontendSummary(options, storyId);
	const result: ImportStoryResult = {
		story: toStoryView(requireStory(options.store, storyId), options.store),
		cardName: imported.cardName,
		settings: withWritingMode(
			options.store,
			options.store.getStorySettings(storyId),
			options.extensions.validateImageConfig,
		),
		imported: toImportedCounts(imported),
		...(cardFrontend === undefined ? {} : { cardFrontend }),
	};
	sendJson(res, 200, result);
}

let cachedDefaultRegistry: BackgroundJobRegistry | null = null;

async function resolveJobsRegistry(
	options: ApiRouteOptions,
	storyId: string,
): Promise<BackgroundJobRegistry> {
	if (
		options.backgroundRegistry !== undefined &&
		options.backgroundRegistry !== null
	) {
		return options.backgroundRegistry;
	}
	if (options.scheduler?.hasCustomRegistry()) {
		return options.scheduler.getRegistry();
	}
	if (options.scopeManager !== undefined && options.scopeManager !== null) {
		const scope = await options.scopeManager.getScope(storyId);
		return scope.backgroundRegistry;
	}
	if (options.scheduler !== undefined && options.scheduler !== null) {
		return options.scheduler.getRegistry();
	}
	if (cachedDefaultRegistry === null) {
		cachedDefaultRegistry = createDefaultBackgroundJobRegistry();
	}
	return cachedDefaultRegistry;
}

export async function handleJobs(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const registry = await resolveJobsRegistry(options, storyId);
	const counts = options.store.countBackgroundJobs({ storyId });
	const usageByKind = options.store.summarizeBackgroundJobUsageByKind(storyId);
	const calls = {
		perFloor: 0,
		oneTime: 0,
		images: 0,
		floors: 0,
		perFloorTokens: 0,
		oneTimeTokens: 0,
	};
	for (const row of usageByKind) {
		const category = resolveBackgroundBudgetCategory(
			row.kind,
			registry.get(row.kind),
		);
		if (category === "exempt_illustration") {
			calls.images += row.llmCalls;
		} else if (category === "exempt_import") {
			calls.oneTime += row.llmCalls;
			calls.oneTimeTokens += row.llmTokens;
		} else if (category === "regular") {
			calls.perFloor += row.llmCalls;
			calls.perFloorTokens += row.llmTokens;
		}
	}
	calls.floors = options.store.countStoryNodesByRole(storyId, "assistant");
	const recentErrors: StoryJobErrorView[] = options.store
		.listRecentBackgroundJobErrors(storyId, 5)
		.map((job) => ({
			jobId: job.id,
			nodeId: job.nodeId,
			kind: job.kind,
			status: job.status,
			attempts: job.attempts,
			error: job.lastError ?? "",
			recordedAt: errorTime(job),
		}));
	const headNodeId = options.store.getHeadState(storyId).headNodeId;
	const lightPath: TimelineNode[] =
		headNodeId === null
			? []
			: options.store
					.getPathMetaToNode(headNodeId)
					.map((item) => ({ ...item, raw: "" }));
	const budget = readBackgroundBudgetSnapshot(
		{
			getPathToHead: () => lightPath,
			listBackgroundJobs: () =>
				usageByKind.map((row, idx) => ({
					id: idx + 1,
					storyId,
					nodeId: null,
					kind: row.kind,
					status: "done",
					attempts: 0,
					lastError: null,
					createdAt: "",
					startedAt: null,
					finishedAt: null,
					llmCalls: row.llmCalls,
					llmTokens: row.llmTokens,
					anchorNodeId: null,
					storyRevision: null,
				})),
			getStoryValue: (id, key) => options.store.getStoryValue(id, key),
			setStoryValue: (id, key, value) =>
				options.store.setStoryValue(id, key, value),
		},
		storyId,
		registry,
	);
	const vectorStats = options.store.getStaleVectorStats(storyId);
	const view: StoryJobsView = {
		storyId,
		counts,
		recentErrors,
		calls,
		budget,
		staleVectorCount: vectorStats.staleCount,
		driftedEmbeddingModel: vectorStats.driftedModel,
	};
	sendJson(res, 200, view);
}

export function errorTime(job: {
	readonly createdAt: string;
	readonly startedAt: string | null;
	readonly finishedAt: string | null;
}): string {
	return job.finishedAt ?? job.startedAt ?? job.createdAt;
}

export function handleTree(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): void {
	requireStory(options.store, storyId);
	const nodes = options.store.listStoryNodeSummaries(storyId);
	const childIds = new Map<string, string[]>();
	const roots: string[] = [];
	for (const node of nodes) {
		if (node.parentId === null) {
			roots.push(node.id);
			continue;
		}
		const children = childIds.get(node.parentId);
		if (children === undefined) childIds.set(node.parentId, [node.id]);
		else children.push(node.id);
	}
	const headState = options.store.getHeadState(storyId);
	const view: StoryTree = {
		storyId,
		headNodeId: headState.headNodeId,
		headRevision: headState.headRevision,
		roots,
		nodes: nodes.map(
			(node): StoryTreeNode => ({
				id: node.id,
				parentId: node.parentId,
				role: node.role,
				createdAt: node.createdAt,
				preview: node.preview,
				childIds: childIds.get(node.id) ?? [],
			}),
		),
	};
	sendJson(res, 200, view);
}

/** 树里只显示一段可读的开头，完整原文从路径接口按需读取。 */
export function treePreview(raw: string): string {
	return raw.replace(/\s+/g, " ").trim().slice(0, 80);
}

export const PATH_DEFAULT_LIMIT = 60;

export const PATH_MAX_LIMIT = 200;

/**
 * 路径接口按页读取：`nodeId` 是锚点，缺省 head；只裁掉更早的楼层，
 * `before` 指向上一页最早那层，取它之前的一页。
 */
export function handlePath(
	res: ServerResponse,
	options: ApiRouteOptions,
	url: URL,
	storyId: string,
): void {
	requireStory(options.store, storyId);
	const limit =
		queryInteger(url, "limit", 1, PATH_MAX_LIMIT) ?? PATH_DEFAULT_LIMIT;
	const nodeId = url.searchParams.get("nodeId");
	const validatedNodeId =
		nodeId === null
			? null
			: requireStoryNode(options.store, storyId, nodeId).id;
	const before = url.searchParams.get("before");
	const validatedBefore =
		before === null
			? null
			: requireStoryNode(options.store, storyId, before).id;
	let page: ReturnType<StoryStore["getPathPage"]>;
	try {
		page = options.store.getPathPage(storyId, {
			nodeId: validatedNodeId,
			before: validatedBefore,
			limit,
		});
	} catch (error) {
		if (
			before !== null &&
			error instanceof Error &&
			error.message.includes("不在锚点路径上")
		) {
			throw new HttpError(
				404,
				"not_found",
				`楼层节点不在锚点路径上：${before}`,
			);
		}
		throw error;
	}
	const headState = options.store.getHeadState(storyId);
	const view: StoryPath = {
		storyId,
		headNodeId: headState.headNodeId,
		headRevision: headState.headRevision,
		nodes: toPathNodes(
			options.store,
			page.nodes,
			options.listNodeImagesForNodes,
		),
		hasMore: page.hasMore,
	};
	sendJson(res, 200, view);
}

export async function handleHead(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["nodeId", "expectedHeadId", "expectedRevision"]);
	const cas = readOptionalCasGuard(body);
	const node = requireStoryNode(
		options.store,
		storyId,
		requireText(body.nodeId, "nodeId"),
	);
	options.store.setHead(storyId, node.id, cas);
	sendJson(
		res,
		200,
		buildPath(
			options.store,
			storyId,
			options.store.getPathToNode(node.id),
			options.listNodeImagesForNodes,
		),
	);
}

export function handleStoryClues(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): void {
	requireStory(options.store, storyId);
	const head = options.store.getHead(storyId);
	const view: StoryCluesView = {
		storyId,
		headNodeId: head?.id ?? null,
		clues:
			head === null ? [] : listLedgerEntities(options.store, head.id).openClues,
	};
	sendJson(res, 200, view);
}

/**
 * 连载视图。`nodeId` 省略时取当前 head；指定时只接受同一个故事的楼层，
 * 分支回看与当前路径读的是同一套派生。
 */
export function handleStorySerial(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
	url: URL,
): void {
	requireStory(options.store, storyId);
	const raw = url.searchParams.get("nodeId");
	let nodeId: string | undefined;
	if (raw !== null) {
		if (raw.length === 0) {
			throw fieldError("nodeId", "nodeId 不能为空");
		}
		requireStoryNode(options.store, storyId, raw);
		nodeId = raw;
	}
	const view: StorySerialView = readSerialView(
		options.store,
		storyId,
		nodeId === undefined ? {} : { nodeId },
	);
	sendJson(res, 200, view);
}

/**
 * `GET /api/stories/:id/serial/export`：按章节目录导出当前路径的 Markdown。
 * 正文逐字取楼层原文，只拼接派生标题与已归档场次摘要。
 */
export function handleStorySerialExport(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
	url: URL,
): void {
	requireStory(options.store, storyId);
	const raw = url.searchParams.get("nodeId");
	let nodeId: string | undefined;
	if (raw !== null) {
		if (raw.length === 0) {
			throw fieldError("nodeId", "nodeId 不能为空");
		}
		requireStoryNode(options.store, storyId, raw);
		nodeId = raw;
	}
	const book: StoryBookExport = exportSerialBook(
		options.store,
		storyId,
		nodeId === undefined ? {} : { nodeId },
	);
	sendJson(res, 200, book);
}

export async function handleClueFulfill(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	clueId: string,
): Promise<void> {
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["storyId"]);
	const storyId = requireText(body.storyId, "storyId");
	requireStory(options.store, storyId);
	const head = options.store.getHead(storyId);
	if (head === null) {
		throw new HttpError(
			409,
			"conflict",
			`故事 ${storyId} 还没有楼层，不能兑现线索`,
		);
	}
	const clue = readLedger(options.store, head.id, ["clue", clueId]);
	if (clue === undefined) {
		throw new HttpError(404, "not_found", `线索不存在：${clueId}`);
	}
	if (isJsonObject(clue) && clue.status === "fulfilled") {
		throw new HttpError(409, "conflict", `线索已经兑现：${clueId}`);
	}
	let diffs: StateDiff[];
	try {
		diffs = await fulfillLedgerClue(options.store, storyId, clueId);
	} catch (error) {
		if (error instanceof Error && error.message.includes("已经兑现")) {
			throw new HttpError(409, "conflict", error.message);
		}
		throw toBadRequest(error, "clueId");
	}
	const view: FulfillClueResult = {
		storyId,
		clueId,
		headNodeId: head.id,
		diffs,
	};
	sendJson(res, 200, view);
}

export function handleEntities(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): void {
	requireStory(options.store, storyId);
	const view: StoryEntitiesView = {
		storyId,
		entities: options.store.listEntities(storyId),
	};
	sendJson(res, 200, view);
}

export function handleLore(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): void {
	requireStory(options.store, storyId);
	const view: StoryLoreView = {
		storyId,
		entries: options.store.listLoreEntries(storyId),
	};
	sendJson(res, 200, view);
}

export function buildPath(
	store: StoryStore,
	storyId: string,
	nodes: readonly TimelineNode[],
	listNodeImagesForNodes?: (nodeIds: readonly string[]) => readonly NodeImage[],
): StoryPath {
	const headState = store.getHeadState(storyId);
	return {
		storyId,
		headNodeId: headState.headNodeId,
		headRevision: headState.headRevision,
		nodes: toPathNodes(store, nodes, listNodeImagesForNodes),
		hasMore: false,
	};
}

/** 路径楼层带上附属图片与同楼候选信息；两次批量查询覆盖整页。 */
export function toPathNodes(
	store: StoryStore,
	nodes: readonly TimelineNode[],
	listNodeImagesForNodes?: (nodeIds: readonly string[]) => readonly NodeImage[],
): StoryPath["nodes"] {
	const first = nodes[0];
	if (first === undefined) return [];
	const grouped = new Map<string, NodeImage[]>();
	if (listNodeImagesForNodes !== undefined) {
		for (const view of listNodeImagesForNodes(nodes.map((node) => node.id))) {
			const list = grouped.get(view.nodeId);
			if (list === undefined) grouped.set(view.nodeId, [view]);
			else list.push(view);
		}
	}
	const siblings = store.countSiblingsForNodes(
		first.storyId,
		nodes.map((node) => node.id),
	);
	const metadataById = store.listNodeMetadataForNodes(
		nodes.map((node) => node.id),
	);
	return nodes.map((node) => {
		const sibling = siblings.get(node.id);
		const meta = metadataById.get(node.id);
		return {
			...node,
			images: grouped.get(node.id) ?? [],
			...(sibling === undefined
				? {}
				: { candidateCount: sibling.count, candidateIndex: sibling.index }),
			...(meta?.turnKind === undefined ? {} : { turnKind: meta.turnKind }),
			...(meta?.oocDirective === undefined
				? {}
				: { oocDirective: meta.oocDirective }),
			...(meta?.rewriteSourceNodeId === undefined
				? {}
				: { rewriteSourceNodeId: meta.rewriteSourceNodeId }),
			...(meta?.rewriteRange === undefined
				? {}
				: { rewriteRange: meta.rewriteRange }),
		};
	});
}

export function parseCardPayload(value: unknown): ImportCharacterCard {
	const body = requireObject(value, "card");
	assertKnownKeys(body, ["format", "data"], "card");
	if (
		body.format !== "png" &&
		body.format !== "json" &&
		body.format !== "charx"
	) {
		throw fieldError(
			"card.format",
			'card.format 必须是 "png"、"json" 或 "charx"',
		);
	}
	const data = requireText(body.data, "card.data");
	if (body.format === "png") return { format: "png", data };
	if (body.format === "charx") return { format: "charx", data };
	return { format: "json", data };
}

export function parseWorldPayload(value: unknown): readonly string[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw fieldError("worlds", "worlds 必须是字符串数组");
	}
	return value.map((item, index) => requireText(item, `worlds[${index}]`));
}

export function decodePngBase64(data: string): Uint8Array {
	const compact = data.replace(/\s+/g, "");
	if (
		compact.length === 0 ||
		compact.length % 4 !== 0 ||
		!/^[A-Za-z0-9+/]+={0,2}$/.test(compact)
	) {
		throw fieldError("card.data", "card.data 不是合法的 base64");
	}
	return new Uint8Array(Buffer.from(compact, "base64"));
}

export function toImportedCounts(
	imported: CardContentImportResult,
): ImportStoryCounts {
	return {
		entities: imported.entities,
		lore: imported.lore,
		events: imported.events,
		npcAgendas: imported.npcAgendas,
		bits: imported.bits,
		rules: imported.rules,
		dependencies: imported.dependencies,
	};
}

export function toStoryView(story: Story, store: StoryStore): StoryView {
	const headState = store.getHeadState(story.id);
	return {
		id: story.id,
		title: story.title,
		createdAt: story.createdAt,
		headNodeId: headState.headNodeId,
		headRevision: headState.headRevision,
		...(story.archivedAt !== undefined ? { archivedAt: story.archivedAt } : {}),
	};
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
