import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type StoryStore,
	isJsonObject,
	normalizeEntityName,
} from "@dramaticer/core";
import {
	readStoryTtsSettings,
	synthesizeEndpointSpeech,
	writeStoryTtsSettings,
} from "@dramaticer/media-runtime";
import {
	type SpeechSynthesisPort,
	attributeFloorParagraphs,
} from "@dramaticer/media-runtime";
import type {
	TtsCharacterCandidateView,
	TtsFloorAttributionView,
	TtsStorySettings,
	TtsStoryView,
	TtsVoiceConfig,
} from "@dramaticer/protocol";
import {
	VisualStageHttpError,
	type VisualStageRouteContext,
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireNode,
	requireStory,
	requireText,
	resolveRouteServerPort,
	sendJson,
	toBadRequest,
} from "./routes-common.js";

function buildTtsStoryView(store: StoryStore, storyId: string): TtsStoryView {
	const settings = readStoryTtsSettings(store, storyId);
	const entities = store.listEntities(storyId, { kind: "character" });
	const characters: TtsCharacterCandidateView[] = entities.map((entity) => ({
		entityId: entity.id,
		name: entity.name,
		aliases: entity.aliases,
	}));
	return {
		storyId,
		settings,
		characters,
	};
}

function resolveSpeakVoiceConfig(
	settings: TtsStorySettings,
	body: Record<string, unknown>,
): TtsVoiceConfig {
	let base: TtsVoiceConfig = settings.narrator;
	const speakerKind = body.speakerKind;
	const entityId =
		typeof body.entityId === "string" ? body.entityId.trim() : "";
	const speakerName =
		typeof body.speakerName === "string" ? body.speakerName.trim() : "";

	if (
		speakerKind === "character" ||
		entityId.length > 0 ||
		speakerName.length > 0
	) {
		const byId =
			entityId.length > 0
				? settings.characters.find((item) => item.entityId === entityId)
				: undefined;
		const normName =
			speakerName.length > 0 ? normalizeEntityName(speakerName) : "";
		const byName =
			byId ??
			(normName.length > 0
				? settings.characters.find(
						(item) => normalizeEntityName(item.characterName) === normName,
					)
				: undefined);
		if (byName !== undefined) {
			base = byName.config;
		}
	}

	const overrideRaw = body.voiceOverride;
	if (!isJsonObject(overrideRaw)) return base;
	const voice =
		typeof overrideRaw.voice === "string" && overrideRaw.voice.trim().length > 0
			? overrideRaw.voice.trim()
			: base.voice;
	const rate =
		typeof overrideRaw.rate === "number" && Number.isFinite(overrideRaw.rate)
			? Math.min(2.0, Math.max(0.5, overrideRaw.rate))
			: base.rate;
	const pitch =
		typeof overrideRaw.pitch === "number" && Number.isFinite(overrideRaw.pitch)
			? Math.min(2.0, Math.max(0.5, overrideRaw.pitch))
			: base.pitch;
	const lang =
		typeof overrideRaw.lang === "string" && overrideRaw.lang.trim().length > 0
			? overrideRaw.lang.trim()
			: base.lang;
	return {
		voice,
		rate,
		pitch,
		...(lang === undefined ? {} : { lang }),
	};
}

export function handleStoryTtsGet(
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): void {
	requireStory(ctx.store, storyId);
	const view: TtsStoryView = buildTtsStoryView(ctx.store, storyId);
	sendJson(res, 200, view);
}

export async function handleStoryTtsPut(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): Promise<void> {
	requireStory(ctx.store, storyId);
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["settings"]);
	if (!isJsonObject(body.settings)) {
		throw fieldError("settings", "settings 必须是对象");
	}
	try {
		writeStoryTtsSettings(ctx.store, storyId, body.settings, {
			serverPort: resolveRouteServerPort(ctx),
		});
	} catch (error) {
		throw toBadRequest(error, "settings");
	}
	const view: TtsStoryView = buildTtsStoryView(ctx.store, storyId);
	sendJson(res, 200, view);
}

export async function handleStoryTtsAttribute(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): Promise<void> {
	requireStory(ctx.store, storyId);
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["nodeId", "raw"]);

	let nodeId: string | null = null;
	let rawText: string;

	if (typeof body.raw === "string") {
		rawText = body.raw;
		if (typeof body.nodeId === "string" && body.nodeId.trim().length > 0) {
			nodeId = body.nodeId.trim();
		}
	} else if (typeof body.nodeId === "string" && body.nodeId.trim().length > 0) {
		const node = requireNode(ctx.store, body.nodeId.trim());
		if (node.storyId !== storyId) {
			throw new VisualStageHttpError(
				404,
				"not_found",
				`楼层不属于故事 ${storyId}：${node.id}`,
			);
		}
		nodeId = node.id;
		rawText = node.raw;
	} else {
		throw fieldError("nodeId", "必须提供 nodeId 或 raw");
	}

	const entities = ctx.store.listEntities(storyId, { kind: "character" });
	const paragraphs = attributeFloorParagraphs(rawText, entities);
	const view: TtsFloorAttributionView = {
		storyId,
		nodeId,
		paragraphs,
	};
	sendJson(res, 200, view);
}

function requireSpeechPort(
	port: SpeechSynthesisPort | undefined,
): SpeechSynthesisPort {
	if (port === undefined)
		throw new VisualStageHttpError(409, "conflict", "MCP 配音端口未配置");
	return port;
}

export async function handleStoryTtsSpeak(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: VisualStageRouteContext,
	storyId: string,
): Promise<void> {
	requireStory(ctx.store, storyId);
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, [
		"text",
		"speakerKind",
		"speakerName",
		"entityId",
		"voiceOverride",
	]);
	const text = requireText(body.text, "text");
	const settings = readStoryTtsSettings(ctx.store, storyId);
	if (
		!settings.enabled ||
		(settings.mode !== "endpoint" && settings.mode !== "mcp")
	) {
		throw new VisualStageHttpError(409, "conflict", "当前未开启服务端朗读模式");
	}
	const voiceConfig = resolveSpeakVoiceConfig(settings, body);
	const result =
		settings.mode === "mcp"
			? await requireSpeechPort(ctx.speechPort).synthesize({
					text,
					voice: voiceConfig.voice,
					rate: voiceConfig.rate,
					pitch: voiceConfig.pitch,
					lang: voiceConfig.lang,
					emotion:
						typeof body.speakerName === "string" ? body.speakerName : null,
					backend: settings.mcp,
				})
			: await synthesizeEndpointSpeech({
					settings,
					env: ctx.ttsEnv ?? ctx.imagesEnv,
					text,
					voiceConfig,
					fetchImpl: ctx.ttsFetch,
					serverPort: resolveRouteServerPort(ctx),
				});

	res.writeHead(200, {
		"Content-Type": result.mediaType,
		"Content-Length": result.bytes.byteLength,
		"X-Content-Type-Options": "nosniff",
		"Cache-Control": "no-store",
	});
	res.end(result.bytes);
}
