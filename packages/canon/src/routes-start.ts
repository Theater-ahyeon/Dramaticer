import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { StartCanonStoryResult } from "@dramaticer/protocol";
import { canonStore } from "./canon-store.js";
import {
	CanonHttpError,
	type CanonPreparedCardImport,
	type CanonRouteContext,
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireStory,
	requireText,
	sendJson,
	toBadRequest,
} from "./routes-common.js";
import { readStoryCanonView } from "./routes-story.js";
import { type CanonStartResult, startCanonStory } from "./start.js";
import { isCanonIdentityKind } from "./types.js";

/** 一步建故事并装原著；可选叠加一张角色卡提供文风与规则。 */
export async function handleStartCanonStoryRoute(
	req: IncomingMessage,
	res: ServerResponse,
	ctx: CanonRouteContext,
): Promise<void> {
	const support = ctx.startStorySupport;
	if (support === undefined) {
		throw new CanonHttpError(
			501,
			"not_implemented",
			"当前服务未配置原著开局宿主适配",
		);
	}
	const body = await readObjectBody(
		req,
		Math.max(ctx.maxJsonBodyBytes, support.maxCardBodyBytes),
	);
	assertKnownKeys(body, [
		"title",
		"bookId",
		"startEventId",
		"identityKind",
		"playerName",
		"personaId",
		"persona",
		"card",
		"worlds",
	]);
	const bookId = requireText(body.bookId, "bookId");
	if (!isCanonIdentityKind(body.identityKind)) {
		throw fieldError("identityKind", "identityKind 只能是 canon 或 custom");
	}
	const identityKind = body.identityKind;
	const { playerNameFallback, personaText } = support.resolvePersona(body);
	const playerName =
		body.playerName === undefined &&
		identityKind === "custom" &&
		playerNameFallback !== null
			? playerNameFallback
			: requireText(body.playerName, "playerName");
	if (body.title !== undefined && typeof body.title !== "string") {
		throw fieldError("title", "title 必须是字符串");
	}
	const title =
		typeof body.title === "string" && body.title.trim().length > 0
			? body.title.trim()
			: undefined;
	const persona =
		identityKind === "custom" ? (personaText ?? undefined) : undefined;
	let startEventId: number | undefined;
	if (body.startEventId !== undefined) {
		const value = body.startEventId;
		if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
			throw fieldError("startEventId", "startEventId 必须是正整数");
		}
		startEventId = value;
	}
	const storyId = randomUUID();
	const prepared: CanonPreparedCardImport | null =
		await support.prepareCardImport(body, storyId);
	let outcome: {
		readonly started: CanonStartResult;
		readonly cardName: string | null;
	};
	try {
		outcome = ctx.store.uow.run(() => {
			if (prepared !== null && prepared.prepareStory !== undefined) {
				const fallbackTitle =
					title ??
					canonStore(ctx.store).getCanonBook(bookId)?.title ??
					"新故事";
				prepared.prepareStory(fallbackTitle);
			}
			const started = startCanonStory(ctx.store, {
				...(prepared === null ? {} : { storyId }),
				bookId,
				...(title === undefined ? {} : { title }),
				...(startEventId === undefined ? {} : { startEventId }),
				identity: {
					kind: identityKind,
					name: playerName,
					...(persona === undefined ? {} : { persona }),
				},
			});
			const cardName =
				prepared === null
					? null
					: prepared.applyInTransaction(started.story.id);
			return { started, cardName };
		});
	} catch (error) {
		await prepared?.cleanup();
		throw toBadRequest(error, "canon");
	}
	const canonView = readStoryCanonView(ctx, outcome.started.story.id);
	if (canonView.bound === null) {
		throw new Error("原著绑定写入后读取失败");
	}
	requireStory(ctx.store, outcome.started.story.id);
	const result: StartCanonStoryResult = {
		story: support.toStoryView(outcome.started.story.id),
		canon: canonView.bound,
		cardName: outcome.cardName,
	};
	sendJson(res, 201, result);
}
