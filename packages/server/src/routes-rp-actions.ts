import type { IncomingMessage, ServerResponse } from "node:http";
import {
	LlmAllChannelsFailedError,
	LlmProviderError,
	appendReversePlayerEdit,
	editNodeKeepDownstream,
	impersonatePlayerTurn,
	isCasConflictError,
	isJsonObject,
} from "@dramaticer/core";
import type {
	ActiveTurnAttachView,
	ActiveTurnTakeoverResponse,
	ApiErrorBody,
	EditKeepDownstreamResponse,
	ImpersonateSseEventMap,
	NodeAttachmentCreateResponse,
	NodeAttachmentKind,
	NodeAttachmentsListResponse,
	NodeFlagsUpdateResponse,
	UndoPlayerEditResponse,
} from "@dramaticer/protocol";
import { resolveResumeFromSeq, wantsSseStream } from "./detached-stream-hub.js";
import { HttpError, readOptionalJsonBody, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	readOptionalCasGuard,
	requireMethod,
	requireNode,
	requireRawText,
	requireStory,
	requireText,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";
import { createSseStream } from "./sse.js";

const ATTACHMENT_KINDS = new Set<NodeAttachmentKind>([
	"image",
	"audio",
	"file",
]);

/** 分发 W2-C 高频 RP 动作、楼层标记/附件、事件溯源撤销与多端只读挂接/接管路由。 */
export async function handleRpActionsRoute(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	parts: readonly string[],
	options: ApiRouteOptions,
): Promise<boolean> {
	const [first, second, third, fourth] = parts;
	if (first === "stories" && second !== undefined) {
		if (third === "impersonate" && parts.length === 3) {
			requireMethod(method, ["POST"]);
			await handleImpersonate(req, res, options, second);
			return true;
		}
		if (third === "undo-edit" && parts.length === 3) {
			requireMethod(method, ["POST"]);
			await handleUndoEdit(req, res, options, second);
			return true;
		}
		if (third === "turns" && fourth === "attach" && parts.length === 4) {
			requireMethod(method, ["GET"]);
			await handleTurnsAttach(req, res, url, options, second);
			return true;
		}
		if (third === "turns" && fourth === "takeover" && parts.length === 4) {
			requireMethod(method, ["POST"]);
			await handleTurnsTakeover(req, res, options, second);
			return true;
		}
	}
	if (first === "nodes" && second !== undefined && parts.length === 3) {
		if (third === "flags") {
			requireMethod(method, ["PATCH"]);
			await handleNodeFlagsPatch(req, res, options, second);
			return true;
		}
		if (third === "edit-keep-downstream") {
			requireMethod(method, ["POST"]);
			await handleEditKeepDownstream(req, res, options, second);
			return true;
		}
		if (third === "attachments") {
			requireMethod(method, ["GET", "POST"]);
			if (method === "GET") {
				handleListNodeAttachments(res, options, second);
			} else {
				await handleAddNodeAttachment(req, res, options, second);
			}
			return true;
		}
	}
	return false;
}

async function handleImpersonate(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const rawBody = await readOptionalJsonBody(req, options.maxJsonBodyBytes);
	const body: Record<string, unknown> =
		rawBody === undefined
			? {}
			: isJsonObject(rawBody)
				? (rawBody as Record<string, unknown>)
				: (() => {
						throw fieldError("body", "请求体必须是 JSON 对象");
					})();
	assertKnownKeys(body, [
		"anchorNodeId",
		"draftHint",
		"maxHistoryFloors",
		"maxTokens",
		"temperature",
	]);
	const anchorNodeId = readOptionalStringOrNull(
		body.anchorNodeId,
		"anchorNodeId",
	);
	if (anchorNodeId !== null) {
		const node = options.store.getNode(anchorNodeId);
		if (node === null || node.storyId !== storyId) {
			throw new HttpError(404, "not_found", `楼层节点不存在：${anchorNodeId}`);
		}
	}
	const draftHint = readOptionalStringOrNull(body.draftHint, "draftHint");
	const maxHistoryFloors = readOptionalPositiveInt(
		body.maxHistoryFloors,
		"maxHistoryFloors",
	);
	const maxTokens = readOptionalPositiveInt(body.maxTokens, "maxTokens");
	const temperature = readOptionalFiniteNumber(body.temperature, "temperature");
	if (options.runtime === null) {
		throw new HttpError(500, "internal", "服务端没有配置渠道");
	}
	const runtime = await options.runtime.get(storyId);
	const effectiveAnchorId =
		anchorNodeId ?? options.store.getHead(storyId)?.id ?? null;

	const sse = createSseStream<ImpersonateSseEventMap>(res);
	const controller = new AbortController();
	const onClose = (): void => {
		if (!controller.signal.aborted) {
			controller.abort(new Error("客户端已断开代笔流"));
		}
	};
	res.once("close", onClose);
	const heartbeat = setInterval(
		() => {
			sse.comment("ping");
		},
		Math.max(1_000, options.heartbeatMs),
	);
	heartbeat.unref();

	sse.send("impersonate.started", {
		storyId,
		anchorNodeId: effectiveAnchorId,
	});
	try {
		const result = await impersonatePlayerTurn({
			store: options.store,
			client: runtime.chatClient,
			storyId,
			anchorNodeId: effectiveAnchorId,
			draftHint,
			...(maxHistoryFloors === undefined ? {} : { maxHistoryFloors }),
			model: runtime.modelAlias,
			...(maxTokens === undefined ? {} : { maxTokens }),
			...(temperature === undefined ? {} : { temperature }),
			reasoning: runtime.settings.reasoning,
			signal: controller.signal,
			onTextDelta: (delta) => sse.send("text.delta", { delta }),
			onThinkingDelta: (delta) => sse.send("thinking.delta", { delta }),
		});
		sse.send("impersonate.completed", {
			storyId,
			text: result.text,
			reasoning: result.reasoning,
			model: result.model,
			channel: result.channel,
			usage: result.usage,
			stopReason: result.stopReason,
			...(result.droppedParams === undefined
				? {}
				: { droppedParams: result.droppedParams }),
		});
	} catch (error) {
		sse.send("impersonate.error", toImpersonateError(error));
	} finally {
		clearInterval(heartbeat);
		res.off("close", onClose);
		sse.close();
	}
}

async function handleNodeFlagsPatch(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): Promise<void> {
	const node = requireNode(options.store, nodeId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["hiddenFromPrompt", "branchArchived"]);
	if (
		body.hiddenFromPrompt === undefined &&
		body.branchArchived === undefined
	) {
		throw fieldError(
			"body",
			"至少需要提供 hiddenFromPrompt 或 branchArchived 字段",
		);
	}
	if (
		body.hiddenFromPrompt !== undefined &&
		typeof body.hiddenFromPrompt !== "boolean"
	) {
		throw fieldError("hiddenFromPrompt", "hiddenFromPrompt 必须是布尔值");
	}
	if (
		body.branchArchived !== undefined &&
		typeof body.branchArchived !== "boolean"
	) {
		throw fieldError("branchArchived", "branchArchived 必须是布尔值");
	}
	const { flags, editRevision } = options.store.setNodeFlags(
		node.storyId,
		node.id,
		{
			...(body.hiddenFromPrompt === undefined
				? {}
				: { hiddenFromPrompt: body.hiddenFromPrompt }),
			...(body.branchArchived === undefined
				? {}
				: { branchArchived: body.branchArchived }),
		},
	);
	const headState = options.store.getHeadState(node.storyId);
	options.eventHub?.publish("story.updated", {
		storyId: node.storyId,
		detail: { reason: "node.flags", nodeId: node.id, editRevision },
	});
	const payload: NodeFlagsUpdateResponse = {
		storyId: node.storyId,
		nodeId: node.id,
		flags,
		editRevision,
		headRevision: headState.headRevision,
	};
	sendJson(res, 200, payload);
}

async function handleEditKeepDownstream(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): Promise<void> {
	const node = requireNode(options.store, nodeId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["raw", "expectedHeadId", "expectedRevision"]);
	const raw = requireRawText(body.raw, "raw");
	const cas = readOptionalCasGuard(body);
	if (options.turns.isStoryBusy(node.storyId)) {
		throw new HttpError(
			409,
			"conflict",
			"当前故事正在运行回合或后台重放，请稍后再编辑历史楼层",
		);
	}
	try {
		const result = editNodeKeepDownstream(options.store, {
			storyId: node.storyId,
			nodeId: node.id,
			raw,
			...(cas === undefined ? {} : { cas }),
		});
		options.eventHub?.publish("story.updated", {
			storyId: node.storyId,
			detail: {
				reason: "node.edit-keep-downstream",
				nodeId: result.rootNode.id,
				headNodeId: result.headNode.id,
				headRevision: result.headRevision,
			},
		});
		const payload: EditKeepDownstreamResponse = {
			storyId: node.storyId,
			rootNode: result.rootNode,
			headNode: result.headNode,
			clonedNodeCount: result.clonedNodeCount,
			remappedNodeIds: result.remappedNodeIds,
			headRevision: result.headRevision,
			editRevision: result.editRevision,
		};
		sendJson(res, 201, payload);
	} catch (error) {
		if (isCasConflictError(error)) {
			throw new HttpError(409, "conflict", error.message, error.details);
		}
		throw error;
	}
}

async function handleUndoEdit(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["expectedEditRevision", "editId", "nodeId", "note"]);
	if (
		typeof body.expectedEditRevision !== "number" ||
		!Number.isInteger(body.expectedEditRevision) ||
		body.expectedEditRevision < 0
	) {
		throw fieldError(
			"expectedEditRevision",
			"expectedEditRevision 必须是非负整数",
		);
	}
	const editId = readOptionalPositiveInt(body.editId, "editId");
	const nodeId = readOptionalStringOrNull(body.nodeId, "nodeId");
	const note = readOptionalStringOrNull(body.note, "note");
	if (options.turns.isStoryBusy(storyId)) {
		throw new HttpError(
			409,
			"conflict",
			"当前故事正在运行回合或后台重放，请稍后再撤销修改",
		);
	}
	try {
		const result = appendReversePlayerEdit(options.store, {
			storyId,
			expectedEditRevision: body.expectedEditRevision,
			...(editId === undefined ? {} : { editId }),
			...(nodeId === null ? {} : { nodeId }),
			...(note === null ? {} : { note }),
		});
		const headState = options.store.getHeadState(storyId);
		options.eventHub?.publish("story.updated", {
			storyId,
			detail: {
				reason: "player_edit.undo",
				undoneEditId: result.undoneEditId,
				editRevision: result.editRevision,
			},
		});
		const payload: UndoPlayerEditResponse = {
			storyId,
			undoneEditId: result.undoneEditId,
			reverseEdit: result.reverseEdit,
			editRevision: result.editRevision,
			headRevision: headState.headRevision,
		};
		sendJson(res, 200, payload);
	} catch (error) {
		if (isCasConflictError(error)) {
			throw new HttpError(409, "conflict", error.message, error.details);
		}
		const message = error instanceof Error ? error.message : String(error);
		if (message.includes("不存在") || message.includes("没有可撤销")) {
			throw new HttpError(404, "not_found", message);
		}
		throw fieldError("editId", message);
	}
}

function handleListNodeAttachments(
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): void {
	const node = requireNode(options.store, nodeId);
	const attachments = options.store.listNodeAttachments(node.id);
	const payload: NodeAttachmentsListResponse = {
		storyId: node.storyId,
		nodeId: node.id,
		attachments,
	};
	sendJson(res, 200, payload);
}

async function handleAddNodeAttachment(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): Promise<void> {
	const node = requireNode(options.store, nodeId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["mediaId", "kind", "mimeType", "filename", "caption"]);
	const mediaId = requireText(body.mediaId, "mediaId");
	const blob = options.store.getMediaBlob(mediaId);
	if (blob === null) {
		throw new HttpError(404, "not_found", `媒体资产不存在：${mediaId}`);
	}
	const mimeType =
		body.mimeType === undefined
			? blob.mimeType
			: requireText(body.mimeType, "mimeType");
	let kind: NodeAttachmentKind;
	if (body.kind === undefined) {
		kind = mimeType.startsWith("image/")
			? "image"
			: mimeType.startsWith("audio/")
				? "audio"
				: "file";
	} else if (
		typeof body.kind === "string" &&
		ATTACHMENT_KINDS.has(body.kind as NodeAttachmentKind)
	) {
		kind = body.kind as NodeAttachmentKind;
	} else {
		throw fieldError("kind", "kind 只接受 image、audio 或 file");
	}
	const filename =
		body.filename === undefined
			? ""
			: typeof body.filename === "string"
				? body.filename.trim()
				: (() => {
						throw fieldError("filename", "filename 必须是字符串");
					})();
	const caption =
		body.caption === undefined
			? ""
			: typeof body.caption === "string"
				? body.caption.trim()
				: (() => {
						throw fieldError("caption", "caption 必须是字符串");
					})();
	const attachment = options.store.addNodeAttachment({
		storyId: node.storyId,
		nodeId: node.id,
		mediaId,
		kind,
		mimeType,
		filename,
		caption,
	});
	const payload: NodeAttachmentCreateResponse = {
		storyId: node.storyId,
		nodeId: node.id,
		attachment,
	};
	sendJson(res, 201, payload);
}

async function handleTurnsAttach(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	if (wantsSseStream(req, url)) {
		const fromSeq = resolveResumeFromSeq(req, url);
		const runId = url.searchParams.get("runId") ?? undefined;
		const attached = options.turns.attachReadOnly(storyId, res, {
			fromSeq,
			runId,
		});
		if (attached === null) {
			throw new HttpError(404, "not_found", "当前没有可挂接的回合流");
		}
		await attached;
		return;
	}
	const payload: ActiveTurnAttachView = options.turns.getAttachView(storyId);
	sendJson(res, 200, payload);
}

async function handleTurnsTakeover(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["clientId"]);
	const clientId = requireText(body.clientId, "clientId");
	const result = options.turns.takeoverRun(storyId, clientId);
	if (result === null) {
		throw new HttpError(404, "not_found", "当前没有进行中的回合可接管");
	}
	options.eventHub?.publish("turn.state", {
		storyId,
		detail: {
			state: "takeover",
			runId: result.runId,
			ownerClientId: result.ownerClientId,
			takeoverCount: result.takeoverCount,
		},
	});
	const payload: ActiveTurnTakeoverResponse = result;
	sendJson(res, 200, payload);
}

function readOptionalStringOrNull(value: unknown, path: string): string | null {
	if (value === undefined || value === null) return null;
	if (typeof value !== "string") {
		throw fieldError(path, `${path} 必须是字符串`);
	}
	const trimmed = value.trim();
	return trimmed.length === 0 ? null : trimmed;
}

function readOptionalPositiveInt(
	value: unknown,
	path: string,
): number | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
		throw fieldError(path, `${path} 必须是正整数`);
	}
	return value;
}

function readOptionalFiniteNumber(
	value: unknown,
	path: string,
): number | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw fieldError(path, `${path} 必须是有限数字`);
	}
	return value;
}

function toImpersonateError(error: unknown): ApiErrorBody {
	if (error instanceof HttpError) {
		return error.details === undefined
			? { code: error.code, message: error.message }
			: { code: error.code, message: error.message, details: error.details };
	}
	if (
		error instanceof LlmAllChannelsFailedError ||
		error instanceof LlmProviderError
	) {
		return { code: "upstream_error", message: error.message };
	}
	return {
		code: "internal",
		message: error instanceof Error ? error.message : "代笔生成失败",
	};
}
