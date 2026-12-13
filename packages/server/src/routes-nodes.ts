// server 路由：单个楼层：正文、选择、Trace、运行、台账、事件、压缩、导演与候选行动、变更卡（refactor/06 从 routes.ts 拆出）。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	DEFAULT_MEMORY_EVENT_LIMIT,
	type DirectorDecision,
	LEDGER_CHANGE_CARD_STATUSES,
	type LedgerChangeCard,
	LedgerChangeCardError,
	MAX_MEMORY_EVENT_LIMIT,
	type StoryStore,
	approveLedgerChangeCard,
	assertLedgerChangeCardDiffs,
	createPlayerLedgerChangeCard,
	isCasConflictError,
	isJsonObject,
	isLedgerChangeCardStatus,
	isReplayConflictError,
	readLedgerFacts,
	readNodeContextDetail,
	rejectLedgerChangeCard,
	rollbackLedgerChangeCard,
} from "@dramaticer/core";
import type {
	DirectorDecisionView,
	NodeActionResult,
	NodeActionsView,
	NodeCandidatesView,
	NodeChoiceResult,
	NodeCompressionsView,
	NodeContextDetailView,
	NodeDirectorView,
	NodeEventsView,
	NodeLedgerView,
	NodeRunView,
	ProposalDecisionAction,
	ProposalDecisionResult,
	RetractNodeResponse,
	StoryProposalCreateResult,
	StoryProposalsView,
	TurnTrace,
} from "@dramaticer/protocol";
import { HttpError, readOptionalJsonBody, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	queryInteger,
	readObjectBody,
	readOptionalCasGuard,
	requireNode,
	requireRawText,
	requireStory,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import { buildPathPage } from "./routes-stories.js";
import type { ApiRouteOptions } from "./routes.js";

export async function handleNodeText(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
	action: "swipe" | "edit",
): Promise<void> {
	const node = requireNode(options.store, nodeId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["text", "expectedHeadId", "expectedRevision"]);
	const cas = readOptionalCasGuard(body);
	const text = requireRawText(body.text, "text");
	const created =
		action === "swipe"
			? options.store.swipeNode(node.id, text, cas)
			: options.store.editNode(node.id, text, cas);
	const view: NodeActionResult = {
		node: created,
		path: buildPathPage(
			options.store,
			created.storyId,
			created.id,
			options.listNodeImagesForNodes,
		),
	};
	options.eventHub?.publish("story.updated", {
		storyId: created.storyId,
		detail: { reason: action, nodeId: created.id },
	});
	sendJson(res, 201, view);
}

/**
 * 记录一次选项块的选择。界面只发送选中的正文，故事与楼层从节点推出；
 * 载荷校验与非空判断在 `recordPreference` 里完成。
 */
export async function handleNodeChoice(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): Promise<void> {
	const node = requireNode(options.store, nodeId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["text"]);
	const text = requireText(body.text, "text");
	const event = options.store.recordPreference({
		storyId: node.storyId,
		nodeId: node.id,
		kind: "choice",
		payload: { choiceText: text },
	});
	const view: NodeChoiceResult = { event };
	sendJson(res, 201, view);
}

export function handleNodeCandidates(
	res: ServerResponse,
	options: ApiRouteOptions,
	url: URL,
	nodeId: string,
): void {
	const node = requireNode(options.store, nodeId);
	const offset = queryInteger(url, "offset", 0, Number.MAX_SAFE_INTEGER) ?? 0;
	const limit = queryInteger(url, "limit", 1, 50) ?? 10;
	const rawInclude = url.searchParams.get("includeContent");
	let includeContent = false;
	if (rawInclude !== null) {
		if (rawInclude === "1" || rawInclude === "true") includeContent = true;
		else if (rawInclude === "0" || rawInclude === "false")
			includeContent = false;
		else {
			throw fieldError(
				"includeContent",
				"includeContent 只能是 0、1、true 或 false",
			);
		}
	}
	const view: NodeCandidatesView = options.store.listNodeCandidates(node.id, {
		offset,
		limit,
		includeContent,
	});
	sendJson(res, 200, view);
}

export function handleNodeTrace(
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): void {
	requireNode(options.store, nodeId);
	const trace: TurnTrace | null = options.store.getTurnTrace(nodeId);
	if (trace === null) {
		throw new HttpError(404, "not_found", `楼层 ${nodeId} 没有 Trace`);
	}
	sendJson(res, 200, trace);
}

export function handleNodeContextDetail(
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): void {
	requireNode(options.store, nodeId);
	const detail: NodeContextDetailView | null = readNodeContextDetail(
		options.store,
		nodeId,
	);
	if (detail === null) {
		throw new HttpError(404, "not_found", `楼层不存在：${nodeId}`);
	}
	sendJson(res, 200, detail);
}

export function handleNodeRun(
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): void {
	requireNode(options.store, nodeId);
	const run = options.store.getTurnRunForNode(nodeId);
	if (run === null) {
		throw new HttpError(404, "not_found", `楼层 ${nodeId} 没有运行记录`);
	}
	const view: NodeRunView = {
		nodeId,
		run,
		events: options.store.listTurnRunEvents(run.runId),
	};
	sendJson(res, 200, view);
}

export function handleNodeLedger(
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): void {
	sendJson(res, 200, buildNodeLedgerView(options.store, nodeId));
}

export function buildNodeLedgerView(
	store: StoryStore,
	nodeId: string,
): NodeLedgerView {
	const node = requireNode(store, nodeId);
	return {
		nodeId,
		storyId: node.storyId,
		state: store.getStateSnapshot(nodeId).state,
		facts: readLedgerFacts(store, nodeId),
		diffs: store.getStateDiffs(nodeId),
	};
}

export function handleNodeEvents(
	res: ServerResponse,
	options: ApiRouteOptions,
	url: URL,
	nodeId: string,
): void {
	requireNode(options.store, nodeId);
	const limit = queryInteger(url, "limit", 1, MAX_MEMORY_EVENT_LIMIT);
	const offset = queryInteger(url, "offset", 0, Number.MAX_SAFE_INTEGER);
	const view: NodeEventsView = {
		nodeId,
		limit: limit ?? DEFAULT_MEMORY_EVENT_LIMIT,
		offset: offset ?? 0,
		events: options.store.getEventsForPath(nodeId, {
			...(limit === undefined ? {} : { limit }),
			...(offset === undefined ? {} : { offset }),
		}),
	};
	sendJson(res, 200, view);
}

export function handleNodeCompressions(
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): void {
	const node = requireNode(options.store, nodeId);
	const view: NodeCompressionsView = {
		nodeId,
		compressions: options.store.getValidSummaries(node.storyId, nodeId),
	};
	sendJson(res, 200, view);
}

export function handleNodeDirector(
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): void {
	const node = requireNode(options.store, nodeId);
	const mode = options.store.getStorySettings(node.storyId).directorConfig.mode;
	const decision = options.store.getDirectorDecision(node.id);
	const view: NodeDirectorView = {
		nodeId: node.id,
		mode,
		decision:
			decision === null
				? null
				: mode === "blind"
					? redactDirectorDecision(decision)
					: decision,
	};
	sendJson(res, 200, view);
}

/** 该楼层在间隙里生成的候选行动；没有时返回空数组。 */
export function handleNodeActions(
	res: ServerResponse,
	options: ApiRouteOptions,
	nodeId: string,
): void {
	const node = requireNode(options.store, nodeId);
	const view: NodeActionsView = {
		nodeId: node.id,
		actions: options.store.listDirectorCandidateActions(node.id),
	};
	sendJson(res, 200, view);
}

/** 盲盒模式下面向玩家只保留机制触发状态，隐去指令与信号。 */
export function redactDirectorDecision(
	decision: DirectorDecision,
): DirectorDecisionView {
	return {
		nodeId: decision.nodeId,
		storyId: decision.storyId,
		directive: null,
		mechanisms: decision.mechanisms,
		createdAt: decision.createdAt,
	};
}

export async function handleProposalDecision(
	res: ServerResponse,
	options: ApiRouteOptions,
	cardId: string,
	action: ProposalDecisionAction,
): Promise<void> {
	let card: LedgerChangeCard;
	try {
		card = await decideLedgerChangeCard(options.store, cardId, action);
	} catch (error) {
		throw toProposalDecisionError(error);
	}
	const head = options.store.getHead(card.storyId);
	const view: ProposalDecisionResult = {
		card,
		ledger: head === null ? null : buildNodeLedgerView(options.store, head.id),
	};
	options.eventHub?.publish("assistant.updated", {
		storyId: card.storyId,
		detail: { proposalId: card.id, status: card.status },
	});
	sendJson(res, 200, view);
}

export function decideLedgerChangeCard(
	store: StoryStore,
	cardId: string,
	action: ProposalDecisionAction,
): Promise<LedgerChangeCard> {
	switch (action) {
		case "approve":
			return approveLedgerChangeCard(store, cardId);
		case "reject":
			return rejectLedgerChangeCard(store, cardId);
		case "rollback":
			return rollbackLedgerChangeCard(store, cardId);
	}
}

/** 卡片不存在映射 404，状态不允许映射 409；其余错误原样上抛。 */
export function toProposalDecisionError(error: unknown): HttpError {
	if (!(error instanceof LedgerChangeCardError)) throw error;
	if (error.code === "not_found") {
		return new HttpError(404, "not_found", error.message);
	}
	return new HttpError(409, "conflict", error.message);
}

export async function handleCreateProposal(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["text", "diffs"]);
	const text = requireText(body.text, "text");
	if (!Array.isArray(body.diffs) || body.diffs.length === 0) {
		throw fieldError("diffs", "diffs 必须是非空数组");
	}
	let card: LedgerChangeCard;
	try {
		card = createPlayerLedgerChangeCard(options.store, storyId, {
			text,
			diffs: assertLedgerChangeCardDiffs(body.diffs, "diffs"),
		});
	} catch (error) {
		throw toBadRequest(error, "diffs");
	}
	const head = options.store.getHead(storyId);
	const view: StoryProposalCreateResult = {
		card,
		ledger: head === null ? null : buildNodeLedgerView(options.store, head.id),
	};
	options.eventHub?.publish("assistant.updated", {
		storyId,
		detail: { proposalId: card.id, status: card.status },
	});
	sendJson(res, 201, view);
}

export function handleProposals(
	res: ServerResponse,
	options: ApiRouteOptions,
	url: URL,
	storyId: string,
): void {
	requireStory(options.store, storyId);
	const status = url.searchParams.get("status") ?? "pending";
	if (status !== "all" && !isLedgerChangeCardStatus(status)) {
		throw fieldError(
			"status",
			`status 只能是 all 或 ${LEDGER_CHANGE_CARD_STATUSES.join("、")}`,
		);
	}
	const view: StoryProposalsView = {
		storyId,
		status,
		proposals: options.store.listLedgerChangeCards(
			storyId,
			status === "all" ? {} : { status },
		),
	};
	sendJson(res, 200, view);
}

/** `POST /api/stories/:id/nodes/:nodeId/retract`：以 CAS 回退 head 并归档撤回分支（ADR-0179）。 */
export async function handleRetractNode(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
	nodeId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const rawBody = await readOptionalJsonBody(req, options.maxJsonBodyBytes);
	let cas: ReturnType<typeof readOptionalCasGuard>;
	if (rawBody !== null) {
		if (!isJsonObject(rawBody)) {
			throw fieldError("body", "请求体必须是 JSON 对象");
		}
		assertKnownKeys(rawBody, [
			"expectedHeadId",
			"expectedHeadRevision",
			"expectedRevision",
		]);
		const normalizedBody: Record<string, unknown> = { ...rawBody };
		if (
			normalizedBody.expectedRevision === undefined &&
			normalizedBody.expectedHeadRevision !== undefined
		) {
			normalizedBody.expectedRevision = normalizedBody.expectedHeadRevision;
		}
		cas = readOptionalCasGuard(normalizedBody);
	}
	if (options.turns.isStoryBusy(storyId)) {
		throw new HttpError(
			409,
			"conflict",
			"当前故事正在运行回合、后台重放或独占操作，请稍后再撤回楼层",
		);
	}
	let retracted: ReturnType<StoryStore["retractNodeBranch"]>;
	try {
		retracted = options.store.retractNodeBranch(storyId, nodeId, cas);
	} catch (error) {
		if (isCasConflictError(error) || error instanceof HttpError) {
			throw error;
		}
		if (isReplayConflictError(error)) {
			throw new HttpError(409, "conflict", error.message);
		}
		throw toBadRequest(error, "nodeId");
	}
	options.eventHub?.publish("story.updated", {
		storyId,
		headRevision: retracted.headRevision,
		editRevision: retracted.editRevision,
		detail: {
			reason: "retract",
			nodeId,
			headNodeId: retracted.headNodeId,
		},
	});
	const view: RetractNodeResponse = retracted;
	sendJson(res, 200, view);
}
