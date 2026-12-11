// server 路由：记忆、设定副本、上下文观测/回注、剧情线/场面目标与写作选项（记忆台账与设定副本拆入同目录子模块）。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type JsonValue,
	assertDirectorLine,
	assertSceneCard,
	compileWikiPages,
	editSceneGoal,
	enqueueContextReinject,
	normalizeEntityName,
	readContextBreakdown,
	readEffectiveEdits,
	readMemorySecrets,
	readMemoryState,
	readMemoryTimeline,
	readPinnedLineIds,
	readQueuedContextReinjects,
	readSceneGoal,
	readSessionZero,
	readStyleExemplars,
	readWritingView,
	removeContextReinject,
	resetToCardRecommended,
	stateTargetOf,
	writeSessionZero,
	writeStyleExemplars,
	writeWritingEntries,
	writeWritingOverrides,
} from "@dramaticer/core";
import type {
	ApiOkResult,
	ContextBreakdownResponse,
	ContextReinjectQueueView,
	SceneGoalUpdateResult,
	SessionZeroUpdateInput,
	SessionZeroView,
	StoryDockSceneGoalView,
	StoryDockView,
	WritingView,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import { saveKnowledgeEdit } from "./memory-knowledge-write.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
	requireStory,
	toBadRequest,
} from "./routes-common.js";
import { handleMemoryLedgerRoute } from "./routes-memory-ledger.js";
import { handleLoreCopyRoute } from "./routes-memory-lore.js";
import type { ApiRouteOptions } from "./routes.js";

/** 记忆、设定副本、剧情线修改与写作选项的接口。返回 true 表示已处理。 */
export async function handleMemoryRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
	url: URL,
): Promise<boolean> {
	const [, , third, fourth] = parts;
	const store = options.store;
	const head = () => store.getHead(storyId)?.id ?? null;

	if (third === "memory") {
		if (fourth === "knowledge" && parts.length === 4) {
			requireMethod(method, ["POST"]);
			requireStory(options.store, storyId);
			const body = await readObjectBody(req, options.maxJsonBodyBytes);
			try {
				saveKnowledgeEdit(options, storyId, body);
			} catch (error) {
				if (error instanceof HttpError) throw error;
				throw fieldError(
					"knowledge",
					error instanceof Error ? error.message : String(error),
				);
			}
			const okResult: ApiOkResult = { ok: true };
			sendJson(res, 200, okResult);
			return true;
		}
		return handleMemoryLedgerRoute(
			req,
			res,
			method,
			options,
			storyId,
			parts,
			url,
		);
	}

	if (third === "lore-copy") {
		return handleLoreCopyRoute(req, res, method, options, storyId, parts);
	}

	if (third === "context" && parts.length === 3) {
		requireMethod(method, ["GET"]);
		requireStory(options.store, storyId);
		const requested = url.searchParams.get("nodeId");
		let nodeId = requested;
		if (nodeId === null) {
			const anchor = head();
			const path = anchor === null ? [] : store.getPathToNode(anchor);
			nodeId =
				[...path].reverse().find((node) => node.role === "assistant")?.id ??
				null;
		}
		const breakdown =
			nodeId === null || store.getNode(nodeId) === null
				? null
				: readContextBreakdown(store, nodeId);
		const trace =
			nodeId === null || store.getNode(nodeId) === null
				? null
				: store.getTurnTrace(nodeId);
		const droppedCount =
			trace === null
				? 0
				: trace.context.entries.filter(
						(entry) => entry.status === "budget-dropped",
					).length;
		const response: ContextBreakdownResponse = {
			storyId,
			nodeId,
			breakdown,
			droppedCount,
		};
		sendJson(res, 200, response);
		return true;
	}

	if (third === "context" && parts.length === 4 && fourth === "reinject") {
		requireMethod(method, ["GET", "POST", "DELETE"]);
		requireStory(options.store, storyId);
		if (method === "GET") {
			const view: ContextReinjectQueueView = {
				storyId,
				items: readQueuedContextReinjects(store, storyId),
			};
			sendJson(res, 200, view);
			return true;
		}
		if (method === "POST") {
			const body = await readObjectBody(req, options.maxJsonBodyBytes);
			assertKnownKeys(body, ["label", "segmentId", "content", "source"]);
			for (const field of [
				"label",
				"segmentId",
				"content",
				"source",
			] as const) {
				if (body[field] !== undefined && typeof body[field] !== "string") {
					throw fieldError(field, `${field} 必须是字符串`);
				}
			}
			try {
				const items = enqueueContextReinject(store, storyId, {
					label: typeof body.label === "string" ? body.label : undefined,
					segmentId:
						typeof body.segmentId === "string" ? body.segmentId : undefined,
					content: typeof body.content === "string" ? body.content : undefined,
					source: typeof body.source === "string" ? body.source : undefined,
				});
				const view: ContextReinjectQueueView = { storyId, items };
				sendJson(res, 200, view);
				return true;
			} catch (error) {
				throw toBadRequest(error, "segmentId");
			}
		}
		const idParam = url.searchParams.get("id");
		const items = removeContextReinject(
			store,
			storyId,
			idParam === null || idParam.trim().length === 0
				? undefined
				: idParam.trim(),
		);
		const view: ContextReinjectQueueView = { storyId, items };
		sendJson(res, 200, view);
		return true;
	}

	if (third === "dock" && parts.length === 3) {
		requireMethod(method, ["GET"]);
		requireStory(options.store, storyId);
		sendJson(res, 200, dockView(options, storyId));
		return true;
	}

	if (third === "director" && fourth === "scene" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		requireStory(options.store, storyId);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		try {
			saveSceneGoalEdit(options, storyId, body);
		} catch (error) {
			if (error instanceof HttpError) throw error;
			throw fieldError(
				"scene",
				error instanceof Error ? error.message : String(error),
			);
		}
		const result: SceneGoalUpdateResult = {
			ok: true,
			sceneGoal: sceneGoalView(options, storyId),
		};
		sendJson(res, 200, result);
		return true;
	}

	if (third === "director" && fourth === "line" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		requireStory(options.store, storyId);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		try {
			saveLineEdit(options, storyId, body);
		} catch (error) {
			if (error instanceof HttpError) throw error;
			throw fieldError(
				"line",
				error instanceof Error ? error.message : String(error),
			);
		}
		const okResult: ApiOkResult = { ok: true };
		sendJson(res, 200, okResult);
		return true;
	}

	if (third === "writing" && fourth === "entries" && parts.length === 4) {
		requireMethod(method, ["PUT"]);
		requireStory(options.store, storyId);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		try {
			writeWritingEntries(store, storyId, body.entries);
		} catch (error) {
			throw fieldError(
				"entries",
				error instanceof Error ? error.message : String(error),
			);
		}
		const view: WritingView = readWritingView(store, storyId);
		sendJson(res, 200, view);
		return true;
	}

	if (third === "writing" && fourth === "exemplars" && parts.length === 4) {
		requireMethod(method, ["PUT"]);
		requireStory(options.store, storyId);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["exemplars"]);
		if (!Array.isArray(body.exemplars)) {
			throw fieldError("exemplars", "exemplars 必须是字符串数组");
		}
		writeStyleExemplars(
			store,
			storyId,
			body.exemplars.filter((item): item is string => typeof item === "string"),
		);
		const view: WritingView = readWritingView(store, storyId);
		sendJson(res, 200, view);
		return true;
	}

	if (third === "craft" && fourth === "session-zero" && parts.length === 4) {
		requireMethod(method, ["GET", "PATCH"]);
		requireStory(options.store, storyId);
		if (method === "GET") {
			const view: SessionZeroView = {
				storyId,
				sessionZero: readSessionZero(store, storyId),
				exemplars: readStyleExemplars(store, storyId),
			};
			sendJson(res, 200, view);
			return true;
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, [
			"entryPoint",
			"initialTension",
			"boundaries",
			"skipped",
			"exemplars",
		]);
		const patch: SessionZeroUpdateInput = {
			...(typeof body.entryPoint === "string"
				? { entryPoint: body.entryPoint }
				: {}),
			...(typeof body.initialTension === "string"
				? { initialTension: body.initialTension }
				: {}),
			...(typeof body.boundaries === "string"
				? { boundaries: body.boundaries }
				: {}),
			...(typeof body.skipped === "boolean" ? { skipped: body.skipped } : {}),
			...(Array.isArray(body.exemplars)
				? {
						exemplars: body.exemplars.filter(
							(item): item is string => typeof item === "string",
						),
					}
				: {}),
		};
		const saved = writeSessionZero(store, storyId, patch);
		const view: SessionZeroView = {
			storyId,
			sessionZero: saved.sessionZero,
			exemplars: saved.exemplars,
		};
		sendJson(res, 200, view);
		return true;
	}

	if (third === "writing" && parts.length === 3) {
		requireMethod(method, ["GET", "PUT", "DELETE"]);
		requireStory(options.store, storyId);
		if (method === "GET") {
			const view: WritingView = readWritingView(store, storyId);
			sendJson(res, 200, view);
		} else if (method === "DELETE") {
			const view: WritingView = resetToCardRecommended(store, storyId);
			sendJson(res, 200, view);
		} else {
			const body = await readObjectBody(req, options.maxJsonBodyBytes);
			const view: WritingView = writeWritingOverrides(store, storyId, body);
			sendJson(res, 200, view);
		}
		return true;
	}

	return false;
}

function saveLineEdit(
	options: ApiRouteOptions,
	storyId: string,
	body: Record<string, unknown>,
): void {
	const store = options.store;
	const nodeId = store.getHead(storyId)?.id ?? null;
	if (nodeId === null)
		throw fieldError("line", "故事还没有楼层，先写第一楼再加剧情线");
	if (typeof body.pin === "string") {
		const pinned = new Set(readPinnedLineIds(store, storyId));
		if (pinned.has(body.pin)) pinned.delete(body.pin);
		else pinned.add(body.pin);
		store.setStoryValue(storyId, "pinnedLines", [...pinned]);
		return;
	}
	const id =
		typeof body.id === "string"
			? body.id
			: body.line !== null && typeof body.line === "object"
				? (body.line as { id?: unknown }).id
				: undefined;
	if (typeof id !== "string" || id.length === 0) {
		throw fieldError("id", "必须指明是哪一条剧情线");
	}
	const current = readEffectiveEdits(store, storyId, nodeId, "line").get(id);
	const existing = store
		.readDirectorLineStates(nodeId)
		.find((state) => state.line.id === id);
	let value: JsonValue | null = current?.value ?? null;
	if (body.line !== undefined) {
		const line = assertDirectorLine(body.line, "line");
		value = JSON.parse(JSON.stringify(line)) as JsonValue;
	} else if (value === null && existing !== undefined) {
		// 只锁定不改内容时，把当前内容固定下来。
		value = JSON.parse(JSON.stringify(existing.line)) as JsonValue;
	}
	store.savePlayerEdit({
		storyId,
		nodeId,
		kind: "line",
		target: id,
		value,
		locked: typeof body.locked === "boolean" ? body.locked : true,
		disabled: body.disabled === true,
	});
}

function saveSceneGoalEdit(
	options: ApiRouteOptions,
	storyId: string,
	body: Record<string, unknown>,
): void {
	const store = options.store;
	const nodeId = store.getHead(storyId)?.id ?? null;
	if (nodeId === null) {
		throw fieldError("scene", "故事还没有楼层，先写第一楼再改本场目标");
	}
	const current = readSceneGoal(store, storyId, nodeId);
	if (current === null) {
		throw fieldError("scene", "这一场还没有目标，先等场记写下场面卡");
	}
	const present =
		body.present === undefined
			? current.present
			: Array.isArray(body.present)
				? body.present
				: null;
	if (present === null) {
		throw fieldError("present", "present 必须是在场者的数组");
	}
	const change = typeof body.change === "string" ? body.change : current.change;
	const card = assertSceneCard({ present, change }, "本场目标");
	editSceneGoal(store, storyId, nodeId, card, {
		locked: typeof body.locked === "boolean" ? body.locked : true,
	});
}

function sceneGoalView(
	options: ApiRouteOptions,
	storyId: string,
): StoryDockSceneGoalView | null {
	const head = options.store.getHead(storyId);
	if (head === null) return null;
	const goal = readSceneGoal(options.store, storyId, head.id);
	if (goal === null) return null;
	return {
		nodeId: goal.nodeId,
		present: goal.present,
		change: goal.change,
		source: goal.source,
		locked: goal.locked,
	};
}

/** 故事页停靠栏的「记忆」一页：在场的人、秘密、快要相关的人。 */
export function dockView(
	options: ApiRouteOptions,
	storyId: string,
): StoryDockView {
	const store = options.store;
	const head = store.getHead(storyId);
	if (head === null) {
		return {
			storyId,
			present: [],
			secrets: [],
			soon: [],
			sceneGoal: null,
			recap: null,
		};
	}
	const path = store.getPathToNode(head.id);
	const scene = store.getLatestSceneLogOnPath(head.id);
	const presentNames = scene?.present ?? [];
	const goal = sceneGoalView(options, storyId);
	const pages = compileWikiPages(store, storyId);
	const state = readMemoryState(store, storyId);
	const wants = new Map(
		(goal?.present ?? []).map((actor) => [actor.who, actor.want] as const),
	);
	const secrets = readMemorySecrets(store, storyId);
	const present = presentNames.map((name) => {
		const key = normalizeEntityName(name);
		const page = pages.find((candidate) =>
			[candidate.name, ...candidate.aliases].some(
				(alias) => normalizeEntityName(alias) === key,
			),
		);
		return {
			name,
			pageId: page?.id ?? null,
			want: wants.get(name) ?? null,
			hides: secrets
				.filter((secret) => secret.knowers.includes(name))
				.slice(0, 2)
				.map((secret) => secret.text),
			now: state
				.filter((item) =>
					item.path
						.slice(0, -1)
						.some((segment) => normalizeEntityName(segment) === key),
				)
				.slice(0, 4)
				.map((item) => ({
					target: item.target,
					path: item.path,
					item: item.item,
					value: item.value,
				})),
		};
	});
	const presentKeys = new Set(
		presentNames.map((name) => normalizeEntityName(name)),
	);
	const soon = pages
		.filter(
			(page) =>
				page.kind === "人物" &&
				page.uptoFloor > 0 &&
				!presentKeys.has(normalizeEntityName(page.name)),
		)
		.map((page) => ({
			pageId: page.id,
			name: page.name,
			floorsAgo: path.length - page.uptoFloor,
		}))
		.sort((left, right) => left.floorsAgo - right.floorsAgo)
		.slice(0, 5);
	return {
		storyId,
		present,
		secrets: secrets.slice(0, 8),
		soon,
		sceneGoal: goal,
		recap: readMemoryTimeline(store, storyId).at(-1)?.summary ?? null,
	};
}

export { stateTargetOf };
