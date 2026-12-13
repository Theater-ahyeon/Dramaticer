import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type BackgroundJobRegistry,
	type StateDiff,
	type Story,
	type StoryStore,
	type TimelineNode,
	createDefaultBackgroundJobRegistry,
	exportSerialBook,
	fulfillLedgerClue,
	isJsonObject,
	listLedgerEntities,
	readBackgroundBudgetSnapshot,
	readLedger,
	readSerialView,
	resolveBackgroundBudgetCategory,
} from "@dramaticer/core";
import type {
	FulfillClueResult,
	NodeAttachmentView,
	NodeImage,
	StoryBookExport,
	StoryCluesView,
	StoryEntitiesView,
	StoryJobErrorView,
	StoryJobsView,
	StoryLoreView,
	StoryPath,
	StorySerialView,
	StoryTree,
	StoryTreeNode,
	StoryView,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	queryInteger,
	readObjectBody,
	readOptionalCasGuard,
	requireStory,
	requireStoryNode,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

let cachedDefaultRegistry: BackgroundJobRegistry | null = null;

async function resolveJobsRegistry(
	options: ApiRouteOptions,
	storyId: string,
): Promise<BackgroundJobRegistry> {
	if (
		options.backgroundRegistry !== undefined &&
		options.backgroundRegistry !== null
	) {
		return options.backgroundRegistry;
	}
	if (options.scheduler?.hasCustomRegistry()) {
		return options.scheduler.getRegistry();
	}
	if (options.scopeManager !== undefined && options.scopeManager !== null) {
		const scope = await options.scopeManager.getScope(storyId);
		return scope.backgroundRegistry;
	}
	if (options.scheduler !== undefined && options.scheduler !== null) {
		return options.scheduler.getRegistry();
	}
	if (cachedDefaultRegistry === null) {
		cachedDefaultRegistry = createDefaultBackgroundJobRegistry();
	}
	return cachedDefaultRegistry;
}

export async function handleJobs(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const registry = await resolveJobsRegistry(options, storyId);
	const counts = options.store.countBackgroundJobs({ storyId });
	const usageByKind = options.store.summarizeBackgroundJobUsageByKind(storyId);
	const calls = {
		perFloor: 0,
		oneTime: 0,
		images: 0,
		floors: 0,
		perFloorTokens: 0,
		oneTimeTokens: 0,
	};
	for (const row of usageByKind) {
		const category = resolveBackgroundBudgetCategory(
			row.kind,
			registry.get(row.kind),
		);
		if (category === "exempt_illustration") {
			calls.images += row.llmCalls;
		} else if (category === "exempt_import") {
			calls.oneTime += row.llmCalls;
			calls.oneTimeTokens += row.llmTokens;
		} else if (category === "regular") {
			calls.perFloor += row.llmCalls;
			calls.perFloorTokens += row.llmTokens;
		}
	}
	calls.floors = options.store.countStoryNodesByRole(storyId, "assistant");
	const recentErrors: StoryJobErrorView[] = options.store
		.listRecentBackgroundJobErrors(storyId, 5)
		.map((job) => ({
			jobId: job.id,
			nodeId: job.nodeId,
			kind: job.kind,
			status: job.status,
			attempts: job.attempts,
			error: job.lastError ?? "",
			recordedAt: errorTime(job),
		}));
	const headNodeId = options.store.getHeadState(storyId).headNodeId;
	const lightPath: TimelineNode[] =
		headNodeId === null
			? []
			: options.store
					.getPathMetaToNode(headNodeId)
					.map((item) => ({ ...item, raw: "" }));
	const budget = readBackgroundBudgetSnapshot(
		{
			getPathToHead: () => lightPath,
			listBackgroundJobs: () =>
				usageByKind.map((row, idx) => ({
					id: idx + 1,
					storyId,
					nodeId: null,
					kind: row.kind,
					status: "done",
					attempts: 0,
					lastError: null,
					createdAt: "",
					startedAt: null,
					finishedAt: null,
					llmCalls: row.llmCalls,
					llmTokens: row.llmTokens,
					anchorNodeId: null,
					storyRevision: null,
				})),
			getStoryValue: (id, key) => options.store.getStoryValue(id, key),
			setStoryValue: (id, key, value) =>
				options.store.setStoryValue(id, key, value),
		},
		storyId,
		registry,
	);
	const vectorStats = options.store.getStaleVectorStats(storyId);
	const view: StoryJobsView = {
		storyId,
		counts,
		recentErrors,
		calls,
		budget,
		staleVectorCount: vectorStats.staleCount,
		driftedEmbeddingModel: vectorStats.driftedModel,
	};
	sendJson(res, 200, view);
}

export function errorTime(job: {
	readonly createdAt: string;
	readonly startedAt: string | null;
	readonly finishedAt: string | null;
}): string {
	return job.finishedAt ?? job.startedAt ?? job.createdAt;
}

export function handleTree(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): void {
	requireStory(options.store, storyId);
	const nodes = options.store.listStoryNodeSummaries(storyId);
	const childIds = new Map<string, string[]>();
	const roots: string[] = [];
	for (const node of nodes) {
		if (node.parentId === null) {
			roots.push(node.id);
			continue;
		}
		const children = childIds.get(node.parentId);
		if (children === undefined) childIds.set(node.parentId, [node.id]);
		else children.push(node.id);
	}
	const headState = options.store.getHeadState(storyId);
	const view: StoryTree = {
		storyId,
		headNodeId: headState.headNodeId,
		headRevision: headState.headRevision,
		roots,
		nodes: nodes.map(
			(node): StoryTreeNode => ({
				id: node.id,
				parentId: node.parentId,
				role: node.role,
				createdAt: node.createdAt,
				preview: node.preview,
				childIds: childIds.get(node.id) ?? [],
			}),
		),
	};
	sendJson(res, 200, view);
}

/** 树里只显示一段可读的开头，完整原文从路径接口按需读取。 */
export function treePreview(raw: string): string {
	return raw.replace(/\s+/g, " ").trim().slice(0, 80);
}

export const PATH_DEFAULT_LIMIT = 60;

export const PATH_MAX_LIMIT = 200;

/**
 * 路径接口按页读取：`nodeId` 是锚点，缺省 head；只裁掉更早的楼层，
 * `before` 指向上一页最早那层，取它之前的一页。
 */
export function handlePath(
	res: ServerResponse,
	options: ApiRouteOptions,
	url: URL,
	storyId: string,
): void {
	requireStory(options.store, storyId);
	const limit =
		queryInteger(url, "limit", 1, PATH_MAX_LIMIT) ?? PATH_DEFAULT_LIMIT;
	const nodeId = url.searchParams.get("nodeId");
	const validatedNodeId =
		nodeId === null
			? null
			: requireStoryNode(options.store, storyId, nodeId).id;
	const before = url.searchParams.get("before");
	const validatedBefore =
		before === null
			? null
			: requireStoryNode(options.store, storyId, before).id;
	const around = url.searchParams.get("around");
	const validatedAround =
		around === null
			? null
			: requireStoryNode(options.store, storyId, around).id;
	let page: ReturnType<StoryStore["getPathPage"]>;
	try {
		page = options.store.getPathPage(storyId, {
			nodeId: validatedNodeId,
			before: validatedBefore,
			around: validatedAround,
			limit,
		});
	} catch (error) {
		const cursorId = around ?? before;
		if (
			cursorId !== null &&
			error instanceof Error &&
			error.message.includes("不在锚点路径上")
		) {
			throw new HttpError(
				404,
				"not_found",
				`楼层节点不在锚点路径上：${cursorId}`,
			);
		}
		throw error;
	}
	const headState = options.store.getHeadState(storyId);
	const view: StoryPath = {
		storyId,
		headNodeId: headState.headNodeId,
		headRevision: headState.headRevision,
		nodes: toPathNodes(
			options.store,
			page.nodes,
			options.listNodeImagesForNodes,
		),
		hasMore: page.hasMore,
		...(page.hasMoreAfter ? { hasMoreAfter: true } : {}),
		...(validatedAround !== null ? { startFloorNo: page.startFloorNo } : {}),
	};
	sendJson(res, 200, view);
}

export async function handleHead(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): Promise<void> {
	requireStory(options.store, storyId);
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["nodeId", "expectedHeadId", "expectedRevision"]);
	const cas = readOptionalCasGuard(body);
	const node = requireStoryNode(
		options.store,
		storyId,
		requireText(body.nodeId, "nodeId"),
	);
	options.store.setHead(storyId, node.id, cas);
	options.eventHub?.publish("story.updated", {
		storyId,
		detail: { reason: "head", nodeId: node.id },
	});
	sendJson(
		res,
		200,
		buildPathPage(
			options.store,
			storyId,
			node.id,
			options.listNodeImagesForNodes,
		),
	);
}

export function handleStoryClues(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): void {
	requireStory(options.store, storyId);
	const head = options.store.getHead(storyId);
	const view: StoryCluesView = {
		storyId,
		headNodeId: head?.id ?? null,
		clues:
			head === null ? [] : listLedgerEntities(options.store, head.id).openClues,
	};
	sendJson(res, 200, view);
}

/**
 * 连载视图。`nodeId` 省略时取当前 head；指定时只接受同一个故事的楼层，
 * 分支回看与当前路径读的是同一套派生。
 */
export function handleStorySerial(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
	url: URL,
): void {
	requireStory(options.store, storyId);
	const raw = url.searchParams.get("nodeId");
	let nodeId: string | undefined;
	if (raw !== null) {
		if (raw.length === 0) {
			throw fieldError("nodeId", "nodeId 不能为空");
		}
		requireStoryNode(options.store, storyId, raw);
		nodeId = raw;
	}
	const view: StorySerialView = readSerialView(
		options.store,
		storyId,
		nodeId === undefined ? {} : { nodeId },
	);
	sendJson(res, 200, view);
}

/**
 * `GET /api/stories/:id/serial/export`：按章节目录导出当前路径的 Markdown。
 * 正文逐字取楼层原文，只拼接派生标题与已归档场次摘要。
 */
export function handleStorySerialExport(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
	url: URL,
): void {
	requireStory(options.store, storyId);
	const raw = url.searchParams.get("nodeId");
	let nodeId: string | undefined;
	if (raw !== null) {
		if (raw.length === 0) {
			throw fieldError("nodeId", "nodeId 不能为空");
		}
		requireStoryNode(options.store, storyId, raw);
		nodeId = raw;
	}
	const book: StoryBookExport = exportSerialBook(
		options.store,
		storyId,
		nodeId === undefined ? {} : { nodeId },
	);
	sendJson(res, 200, book);
}

export async function handleClueFulfill(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
	clueId: string,
): Promise<void> {
	const body = await readObjectBody(req, options.maxJsonBodyBytes);
	assertKnownKeys(body, ["storyId"]);
	const storyId = requireText(body.storyId, "storyId");
	requireStory(options.store, storyId);
	const head = options.store.getHead(storyId);
	if (head === null) {
		throw new HttpError(
			409,
			"conflict",
			`故事 ${storyId} 还没有楼层，不能兑现线索`,
		);
	}
	const clue = readLedger(options.store, head.id, ["clue", clueId]);
	if (clue === undefined) {
		throw new HttpError(404, "not_found", `线索不存在：${clueId}`);
	}
	if (isJsonObject(clue) && clue.status === "fulfilled") {
		throw new HttpError(409, "conflict", `线索已经兑现：${clueId}`);
	}
	let diffs: StateDiff[];
	try {
		diffs = await fulfillLedgerClue(options.store, storyId, clueId);
	} catch (error) {
		if (error instanceof Error && error.message.includes("已经兑现")) {
			throw new HttpError(409, "conflict", error.message);
		}
		throw toBadRequest(error, "clueId");
	}
	const view: FulfillClueResult = {
		storyId,
		clueId,
		headNodeId: head.id,
		diffs,
	};
	sendJson(res, 200, view);
}

export function handleEntities(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): void {
	requireStory(options.store, storyId);
	const view: StoryEntitiesView = {
		storyId,
		entities: options.store.listEntities(storyId),
	};
	sendJson(res, 200, view);
}

export function handleLore(
	res: ServerResponse,
	options: ApiRouteOptions,
	storyId: string,
): void {
	requireStory(options.store, storyId);
	const view: StoryLoreView = {
		storyId,
		entries: options.store.listLoreEntries(storyId),
	};
	sendJson(res, 200, view);
}

export function buildPath(
	store: StoryStore,
	storyId: string,
	nodes: readonly TimelineNode[],
	listNodeImagesForNodes?: (nodeIds: readonly string[]) => readonly NodeImage[],
): StoryPath {
	const headState = store.getHeadState(storyId);
	return {
		storyId,
		headNodeId: headState.headNodeId,
		headRevision: headState.headRevision,
		nodes: toPathNodes(store, nodes, listNodeImagesForNodes),
		hasMore: false,
	};
}

/** 分页返回指定锚点路径（默认最近 60 层），供换头/swipe/编辑/首屏 bootstrap 复用。 */
export function buildPathPage(
	store: StoryStore,
	storyId: string,
	nodeId: string | null,
	listNodeImagesForNodes?: (nodeIds: readonly string[]) => readonly NodeImage[],
	limit = PATH_DEFAULT_LIMIT,
): StoryPath {
	const page = store.getPathPage(storyId, { nodeId, limit });
	const headState = store.getHeadState(storyId);
	return {
		storyId,
		headNodeId: headState.headNodeId,
		headRevision: headState.headRevision,
		nodes: toPathNodes(store, page.nodes, listNodeImagesForNodes),
		hasMore: page.hasMore,
	};
}

/** 路径楼层带上附属图片、用户多模态附件与同楼候选信息；批量查询覆盖整页。 */
export function toPathNodes(
	store: StoryStore,
	nodes: readonly TimelineNode[],
	listNodeImagesForNodes?: (nodeIds: readonly string[]) => readonly NodeImage[],
): StoryPath["nodes"] {
	const first = nodes[0];
	if (first === undefined) return [];
	const nodeIds = nodes.map((node) => node.id);
	const grouped = new Map<string, NodeImage[]>();
	if (listNodeImagesForNodes !== undefined) {
		for (const view of listNodeImagesForNodes(nodeIds)) {
			const list = grouped.get(view.nodeId);
			if (list === undefined) grouped.set(view.nodeId, [view]);
			else list.push(view);
		}
	}
	const attachmentsById = store.listNodeAttachmentsForNodes(nodeIds);
	const siblings = store.countSiblingsForNodes(first.storyId, nodeIds);
	const metadataById = store.listNodeMetadataForNodes(nodeIds);
	return nodes.map((node) => {
		const sibling = siblings.get(node.id);
		const meta = metadataById.get(node.id);
		const rawAttachments = attachmentsById.get(node.id);
		const attachments: readonly NodeAttachmentView[] | undefined =
			rawAttachments && rawAttachments.length > 0
				? rawAttachments.map((att) => ({
						id: att.id,
						mediaBlobId: att.mediaId,
						mimeType: att.mimeType,
						url: `/api/media/blobs/${encodeURIComponent(att.mediaId)}`,
						...(att.filename ? { filename: att.filename } : {}),
					}))
				: undefined;
		return {
			...node,
			images: grouped.get(node.id) ?? [],
			...(attachments === undefined ? {} : { attachments }),
			...(sibling === undefined
				? {}
				: { candidateCount: sibling.count, candidateIndex: sibling.index }),
			...(meta?.turnKind === undefined ? {} : { turnKind: meta.turnKind }),
			...(meta?.oocDirective === undefined
				? {}
				: { oocDirective: meta.oocDirective }),
			...(meta?.rewriteSourceNodeId === undefined
				? {}
				: { rewriteSourceNodeId: meta.rewriteSourceNodeId }),
			...(meta?.rewriteRange === undefined
				? {}
				: { rewriteRange: meta.rewriteRange }),
		};
	});
}

export function toStoryView(story: Story, store: StoryStore): StoryView {
	const headState = store.getHeadState(story.id);
	return {
		id: story.id,
		title: story.title,
		createdAt: story.createdAt,
		headNodeId: headState.headNodeId,
		headRevision: headState.headRevision,
		...(story.archivedAt !== undefined ? { archivedAt: story.archivedAt } : {}),
	};
}
