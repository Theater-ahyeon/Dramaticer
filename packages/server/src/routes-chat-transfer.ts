import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type ParsedChatHandle,
	normalizeEntityName,
	readImportAuditWarnings,
} from "@dramaticer/core";
import type { ExportChatResult, ImportChatResult } from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireExtensionCodec,
	requireMethod,
	requireRawText,
	requireStory,
	toBadRequest,
} from "./routes-common.js";
import { resolveRequestedPersona } from "./routes-personas.js";
import {
	applyResolvedStoryPreset,
	resolveRequestedPreset,
} from "./routes-presets.js";
import {
	CARD_IMPORT_MAX_BODY_BYTES,
	applyImportInTransaction,
	parseCardAndWorlds,
	parseCardPayload,
	parseWorldPayload,
	toImportedCounts,
	toStoryView,
} from "./routes-stories.js";
import type { ApiRouteOptions } from "./routes.js";

const FILE_NAME_ILLEGAL = /[\\/:*?"<>|]/g;
const CHAT_HEADER_PLACEHOLDER_NAMES = new Set([
	"unused",
	"assistant",
	"system",
	"null",
	"character",
]);

function buildChatFileName(title: string, storyId: string): string {
	const fromTitle = title.replace(FILE_NAME_ILLEGAL, "_").trim();
	const fromId = storyId.replace(FILE_NAME_ILLEGAL, "_").trim();
	const stem = fromTitle.length > 0 ? fromTitle : fromId;
	return `${stem.length > 0 ? stem : "chat"}.jsonl`;
}

/** `POST /api/stories/from-chat`：从 JSONL 对话记录新建故事（可附带角色卡补充设定）。 */
export async function handleCreateFromChat(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
): Promise<void> {
	requireMethod(method, ["POST"]);
	const chatCodec = requireExtensionCodec(
		options.extensions.content.chat,
		"聊天记录",
		options.store,
	);
	const body = await readObjectBody(
		req,
		Math.max(options.maxJsonBodyBytes, CARD_IMPORT_MAX_BODY_BYTES),
	);
	assertKnownKeys(body, [
		"title",
		"content",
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
	if (body.title !== undefined && typeof body.title !== "string") {
		throw fieldError("title", "title 必须是字符串");
	}
	const customTitle =
		typeof body.title === "string" && body.title.trim().length > 0
			? body.title.trim()
			: null;
	const rawContent = requireRawText(body.content, "content");
	const content = rawContent.replace(/(?:\r?\n[ \t]*)+$/, "");

	let doc: ParsedChatHandle;
	try {
		doc = await chatCodec.parseChat(content);
	} catch (error) {
		throw toBadRequest(error, "content");
	}

	let cardRequest: Parameters<typeof parseCardAndWorlds>[0] | undefined;
	let parsedCard: ReturnType<typeof parseCardAndWorlds> | undefined;
	let cardCodec:
		| NonNullable<ApiRouteOptions["extensions"]["content"]["card"]>
		| undefined;
	if (body.card !== undefined) {
		cardCodec = requireExtensionCodec(
			options.extensions.content.card,
			"角色卡",
			options.store,
		);
		const card = parseCardPayload(body.card);
		const worlds = parseWorldPayload(body.worlds);
		cardRequest = { card, worlds };
		parsedCard = parseCardAndWorlds(cardRequest, cardCodec);
	} else if (body.worlds !== undefined) {
		throw fieldError("worlds", "提供 worlds 时必须同时提供 card");
	}

	const storyId = randomUUID();
	const rawHeaderTitle =
		doc.characterName !== null && doc.characterName.trim().length > 0
			? doc.characterName.trim()
			: null;
	const headerTitle =
		rawHeaderTitle !== null &&
		!CHAT_HEADER_PLACEHOLDER_NAMES.has(rawHeaderTitle.toLowerCase())
			? rawHeaderTitle
			: null;
	const cardTitle =
		parsedCard !== undefined && parsedCard.parsedCard.name.trim().length > 0
			? parsedCard.parsedCard.name.trim()
			: null;
	const resolvedTitle = customTitle ?? cardTitle ?? headerTitle ?? "导入的聊天";

	let importedChat: Awaited<ReturnType<typeof chatCodec.importChat>>;
	try {
		importedChat = await chatCodec.importChat(options.store, doc, {
			storyId,
			title: resolvedTitle,
		});
	} catch (error) {
		throw toBadRequest(error, "content");
	}

	let importedCardCounts: ImportChatResult["importedCard"];
	if (
		cardRequest !== undefined &&
		parsedCard !== undefined &&
		cardCodec !== undefined
	) {
		const importedCard = await applyImportInTransaction(
			options,
			storyId,
			cardRequest,
			parsedCard,
			cardCodec,
		);
		importedCardCounts = toImportedCounts(importedCard);
	}
	// 无附带角色卡的纯 .jsonl 导入时，若头部包含有效角色名则预置人物实体，确保玩家点击「补建记忆与百科」后可汇编出百科页。
	if (
		headerTitle !== null &&
		normalizeEntityName(headerTitle).length > 0 &&
		options.store.findEntityByName(storyId, headerTitle) === null
	) {
		options.store.upsertEntity({
			storyId,
			kind: "character",
			name: headerTitle,
			description: "",
			source: "import",
		});
	}
	if (personaText !== null) {
		options.store.updateStorySettings(storyId, { persona: personaText });
	}
	applyResolvedStoryPreset(options, storyId, resolvedPreset);

	const warnings = readImportAuditWarnings(options.store, storyId);
	const result: ImportChatResult = {
		story: toStoryView(requireStory(options.store, storyId), options.store),
		mainPathNodeIds: importedChat.mainPathNodeIds,
		nodeCount: importedChat.nodeCount,
		stateDiffCount: importedChat.stateDiffCount,
		authorNoteImported: importedChat.authorNoteImported,
		...(warnings.length > 0 ? { warnings } : {}),
		...(importedCardCounts === undefined
			? {}
			: { importedCard: importedCardCounts }),
	};
	sendJson(res, 201, result);
}

/** `GET /api/stories/:id/export-chat`：将当前主路径及同楼候选导出为 JSONL 对话记录。 */
export function handleExportChat(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
	url?: URL,
): void {
	const story = requireStory(options.store, storyId);
	const chatCodec = requireExtensionCodec(
		options.extensions.content.chat,
		"聊天记录",
	);
	const rawExclude =
		url?.searchParams.get("excludeOoc") ??
		url?.searchParams.get("excludeDirectorCues");
	const excludeDirectorCues = rawExclude === "1" || rawExclude === "true";
	let exported: ReturnType<typeof chatCodec.exportChat>;
	try {
		exported = chatCodec.exportChat(
			options.store,
			story.id,
			excludeDirectorCues ? { excludeDirectorCues: true } : undefined,
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (message.includes("还没有楼层")) {
			throw new HttpError(409, "conflict", message);
		}
		throw toBadRequest(error, "storyId");
	}
	if (exported.format !== "jsonl") {
		throw toBadRequest(
			new Error(`不支持的聊天导出格式：${exported.format}`),
			"storyId",
		);
	}
	const result: ExportChatResult = {
		storyId: story.id,
		fileName: buildChatFileName(story.title, story.id),
		format: exported.format,
		content: exported.content,
		messageCount: exported.messageCount,
	};
	sendJson(res, 200, result);
}
