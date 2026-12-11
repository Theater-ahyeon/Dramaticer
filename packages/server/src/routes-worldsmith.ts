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
	WorldsmithActiveTurnStatusView,
	WorldsmithCancelResponse,
	WorldsmithDeleteResponse,
	WorldsmithFinalizeResult,
	WorldsmithSessionListResponse,
	WorldsmithSessionView,
} from "@dramaticer/protocol";
import type { AssistantRuntimeManager } from "./assistant-runtime.js";
import { resolveResumeFromSeq, wantsSseStream } from "./detached-stream-hub.js";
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
import {
	WorldsmithRunCoordinator,
	type WorldsmithStreamSession,
} from "./worldsmith-runs.js";

export { WorldsmithRunCoordinator, type WorldsmithStreamSession };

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
		options.eventHub?.publish("worldsmith.updated", {
			detail: { sessionId: view.id, action: "created" },
		});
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
			options.eventHub?.publish("worldsmith.updated", {
				detail: { sessionId, action: "deleted" },
			});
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
		options.eventHub?.publish("worldsmith.updated", {
			detail: { sessionId, action: "updated" },
		});
		const updatedView: WorldsmithSessionView = toSessionView(updated);
		sendJson(res, 200, updatedView);
		return;
	}

	if (parts.length === 5 && fourth === "turns" && parts[4] === "active") {
		requireMethod(method, ["GET"]);
		requireSession(options.store, sessionId);
		if (wantsSseStream(req, url)) {
			const attached = await runs.attachStream(
				sessionId,
				res,
				resolveResumeFromSeq(req, url),
			);
			if (!attached) {
				throw new HttpError(404, "not_found", "当前没有可续接的创世工坊流");
			}
			return;
		}
		const statusView: WorldsmithActiveTurnStatusView =
			runs.getStatus(sessionId);
		sendJson(res, 200, statusView);
		return;
	}

	if (parts.length === 5 && fourth === "turns" && parts[4] === "abort") {
		requireMethod(method, ["POST"]);
		requireSession(options.store, sessionId);
		const view = await runs.abortSession(sessionId);
		options.eventHub?.publish("worldsmith.updated", {
			detail: { sessionId, action: "aborted", status: view.status },
		});
		sendJson(res, 200, view);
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
		const stream = runs.beginSession(sessionId, {
			heartbeatMs: options.heartbeatMs,
			now: options.now,
		});
		if (stream === null) {
			throw new HttpError(409, "conflict", "当前创世工坊对话仍在运行中");
		}
		options.eventHub?.publish("worldsmith.updated", {
			detail: { sessionId, action: "turn_started" },
		});
		void (async () => {
			let terminalStatus: "completed" | "aborted" | "error" = "completed";
			let emittedError = false;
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
					signal: stream.signal,
					onEvent(ev) {
						switch (ev.event) {
							case "status":
								stream.emit("status", { status: ev.status });
								break;
							case "token":
								stream.emit("token", { delta: ev.delta });
								break;
							case "thinking":
								stream.emit("thinking", { delta: ev.delta });
								break;
							case "tool_start":
								stream.emit("tool_start", { name: ev.name, detail: ev.detail });
								break;
							case "tool_done":
								stream.emit("tool_done", {
									name: ev.name,
									ok: ev.ok,
									error: ev.error,
								});
								break;
							case "draft_updated":
								stream.emit("draft_updated", { draft: ev.draft });
								break;
							case "done":
								stream.emit("done", {
									session: ev.session,
									message: ev.message,
								});
								break;
							case "error":
								emittedError = true;
								terminalStatus = stream.signal.aborted ? "aborted" : "error";
								stream.emit("error", { message: ev.message });
								break;
						}
					},
				});
			} catch (error) {
				terminalStatus = stream.signal.aborted ? "aborted" : "error";
				if (!emittedError) {
					const message =
						error instanceof Error ? error.message : String(error);
					stream.emit("error", { message });
				}
			} finally {
				const finalStatus = stream.signal.aborted ? "aborted" : terminalStatus;
				stream.finish(finalStatus);
				options.eventHub?.publish("worldsmith.updated", {
					detail: { sessionId, action: "turn_finished", status: finalStatus },
				});
			}
		})();
		await stream.attach(res, 0);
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
		options.eventHub?.publish("worldsmith.updated", {
			detail: { sessionId, action: "cancelled", cancelled },
		});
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
			options.eventHub?.publish("worldsmith.updated", {
				storyId: materialized.story.id,
				detail: { sessionId, action: "finalized" },
			});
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
