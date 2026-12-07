import type { IncomingMessage, ServerResponse } from "node:http";
import {
	type WritingPresetRecord,
	assertWritingPresetJson,
	isGlobalPluginEnabled,
	isJsonObject,
} from "@dramaticer/core";
import type {
	DeleteWritingPresetResponse,
	WritingPresetDetailDto,
	WritingPresetDto,
	WritingPresetListResponse,
	WritingPresetSummary,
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

/** 大预设 JSON（含多条提示词与正则）放宽请求体上限至 16 MB。 */
const PRESET_MAX_BODY_BYTES = 16 * 1024 * 1024;

function readPositiveInt(value: unknown): number | null {
	if (typeof value !== "number" || !Number.isFinite(value)) return null;
	const rounded = Math.trunc(value);
	return rounded > 0 && rounded === value ? rounded : null;
}

function readFiniteNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function selectPromptOrderMap(
	parsed: Record<string, unknown>,
): ReadonlyMap<string, boolean> | null {
	const rawOrder = parsed.prompt_order;
	if (!Array.isArray(rawOrder) || rawOrder.length === 0) return null;
	const groups = rawOrder.filter(
		(entry): entry is Record<string, unknown> =>
			isJsonObject(entry) && Array.isArray(entry.order),
	);
	if (groups.length === 0) return null;
	const preferred =
		groups.find((g) => g.character_id === 100001) ??
		groups.find((g) => g.character_id === 100000) ??
		groups[groups.length - 1];
	if (preferred === undefined || !Array.isArray(preferred.order)) return null;
	const map = new Map<string, boolean>();
	for (const item of preferred.order) {
		if (!isJsonObject(item) || typeof item.identifier !== "string") continue;
		map.set(item.identifier, item.enabled !== false);
	}
	return map;
}

/** 从预设原始 JSON 提取只读摘要（防崩溃、不耦合特定版本结构）。 */
export function summarizeWritingPresetJson(
	rawJson: string,
): WritingPresetSummary {
	const sizeBytes = Buffer.byteLength(rawJson, "utf8");
	let parsed: unknown = null;
	try {
		parsed = JSON.parse(rawJson);
	} catch {
		parsed = null;
	}
	if (!isJsonObject(parsed)) {
		return {
			sizeBytes,
			promptCount: null,
			enabledPromptCount: null,
			regexCount: null,
			temperature: null,
			maxTokens: null,
		};
	}

	let promptCount: number | null = null;
	let enabledPromptCount: number | null = null;
	if (Array.isArray(parsed.prompts)) {
		const orderMap = selectPromptOrderMap(parsed);
		let total = 0;
		let enabled = 0;
		for (const item of parsed.prompts) {
			if (!isJsonObject(item) || item.marker === true) continue;
			total += 1;
			const identifier =
				typeof item.identifier === "string" ? item.identifier : null;
			const isOn =
				orderMap !== null && identifier !== null && orderMap.has(identifier)
					? orderMap.get(identifier) === true
					: item.enabled !== false;
			if (isOn) enabled += 1;
		}
		promptCount = total;
		enabledPromptCount = enabled;
	}

	let regexCount: number | null = null;
	if (
		isJsonObject(parsed.extensions) &&
		Array.isArray(parsed.extensions.regex_scripts)
	) {
		regexCount = parsed.extensions.regex_scripts.length;
	}

	const temperature = readFiniteNumber(parsed.temperature);
	const maxTokens =
		readPositiveInt(parsed.openai_max_tokens) ??
		readPositiveInt(parsed.max_tokens);

	return {
		sizeBytes,
		promptCount,
		enabledPromptCount,
		regexCount,
		temperature,
		maxTokens,
	};
}

function derivePresetName(rawJson: string, fallback = "未命名预设"): string {
	try {
		const parsed = JSON.parse(rawJson) as unknown;
		if (
			isJsonObject(parsed) &&
			typeof parsed.name === "string" &&
			parsed.name.trim().length > 0
		) {
			return parsed.name.trim();
		}
	} catch {
		// 忽略解析异常，回落到默认名称
	}
	return fallback;
}

function toWritingPresetDto(record: WritingPresetRecord): WritingPresetDto {
	return {
		id: record.id,
		name: record.name,
		isDefault: record.isDefault,
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
		summary: summarizeWritingPresetJson(record.rawJson),
	};
}

function toWritingPresetDetailDto(
	record: WritingPresetRecord,
): WritingPresetDetailDto {
	return {
		...toWritingPresetDto(record),
		rawJson: record.rawJson,
	};
}

export interface ResolvedStoryPreset {
	readonly rawJson: string;
	readonly name: string;
	readonly explicit: boolean;
	readonly libraryId?: string;
}

/**
 * 解析新建故事请求体里的 `presetJson` / `presetName` / `presetLibraryId` / `applyDefaultPreset`：
 * - 若显式指定 `presetJson` 或 `presetLibraryId`：立即校验合法性与扩展可用性（不存留空故事）；
 * - 若均未指定且 `applyDefaultPreset !== false`：尝试读取全局默认写作预设（无默认或未启用导入扩展时静默跳过）。
 */
export function resolveRequestedPreset(
	options: ApiRouteOptions,
	body: Record<string, unknown>,
): ResolvedStoryPreset | null {
	const hasJson = body.presetJson !== undefined;
	const hasLibraryId = body.presetLibraryId !== undefined;
	if (body.presetName !== undefined && typeof body.presetName !== "string") {
		throw fieldError("presetName", "presetName 必须是字符串");
	}
	if (
		body.applyDefaultPreset !== undefined &&
		typeof body.applyDefaultPreset !== "boolean"
	) {
		throw fieldError("applyDefaultPreset", "applyDefaultPreset 必须是布尔值");
	}
	if (hasJson && hasLibraryId) {
		throw fieldError(
			"presetJson",
			"presetJson 与 presetLibraryId 不能同时提供",
		);
	}
	const customName =
		typeof body.presetName === "string" && body.presetName.trim().length > 0
			? body.presetName.trim()
			: null;

	if (hasJson) {
		const raw = requireRawText(body.presetJson, "presetJson");
		let validated: string;
		try {
			validated = assertWritingPresetJson(raw, "presetJson");
		} catch (error) {
			throw toBadRequest(error, "presetJson");
		}
		requireExtensionCodec(
			options.extensions.content.preset,
			"预设",
			options.store,
		);
		return {
			rawJson: validated,
			name: customName ?? derivePresetName(validated),
			explicit: true,
		};
	}

	if (hasLibraryId) {
		const presetId = requireText(body.presetLibraryId, "presetLibraryId");
		const record = options.store.getWritingPreset(presetId);
		if (record === null) {
			throw new HttpError(404, "not_found", `预设不存在：${presetId}`);
		}
		requireExtensionCodec(
			options.extensions.content.preset,
			"预设",
			options.store,
		);
		return {
			rawJson: record.rawJson,
			name: customName ?? record.name,
			explicit: true,
			libraryId: record.id,
		};
	}

	if (body.applyDefaultPreset === false) {
		return null;
	}
	const defaultPreset = options.store.getDefaultWritingPreset();
	if (defaultPreset === null) {
		return null;
	}
	if (
		options.extensions.content.preset === undefined ||
		options.extensions.content.preset === null ||
		!isGlobalPluginEnabled(options.store, "compat.st-importer")
	) {
		return null;
	}
	return {
		rawJson: defaultPreset.rawJson,
		name: customName ?? defaultPreset.name,
		explicit: false,
		libraryId: defaultPreset.id,
	};
}

/** 为新建故事应用独立预设副本（不共享可变状态，故事内仍可自由调整）。 */
export function applyResolvedStoryPreset(
	options: ApiRouteOptions,
	storyId: string,
	resolved: ResolvedStoryPreset | null,
): void {
	if (resolved === null) return;
	const presetCodec = options.extensions.content.preset;
	if (presetCodec === undefined || presetCodec === null) {
		if (resolved.explicit) {
			requireExtensionCodec(presetCodec, "预设", options.store);
		}
		return;
	}
	try {
		presetCodec.importPreset(options.store, storyId, {
			preset: resolved.rawJson,
			name: resolved.name,
		});
		if (resolved.libraryId !== undefined) {
			options.store.setStoryValue(
				storyId,
				"writing.preset_library_id",
				resolved.libraryId,
			);
		}
	} catch (error) {
		if (resolved.explicit) {
			throw fieldError(
				"presetJson",
				error instanceof Error ? error.message : String(error),
			);
		}
		options.log(
			`[preset-library] default preset "${resolved.name}" skipped for story ${storyId}: ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
	}
}

/** 处理 `/api/presets*` 全局写作预设库 CRUD 与默认预设切换。 */
export async function handlePresetsRoute(
	req: IncomingMessage,
	res: ServerResponse,
	method: string,
	options: ApiRouteOptions,
	parts: readonly string[],
): Promise<void> {
	const bodyLimit = Math.max(options.maxJsonBodyBytes, PRESET_MAX_BODY_BYTES);

	if (parts.length === 1) {
		requireMethod(method, ["GET", "POST"]);
		if (method === "GET") {
			const view: WritingPresetListResponse = {
				presets: options.store.listWritingPresets().map(toWritingPresetDto),
			};
			sendJson(res, 200, view);
			return;
		}
		const body = await readObjectBody(req, bodyLimit);
		assertKnownKeys(body, ["name", "rawJson", "isDefault"]);
		const rawJson = requireRawText(body.rawJson, "rawJson");
		const name =
			body.name === undefined
				? derivePresetName(rawJson)
				: requireText(body.name, "name");
		if (body.isDefault !== undefined && typeof body.isDefault !== "boolean") {
			throw fieldError("isDefault", "isDefault 必须是布尔值");
		}
		let created: WritingPresetDto;
		try {
			const saved = options.store.createWritingPreset({
				name,
				rawJson,
				...(body.isDefault === undefined ? {} : { isDefault: body.isDefault }),
			});
			created = toWritingPresetDto(saved);
		} catch (error) {
			throw toBadRequest(error, "rawJson");
		}
		sendJson(res, 201, created);
		return;
	}

	if (parts.length === 2 && parts[1] !== undefined) {
		const presetId = parts[1];
		requireMethod(method, ["GET", "PATCH", "PUT", "DELETE"]);
		if (method === "GET") {
			const existing = options.store.getWritingPreset(presetId);
			if (existing === null) {
				throw new HttpError(404, "not_found", `预设不存在：${presetId}`);
			}
			const detail: WritingPresetDetailDto = toWritingPresetDetailDto(existing);
			sendJson(res, 200, detail);
			return;
		}
		if (method === "DELETE") {
			const deleted = options.store.deleteWritingPreset(presetId);
			if (!deleted) {
				throw new HttpError(404, "not_found", `预设不存在：${presetId}`);
			}
			const view: DeleteWritingPresetResponse = { deleted: true };
			sendJson(res, 200, view);
			return;
		}
		if (options.store.getWritingPreset(presetId) === null) {
			throw new HttpError(404, "not_found", `预设不存在：${presetId}`);
		}
		const body = await readObjectBody(req, bodyLimit);
		assertKnownKeys(body, ["name", "rawJson", "isDefault"]);
		const name =
			body.name === undefined ? undefined : requireText(body.name, "name");
		const rawJson =
			body.rawJson === undefined
				? undefined
				: requireRawText(body.rawJson, "rawJson");
		let validatedRawJson: string | undefined;
		if (rawJson !== undefined) {
			try {
				validatedRawJson = assertWritingPresetJson(rawJson, "rawJson");
			} catch (error) {
				throw toBadRequest(error, "rawJson");
			}
		}
		if (body.isDefault !== undefined && typeof body.isDefault !== "boolean") {
			throw fieldError("isDefault", "isDefault 必须是布尔值");
		}
		let updated: WritingPresetDto;
		try {
			const saved = options.store.updateWritingPreset(presetId, {
				...(name === undefined ? {} : { name }),
				...(validatedRawJson === undefined
					? {}
					: { rawJson: validatedRawJson }),
				...(body.isDefault === undefined ? {} : { isDefault: body.isDefault }),
			});
			updated = toWritingPresetDto(saved);
		} catch (error) {
			throw toBadRequest(error, "body");
		}
		sendJson(res, 200, updated);
		return;
	}

	if (parts.length === 3 && parts[1] !== undefined && parts[2] === "default") {
		const presetId = parts[1];
		requireMethod(method, ["POST"]);
		const existing = options.store.getWritingPreset(presetId);
		if (existing === null) {
			throw new HttpError(404, "not_found", `预设不存在：${presetId}`);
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
		const saved = isDefault
			? options.store.setDefaultWritingPreset(presetId)
			: options.store.updateWritingPreset(presetId, { isDefault: false });
		if (saved === null) {
			throw new HttpError(404, "not_found", `预设不存在：${presetId}`);
		}
		const view: WritingPresetDto = toWritingPresetDto(saved);
		sendJson(res, 200, view);
		return;
	}

	throw new HttpError(404, "not_found", "没有这个接口");
}
