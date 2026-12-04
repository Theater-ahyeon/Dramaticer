import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type {
	ExportChatResult,
	ImportChatResult,
	ImportStoryRequest,
} from "@dramaticer/protocol";
import {
	type StChatDocument,
	type StChatEntry,
	exportChatDocument,
	importChatToStore,
	parseChatDocument,
	serializeChatJsonl,
} from "@dramaticer/st-compat";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
	requireRawText,
	requireStory,
	toBadRequest,
} from "./routes-common.js";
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
	const body = await readObjectBody(
		req,
		Math.max(options.maxJsonBodyBytes, CARD_IMPORT_MAX_BODY_BYTES),
	);
	assertKnownKeys(body, ["title", "content", "card", "worlds"]);
	if (body.title !== undefined && typeof body.title !== "string") {
		throw fieldError("title", "title 必须是字符串");
	}
	const customTitle =
		typeof body.title === "string" && body.title.trim().length > 0
			? body.title.trim()
			: null;
	const content = requireRawText(body.content, "content");

	let doc: StChatDocument;
	try {
		doc = await parseChatDocument([content]);
	} catch (error) {
		throw toBadRequest(error, "content");
	}

	let cardRequest: ImportStoryRequest | undefined;
	let parsedCard: ReturnType<typeof parseCardAndWorlds> | undefined;
	if (body.card !== undefined) {
		const card = parseCardPayload(body.card);
		const worlds = parseWorldPayload(body.worlds);
		cardRequest = { card, worlds };
		parsedCard = parseCardAndWorlds(cardRequest);
	} else if (body.worlds !== undefined) {
		throw fieldError("worlds", "提供 worlds 时必须同时提供 card");
	}

	const storyId = randomUUID();
	const headerTitle =
		doc.header.characterName !== null &&
		doc.header.characterName.trim().length > 0
			? doc.header.characterName.trim()
			: null;
	const cardTitle =
		parsedCard !== undefined && parsedCard.parsedCard.name.trim().length > 0
			? parsedCard.parsedCard.name.trim()
			: null;
	const resolvedTitle = customTitle ?? headerTitle ?? cardTitle ?? "导入的聊天";

	const entries: StChatEntry[] = [
		{ kind: "header", header: doc.header },
		...doc.messages.map(
			(message): StChatEntry => ({ kind: "message", message }),
		),
	];
	let importedChat: Awaited<ReturnType<typeof importChatToStore>>;
	try {
		importedChat = await importChatToStore(options.store, entries, {
			storyId,
			title: resolvedTitle,
		});
	} catch (error) {
		throw toBadRequest(error, "content");
	}

	let importedCardCounts: ImportChatResult["importedCard"];
	if (cardRequest !== undefined && parsedCard !== undefined) {
		const importedCard = await applyImportInTransaction(
			options,
			storyId,
			cardRequest,
			parsedCard,
		);
		importedCardCounts = toImportedCounts(importedCard);
	}

	const result: ImportChatResult = {
		story: toStoryView(requireStory(options.store, storyId), options.store),
		mainPathNodeIds: importedChat.mainPathNodeIds,
		nodeCount: importedChat.nodeCount,
		stateDiffCount: importedChat.stateDiffCount,
		authorNoteImported: importedChat.authorNoteImported,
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
): void {
	const story = requireStory(options.store, storyId);
	let doc: StChatDocument;
	try {
		doc = exportChatDocument(options.store, { storyId: story.id });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (message.includes("还没有楼层")) {
			throw new HttpError(409, "conflict", message);
		}
		throw toBadRequest(error, "storyId");
	}
	const result: ExportChatResult = {
		storyId: story.id,
		fileName: buildChatFileName(story.title, story.id),
		format: "jsonl",
		content: serializeChatJsonl(doc),
		messageCount: doc.messages.length,
	};
	sendJson(res, 200, result);
}
