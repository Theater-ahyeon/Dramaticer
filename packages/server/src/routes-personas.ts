import type { IncomingMessage, ServerResponse } from "node:http";
import type { PersonaRecord, StoryStore } from "@dramaticer/core";
import type {
	DeletePersonaResponse,
	PersonaDto,
	PersonaListResponse,
} from "@dramaticer/protocol";
import { HttpError, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireMethod,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

function parseOptionalNullableSlot(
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

/** 从创建故事请求体解析 `personaId` / `persona`；若指定了 `personaId` 但不存在则返回 404。 */
export function resolveRequestedPersona(
	store: StoryStore,
	body: Record<string, unknown>,
): {
	readonly personaRecord: PersonaRecord | null;
	readonly personaText: string | null;
} {
	let personaRecord: PersonaRecord | null = null;
	if (body.personaId !== undefined) {
		const personaId = requireText(body.personaId, "personaId");
		personaRecord = store.getPersona(personaId);
		if (personaRecord === null) {
			throw new HttpError(404, "not_found", `人设不存在：${personaId}`);
		}
	}
	let inlinePersona: string | null = null;
	if (body.persona !== undefined) {
		if (typeof body.persona !== "string") {
			throw fieldError("persona", "persona 必须是字符串");
		}
		const trimmed = body.persona.trim();
		if (trimmed.length > 0) inlinePersona = trimmed;
	}
	return {
		personaRecord,
		personaText: inlinePersona ?? personaRecord?.description ?? null,
	};
}

/** 处理 `/api/personas*` 全局玩家人设模板 CRUD。 */
export async function handlePersonasRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	parts: readonly string[],
): Promise<void> {
	if (parts.length === 1) {
		requireMethod(method, ["GET", "POST"]);
		if (method === "GET") {
			const view: PersonaListResponse = {
				personas: options.store.listPersonas(),
			};
			sendJson(res, 200, view);
			return;
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["name", "description", "defaultRoleSlot"]);
		const name = requireText(body.name, "name");
		const description = requireText(body.description, "description");
		const defaultRoleSlot = parseOptionalNullableSlot(
			body.defaultRoleSlot,
			"defaultRoleSlot",
		);
		let created: PersonaDto;
		try {
			created = options.store.createPersona({
				name,
				description,
				...(defaultRoleSlot === undefined ? {} : { defaultRoleSlot }),
			});
		} catch (error) {
			throw toBadRequest(error, "body");
		}
		sendJson(res, 201, created);
		return;
	}

	if (parts.length === 2 && parts[1] !== undefined) {
		const personaId = parts[1];
		requireMethod(method, ["GET", "PATCH", "PUT", "DELETE"]);
		if (method === "GET") {
			const existing: PersonaDto | null = options.store.getPersona(personaId);
			if (existing === null) {
				throw new HttpError(404, "not_found", `人设不存在：${personaId}`);
			}
			sendJson(res, 200, existing);
			return;
		}
		if (method === "DELETE") {
			const deleted = options.store.deletePersona(personaId);
			if (!deleted) {
				throw new HttpError(404, "not_found", `人设不存在：${personaId}`);
			}
			const view: DeletePersonaResponse = { deleted: true };
			sendJson(res, 200, view);
			return;
		}
		if (options.store.getPersona(personaId) === null) {
			throw new HttpError(404, "not_found", `人设不存在：${personaId}`);
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, ["name", "description", "defaultRoleSlot"]);
		const name =
			body.name === undefined ? undefined : requireText(body.name, "name");
		const description =
			body.description === undefined
				? undefined
				: requireText(body.description, "description");
		const defaultRoleSlot = parseOptionalNullableSlot(
			body.defaultRoleSlot,
			"defaultRoleSlot",
		);
		let updated: PersonaDto;
		try {
			updated = options.store.updatePersona(personaId, {
				...(name === undefined ? {} : { name }),
				...(description === undefined ? {} : { description }),
				...(defaultRoleSlot === undefined ? {} : { defaultRoleSlot }),
			});
		} catch (error) {
			throw toBadRequest(error, "body");
		}
		sendJson(res, 200, updated);
		return;
	}

	throw new HttpError(404, "not_found", "没有这个接口");
}
