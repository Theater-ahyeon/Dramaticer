import type { IncomingMessage, ServerResponse } from "node:http";
import {
	StoryStore,
	type WorldsmithDraftPatch,
	type WorldsmithSession,
	assertAssistantThinking,
	createWorldsmithSession,
	deleteWorldsmithSession,
	enqueueOpeningBackgroundJobs,
	exportWorldsmithStoryPack,
	getWorldsmithSession,
	listWorldsmithSessions,
	materializeWorldsmithDraft,
	parseWorldsmithSkillMarkdown,
	readStoryPluginScopeState,
	runWorldsmithTurn,
	updateWorldsmithSession,
} from "@dramaticer/core";
import type {
	ParseWorldsmithSkillResponse,
	WorldsmithCancelResponse,
	WorldsmithDeleteResponse,
	WorldsmithFinalizeResult,
	WorldsmithSessionListResponse,
	WorldsmithSessionView,
	WorldsmithSseEventMap,
} from "@dramaticer/protocol";
import type { AssistantRuntimeManager } from "./assistant-runtime.js";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	pathSegments,
	readObjectBody,
	requireExtensionCodec,
	requireMethod,
	requireRawText,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import {
	handleStoryExportCard,
	parseCardExportFormat,
	sendCardExportResponse,
} from "./routes-export.js";
import { toStoryView } from "./routes-stories.js";
import type { ApiRouteOptions } from "./routes.js";
import { createSseStream } from "./sse.js";

interface ActiveWorldsmithRun {
	readonly controller: AbortController;
	readonly finished: Promise<void>;
}

export class WorldsmithRunCoordinator {
	readonly #active = new Map<string, ActiveWorldsmithRun>();

	begin(sessionId: string): {
		readonly signal: AbortSignal;
		abort(): void;
		release(): void;
	} | null {
		if (this.#active.has(sessionId)) return null;
		const controller = new AbortController();
		const finished = Promise.withResolvers<void>();
		this.#active.set(sessionId, { controller, finished: finished.promise });
		let released = false;
		return {
			signal: controller.signal,
			abort: () => {
				if (!controller.signal.aborted) {
					controller.abort(new Error("用户中断"));
				}
			},
			release: () => {
				if (released) return;
				released = true;
				this.#active.delete(sessionId);
				finished.resolve();
			},
		};
	}

	async cancel(sessionId: string): Promise<boolean> {
		const active = this.#active.get(sessionId);
		if (active === undefined) return false;
		if (!active.controller.signal.aborted) {
			active.controller.abort(new Error("用户中断"));
		}
		await active.finished.catch(() => {});
		return true;
	}

	async abortAll(): Promise<void> {
		const pending: Promise<void>[] = [];
		for (const active of this.#active.values()) {
			if (!active.controller.signal.aborted) {
				active.controller.abort(new Error("服务端关闭"));
			}
			pending.push(active.finished);
		}
		await Promise.allSettled(pending);
	}
}

function toSessionView(session: WorldsmithSession): WorldsmithSessionView {
	return session;
}

function requireSession(store: StoryStore, id: string): WorldsmithSession {
	const session = getWorldsmithSession(store, id);
	if (session === null) {
		throw new HttpError(404, "not_found", `创世工坊会话不存在：${id}`);
	}
	return session;
}

export async function handleWorldsmithRequest(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	method: string,
	options: ApiRouteOptions,
	runs: WorldsmithRunCoordinator,
): Promise<void> {
	const parts = pathSegments(url.pathname);
	// /api/worldsmith/...
	const [, second, third, fourth] = parts;
	if (parts.length === 2 && second === "parse-skill") {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["markdown", "fallbackName"]);
		const markdown = requireRawText(body.markdown, "markdown");
		let fallbackName: string | undefined;
		if (body.fallbackName !== undefined) {
			if (typeof body.fallbackName !== "string") {
				throw fieldError("fallbackName", "fallbackName 必须是字符串");
			}
			const trimmed = body.fallbackName.trim();
			if (trimmed.length > 0) {
				fallbackName = trimmed;
			}
		}
		try {
			const skill = parseWorldsmithSkillMarkdown(markdown, fallbackName);
			const response: ParseWorldsmithSkillResponse = { skill };
			sendJson(res, 200, response);
			return;
		} catch (error) {
			throw toBadRequest(error, "markdown");
		}
	}
	if (second !== "sessions") {
		throw new HttpError(404, "not_found", "没有这个接口");
	}

	if (parts.length === 2) {
		requireMethod(method, ["GET", "POST"]);
		if (method === "GET") {
			const listView: WorldsmithSessionListResponse = {
				sessions: listWorldsmithSessions(options.store),
			};
			sendJson(res, 200, listView);
			return;
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["title", "modelAlias", "thinking", "seedPrompt"]);
		let thinking: WorldsmithSession["thinking"] | undefined;
		if (body.thinking !== undefined) {
			try {
				assertAssistantThinking(body.thinking, "thinking");
				thinking = body.thinking;
			} catch (error) {
				throw toBadRequest(error, "thinking");
			}
		}
		if (
			body.modelAlias !== undefined &&
			body.modelAlias !== null &&
			typeof body.modelAlias !== "string"
		) {
			throw fieldError("modelAlias", "modelAlias 必须是字符串或 null");
		}
		if (body.title !== undefined && typeof body.title !== "string") {
			throw fieldError("title", "title 必须是字符串");
		}
		if (body.seedPrompt !== undefined && typeof body.seedPrompt !== "string") {
			throw fieldError("seedPrompt", "seedPrompt 必须是字符串");
		}
		const session = createWorldsmithSession(options.store, {
			...(typeof body.title === "string" && body.title.trim().length > 0
				? { title: body.title.trim() }
				: {}),
			...(body.modelAlias !== undefined
				? { modelAlias: body.modelAlias as string | null }
				: {}),
			...(thinking === undefined ? {} : { thinking }),
		});
		if (
			typeof body.seedPrompt === "string" &&
			body.seedPrompt.trim().length > 0
		) {
			updateWorldsmithSession(options.store, session.id, {
				draft: { summary: body.seedPrompt.trim() },
			});
		}
		const view: WorldsmithSessionView = toSessionView(
			requireSession(options.store, session.id),
		);
		sendJson(res, 201, view);
		return;
	}

	if (third === undefined) {
		throw new HttpError(404, "not_found", "没有这个接口");
	}
	const sessionId = decodeURIComponent(third);

	if (parts.length === 3) {
		requireMethod(method, ["GET", "PATCH", "DELETE"]);
		const session = requireSession(options.store, sessionId);
		if (method === "GET") {
			sendJson(res, 200, toSessionView(session));
			return;
		}
		if (method === "DELETE") {
			await runs.cancel(sessionId);
			const deleted = deleteWorldsmithSession(options.store, sessionId);
			const deletedView: WorldsmithDeleteResponse = {
				id: sessionId,
				deleted,
			};
			sendJson(res, 200, deletedView);
			return;
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["title", "modelAlias", "thinking", "draft"]);
		if (body.title !== undefined && typeof body.title !== "string") {
			throw fieldError("title", "title 必须是字符串");
		}
		if (
			body.modelAlias !== undefined &&
			body.modelAlias !== null &&
			typeof body.modelAlias !== "string"
		) {
			throw fieldError("modelAlias", "modelAlias 必须是字符串或 null");
		}
		let thinking: WorldsmithSession["thinking"] | undefined;
		if (body.thinking !== undefined) {
			try {
				assertAssistantThinking(body.thinking, "thinking");
				thinking = body.thinking;
			} catch (error) {
				throw toBadRequest(error, "thinking");
			}
		}
		if (
			body.draft !== undefined &&
			(typeof body.draft !== "object" ||
				body.draft === null ||
				Array.isArray(body.draft))
		) {
			throw fieldError("draft", "draft 必须是对象");
		}
		const updated = updateWorldsmithSession(options.store, sessionId, {
			...(typeof body.title === "string" ? { title: body.title } : {}),
			...(body.modelAlias !== undefined
				? { modelAlias: body.modelAlias as string | null }
				: {}),
			...(thinking === undefined ? {} : { thinking }),
			...(body.draft !== undefined
				? { draft: body.draft as WorldsmithDraftPatch }
				: {}),
		});
		sendJson(res, 200, toSessionView(updated));
		return;
	}

	if (parts.length === 4 && fourth === "turns") {
		requireMethod(method, ["POST"]);
		const session = requireSession(options.store, sessionId);
		const assistantRuntime: AssistantRuntimeManager | null =
			options.assistantRuntime;
		if (assistantRuntime === null) {
			throw new HttpError(
				400,
				"bad_request",
				"还没有配置模型渠道：请在设置里配置渠道后使用创世工坊",
			);
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["text", "modelAlias", "thinking"]);
		const text = requireText(body.text, "text");
		let thinking = session.thinking;
		if (body.thinking !== undefined) {
			try {
				assertAssistantThinking(body.thinking, "thinking");
				thinking = body.thinking;
			} catch (error) {
				throw toBadRequest(error, "thinking");
			}
		}
		let modelAlias = session.modelAlias;
		if (body.modelAlias !== undefined) {
			if (body.modelAlias !== null && typeof body.modelAlias !== "string") {
				throw fieldError("modelAlias", "modelAlias 必须是字符串或 null");
			}
			modelAlias =
				typeof body.modelAlias === "string"
					? body.modelAlias.trim() || null
					: null;
		}
		if (modelAlias !== session.modelAlias || thinking !== session.thinking) {
			updateWorldsmithSession(options.store, sessionId, {
				modelAlias,
				thinking,
			});
		}
		const resolvedRuntime = await assistantRuntime.get({ modelAlias });
		const ticket = runs.begin(sessionId);
		if (ticket === null) {
			throw new HttpError(409, "conflict", "当前创世工坊对话仍在运行中");
		}
		const sse = createSseStream<WorldsmithSseEventMap>(res);
		const heartbeat = setInterval(() => {
			sse.comment("ping");
		}, options.heartbeatMs);
		req.on("close", () => {
			if (!res.writableEnded) {
				ticket.abort();
			}
		});
		try {
			await runWorldsmithTurn({
				store: options.store,
				sessionId,
				userText: text,
				client: resolvedRuntime.client,
				model: resolvedRuntime.modelAlias,
				maxTokens: resolvedRuntime.maxTokens,
				toolTransport: resolvedRuntime.toolTransport,
				thinking,
				reasoning: thinking,
				signal: ticket.signal,
				onEvent(ev) {
					switch (ev.event) {
						case "status":
							sse.send("status", { status: ev.status });
							break;
						case "token":
							sse.send("token", { delta: ev.delta });
							break;
						case "thinking":
							sse.send("thinking", { delta: ev.delta });
							break;
						case "tool_start":
							sse.send("tool_start", { name: ev.name, detail: ev.detail });
							break;
						case "tool_done":
							sse.send("tool_done", {
								name: ev.name,
								ok: ev.ok,
								error: ev.error,
							});
							break;
						case "draft_updated":
							sse.send("draft_updated", { draft: ev.draft });
							break;
						case "done":
							sse.send("done", { session: ev.session, message: ev.message });
							break;
						case "error":
							sse.send("error", { message: ev.message });
							break;
					}
				},
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (!sse.closed) {
				sse.send("error", { message });
			}
		} finally {
			clearInterval(heartbeat);
			ticket.release();
			sse.close();
		}
		return;
	}

	if (parts.length === 4 && fourth === "cancel") {
		requireMethod(method, ["POST"]);
		requireSession(options.store, sessionId);
		const cancelled = await runs.cancel(sessionId);
		const session = requireSession(options.store, sessionId);
		const view: WorldsmithCancelResponse = {
			session: toSessionView(session),
			cancelled,
		};
		sendJson(res, 200, view);
		return;
	}

	if (parts.length === 4 && fourth === "finalize") {
		requireMethod(method, ["POST"]);
		requireSession(options.store, sessionId);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["title", "personaId", "personaText", "forceNew"]);
		if (body.title !== undefined && typeof body.title !== "string") {
			throw fieldError("title", "title 必须是字符串");
		}
		if (
			body.personaId !== undefined &&
			body.personaId !== null &&
			typeof body.personaId !== "string"
		) {
			throw fieldError("personaId", "personaId 必须是字符串或 null");
		}
		if (
			body.personaText !== undefined &&
			typeof body.personaText !== "string"
		) {
			throw fieldError("personaText", "personaText 必须是字符串");
		}
		if (body.forceNew !== undefined && typeof body.forceNew !== "boolean") {
			throw fieldError("forceNew", "forceNew 必须是布尔值");
		}
		try {
			const materialized = materializeWorldsmithDraft(
				options.store,
				sessionId,
				{
					...(typeof body.title === "string" ? { title: body.title } : {}),
					...(body.personaId !== undefined
						? { personaId: body.personaId as string | null }
						: {}),
					...(typeof body.personaText === "string"
						? { personaText: body.personaText }
						: {}),
					...(body.forceNew === true ? { forceNew: true } : {}),
				},
			);
			const pluginSwitches = readStoryPluginScopeState(
				options.store,
				materialized.story.id,
			).resolved.switches;
			if (pluginSwitches["native.living-world"] === true) {
				enqueueOpeningBackgroundJobs(options.store, materialized.story.id);
			}
			if (pluginSwitches["native.visual-stage"] === true) {
				options.onVisualStageStoryReady?.(materialized.story.id);
			}
			options.scheduler?.schedule(materialized.story.id);
			const result: WorldsmithFinalizeResult = {
				session: toSessionView(materialized.session),
				story: toStoryView(materialized.story, options.store),
			};
			sendJson(res, 201, result);
			return;
		} catch (error) {
			throw toBadRequest(error, "finalize");
		}
	}

	if (parts.length === 4 && fourth === "export-pack") {
		requireMethod(method, ["GET"]);
		requireSession(options.store, sessionId);
		const { fileName, zipBytes } = exportWorldsmithStoryPack(
			options.store,
			sessionId,
			{
				imagesMediaDir: options.imagesMediaDir,
				sections: options.extensions.storyPackSections,
			},
		);
		const encoded = encodeURIComponent(fileName);
		res.writeHead(200, {
			"Content-Type": "application/zip",
			"Content-Length": zipBytes.byteLength,
			"Content-Disposition": `attachment; filename="worldsmith.dramaticer.zip"; filename*=UTF-8''${encoded}`,
			"X-Content-Type-Options": "nosniff",
		});
		res.end(zipBytes);
		return;
	}

	if (parts.length === 4 && fourth === "export-card") {
		requireMethod(method, ["GET"]);
		const session = requireSession(options.store, sessionId);
		const format = parseCardExportFormat(url.searchParams.get("format"));
		if (
			session.finalizedStoryId !== null &&
			!session.finalizedStoryArchived &&
			options.store.getStory(session.finalizedStoryId) !== null
		) {
			await handleStoryExportCard(res, options, session.finalizedStoryId, url);
			return;
		}
		const cardCodec = requireExtensionCodec(
			options.extensions.content.card,
			"角色卡导出",
		);
		if (typeof cardCodec.exportCard !== "function") {
			throw new HttpError(501, "internal", "当前宿主未启用角色卡导出能力");
		}
		const memStore = StoryStore.open(":memory:");
		try {
			const persona =
				session.draft.personaId !== null
					? options.store.getPersona(session.draft.personaId)
					: null;
			const draftForExport =
				persona !== null
					? {
							...session.draft,
							personaId: null,
							personaText: persona.description,
						}
					: session.draft;
			memStore.extensionDb
				.prepare(
					`INSERT INTO worldsmith_sessions
						(id, title, status, model_alias, thinking, draft_json, messages_json, finalized_story_id, created_at, updated_at)
					VALUES (?, ?, 'idle', ?, ?, ?, '[]', NULL, ?, ?)`,
				)
				.run(
					session.id,
					session.title,
					session.modelAlias,
					session.thinking,
					JSON.stringify(draftForExport),
					session.createdAt,
					session.updatedAt,
				);
			const materialized = materializeWorldsmithDraft(memStore, session.id);
			const output = cardCodec.exportCard(memStore, materialized.story.id, {
				format,
			});
			sendCardExportResponse(res, output);
			return;
		} finally {
			memStore.close();
		}
	}

	throw new HttpError(404, "not_found", "没有这个接口");
}
