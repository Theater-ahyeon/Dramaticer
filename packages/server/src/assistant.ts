import type { IncomingMessage, ServerResponse } from "node:http";
import {
	AssistantConversationHasPendingActionsError,
	buildAssistantSystemPrompt,
	estimateAssistantContext,
	getAssistantSkill,
	listAssistantSkills,
} from "@dramaticer/core";
import {
	type AssistantConversationDetailView,
	type AssistantConversationListView,
	type AssistantConversationView,
	type AssistantPermission,
	type AssistantSkillId,
	type AssistantSkillListView,
	type AssistantThinking,
	type CreateAssistantConversationRequest,
	type UpdateAssistantConversationRequest,
	isAssistantSkillId,
} from "@dramaticer/protocol";
import {
	handleActionApprove,
	handleActionList,
	handleActionReject,
} from "./assistant-actions.js";
import {
	type AssistantRouteOptions,
	readCompactionThreshold,
	readContextBudget,
	readLimit,
	readNullableText,
	readPermission,
	readStoryIdQuery,
	readThinking,
	requireConversation,
	requireConversationSkill,
	toConversationView,
} from "./assistant-common.js";
import {
	handleConversationEvents,
	handleConversationStatus,
	handleConversationStream,
} from "./assistant-events.js";
import {
	handleConversationAbort,
	handleConversationCancel,
	handleConversationCompact,
	handleConversationMessage,
} from "./assistant-turns.js";
import { HttpError, sendEmpty, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
	requireText,
} from "./routes-common.js";

export {
	AssistantCompactionCoordinator,
	type AssistantRouteOptions,
	AssistantRunCoordinator,
	type AssistantRunTicket,
} from "./assistant-common.js";

const PATH_PREFIX = "/api/assistant";

/** 处理 `/api/assistant` 下的会话接口；不认识的路径返回 404。 */
export async function handleAssistantRequest(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: AssistantRouteOptions,
): Promise<void> {
	if (
		url.pathname !== PATH_PREFIX &&
		!url.pathname.startsWith(`${PATH_PREFIX}/`)
	) {
		throw new HttpError(404, "not_found", "没有这个接口");
	}
	const parts = assistantPathSegments(url.pathname);
	const [collection, id, action] = parts;
	if (collection === "skills") {
		if (id !== undefined) {
			throw new HttpError(404, "not_found", "没有这个接口");
		}
		requireMethod(method, ["GET"]);
		handleSkillList(res);
		return;
	}
	if (collection === "actions") {
		if (id === undefined) {
			requireMethod(method, ["GET"]);
			handleActionList(res, url, options);
			return;
		}
		if (action === "approve") {
			requireMethod(method, ["POST"]);
			await handleActionApprove(req, res, options, id);
			return;
		}
		if (action === "reject") {
			requireMethod(method, ["POST"]);
			await handleActionReject(req, res, options, id);
			return;
		}
		throw new HttpError(404, "not_found", "没有这个接口");
	}
	if (collection !== "conversations") {
		throw new HttpError(404, "not_found", "没有这个接口");
	}
	if (id === undefined) {
		if (method === "GET") {
			handleConversationList(res, url, options);
			return;
		}
		requireMethod(method, ["POST"]);
		await handleConversationCreate(req, res, options);
		return;
	}
	if (action === undefined) {
		if (method === "GET") {
			handleConversationDetail(res, options, id);
			return;
		}
		if (method === "PATCH") {
			await handleConversationUpdate(req, res, options, id);
			return;
		}
		if (method === "DELETE") {
			handleConversationDelete(res, options, id);
			return;
		}
		throw new HttpError(405, "bad_request", `不支持的请求方法：${method}`);
	}
	if (action === "status") {
		requireMethod(method, ["GET"]);
		handleConversationStatus(res, options, id);
		return;
	}
	if (action === "events") {
		requireMethod(method, ["GET"]);
		await handleConversationEvents(req, res, url, options, id);
		return;
	}
	if (action === "stream") {
		requireMethod(method, ["GET"]);
		await handleConversationStream(req, res, url, options, id);
		return;
	}
	if (action === "messages") {
		requireMethod(method, ["POST"]);
		await handleConversationMessage(req, res, options, id);
		return;
	}
	if (action === "abort") {
		requireMethod(method, ["POST"]);
		await handleConversationAbort(res, options, id);
		return;
	}
	if (action === "cancel") {
		requireMethod(method, ["POST"]);
		await handleConversationCancel(res, options, id);
		return;
	}
	if (action === "compact") {
		requireMethod(method, ["POST"]);
		await handleConversationCompact(req, res, options, id);
		return;
	}
	throw new HttpError(404, "not_found", "没有这个接口");
}

function handleSkillList(res: ServerResponse): void {
	const body: AssistantSkillListView = {
		skills: listAssistantSkills().map((skill) => ({
			id: skill.id,
			name: skill.name,
			description: skill.description,
			defaultPermission: skill.defaultPermission,
			tools: [...skill.toolNames],
		})),
	};
	sendJson(res, 200, body);
}

function handleConversationList(
	res: ServerResponse,
	url: URL,
	options: AssistantRouteOptions,
): void {
	const rawQuery = url.searchParams.get("query");
	const query = rawQuery === null ? "" : rawQuery.trim();
	if (query.includes("\u0000")) {
		throw fieldError("query", "query 不能包含空字符");
	}
	const storyId = readStoryIdQuery(url);
	if (storyId !== null && options.store.getStory(storyId) === null) {
		throw new HttpError(404, "not_found", `故事不存在：${storyId}`, {
			path: "storyId",
		});
	}
	const limit = readLimit(url, 20);
	if (query.length === 0) {
		const conversations = options.store
			.listAssistantConversations({ storyId: storyId ?? undefined, limit })
			.map(toConversationView);
		const body: AssistantConversationListView = { conversations };
		sendJson(res, 200, body);
		return;
	}
	const hits = options.store.searchAssistantConversations(query, {
		storyId: storyId ?? undefined,
		limit,
	});
	const body: AssistantConversationListView = {
		conversations: hits.map((hit) => toConversationView(hit.conversation)),
		matches: hits.map((hit) => ({
			matchedIn: hit.matchedIn,
			snippet: hit.snippet,
			messageOrdinal: hit.messageOrdinal,
			score: hit.score,
		})),
	};
	sendJson(res, 200, body);
}

async function handleConversationCreate(
	req: IncomingMessage,
	res: ServerResponse,
	options: AssistantRouteOptions,
): Promise<void> {
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, [
		"storyId",
		"skill",
		"title",
		"permission",
		"modelAlias",
		"thinking",
		"contextBudget",
		"compactionThreshold",
	]);
	if (
		!isAssistantSkillId(body.skill) ||
		getAssistantSkill(body.skill) === null
	) {
		throw fieldError(
			"skill",
			`skill 必须是已注册的技能 id：${String(body.skill)}`,
		);
	}
	const storyId =
		body.storyId === undefined
			? null
			: readNullableText(body.storyId, "storyId");
	if (storyId !== null && options.store.getStory(storyId) === null) {
		throw new HttpError(404, "not_found", `故事不存在：${storyId}`, {
			path: "storyId",
		});
	}
	const request: CreateAssistantConversationRequest = {
		skill: body.skill,
		...(storyId === null ? {} : { storyId }),
		...(body.title === undefined
			? {}
			: { title: requireText(body.title, "title") }),
		...(body.permission === undefined
			? {}
			: { permission: readPermission(body.permission, "permission") }),
		...(body.modelAlias === undefined
			? {}
			: { modelAlias: readNullableText(body.modelAlias, "modelAlias") }),
		...(body.thinking === undefined
			? {}
			: { thinking: readThinking(body.thinking, "thinking") }),
		...(body.contextBudget === undefined
			? {}
			: {
					contextBudget: readContextBudget(body.contextBudget, "contextBudget"),
				}),
		...(body.compactionThreshold === undefined
			? {}
			: {
					compactionThreshold: readCompactionThreshold(
						body.compactionThreshold,
						"compactionThreshold",
					),
				}),
	};
	const conversation = options.store.createAssistantConversation(request);
	const view: AssistantConversationView = toConversationView(conversation);
	options.eventHub?.publish("assistant.updated", {
		...(view.storyId ? { storyId: view.storyId } : {}),
		detail: { conversationId: view.id, action: "created" },
	});
	sendJson(res, 201, view);
}

function handleConversationDetail(
	res: ServerResponse,
	options: AssistantRouteOptions,
	id: string,
): void {
	const conversation = requireConversation(options.store, id);
	const skill = requireConversationSkill(conversation);
	const systemPrompt = buildAssistantSystemPrompt({
		skill: skill.id,
		instructions: skill.instructions,
	});
	const messages = options.store.getAssistantMessages(id);
	const compaction = options.store.getAssistantCompaction(id);
	const body: AssistantConversationDetailView = {
		conversation: toConversationView(conversation),
		messages,
		compaction,
		context: estimateAssistantContext({
			systemPrompt,
			messages,
			compaction,
			contextBudget: conversation.contextBudget,
		}),
	};
	sendJson(res, 200, body);
}

async function handleConversationUpdate(
	req: IncomingMessage,
	res: ServerResponse,
	options: AssistantRouteOptions,
	id: string,
): Promise<void> {
	requireConversation(options.store, id);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, [
		"title",
		"skill",
		"permission",
		"modelAlias",
		"thinking",
		"contextBudget",
		"compactionThreshold",
	]);
	const update: {
		title?: string;
		skill?: AssistantSkillId;
		permission?: AssistantPermission;
		modelAlias?: string | null;
		thinking?: AssistantThinking;
		contextBudget?: number;
		compactionThreshold?: number;
	} = {};
	if (body.title !== undefined) update.title = requireText(body.title, "title");
	if (body.skill !== undefined) {
		if (
			!isAssistantSkillId(body.skill) ||
			getAssistantSkill(body.skill) === null
		) {
			throw fieldError(
				"skill",
				`skill 必须是已注册的技能 id：${String(body.skill)}`,
			);
		}
		update.skill = body.skill;
	}
	if (body.permission !== undefined) {
		update.permission = readPermission(body.permission, "permission");
	}
	if (body.modelAlias !== undefined) {
		update.modelAlias = readNullableText(body.modelAlias, "modelAlias");
	}
	if (body.thinking !== undefined) {
		update.thinking = readThinking(body.thinking, "thinking");
	}
	if (body.contextBudget !== undefined) {
		update.contextBudget = readContextBudget(
			body.contextBudget,
			"contextBudget",
		);
	}
	if (body.compactionThreshold !== undefined) {
		update.compactionThreshold = readCompactionThreshold(
			body.compactionThreshold,
			"compactionThreshold",
		);
	}
	if (Object.keys(update).length === 0) {
		throw fieldError("body", "更新至少需要一个字段");
	}
	const request: UpdateAssistantConversationRequest = update;
	const conversation = options.store.updateAssistantConversation(id, request);
	const view: AssistantConversationView = toConversationView(conversation);
	options.eventHub?.publish("assistant.updated", {
		...(view.storyId ? { storyId: view.storyId } : {}),
		detail: { conversationId: view.id, action: "updated" },
	});
	sendJson(res, 200, view);
}

function handleConversationDelete(
	res: ServerResponse,
	options: AssistantRouteOptions,
	id: string,
): void {
	const conversation = requireConversation(options.store, id);
	try {
		options.store.deleteAssistantConversation(id);
	} catch (error) {
		if (error instanceof AssistantConversationHasPendingActionsError) {
			throw new HttpError(409, "conflict", error.message, {
				pendingActions: error.pendingCount,
			});
		}
		throw error;
	}
	options.eventHub?.publish("assistant.updated", {
		...(conversation.storyId ? { storyId: conversation.storyId } : {}),
		detail: { conversationId: id, action: "deleted" },
	});
	sendEmpty(res, 204);
}

function assistantPathSegments(pathname: string): string[] {
	const body = pathname.slice(PATH_PREFIX.length);
	if (body.length === 0 || body === "/") return [];
	return body
		.split("/")
		.filter((segment) => segment.length > 0)
		.map((segment) => {
			try {
				return decodeURIComponent(segment);
			} catch {
				throw fieldError("path", "请求路径里的编码不合法");
			}
		});
}
