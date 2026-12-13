import { existsSync, readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type PersonaRecord,
	type StoryStore,
	isJsonObject,
} from "@dramaticer/core";
import type {
	DeletePersonaResponse,
	ExportStPersonasResponse,
	ImportStPersonaPreviewItem,
	ImportStPersonasResponse,
	PersonaDto,
	PersonaDuplicateStrategy,
	PersonaListResponse,
	SetDefaultPersonaResponse,
} from "@dramaticer/protocol";
import { HttpError, readOptionalJsonBody, sendJson } from "./http.js";
import {
	assertKnownKeys,
	fieldError,
	readObjectBody,
	requireExtensionCodec,
	requireMethod,
	requireRawText,
	requireText,
	toBadRequest,
} from "./routes-common.js";
import type { ApiRouteOptions } from "./routes.js";

/** 大型 ST `personas.json` 放宽请求体上限至 8 MB。 */
const PERSONA_IMPORT_MAX_BODY_BYTES = 8 * 1024 * 1024;
const DUPLICATE_STRATEGIES: readonly PersonaDuplicateStrategy[] = [
	"rename",
	"skip",
	"overwrite",
];

const DEFAULT_PERSONA_KV_KEY = "personas.defaultPersonaId";

function resolveDefaultPersonaFilePath(store: StoryStore): string | null {
	if (!store.isFileBacked()) return null;
	const dbPath = store.getDatabasePath();
	return dbPath.trim().length > 0 ? `${dbPath}.personas.json` : null;
}

export function readStoredDefaultPersonaId(store: StoryStore): string | null {
	const stored = store.getAppValue(DEFAULT_PERSONA_KV_KEY);
	if (isJsonObject(stored) && typeof stored.defaultPersonaId === "string") {
		return stored.defaultPersonaId.trim() || null;
	}
	if (stored !== null) return null;
	let loaded: string | null = null;
	const filePath = resolveDefaultPersonaFilePath(store);
	if (filePath !== null && existsSync(filePath)) {
		try {
			const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
			if (
				isJsonObject(parsed) &&
				typeof parsed.defaultPersonaId === "string" &&
				parsed.defaultPersonaId.trim().length > 0
			) {
				loaded = parsed.defaultPersonaId.trim();
			}
		} catch {
			loaded = null;
		}
	}
	if (filePath !== null && existsSync(filePath)) {
		store.setAppValue(DEFAULT_PERSONA_KV_KEY, { defaultPersonaId: loaded });
	}
	return loaded;
}

function writeStoredDefaultPersonaId(
	store: StoryStore,
	personaId: string | null,
): void {
	store.setAppValue(DEFAULT_PERSONA_KV_KEY, { defaultPersonaId: personaId });
}

export function resolveDefaultPersonaId(
	store: StoryStore,
	personas?: readonly PersonaRecord[],
): string | null {
	const stored = readStoredDefaultPersonaId(store);
	if (stored === null) return null;
	const exists =
		personas !== undefined
			? personas.some((item) => item.id === stored)
			: store.getPersona(stored) !== null;
	if (!exists) {
		writeStoredDefaultPersonaId(store, null);
		return null;
	}
	return stored;
}

function sortPersonasWithDefaultFirst(
	personas: readonly PersonaRecord[],
	defaultPersonaId: string | null,
): readonly PersonaRecord[] {
	if (defaultPersonaId === null) return personas;
	const primary = personas.find((item) => item.id === defaultPersonaId);
	if (primary === undefined) return personas;
	return [primary, ...personas.filter((item) => item.id !== defaultPersonaId)];
}

function allocateUniquePersonaName(
	baseName: string,
	used: Set<string>,
): string {
	let index = 2;
	let candidate = `${baseName} (${index})`;
	while (used.has(candidate)) {
		index += 1;
		candidate = `${baseName} (${index})`;
	}
	return candidate;
}

const PERSONA_MUTATION_KEYS = [
	"name",
	"description",
	"defaultRoleSlot",
	"avatarMediaId",
	"injectPosition",
	"injectDepth",
	"injectRole",
	"defaultCardId",
] as const;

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

function parseOptionalNullableDepth(
	value: unknown,
	path: string,
): number | null | undefined {
	if (value === undefined) return undefined;
	if (value === null) return null;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
		throw fieldError(path, `${path} 必须是非负整数或 null`);
	}
	return value;
}

function parsePersonaOptionalFields(body: Record<string, unknown>) {
	const defaultRoleSlot = parseOptionalNullableSlot(
		body.defaultRoleSlot,
		"defaultRoleSlot",
	);
	const avatarMediaId = parseOptionalNullableSlot(
		body.avatarMediaId,
		"avatarMediaId",
	);
	const injectPosition = parseOptionalNullableSlot(
		body.injectPosition,
		"injectPosition",
	);
	const injectDepth = parseOptionalNullableDepth(
		body.injectDepth,
		"injectDepth",
	);
	const injectRole = parseOptionalNullableSlot(body.injectRole, "injectRole");
	const defaultCardId = parseOptionalNullableSlot(
		body.defaultCardId,
		"defaultCardId",
	);
	return {
		...(defaultRoleSlot === undefined ? {} : { defaultRoleSlot }),
		...(avatarMediaId === undefined ? {} : { avatarMediaId }),
		...(injectPosition === undefined ? {} : { injectPosition }),
		...(injectDepth === undefined ? {} : { injectDepth }),
		...(injectRole === undefined ? {} : { injectRole }),
		...(defaultCardId === undefined ? {} : { defaultCardId }),
	};
}

function parseDuplicateStrategy(value: unknown): PersonaDuplicateStrategy {
	if (value === undefined) return "rename";
	if (
		typeof value !== "string" ||
		!(DUPLICATE_STRATEGIES as readonly string[]).includes(value)
	) {
		throw fieldError(
			"onDuplicate",
			`onDuplicate 必须是 ${DUPLICATE_STRATEGIES.join(" / ")} 之一`,
		);
	}
	return value as PersonaDuplicateStrategy;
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

async function handleImportStPersonas(
	req: IncomingMessage,
	res: ServerResponse,
	options: ApiRouteOptions,
): Promise<void> {
	const personaCodec = requireExtensionCodec(
		options.extensions.content.persona,
		"人设集",
		options.store,
	);
	const bodyLimit = Math.max(
		options.maxJsonBodyBytes,
		PERSONA_IMPORT_MAX_BODY_BYTES,
	);
	const body = await readObjectBody(req, bodyLimit);
	assertKnownKeys(body, ["rawJson", "dryRun", "onDuplicate"]);
	const rawJson = requireRawText(body.rawJson, "rawJson");
	if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") {
		throw fieldError("dryRun", "dryRun 必须是布尔值");
	}
	const dryRun = body.dryRun === true;
	const onDuplicate = parseDuplicateStrategy(body.onDuplicate);

	let parsed: ReturnType<typeof personaCodec.parsePersonaBundle>;
	try {
		parsed = personaCodec.parsePersonaBundle(rawJson);
	} catch (error) {
		throw toBadRequest(error, "rawJson");
	}

	const existingList = options.store.listPersonas();
	const existingByName = new Map<string, PersonaRecord>();
	const seenDescByName = new Map<string, string>();
	const usedNames = new Set<string>();
	for (const item of existingList) {
		const trimmedName = item.name.trim();
		existingByName.set(trimmedName, item);
		seenDescByName.set(trimmedName, item.description.trim());
		usedNames.add(trimmedName);
	}

	let created = 0;
	let renamed = 0;
	let overwritten = 0;
	let skipped = parsed.skipped;
	let incomingDefaultPersonaId: string | null = null;
	const importedPersonas: PersonaDto[] = [];
	const items: ImportStPersonaPreviewItem[] = [];

	for (const entry of parsed.entries) {
		const name = entry.name.trim();
		const description = entry.description.trim();
		const existing = existingByName.get(name);
		const seenDesc = seenDescByName.get(name);
		if (seenDesc !== undefined && seenDesc === description) {
			skipped += 1;
			if (
				entry.isDefault &&
				existing !== undefined &&
				incomingDefaultPersonaId === null
			) {
				incomingDefaultPersonaId = existing.id;
			}
			items.push({
				name,
				finalName: existing?.name ?? name,
				action: "skip",
				isDefault: entry.isDefault === true,
				reason: "已存在同名同内容人设",
			});
			continue;
		}

		if (seenDesc !== undefined) {
			if (onDuplicate === "skip") {
				skipped += 1;
				items.push({
					name,
					finalName: existing?.name ?? name,
					action: "skip",
					isDefault: entry.isDefault === true,
					reason: "已存在同名不同内容人设",
				});
				continue;
			}
			if (onDuplicate === "overwrite" && existing !== undefined) {
				overwritten += 1;
				seenDescByName.set(name, description);
				if (!dryRun) {
					const updated = options.store.updatePersona(existing.id, {
						description,
						...(entry.defaultRoleSlot === undefined
							? {}
							: { defaultRoleSlot: entry.defaultRoleSlot }),
					});
					importedPersonas.push(updated);
					existingByName.set(updated.name.trim(), updated);
					if (entry.isDefault) incomingDefaultPersonaId = updated.id;
				}
				items.push({
					name,
					finalName: existing.name,
					action: "overwrite",
					isDefault: entry.isDefault === true,
				});
				continue;
			}
			const finalName = allocateUniquePersonaName(name, usedNames);
			usedNames.add(finalName);
			seenDescByName.set(finalName, description);
			renamed += 1;
			if (!dryRun) {
				const saved = options.store.createPersona({
					name: finalName,
					description,
					...(entry.defaultRoleSlot === undefined
						? {}
						: { defaultRoleSlot: entry.defaultRoleSlot }),
				});
				importedPersonas.push(saved);
				existingByName.set(saved.name.trim(), saved);
				if (entry.isDefault) incomingDefaultPersonaId = saved.id;
			}
			items.push({
				name,
				finalName,
				action: "rename",
				isDefault: entry.isDefault === true,
				reason: `重名已安全另存为「${finalName}」`,
			});
			continue;
		}

		usedNames.add(name);
		seenDescByName.set(name, description);
		created += 1;
		if (!dryRun) {
			const saved = options.store.createPersona({
				name,
				description,
				...(entry.defaultRoleSlot === undefined
					? {}
					: { defaultRoleSlot: entry.defaultRoleSlot }),
			});
			importedPersonas.push(saved);
			existingByName.set(saved.name.trim(), saved);
			if (entry.isDefault) incomingDefaultPersonaId = saved.id;
		}
		items.push({
			name,
			finalName: name,
			action: "create",
			isDefault: entry.isDefault === true,
		});
	}

	let defaultPersonaId = resolveDefaultPersonaId(options.store);
	if (
		!dryRun &&
		incomingDefaultPersonaId !== null &&
		defaultPersonaId === null
	) {
		writeStoredDefaultPersonaId(options.store, incomingDefaultPersonaId);
		defaultPersonaId = incomingDefaultPersonaId;
	}

	const view: ImportStPersonasResponse = {
		dryRun,
		totalParsed: parsed.entries.length,
		imported: created + renamed + overwritten,
		created,
		renamed,
		overwritten,
		skipped,
		defaultPersonaId,
		personas: importedPersonas,
		items,
	};
	sendJson(res, 200, view);
}

function handleExportStPersonas(
	res: ServerResponse,
	options: ApiRouteOptions,
): void {
	const personaCodec = requireExtensionCodec(
		options.extensions.content.persona,
		"人设集",
	);
	const personas = options.store.listPersonas();
	const defaultPersonaId = resolveDefaultPersonaId(options.store, personas);
	const ordered = sortPersonasWithDefaultFirst(personas, defaultPersonaId);
	const content = personaCodec.exportPersonaBundle(
		ordered.map((item) => ({
			id: item.id,
			name: item.name,
			description: item.description,
			isDefault: item.id === defaultPersonaId,
			defaultRoleSlot: item.defaultRoleSlot,
		})),
	);
	const view: ExportStPersonasResponse = {
		fileName: "personas.json",
		content,
		personaCount: ordered.length,
		defaultPersonaId,
	};
	sendJson(res, 200, view);
}

/** 处理 `/api/personas*` 全局玩家人设模板 CRUD、默认切换与 ST 导入导出。 */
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
			const personas = options.store.listPersonas();
			const defaultPersonaId = resolveDefaultPersonaId(options.store, personas);
			const view: PersonaListResponse = {
				personas: sortPersonasWithDefaultFirst(personas, defaultPersonaId),
				defaultPersonaId,
			};
			sendJson(res, 200, view);
			return;
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, PERSONA_MUTATION_KEYS);
		const name = requireText(body.name, "name");
		const description = requireText(body.description, "description");
		const extra = parsePersonaOptionalFields(body);
		let created: PersonaDto;
		try {
			created = options.store.createPersona({
				name,
				description,
				...extra,
			});
		} catch (error) {
			throw toBadRequest(error, "body");
		}
		sendJson(res, 201, created);
		return;
	}

	if (parts.length === 2 && parts[1] === "import-st") {
		requireMethod(method, ["POST"]);
		await handleImportStPersonas(req, res, options);
		return;
	}

	if (parts.length === 2 && parts[1] === "export-st") {
		requireMethod(method, ["GET"]);
		handleExportStPersonas(res, options);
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
			if (readStoredDefaultPersonaId(options.store) === personaId) {
				writeStoredDefaultPersonaId(options.store, null);
			}
			const view: DeletePersonaResponse = { deleted: true };
			sendJson(res, 200, view);
			return;
		}
		if (options.store.getPersona(personaId) === null) {
			throw new HttpError(404, "not_found", `人设不存在：${personaId}`);
		}
		const body = await readObjectBody(req, options.maxJsonBodyBytes);
		assertKnownKeys(body, PERSONA_MUTATION_KEYS);
		const name =
			body.name === undefined ? undefined : requireText(body.name, "name");
		const description =
			body.description === undefined
				? undefined
				: requireText(body.description, "description");
		const extra = parsePersonaOptionalFields(body);
		let updated: PersonaDto;
		try {
			updated = options.store.updatePersona(personaId, {
				...(name === undefined ? {} : { name }),
				...(description === undefined ? {} : { description }),
				...extra,
			});
		} catch (error) {
			throw toBadRequest(error, "body");
		}
		sendJson(res, 200, updated);
		return;
	}

	if (parts.length === 3 && parts[1] !== undefined && parts[2] === "default") {
		const personaId = parts[1];
		requireMethod(method, ["POST"]);
		const existing = options.store.getPersona(personaId);
		if (existing === null) {
			throw new HttpError(404, "not_found", `人设不存在：${personaId}`);
		}
		const rawBody = await readOptionalJsonBody(req, options.maxJsonBodyBytes);
		let isDefault = true;
		if (rawBody !== null) {
			if (!isJsonObject(rawBody)) {
				throw fieldError("body", "请求体必须是 JSON 对象");
			}
			assertKnownKeys(rawBody as Record<string, unknown>, ["isDefault"]);
			if (
				rawBody.isDefault !== undefined &&
				typeof rawBody.isDefault !== "boolean"
			) {
				throw fieldError("isDefault", "isDefault 必须是布尔值");
			}
			if (rawBody.isDefault !== undefined) {
				isDefault = rawBody.isDefault;
			}
		}
		if (isDefault) {
			writeStoredDefaultPersonaId(options.store, personaId);
		} else if (readStoredDefaultPersonaId(options.store) === personaId) {
			writeStoredDefaultPersonaId(options.store, null);
		}
		const view: SetDefaultPersonaResponse = {
			persona: existing,
			defaultPersonaId: resolveDefaultPersonaId(options.store),
		};
		sendJson(res, 200, view);
		return;
	}

	throw new HttpError(404, "not_found", "没有这个接口");
}
