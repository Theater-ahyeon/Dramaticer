import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type CodexSecret,
	type EntityKind,
	type StoryStore,
	assertCodexRoleInStory,
	assertCodexSecrets,
	assertOpenThreadStatus,
	getLoreMigrationStatus,
	hasNativeMainProfiles,
	isEntityKind,
	isWorldCodexEnabled,
	migrateLoreEntriesToNative,
	readCodexRevision,
	resolveCodexEntities,
} from "@dramaticer/core";
import type {
	CodexAxiomResult,
	CodexDeleteResult,
	CodexMigrateLoreResult,
	CodexProfileResult,
	CodexRelationResult,
	CodexThreadResult,
	EntityProfileView,
	EntityRelationView,
	MigrateLoreResult,
	OpenThreadView,
	WorldCodexView,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
	requireStory,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

function parseOptionalString(value: unknown, path: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "string") {
		throw fieldError(path, `${path} 必须是字符串`);
	}
	return value;
}

function parseOptionalNullableString(
	value: unknown,
	path: string,
): string | null | undefined {
	if (value === undefined) return undefined;
	if (value === null) return null;
	if (typeof value !== "string") {
		throw fieldError(path, `${path} 必须是字符串或 null`);
	}
	const trimmed = value.trim();
	return trimmed.length === 0 ? null : trimmed;
}

function parseOptionalBoolean(
	value: unknown,
	path: string,
): boolean | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "boolean") {
		throw fieldError(path, `${path} 必须是布尔值`);
	}
	return value;
}

function parseOptionalInteger(
	value: unknown,
	path: string,
): number | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== "number" || !Number.isInteger(value)) {
		throw fieldError(path, `${path} 必须是整数`);
	}
	return value;
}

function parseOptionalStringArray(
	value: unknown,
	path: string,
): string[] | undefined {
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) {
		throw fieldError(path, `${path} 必须是字符串数组`);
	}
	const out: string[] = [];
	const seen = new Set<string>();
	for (const [index, entry] of value.entries()) {
		const trimmed = requireText(entry, `${path}[${index}]`);
		if (!seen.has(trimmed)) {
			seen.add(trimmed);
			out.push(trimmed);
		}
	}
	return out;
}

function parseOptionalSecrets(
	value: unknown,
	path: string,
): readonly CodexSecret[] | undefined {
	if (value === undefined) return undefined;
	try {
		return assertCodexSecrets(value, path);
	} catch (error) {
		throw toBadRequest(error, path);
	}
}

function parseOptionalEntityKind(value: unknown): EntityKind {
	if (value === undefined) return "character";
	if (!isEntityKind(value)) {
		throw fieldError("kind", "kind 必须是合法的实体类型");
	}
	return value;
}

function buildEntityProfileView(
	store: StoryStore,
	storyId: string,
	entityId: string,
): EntityProfileView {
	const headId = store.getHead(storyId)?.id ?? null;
	const resolved = resolveCodexEntities(store, storyId, headId).find(
		(item) => item.entity.id === entityId,
	);
	if (resolved === undefined) {
		throw new HttpError(404, "not_found", `实体不存在：${entityId}`);
	}
	const profile = store.getEntityProfile(entityId);
	return {
		entityId: resolved.entity.id,
		storyId: resolved.entity.storyId,
		name: resolved.entity.name,
		kind: resolved.entity.kind,
		aliases: resolved.entity.aliases,
		roleInStory: resolved.roleInStory,
		summary: resolved.summary,
		publicProfile: resolved.publicProfile,
		deepProfile: resolved.deepProfile,
		secrets: resolved.secrets,
		habits: resolved.habits,
		isFallback: resolved.isFallback,
		updatedAt: profile?.updatedAt ?? resolved.entity.createdAt,
	};
}

function buildWorldCodexView(
	store: StoryStore,
	storyId: string,
): WorldCodexView {
	const headId = store.getHead(storyId)?.id ?? null;
	const rawProfiles = store.listEntityProfiles(storyId);
	const profileByEntity = new Map(
		rawProfiles.map((profile) => [profile.entityId, profile] as const),
	);
	const resolved = resolveCodexEntities(store, storyId, headId);
	const entityNameById = new Map(
		resolved.map((item) => [item.entity.id, item.entity.name] as const),
	);
	const profiles: EntityProfileView[] = resolved.map((item) => ({
		entityId: item.entity.id,
		storyId: item.entity.storyId,
		name: item.entity.name,
		kind: item.entity.kind,
		aliases: item.entity.aliases,
		roleInStory: item.roleInStory,
		summary: item.summary,
		publicProfile: item.publicProfile,
		deepProfile: item.deepProfile,
		secrets: item.secrets,
		habits: item.habits,
		isFallback: item.isFallback,
		updatedAt:
			profileByEntity.get(item.entity.id)?.updatedAt ?? item.entity.createdAt,
	}));
	const relations: EntityRelationView[] = store
		.listEntityRelations(storyId)
		.map((relation) => ({
			...relation,
			sourceName:
				entityNameById.get(relation.sourceEntityId) ?? relation.sourceEntityId,
			targetName:
				entityNameById.get(relation.targetEntityId) ?? relation.targetEntityId,
		}));
	const threads: OpenThreadView[] = store
		.listOpenThreads(storyId)
		.map((thread) => ({
			...thread,
			entityNames: thread.entityIds.map(
				(entityId) => entityNameById.get(entityId) ?? entityId,
			),
			locationName:
				thread.locationEntityId === null
					? null
					: (entityNameById.get(thread.locationEntityId) ??
						thread.locationEntityId),
		}));

	return {
		storyId,
		codexRevision: readCodexRevision(store, storyId),
		worldCodexEnabled: isWorldCodexEnabled(store, storyId),
		hasNativeProfiles: hasNativeMainProfiles(store, storyId),
		axioms: store.listWorldAxioms(storyId),
		profiles,
		relations,
		threads,
		pendingLoreMigrationCount: getLoreMigrationStatus(store, storyId)
			.pendingCount,
	};
}

/** 原生世界图谱路由（`/api/stories/:id/codex*`）。返回 true 表示已处理。 */
export async function handleCodexRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	storyId: string,
	parts: readonly string[],
): Promise<boolean> {
	if (parts[2] !== "codex") return false;
	const store = options.store;
	requireStory(store, storyId);

	if (parts.length === 3) {
		requireMethod(method, ["GET"]);
		sendJson(res, 200, buildWorldCodexView(store, storyId));
		return true;
	}

	const section = parts[3];
	if (section === "migrate-lore" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		const result: MigrateLoreResult = migrateLoreEntriesToNative(
			store,
			storyId,
		);
		await options.scopeManager?.disposeStory(storyId);
		await options.runtime?.disposeStory(storyId);
		const response: CodexMigrateLoreResult = {
			...result,
			codexRevision: readCodexRevision(store, storyId),
		};
		sendJson(res, 200, response);
		return true;
	}

	if (section === "axioms" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["title", "content", "sortOrder", "enabled"]);
		const title = requireText(body.title, "title");
		const content = requireText(body.content, "content");
		const sortOrder = parseOptionalInteger(body.sortOrder, "sortOrder");
		const enabled = parseOptionalBoolean(body.enabled, "enabled");
		try {
			const axiom = store.upsertWorldAxiom({
				storyId,
				title,
				content,
				...(sortOrder === undefined ? {} : { sortOrder }),
				...(enabled === undefined ? {} : { enabled }),
			});
			const response: CodexAxiomResult = {
				axiom,
				codexRevision: readCodexRevision(store, storyId),
			};
			sendJson(res, 201, response);
		} catch (error) {
			throw toBadRequest(error, "body");
		}
		return true;
	}

	if (section === "axioms" && parts.length === 5) {
		const axiomId = parts[4] as string;
		requireMethod(method, ["PUT", "DELETE"]);
		if (method === "DELETE") {
			if (!store.deleteWorldAxiom(storyId, axiomId)) {
				throw new HttpError(404, "not_found", `世界法则不存在：${axiomId}`);
			}
			const response: CodexDeleteResult = {
				ok: true,
				codexRevision: readCodexRevision(store, storyId),
			};
			sendJson(res, 200, response);
			return true;
		}
		const existing = store
			.listWorldAxioms(storyId)
			.find((item) => item.id === axiomId);
		if (existing === undefined) {
			throw new HttpError(404, "not_found", `世界法则不存在：${axiomId}`);
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["title", "content", "sortOrder", "enabled"]);
		const title = requireText(body.title, "title");
		const content = requireText(body.content, "content");
		const sortOrder = parseOptionalInteger(body.sortOrder, "sortOrder");
		const enabled = parseOptionalBoolean(body.enabled, "enabled");
		try {
			const axiom = store.upsertWorldAxiom({
				id: axiomId,
				storyId,
				title,
				content,
				sortOrder: sortOrder ?? existing.sortOrder,
				enabled: enabled ?? existing.enabled,
			});
			const response: CodexAxiomResult = {
				axiom,
				codexRevision: readCodexRevision(store, storyId),
			};
			sendJson(res, 200, response);
		} catch (error) {
			throw toBadRequest(error, "body");
		}
		return true;
	}

	if (section === "entities" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, [
			"name",
			"kind",
			"aliases",
			"roleInStory",
			"summary",
			"publicProfile",
			"deepProfile",
			"secrets",
			"habits",
		]);
		const name = requireText(body.name, "name");
		const kind = parseOptionalEntityKind(body.kind);
		const aliases = parseOptionalStringArray(body.aliases, "aliases");
		let roleInStory = "supporting" as ReturnType<typeof assertCodexRoleInStory>;
		if (body.roleInStory !== undefined) {
			try {
				roleInStory = assertCodexRoleInStory(body.roleInStory, "roleInStory");
			} catch (error) {
				throw toBadRequest(error, "roleInStory");
			}
		}
		const summary = parseOptionalString(body.summary, "summary");
		const publicProfile = parseOptionalString(
			body.publicProfile,
			"publicProfile",
		);
		const deepProfile = parseOptionalString(body.deepProfile, "deepProfile");
		const secrets = parseOptionalSecrets(body.secrets, "secrets");
		const habits = parseOptionalStringArray(body.habits, "habits");

		let entityId = "";
		try {
			store.uow.run((ports) => {
				const entity = ports.entities.upsertEntity({
					storyId,
					kind,
					name,
					...(publicProfile === undefined
						? {}
						: { description: publicProfile }),
					source: "manual",
					...(aliases === undefined ? {} : { aliases }),
				});
				entityId = entity.id;
				ports.worldCodex.upsertEntityProfile({
					entityId: entity.id,
					storyId,
					roleInStory,
					...(summary === undefined ? {} : { summary }),
					...(publicProfile === undefined ? {} : { publicProfile }),
					...(deepProfile === undefined ? {} : { deepProfile }),
					...(secrets === undefined ? {} : { secrets }),
					...(habits === undefined ? {} : { habits }),
				});
			});
		} catch (error) {
			throw toBadRequest(error, "body");
		}
		const response: CodexProfileResult = {
			profile: buildEntityProfileView(store, storyId, entityId),
			codexRevision: readCodexRevision(store, storyId),
		};
		sendJson(res, 201, response);
		return true;
	}

	if (section === "entities" && parts.length === 6 && parts[5] === "profile") {
		const entityId = parts[4] as string;
		requireMethod(method, ["PUT"]);
		const entity = store.getEntity(entityId);
		if (entity === null || entity.storyId !== storyId) {
			throw new HttpError(404, "not_found", `实体不存在：${entityId}`);
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, [
			"roleInStory",
			"summary",
			"publicProfile",
			"deepProfile",
			"secrets",
			"habits",
		]);
		let roleInStory: ReturnType<typeof assertCodexRoleInStory>;
		try {
			roleInStory = assertCodexRoleInStory(body.roleInStory, "roleInStory");
		} catch (error) {
			throw toBadRequest(error, "roleInStory");
		}
		const summary = parseOptionalString(body.summary, "summary");
		const publicProfile = parseOptionalString(
			body.publicProfile,
			"publicProfile",
		);
		const deepProfile = parseOptionalString(body.deepProfile, "deepProfile");
		const secrets = parseOptionalSecrets(body.secrets, "secrets");
		const habits = parseOptionalStringArray(body.habits, "habits");

		try {
			store.upsertEntityProfile({
				entityId,
				storyId,
				roleInStory,
				...(summary === undefined ? {} : { summary }),
				...(publicProfile === undefined ? {} : { publicProfile }),
				...(deepProfile === undefined ? {} : { deepProfile }),
				...(secrets === undefined ? {} : { secrets }),
				...(habits === undefined ? {} : { habits }),
			});
		} catch (error) {
			throw toBadRequest(error, "body");
		}
		const response: CodexProfileResult = {
			profile: buildEntityProfileView(store, storyId, entityId),
			codexRevision: readCodexRevision(store, storyId),
		};
		sendJson(res, 200, response);
		return true;
	}

	if (section === "relations" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, [
			"sourceEntityId",
			"relationType",
			"targetEntityId",
			"note",
			"anchorNodeId",
		]);
		const sourceEntityId = requireText(body.sourceEntityId, "sourceEntityId");
		const relationType = requireText(body.relationType, "relationType");
		const targetEntityId = requireText(body.targetEntityId, "targetEntityId");
		const note = parseOptionalString(body.note, "note");
		const anchorNodeId = parseOptionalNullableString(
			body.anchorNodeId,
			"anchorNodeId",
		);
		try {
			const relation = store.upsertEntityRelation({
				storyId,
				sourceEntityId,
				relationType,
				targetEntityId,
				...(note === undefined ? {} : { note }),
				...(anchorNodeId === undefined ? {} : { anchorNodeId }),
			});
			const entityNameById = new Map(
				store
					.listEntities(storyId)
					.map((entity) => [entity.id, entity.name] as const),
			);
			const relationView: EntityRelationView = {
				...relation,
				sourceName: entityNameById.get(sourceEntityId) ?? sourceEntityId,
				targetName: entityNameById.get(targetEntityId) ?? targetEntityId,
			};
			const response: CodexRelationResult = {
				relation: relationView,
				codexRevision: readCodexRevision(store, storyId),
			};
			sendJson(res, 201, response);
		} catch (error) {
			throw toBadRequest(error, "body");
		}
		return true;
	}

	if (section === "relations" && parts.length === 5) {
		const relationId = parts[4] as string;
		requireMethod(method, ["DELETE"]);
		if (!store.deleteEntityRelation(storyId, relationId)) {
			throw new HttpError(404, "not_found", `实体关系不存在：${relationId}`);
		}
		const response: CodexDeleteResult = {
			ok: true,
			codexRevision: readCodexRevision(store, storyId),
		};
		sendJson(res, 200, response);
		return true;
	}

	if (section === "threads" && parts.length === 4) {
		requireMethod(method, ["POST"]);
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, [
			"title",
			"status",
			"entityIds",
			"locationEntityId",
			"sourceNodeId",
			"resolvedNodeId",
		]);
		const title = requireText(body.title, "title");
		let status: ReturnType<typeof assertOpenThreadStatus> | undefined;
		if (body.status !== undefined) {
			try {
				status = assertOpenThreadStatus(body.status, "status");
			} catch (error) {
				throw toBadRequest(error, "status");
			}
		}
		const entityIds = parseOptionalStringArray(body.entityIds, "entityIds");
		const locationEntityId = parseOptionalNullableString(
			body.locationEntityId,
			"locationEntityId",
		);
		const sourceNodeId = parseOptionalNullableString(
			body.sourceNodeId,
			"sourceNodeId",
		);
		const resolvedNodeId = parseOptionalNullableString(
			body.resolvedNodeId,
			"resolvedNodeId",
		);
		try {
			const thread = store.upsertOpenThread({
				storyId,
				title,
				...(status === undefined ? {} : { status }),
				...(entityIds === undefined ? {} : { entityIds }),
				...(locationEntityId === undefined ? {} : { locationEntityId }),
				...(sourceNodeId === undefined ? {} : { sourceNodeId }),
				...(resolvedNodeId === undefined ? {} : { resolvedNodeId }),
			});
			const entityNameById = new Map(
				store
					.listEntities(storyId)
					.map((entity) => [entity.id, entity.name] as const),
			);
			const threadView: OpenThreadView = {
				...thread,
				entityNames: thread.entityIds.map(
					(entityId) => entityNameById.get(entityId) ?? entityId,
				),
				locationName:
					thread.locationEntityId === null
						? null
						: (entityNameById.get(thread.locationEntityId) ??
							thread.locationEntityId),
			};
			const response: CodexThreadResult = {
				thread: threadView,
				codexRevision: readCodexRevision(store, storyId),
			};
			sendJson(res, 201, response);
		} catch (error) {
			throw toBadRequest(error, "body");
		}
		return true;
	}

	if (section === "threads" && parts.length === 5) {
		const threadId = parts[4] as string;
		requireMethod(method, ["PUT", "DELETE"]);
		if (method === "DELETE") {
			if (!store.deleteOpenThread(storyId, threadId)) {
				throw new HttpError(404, "not_found", `开放伏笔不存在：${threadId}`);
			}
			const response: CodexDeleteResult = {
				ok: true,
				codexRevision: readCodexRevision(store, storyId),
			};
			sendJson(res, 200, response);
			return true;
		}
		const existing = store
			.listOpenThreads(storyId)
			.find((item) => item.id === threadId);
		if (existing === undefined) {
			throw new HttpError(404, "not_found", `开放伏笔不存在：${threadId}`);
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, [
			"title",
			"status",
			"entityIds",
			"locationEntityId",
			"sourceNodeId",
			"resolvedNodeId",
		]);
		const title = requireText(body.title, "title");
		let status = existing.status;
		if (body.status !== undefined) {
			try {
				status = assertOpenThreadStatus(body.status, "status");
			} catch (error) {
				throw toBadRequest(error, "status");
			}
		}
		const entityIds = parseOptionalStringArray(body.entityIds, "entityIds");
		const locationEntityId = parseOptionalNullableString(
			body.locationEntityId,
			"locationEntityId",
		);
		const sourceNodeId = parseOptionalNullableString(
			body.sourceNodeId,
			"sourceNodeId",
		);
		const resolvedNodeId = parseOptionalNullableString(
			body.resolvedNodeId,
			"resolvedNodeId",
		);
		try {
			const thread = store.upsertOpenThread({
				id: threadId,
				storyId,
				title,
				status,
				entityIds: entityIds ?? existing.entityIds,
				locationEntityId:
					locationEntityId === undefined
						? existing.locationEntityId
						: locationEntityId,
				sourceNodeId:
					sourceNodeId === undefined ? existing.sourceNodeId : sourceNodeId,
				resolvedNodeId:
					resolvedNodeId === undefined
						? existing.resolvedNodeId
						: resolvedNodeId,
			});
			const entityNameById = new Map(
				store
					.listEntities(storyId)
					.map((entity) => [entity.id, entity.name] as const),
			);
			const threadView: OpenThreadView = {
				...thread,
				entityNames: thread.entityIds.map(
					(entityId) => entityNameById.get(entityId) ?? entityId,
				),
				locationName:
					thread.locationEntityId === null
						? null
						: (entityNameById.get(thread.locationEntityId) ??
							thread.locationEntityId),
			};
			const response: CodexThreadResult = {
				thread: threadView,
				codexRevision: readCodexRevision(store, storyId),
			};
			sendJson(res, 200, response);
		} catch (error) {
			throw toBadRequest(error, "body");
		}
		return true;
	}

	return false;
}
