import type { IncomingMessage, ServerResponse } from "node:http";
import type {
	CanonPageEventView,
	StoryCanonBindingView,
	StoryCanonCursorResult,
	StoryCanonPageView,
	StoryCanonView,
} from "@dramaticer/protocol";
import { canonStore } from "./canon-store.js";
import {
	resolveCanonCursor,
	setCanonAllowFullBookSpoilers,
	setCanonPendingAdvance,
	setCanonWindowMode,
	startCanonFromHere,
} from "./cursor.js";
import {
	editCanonEvent,
	listCanonEventVersionsByEvent,
	listEffectiveCanonTimeline,
	rollbackCanonEvent,
} from "./edits.js";
import {
	CanonHttpError,
	type CanonRouteContext,
	assertKnownKeys,
	fieldError,
	parseIntInRange,
	pathSegments,
	readObjectBody,
	requireMethod,
	requireStory,
	sendJson,
	toBadRequest,
} from "./routes-common.js";
import {
	type CanonCursorRecord,
	isCanonEventField,
	isCanonWindowMode,
} from "./types.js";

/** 当前故事绑定的原著、扮演身份与游标；给前端与 canon/05 用。 */
export function readStoryCanonView(
	ctx: CanonRouteContext,
	storyId: string,
): StoryCanonView {
	const db = canonStore(ctx.store);
	const binding = db.getStoryCanonBinding(storyId);
	if (binding === null) return { bound: null };
	const book = db.getCanonBook(binding.bookId);
	const startEvent = db
		.listCanonEvents(binding.bookId)
		.find((item) => item.id === binding.startEventId);
	const head = ctx.store.getHead(storyId);
	const resolved = resolveCanonCursor(ctx.store, storyId, head?.id ?? null);
	const effectiveTimeline = listEffectiveCanonTimeline(
		ctx.store,
		storyId,
		head?.id ?? null,
	);
	const cursor =
		resolved?.cursor ??
		(head === null ? null : db.getCanonCursor(storyId, head.id)) ??
		db.getLatestCanonCursor(storyId);
	const timeline = effectiveTimeline.map((entry) => ({
		id: entry.event.id,
		title: entry.event.title,
		summary: entry.event.summary,
		eventOrdinal: entry.ordinal,
		chapterOrdinal: entry.event.chapterOrdinal,
		isTurningPoint: entry.event.isTurningPoint,
	}));
	const startTitle =
		effectiveTimeline.find((entry) => entry.event.id === binding.startEventId)
			?.event.title ??
		startEvent?.title ??
		"";
	const view: StoryCanonBindingView = {
		storyId: binding.storyId,
		bookId: binding.bookId,
		bookTitle: book?.title ?? "",
		startEventId: binding.startEventId,
		startEventTitle: startTitle,
		startChapterOrdinal: binding.startChapterOrdinal,
		identityKind: binding.identityKind,
		playerEntityName: binding.playerEntityName,
		playerPage: binding.playerPage,
		allowFullBookSpoilers: binding.allowFullBookSpoilers,
		windowMode: binding.windowMode,
		pendingAdvance: binding.pendingAdvance,
		createdAt: binding.createdAt,
		cursor,
		currentEvent:
			(resolved === null
				? undefined
				: effectiveTimeline[resolved.index]?.event) ??
			startEvent ??
			null,
		timeline,
	};
	return { bound: view };
}

/** 记忆页原著分页：轨道状态、每件事件的有效内容与全部可见版本。 */
function canonPageView(
	ctx: CanonRouteContext,
	storyId: string,
): StoryCanonPageView {
	const db = canonStore(ctx.store);
	const binding = db.getStoryCanonBinding(storyId);
	if (binding === null) return { bound: null };
	const book = db.getCanonBook(binding.bookId);
	if (book === null) return { bound: null };
	const head = ctx.store.getHead(storyId)?.id ?? null;
	const resolved = resolveCanonCursor(ctx.store, storyId, head);
	const entries = listEffectiveCanonTimeline(ctx.store, storyId, head);
	const versions = listCanonEventVersionsByEvent(ctx.store, storyId, head);
	const events: CanonPageEventView[] = entries.map((entry) => ({
		id: entry.event.id,
		eventOrdinal: entry.ordinal,
		chapterOrdinal: entry.event.chapterOrdinal,
		state: entry.state,
		title: entry.event.title,
		summary: entry.event.summary,
		digest: entry.event.digest,
		participants: entry.event.participants,
		location: entry.event.location,
		timeText: entry.event.timeText,
		isTurningPoint: entry.event.isTurningPoint,
		voices: entry.voices,
		passage: entry.passage,
		baseVoices: entry.baseVoices,
		basePassage: entry.basePassage,
		hasText: book.hasText,
		editedFields: entry.editedFields,
		versions: (versions.get(entry.event.id) ?? []).map((version) => ({
			id: version.id,
			field: version.field,
			value: version.value,
			source: version.source,
			nodeId: version.nodeId,
			note: version.note,
			createdAt: version.createdAt,
		})),
	}));
	return {
		bound: {
			storyId,
			bookId: binding.bookId,
			bookTitle: book.title,
			chapterCount: book.chapterCount,
			hasText: book.hasText,
			identityKind: binding.identityKind,
			playerEntityName: binding.playerEntityName,
			allowFullBookSpoilers: binding.allowFullBookSpoilers,
			windowMode: binding.windowMode,
			pendingAdvance: binding.pendingAdvance,
			cursor: resolved?.cursor ?? null,
			currentEventId: resolved?.event.id ?? binding.startEventId,
			events,
		},
	};
}

/** `/api/stories/:id/canon` 与它的子路径：读绑定、改窗口设置、从这里开始、推进 N 件。 */
export async function handleStoryCanonRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	ctx: CanonRouteContext,
	storyId: string,
): Promise<void> {
	requireStory(ctx.store, storyId);
	const db = canonStore(ctx.store);
	const parts = pathSegments(url.pathname);
	const action = parts[3];
	if (action === undefined) {
		requireMethod(method, ["GET"]);
		sendJson(res, 200, readStoryCanonView(ctx, storyId));
		return;
	}
	if (action === "page") {
		requireMethod(method, ["GET"]);
		sendJson(res, 200, canonPageView(ctx, storyId));
		return;
	}
	if (db.getStoryCanonBinding(storyId) === null) {
		throw new CanonHttpError(404, "not_found", "这个故事没有绑定原著");
	}
	if (action === "events") {
		await handleStoryCanonEventAction(req, res, method, ctx, storyId, parts);
		return;
	}
	if (action === "settings") {
		requireMethod(method, ["PATCH"]);
		const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
		assertKnownKeys(body, [
			"allowFullBookSpoilers",
			"windowMode",
			"pendingAdvance",
		]);
		if (body.allowFullBookSpoilers !== undefined) {
			if (typeof body.allowFullBookSpoilers !== "boolean") {
				throw fieldError(
					"allowFullBookSpoilers",
					"allowFullBookSpoilers 必须是布尔值",
				);
			}
			setCanonAllowFullBookSpoilers(
				ctx.store,
				storyId,
				body.allowFullBookSpoilers,
			);
		}
		if (body.windowMode !== undefined) {
			if (!isCanonWindowMode(body.windowMode)) {
				throw fieldError(
					"windowMode",
					"windowMode 只能是 summary_only、summary_voice 或 full_text",
				);
			}
			setCanonWindowMode(ctx.store, storyId, body.windowMode);
		}
		if (body.pendingAdvance !== undefined) {
			const count = parseIntInRange(
				body.pendingAdvance,
				"pendingAdvance",
				0,
				20,
			);
			setCanonPendingAdvance(ctx.store, storyId, count);
		}
		sendJson(res, 200, readStoryCanonView(ctx, storyId));
		return;
	}
	if (action === "advance") {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
		assertKnownKeys(body, ["count"]);
		const count = parseIntInRange(body.count ?? 1, "count", 1, 20);
		setCanonPendingAdvance(ctx.store, storyId, count);
		sendJson(res, 200, readStoryCanonView(ctx, storyId));
		return;
	}
	if (action === "cursor") {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
		assertKnownKeys(body, ["eventId", "nodeId"]);
		const eventId = parseIntInRange(
			body.eventId,
			"eventId",
			1,
			Number.MAX_SAFE_INTEGER,
		);
		if (body.nodeId !== undefined && typeof body.nodeId !== "string") {
			throw fieldError("nodeId", "nodeId 必须是字符串");
		}
		let cursor: CanonCursorRecord;
		try {
			cursor = startCanonFromHere(
				ctx.store,
				storyId,
				eventId,
				typeof body.nodeId === "string" ? body.nodeId : undefined,
			);
		} catch (error) {
			throw toBadRequest(error, "canon");
		}
		const result: StoryCanonCursorResult = {
			cursor,
			canon: readStoryCanonView(ctx, storyId),
		};
		sendJson(res, 200, result);
		return;
	}
	throw new CanonHttpError(404, "not_found", "没有这个接口");
}

async function handleStoryCanonEventAction(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	ctx: CanonRouteContext,
	storyId: string,
	parts: readonly string[],
): Promise<void> {
	const rawEventId = parts[4];
	const verb = parts[5];
	if (
		rawEventId === undefined ||
		!/^\d+$/.test(rawEventId) ||
		(verb !== "edit" && verb !== "rollback") ||
		parts.length !== 6
	) {
		throw new CanonHttpError(404, "not_found", "没有这个接口");
	}
	const eventId = Number(rawEventId);
	if (verb === "edit") {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
		assertKnownKeys(body, ["field", "value", "nodeId"]);
		if (!isCanonEventField(body.field)) {
			throw fieldError(
				"field",
				"field 只能是 title、summary、digest、voices 或 passage",
			);
		}
		if (body.value === undefined) {
			throw fieldError("value", "缺少 value");
		}
		if (
			body.nodeId !== undefined &&
			body.nodeId !== null &&
			typeof body.nodeId !== "string"
		) {
			throw fieldError("nodeId", "nodeId 必须是字符串或 null");
		}
		try {
			editCanonEvent(ctx.store, storyId, {
				eventId,
				field: body.field,
				value: body.value,
				nodeId:
					body.nodeId === undefined
						? undefined
						: (body.nodeId as string | null),
			});
		} catch (error) {
			throw toBadRequest(error, "value");
		}
		sendJson(res, 200, canonPageView(ctx, storyId));
		return;
	}
	requireMethod(method, ["POST"]);
	const body = await readObjectBody(req, ctx.maxJsonBodyBytes);
	assertKnownKeys(body, ["versionId", "field", "nodeId"]);
	if (body.field !== undefined && !isCanonEventField(body.field)) {
		throw fieldError(
			"field",
			"field 只能是 title、summary、digest、voices 或 passage",
		);
	}
	if (body.nodeId !== undefined && typeof body.nodeId !== "string") {
		throw fieldError("nodeId", "nodeId 必须是字符串");
	}
	const versionId =
		body.versionId === undefined
			? undefined
			: parseIntInRange(
					body.versionId,
					"versionId",
					1,
					Number.MAX_SAFE_INTEGER,
				);
	try {
		rollbackCanonEvent(ctx.store, storyId, {
			eventId,
			...(versionId === undefined ? {} : { versionId }),
			...(body.field === undefined ? {} : { field: body.field }),
			...(body.nodeId === undefined ? {} : { nodeId: body.nodeId as string }),
		});
	} catch (error) {
		throw toBadRequest(error, "canon");
	}
	sendJson(res, 200, canonPageView(ctx, storyId));
}
