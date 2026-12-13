// server 路由子模块：故事记忆总览、记事本（notebook）、台账与百科修改/回滚。
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type JsonValue,
	NOTEBOOK_SECTIONS,
	type NotebookPastEntry,
	type NotebookSection,
	type PlayerEditKind,
	compileWikiPages,
	editNotebookSection,
	editState,
	editWikiStatement,
	ensureNotebookInit,
	isCasConflictError,
	isPlayerEditKind,
	isReplayConflictError,
	listNotebookHistory,
	readEditHistory,
	readEffectiveEdits,
	readMemoryPrefs,
	readMemoryRecords,
	readMemorySecrets,
	readMemoryState,
	readMemoryTimeline,
	readNotebookPages,
	recomputeMemoryWiki,
	renderSituationCard,
	rollbackNotebook,
	rollbackPlayerEdit,
	writeMemoryPref,
} from "@dramaticer/core";
import type {
	ApiOkResult,
	MemoryEditHistoryView,
	MemoryRecomputeWikiResult,
	MemoryRecordsView,
	NotebookHistoryView,
	NotebookUpdateResponse,
	StoryMemoryView,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import { applyMemoryStateWrite } from "./memory-state-write.js";
import {
	fieldError,
	readObjectBody,
	requireMethod,
	requireStory,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

const EDIT_TEXT_KINDS: readonly PlayerEditKind[] = [
	"secret",
	"wiki",
	"summary",
];

/** `/api/stories/:id/memory` 及其子路径（notebook、records、history、state、edit、prefs、rollback、wiki/recompute）。 */
export async function handleMemoryLedgerRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
	url: URL,
): Promise<boolean> {
	const [, , third, fourth, fifth] = parts;
	if (third !== "memory") return false;

	const store = options.store;
	const head = () => store.getHead(storyId)?.id ?? null;

	requireStory(store, storyId);
	if (parts.length === 3) {
		requireMethod(method, ["GET"]);
		// 旧故事第一次打开时，用已有记录给每个实体建初版记事页（不调用模型）。
		ensureNotebookInit(store, storyId);
		const view: StoryMemoryView = {
			storyId,
			headNodeId: head(),
			notebook: readNotebookPages(store, storyId, head()),
			pages: compileWikiPages(store, storyId),
			situation: (() => {
				const nodeId = head();
				if (nodeId === null) return null;
				const card = renderSituationCard(store, storyId, nodeId);
				return card === null
					? null
					: { text: card.text, cardStateful: card.cardStateful };
			})(),
			state: readMemoryState(store, storyId),
			secrets: readMemorySecrets(store, storyId),
			timeline: readMemoryTimeline(store, storyId),
			prefs: readMemoryPrefs(store, storyId),
			rejections: store.listMemoryRejections(storyId, 30),
			portraitNames: store
				.listStoryMedia(storyId, "portrait")
				.map((item) => item.name),
			editRevision: store.getEditRevision(storyId),
		};
		sendJson(res, 200, view);
		return true;
	}
	if (fourth === "notebook" && fifth === "history" && parts.length === 5) {
		requireMethod(method, ["GET"]);
		const entityId = url.searchParams.get("entity");
		if (entityId === null || entityId.length === 0) {
			throw fieldError("entity", "查看记事页历史必须提供 entity");
		}
		const view: NotebookHistoryView = {
			storyId,
			entityId,
			versions: listNotebookHistory(store, storyId, entityId, head()),
		};
		sendJson(res, 200, view);
		return true;
	}
	if (fourth === "notebook" && fifth === "rollback" && parts.length === 5) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		if (typeof body.versionId !== "number") {
			throw fieldError("versionId", "versionId 必须是数字");
		}
		try {
			rollbackNotebook(store, storyId, body.versionId, head());
		} catch (error) {
			throw new HttpError(
				404,
				"not_found",
				error instanceof Error ? error.message : String(error),
			);
		}
		const view: NotebookUpdateResponse = {
			storyId,
			notebook: readNotebookPages(store, storyId, head()),
		};
		sendJson(res, 200, view);
		return true;
	}
	if (fourth === "notebook" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		const section = body.section;
		if (
			typeof section !== "string" ||
			!(NOTEBOOK_SECTIONS as readonly string[]).includes(section)
		) {
			throw fieldError("section", "section 只能是 base、now 或 past");
		}
		if (typeof body.entityId !== "string") {
			throw fieldError("entityId", "entityId 必须是字符串");
		}
		editNotebookSection(store, storyId, {
			entityId: body.entityId,
			section: section as NotebookSection,
			...(typeof body.text === "string" ? { text: body.text } : {}),
			...(Array.isArray(body.past)
				? { past: body.past as NotebookPastEntry[] }
				: {}),
			...(typeof body.locked === "boolean" ? { locked: body.locked } : {}),
		});
		const view: NotebookUpdateResponse = {
			storyId,
			notebook: readNotebookPages(store, storyId, head()),
		};
		sendJson(res, 200, view);
		return true;
	}
	if (fourth === "records" && parts.length === 4) {
		requireMethod(method, ["GET"]);
		const view: MemoryRecordsView = {
			storyId,
			records: readMemoryRecords(store, storyId),
		};
		sendJson(res, 200, view);
		return true;
	}
	if (fourth === "history" && parts.length === 4) {
		requireMethod(method, ["GET"]);
		const kind = url.searchParams.get("kind");
		const target = url.searchParams.get("target");
		if (!isPlayerEditKind(kind) || target === null) {
			throw fieldError("kind", "查看历史必须提供 kind 与 target");
		}
		const view: MemoryEditHistoryView = {
			storyId,
			kind,
			target,
			edits: readEditHistory(store, storyId, null, kind, target),
			versions:
				kind === "state"
					? (readMemoryState(store, storyId).find(
							(item) => item.target === target,
						)?.history ?? [])
					: [],
		};
		sendJson(res, 200, view);
		return true;
	}
	if (parts.length === 4) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		try {
			switch (fourth) {
				case "state":
					applyMemoryStateWrite(store, storyId, head(), body);
					break;
				case "edit":
					saveEdit(options, storyId, body);
					break;
				case "prefs":
					writeMemoryPref(store, storyId, {
						...(typeof body.id === "string" ? { id: body.id } : {}),
						...(typeof body.text === "string" ? { text: body.text } : {}),
						...(typeof body.disabled === "boolean"
							? { disabled: body.disabled }
							: {}),
					});
					break;
				case "rollback": {
					if (typeof body.editId === "number") {
						rollbackPlayerEdit(store, storyId, head(), body.editId);
					} else if (typeof body.target === "string") {
						// 状态可以回到任何一次历史取值，不限于玩家改过的版本。
						editState(
							store,
							storyId,
							null,
							JSON.parse(body.target) as string[],
							body.value === undefined ? null : (body.value as JsonValue),
						);
					} else {
						throw fieldError(
							"editId",
							"回滚必须提供 editId，或状态的 target 与 value",
						);
					}
					break;
				}
				default:
					return false;
			}
		} catch (error) {
			// 校验失败的原因原样带回去，界面在原处显示。
			if (error instanceof HttpError) throw error;
			if (isCasConflictError(error)) {
				throw new HttpError(409, "conflict", error.message, error.details);
			}
			if (isReplayConflictError(error)) {
				throw new HttpError(409, "conflict", error.message);
			}
			throw fieldError(
				fourth ?? "body",
				error instanceof Error ? error.message : String(error),
			);
		}
		const okResult: ApiOkResult = { ok: true };
		sendJson(res, 200, okResult);
		return true;
	}
	if (fourth === "wiki" && fifth === "recompute" && parts.length === 5) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		const pageId =
			typeof body.pageId === "string" && body.pageId.trim().length > 0
				? body.pageId.trim()
				: null;
		const nodeId =
			typeof body.nodeId === "string" && body.nodeId.trim().length > 0
				? body.nodeId.trim()
				: null;
		const result = recomputeMemoryWiki(store, storyId, pageId, nodeId);
		const payload: MemoryRecomputeWikiResult = {
			ok: true,
			pages: result.pages,
			page: result.page,
		};
		sendJson(res, 200, payload);
		return true;
	}
	return false;
}

function saveEdit(
	options: ApiRouteOptions,
	storyId: string,
	body: Record<string, unknown>,
): void {
	const store = options.store;
	const kind = body.kind;
	const target = body.target;
	if (!isPlayerEditKind(kind) || !EDIT_TEXT_KINDS.includes(kind)) {
		throw fieldError("kind", "kind 只能是 secret、wiki 或 summary");
	}
	if (typeof target !== "string" || target.length === 0) {
		throw fieldError("target", "必须指明要改的对象");
	}
	if (kind === "wiki" && body.reset !== true) {
		const separator = target.lastIndexOf("|");
		const statementId = separator === -1 ? "" : target.slice(separator + 1);
		if (separator > 0 && statementId !== "lead") {
			let text: string | undefined;
			if (body.value !== undefined) {
				const next = body.value as JsonValue;
				const nextText =
					next !== null && typeof next === "object" && !Array.isArray(next)
						? next.text
						: undefined;
				if (typeof nextText !== "string" || nextText.trim().length === 0) {
					throw fieldError("value", "内容不能为空；不想要这一条可以删掉它");
				}
				text = nextText;
			}
			editWikiStatement(store, storyId, {
				pageId: target.slice(0, separator),
				statementId,
				...(text === undefined ? {} : { text }),
				...(typeof body.locked === "boolean" ? { locked: body.locked } : {}),
				...(typeof body.disabled === "boolean"
					? { disabled: body.disabled }
					: {}),
			});
			return;
		}
	}
	const nodeId = store.getHead(storyId)?.id ?? null;
	const current = readEffectiveEdits(store, storyId, nodeId, kind).get(target);
	if (body.reset === true) {
		// 撤销玩家的修改：回到自动整理的内容，并解除锁定。
		store.savePlayerEdit({
			storyId,
			nodeId,
			kind,
			target,
			value: null,
			source: "restore",
		});
		return;
	}
	let value: JsonValue | null = current?.value ?? null;
	if (body.value !== undefined) {
		const next = body.value as JsonValue;
		const text =
			next !== null && typeof next === "object" && !Array.isArray(next)
				? next.text
				: undefined;
		if (typeof text !== "string" || text.trim().length === 0) {
			throw fieldError("value", "内容不能为空；不想要这一条可以删掉它");
		}
		if (kind === "secret" && next !== null && typeof next === "object") {
			const record = next as Record<string, unknown>;
			for (const field of ["knowers", "knownBy"] as const) {
				const names = record[field];
				if (names === undefined) continue;
				if (
					!Array.isArray(names) ||
					names.some(
						(name) => typeof name !== "string" || name.trim().length === 0,
					)
				) {
					throw fieldError("value", `${field} 必须是名字组成的数组`);
				}
			}
			if (record.mistakenBeliefs !== undefined) {
				const beliefs = record.mistakenBeliefs;
				if (
					typeof beliefs !== "object" ||
					beliefs === null ||
					Array.isArray(beliefs)
				) {
					throw fieldError("value", "mistakenBeliefs 必须是对象");
				}
				for (const [actor, belief] of Object.entries(beliefs)) {
					if (
						actor.trim().length === 0 ||
						typeof belief !== "string" ||
						belief.trim().length === 0
					) {
						throw fieldError(
							"value",
							"mistakenBeliefs 中的角色与认知内容都必须是非空字符串",
						);
					}
				}
			}
			if (
				record.unlockWhen !== undefined &&
				record.unlockWhen !== null &&
				typeof record.unlockWhen !== "string"
			) {
				throw fieldError("value", "unlockWhen 必须是字符串或 null");
			}
		}
		value = next;
	}
	store.savePlayerEdit({
		storyId,
		nodeId,
		kind,
		target,
		value,
		locked: typeof body.locked === "boolean" ? body.locked : true,
		disabled:
			typeof body.disabled === "boolean"
				? body.disabled
				: (current?.disabled ?? false),
	});
}
