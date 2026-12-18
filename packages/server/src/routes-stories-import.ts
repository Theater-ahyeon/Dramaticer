import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type CardContentCodec,
	type CardContentImportResult,
	type ParsedCardHandle,
	type ParsedWorldHandle,
	type StoryStore,
	enqueueOpeningBackgroundJobs,
	readStoryFloorRenderers,
	readStoryPluginScopeState,
	readStorySandboxDetectedDomainHints,
	readStorySandboxDomains,
} from "@dramaticer/core";
import {
	classifySandboxDomainHint,
	mergeSandboxDomainHint,
} from "@dramaticer/core/sandbox";
import type {
	CreateStoryFromCardRequest,
	ImportCharacterCard,
	ImportStoryCounts,
	ImportStoryResult,
} from "@dramaticer/protocol";
import { sendJson } from "./http.js";
import { afterCardImport } from "./routes-card.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireExtensionCodec,
	requireMethod,
	requireObject,
	requireStory,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import { resolveRequestedPersona } from "./routes-personas.js";
import {
	applyResolvedStoryPreset,
	resolveRequestedPreset,
} from "./routes-presets.js";
import { toStoryView } from "./routes-stories-views.js";
import type { ApiRouteOptions } from "./routes.js";
import {
	type CardCoverMediaInput,
	type CardExtraPortraitInput,
	cleanupPreparedCardMediaFile,
	commitImportedCardMediaRecords,
	prepareImportedCardMediaFile,
} from "./story-media.js";
import { withWritingMode } from "./story-settings-view.js";

/** 大图角色卡（40–90 MB PNG 经 base64 编码后约 55–120 MB）单独放宽请求体上限。 */
export const CARD_IMPORT_MAX_BODY_BYTES = 128 * 1024 * 1024;

export interface ParsedCardWithMedia {
	readonly parsedCard: ParsedCardHandle;
	readonly coverMedia: CardCoverMediaInput | null;
	readonly extraPortraits: readonly CardExtraPortraitInput[];
}

export function parseCardWithMedia(
	card: ImportCharacterCard,
	cardCodec: CardContentCodec<StoryStore>,
): ParsedCardWithMedia {
	let parsedCard: ParsedCardHandle;
	let coverMedia: CardCoverMediaInput | null = null;
	let extraPortraits: CardExtraPortraitInput[] = [];
	try {
		if (card.format === "png") {
			const pngBytes = decodePngBase64(card.data);
			parsedCard = cardCodec.parseCard({ format: "png", data: pngBytes });
			coverMedia = { bytes: pngBytes, mediaType: "image/png" };
		} else if (card.format === "charx") {
			const charxBytes = decodePngBase64(card.data);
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
				data: card.data,
			});
		}
	} catch (error) {
		throw toBadRequest(error, "card");
	}
	return { parsedCard, coverMedia, extraPortraits };
}

export function parseWorldHandles(
	worlds: readonly string[] | undefined,
	cardCodec: CardContentCodec<StoryStore>,
): ParsedWorldHandle[] {
	return (
		worlds?.map((text, index) => {
			try {
				return cardCodec.parseWorld(text);
			} catch (error) {
				throw toBadRequest(error, `worlds[${index}]`);
			}
		}) ?? []
	);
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
	const { parsedCard, coverMedia, extraPortraits } = parseCardWithMedia(
		request.card,
		cardCodec,
	);
	const parsedWorlds = parseWorldHandles(request.worlds, cardCodec);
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
	const cardFrontend = buildImportedCardFrontendSummary(options, storyId);
	const scopeState = readStoryPluginScopeState(options.store, storyId);
	const pluginSwitches = scopeState.resolved.switches;
	// 重前端角色卡自带开局引导/选单界面，导入初态不抢跑通用开场候选，避免在原卡开场下方塞入无关候选卡。
	if (
		pluginSwitches["native.living-world"] === true &&
		cardFrontend?.hasFrontend !== true
	) {
		enqueueOpeningBackgroundJobs(options.store, storyId);
	}
	if (pluginSwitches["native.visual-stage"] === true) {
		options.onVisualStageStoryReady?.(storyId);
	}
	options.scheduler?.schedule(storyId);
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
		const parsedWorlds = parseWorldHandles(worlds, cardCodec);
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
