import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type AssistantAction,
	AssistantActionError,
	AssistantActionPayloadError,
	approveAssistantAction,
	isAssistantActionStatus,
	rejectAssistantAction,
} from "@dramaticer/core";
import type {
	AssistantActionDecisionView,
	AssistantActionListView,
	RejectAssistantActionRequest,
} from "@dramaticer/protocol";
import { type AssistantRouteOptions, readLimit } from "./assistant-common.js";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireText,
} from "./routes-common.js";

export function handleActionList(
	res: ServerResponse,
	url: URL,
	options: AssistantRouteOptions,
): void {
	const rawStatus = url.searchParams.get("status");
	const status =
		rawStatus === null || rawStatus === "pending"
			? "pending"
			: rawStatus === "all"
				? undefined
				: rawStatus;
	if (status !== undefined && !isAssistantActionStatus(status)) {
		throw fieldError(
			"status",
			"status 只能是 all、pending、approved 或 rejected",
		);
	}
	const storyId = url.searchParams.get("storyId") ?? undefined;
	if (storyId !== undefined && options.store.getStory(storyId) === null) {
		throw new HttpError(404, "not_found", `故事不存在：${storyId}`, {
			path: "storyId",
		});
	}
	const conversationId = url.searchParams.get("conversationId") ?? undefined;
	if (
		conversationId !== undefined &&
		options.store.getAssistantConversation(conversationId) === null
	) {
		throw new HttpError(404, "not_found", `助手会话不存在：${conversationId}`, {
			path: "conversationId",
		});
	}
	const actions = options.store.listAssistantActions({
		...(conversationId === undefined ? {} : { conversationId }),
		...(storyId === undefined ? {} : { storyId }),
		...(status === undefined ? {} : { status }),
		limit: readLimit(url, 50),
	});
	const body: AssistantActionListView = { actions };
	sendJson(res, 200, body);
}

export async function handleActionApprove(
	req: IncomingMessage,
	res: ServerResponse,
	options: AssistantRouteOptions,
	id: string,
): Promise<void> {
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, []);
	let action: AssistantAction;
	try {
		action = await approveAssistantAction(options.store, id, {
			...(options.applyChannelsAction === undefined
				? {}
				: { applyChannels: options.applyChannelsAction }),
			...(options.validateImageConfig === undefined
				? {}
				: { validateImageConfig: options.validateImageConfig }),
		});
	} catch (error) {
		throw toActionDecisionError(error);
	}
	const view: AssistantActionDecisionView = { action };
	options.eventHub?.publish("assistant.updated", {
		...(action.storyId ? { storyId: action.storyId } : {}),
		detail: { actionId: action.id, status: action.status },
	});
	sendJson(res, 200, view);
}

export async function handleActionReject(
	req: IncomingMessage,
	res: ServerResponse,
	options: AssistantRouteOptions,
	id: string,
): Promise<void> {
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["reason"]);
	const request: RejectAssistantActionRequest = {
		reason: requireText(body.reason, "reason"),
	};
	let action: AssistantAction;
	try {
		action = rejectAssistantAction(options.store, id, request.reason);
	} catch (error) {
		throw toActionDecisionError(error);
	}
	const view: AssistantActionDecisionView = { action };
	options.eventHub?.publish("assistant.updated", {
		...(action.storyId ? { storyId: action.storyId } : {}),
		detail: { actionId: action.id, status: action.status },
	});
	sendJson(res, 200, view);
}

/** 动作不存在映射 404、已决定映射 409、载荷非法映射 400；都保留原状态。 */
function toActionDecisionError(error: unknown): HttpError {
	if (error instanceof HttpError) return error;
	if (error instanceof AssistantActionError) {
		return error.code === "not_found"
			? new HttpError(404, "not_found", error.message)
			: new HttpError(409, "conflict", error.message);
	}
	if (error instanceof AssistantActionPayloadError) {
		return new HttpError(400, "bad_request", error.message);
	}
	return new HttpError(
		400,
		"bad_request",
		error instanceof Error ? error.message : String(error),
	);
}
