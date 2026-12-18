import type {
	CreateCharacterProfileRequest,
	CreateLoreLibraryRequest,
	CreatePersonaRequest,
	CreateQuickReplySetRequest,
	CreateTextTransformRequest,
	CreateWritingPresetRequest,
	LoreLibraryEntryDto,
	QuickReplyItemDto,
	QuickReplyScope,
} from "@dramaticer/protocol";
import { activeWritingPreset } from "./preset-codec";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function baseFilename(filename: string, fallback: string): string {
	const stripped = filename.replace(/\.[^.]+$/, "").trim();
	return stripped.length > 0 ? stripped : fallback;
}

function asString(value: unknown, fallback = ""): string {
	return typeof value === "string" ? value : fallback;
}

function asStringArray(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value
			.filter((item): item is string => typeof item === "string")
			.map((s) => s.trim())
			.filter((s) => s.length > 0);
	}
	if (typeof value === "string") {
		return value
			.split(/[,，\n]/)
			.map((s) => s.trim())
			.filter((s) => s.length > 0);
	}
	return [];
}

function asNonNegIntOrNull(value: unknown): number | null {
	if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
		return value;
	}
	return null;
}

function parseJsonObjectOrArray(rawText: string): unknown {
	try {
		return JSON.parse(rawText) as unknown;
	} catch {
		throw new Error("导入文件不是合法的 JSON 格式");
	}
}

/** 解析预设 JSON，支持导出包、单份预设和当前运行配置。 */
export function parseImportedPresets(
	rawText: string,
	filename: string,
): CreateWritingPresetRequest[] {
	const parsed = parseJsonObjectOrArray(rawText);
	const fallbackName = baseFilename(filename, "导入预设");
	const toReq = (
		item: Record<string, unknown>,
		idx: number,
	): CreateWritingPresetRequest => {
		const name =
			asString(item.name).trim() ||
			(idx === 0 ? fallbackName : `${fallbackName} ${idx + 1}`);
		const rawJson =
			typeof item.rawJson === "string" && item.rawJson.trim().length > 0
				? item.rawJson
				: JSON.stringify(item, null, 2);
		return { name, rawJson, isDefault: false };
	};

	if (Array.isArray(parsed)) {
		const list = parsed.filter(isRecord).map((item, idx) => toReq(item, idx));
		if (list.length === 0) throw new Error("导入文件中未找到可识别的预设对象");
		return list;
	}
	if (!isRecord(parsed)) {
		throw new Error("预设 JSON 顶层必须是对象或数组");
	}
	if (Object.hasOwn(parsed, "oai_settings")) {
		return [toReq(activeWritingPreset(parsed.oai_settings), 0)];
	}
	if (Array.isArray(parsed.presets)) {
		const list = parsed.presets
			.filter(isRecord)
			.map((item, idx) => toReq(item, idx));
		if (list.length === 0) throw new Error("预设列表 presets 为空");
		return list;
	}
	return [toReq(parsed, 0)];
}

export function createDefaultLoreEntry(index: number): LoreLibraryEntryDto {
	return {
		id: `entry-${Date.now()}-${index}`,
		name: `设定条目 ${index + 1}`,
		enabled: true,
		keywords: [],
		secondaryKeywords: [],
		keywordLogic: "any",
		content: "",
		position: "before",
		depth: 4,
		role: "system",
		probability: 100,
		scanDepth: null,
		caseSensitive: false,
		wholeWord: false,
		useRecursion: false,
		preventRecursion: false,
		delayScanRecursion: false,
		sticky: null,
		cooldown: 0,
		delay: 0,
		inclusionGroup: null,
		groupWeight: 100,
		priority: 0,
		characterFilter: [],
		vectorized: false,
		ext: {},
	};
}

function normalizeLoreEntry(
	raw: Record<string, unknown>,
	idx: number,
): LoreLibraryEntryDto {
	const keywords = asStringArray(raw.keywords ?? raw.key);
	const secondaryKeywords = asStringArray(
		raw.secondaryKeywords ?? raw.keysecondary,
	);
	const enabled =
		typeof raw.enabled === "boolean"
			? raw.enabled
			: typeof raw.disable === "boolean"
				? !raw.disable
				: true;
	const rawRole = raw.role;
	const role: LoreLibraryEntryDto["role"] =
		rawRole === "user" || rawRole === 1
			? "user"
			: rawRole === "assistant" || rawRole === 2
				? "assistant"
				: "system";
	const rawPos = raw.position;
	const position: LoreLibraryEntryDto["position"] =
		rawPos === "after" || rawPos === 1 || rawPos === "after_char"
			? "after"
			: "before";
	const rawLogic = raw.keywordLogic ?? raw.selectiveLogic;
	const keywordLogic: LoreLibraryEntryDto["keywordLogic"] =
		rawLogic === "and" || rawLogic === 3
			? "and"
			: rawLogic === "not" || rawLogic === 1
				? "not"
				: rawLogic === "not_all" || rawLogic === 2
					? "not_all"
					: "any";
	const prob =
		typeof raw.probability === "number" && Number.isFinite(raw.probability)
			? Math.min(100, Math.max(0, Math.round(raw.probability)))
			: 100;
	const priority =
		typeof raw.priority === "number" && Number.isFinite(raw.priority)
			? Math.round(raw.priority)
			: typeof raw.order === "number" && Number.isFinite(raw.order)
				? Math.round(raw.order)
				: 0;
	return {
		id:
			asString(raw.id).trim() ||
			(raw.uid !== undefined
				? `wi-${String(raw.uid)}`
				: `wi-${Date.now()}-${idx}`),
		name:
			asString(raw.name).trim() ||
			asString(raw.comment).trim() ||
			`设定条目 ${idx + 1}`,
		enabled,
		keywords,
		secondaryKeywords,
		keywordLogic,
		content: asString(raw.content),
		position,
		depth: asNonNegIntOrNull(raw.depth) ?? 4,
		role,
		probability: prob,
		scanDepth: asNonNegIntOrNull(raw.scanDepth ?? raw.scan_depth),
		caseSensitive: Boolean(raw.caseSensitive ?? raw.case_sensitive),
		wholeWord: Boolean(raw.wholeWord ?? raw.matchWholeWords),
		useRecursion: Boolean(raw.useRecursion ?? raw.constant),
		preventRecursion: Boolean(raw.preventRecursion ?? raw.excludeRecursion),
		delayScanRecursion: Boolean(raw.delayScanRecursion),
		sticky: asNonNegIntOrNull(raw.sticky),
		cooldown: asNonNegIntOrNull(raw.cooldown) ?? 0,
		delay: asNonNegIntOrNull(raw.delay) ?? 0,
		inclusionGroup: asString(raw.inclusionGroup ?? raw.group).trim() || null,
		groupWeight:
			typeof raw.groupWeight === "number" && Number.isFinite(raw.groupWeight)
				? Math.max(0, Math.round(raw.groupWeight))
				: 100,
		priority,
		characterFilter: asStringArray(raw.characterFilter),
		vectorized: Boolean(raw.vectorized),
		ext: isRecord(raw.ext) ? raw.ext : {},
	};
}

function extractEntriesList(rawEntries: unknown): LoreLibraryEntryDto[] {
	if (Array.isArray(rawEntries)) {
		return rawEntries
			.filter(isRecord)
			.map((e, idx) => normalizeLoreEntry(e, idx));
	}
	if (isRecord(rawEntries)) {
		return Object.values(rawEntries)
			.filter(isRecord)
			.map((e, idx) => normalizeLoreEntry(e, idx));
	}
	return [];
}

/** 解析世界书 / 设定库 JSON（兼容 Dramaticer 导出与 SillyTavern World Info）。 */
export function parseImportedLoreLibraries(
	rawText: string,
	filename: string,
): CreateLoreLibraryRequest[] {
	const parsed = parseJsonObjectOrArray(rawText);
	const fallbackName = baseFilename(filename, "导入设定库");

	if (Array.isArray(parsed)) {
		const entries = extractEntriesList(parsed);
		if (entries.length === 0) throw new Error("设定库 JSON 数组中没有有效条目");
		return [{ name: fallbackName, description: "", entries }];
	}
	if (!isRecord(parsed)) {
		throw new Error("设定库 JSON 顶层必须是对象或数组");
	}
	if (Array.isArray(parsed.libraries)) {
		const libs = parsed.libraries.filter(isRecord).map((lib, idx) => ({
			name: asString(lib.name).trim() || `${fallbackName} ${idx + 1}`,
			description: asString(lib.description),
			entries: extractEntriesList(lib.entries),
		}));
		if (libs.length === 0) throw new Error("libraries 列表为空");
		return libs;
	}
	const entries = extractEntriesList(parsed.entries);
	if (entries.length === 0 && !asString(parsed.name).trim()) {
		throw new Error("未在文件中找到 entries 字段或设定库名称");
	}
	return [
		{
			name: asString(parsed.name).trim() || fallbackName,
			description: asString(parsed.description),
			entries,
		},
	];
}

function normalizeTransformItem(
	raw: Record<string, unknown>,
	idx: number,
	fallbackName: string,
): CreateTextTransformRequest {
	const findRegex = asString(raw.findRegex);
	if (!findRegex) {
		throw new Error(`第 ${idx + 1} 条文本变换缺少 findRegex 字段`);
	}
	const name =
		asString(raw.name).trim() ||
		asString(raw.scriptName).trim() ||
		`${fallbackName} ${idx + 1}`;
	const displayOnly =
		typeof raw.displayOnly === "boolean"
			? raw.displayOnly
			: typeof raw.markdownOnly === "boolean"
				? raw.markdownOnly
				: true;
	const promptOnly =
		typeof raw.promptOnly === "boolean" ? raw.promptOnly : false;
	const rawPlacement = Array.isArray(raw.placement) ? raw.placement : [];
	const placement = rawPlacement
		.map((p) =>
			typeof p === "string" ? p : p === 1 ? "user" : p === 2 ? "ai" : "",
		)
		.filter((s) => s.length > 0);
	return {
		name,
		findRegex,
		replaceString: asString(raw.replaceString),
		trimStrings: asStringArray(raw.trimStrings),
		placement:
			placement.length > 0
				? placement
				: [
						...(displayOnly ? ["display"] : []),
						...(promptOnly ? ["prompt"] : []),
					],
		disabled: Boolean(raw.disabled),
		displayOnly,
		promptOnly,
		minDepth: asNonNegIntOrNull(raw.minDepth),
		maxDepth: asNonNegIntOrNull(raw.maxDepth),
		sortOrder:
			typeof raw.sortOrder === "number" && Number.isFinite(raw.sortOrder)
				? Math.round(raw.sortOrder)
				: idx,
	};
}

/** 解析正则 / 文本变换 JSON（兼容 Dramaticer 导出与 SillyTavern Regex 脚本）。 */
export function parseImportedTextTransforms(
	rawText: string,
	filename: string,
): CreateTextTransformRequest[] {
	const parsed = parseJsonObjectOrArray(rawText);
	const fallbackName = baseFilename(filename, "导入规则");

	if (Array.isArray(parsed)) {
		const list = parsed
			.filter(isRecord)
			.map((item, idx) => normalizeTransformItem(item, idx, fallbackName));
		if (list.length === 0) throw new Error("导入文件中没有有效的文本变换规则");
		return list;
	}
	if (!isRecord(parsed)) {
		throw new Error("文本变换 JSON 顶层必须是对象或数组");
	}
	if (Array.isArray(parsed.transforms)) {
		const list = parsed.transforms
			.filter(isRecord)
			.map((item, idx) => normalizeTransformItem(item, idx, fallbackName));
		if (list.length === 0) throw new Error("transforms 列表为空");
		return list;
	}
	return [normalizeTransformItem(parsed, 0, fallbackName)];
}

function normalizeCharacterProfile(
	raw: Record<string, unknown>,
	fallbackName: string,
): CreateCharacterProfileRequest {
	const data = isRecord(raw.data) ? raw.data : raw;
	const name = asString(data.name ?? raw.name).trim() || fallbackName;
	if (!name) throw new Error("角色卡缺少名称字段");
	const payloadJson =
		typeof raw.payloadJson === "string" && raw.payloadJson.trim().length > 0
			? raw.payloadJson
			: JSON.stringify({
					description: asString(data.description),
					personality: asString(data.personality),
					scenario: asString(data.scenario),
					firstMes: asString(data.firstMes ?? data.first_mes),
				});
	return {
		name,
		folder: asString(raw.folder).trim() || null,
		tags: asStringArray(data.tags ?? raw.tags),
		favorite: Boolean(raw.favorite),
		creatorNotes: asString(data.creator_notes ?? raw.creatorNotes),
		avatarMediaId: asString(raw.avatarMediaId).trim() || null,
		payloadJson,
	};
}

/** 解析角色卡 / 角色档案 JSON（兼容 Dramaticer 导出与 SillyTavern CCv2/CCv3 JSON）。 */
export function parseImportedCharacterProfiles(
	rawText: string,
	filename: string,
): CreateCharacterProfileRequest[] {
	const parsed = parseJsonObjectOrArray(rawText);
	const fallbackName = baseFilename(filename, "导入角色");

	if (Array.isArray(parsed)) {
		const list = parsed
			.filter(isRecord)
			.map((item, idx) =>
				normalizeCharacterProfile(
					item,
					idx === 0 ? fallbackName : `${fallbackName} ${idx + 1}`,
				),
			);
		if (list.length === 0) throw new Error("导入文件中没有有效的角色档案");
		return list;
	}
	if (!isRecord(parsed)) {
		throw new Error("角色档案 JSON 顶层必须是对象或数组");
	}
	if (Array.isArray(parsed.profiles)) {
		const list = parsed.profiles
			.filter(isRecord)
			.map((item, idx) =>
				normalizeCharacterProfile(
					item,
					idx === 0 ? fallbackName : `${fallbackName} ${idx + 1}`,
				),
			);
		if (list.length === 0) throw new Error("profiles 列表为空");
		return list;
	}
	return [normalizeCharacterProfile(parsed, fallbackName)];
}

/** 解析主角人设 JSON（兼容 Dramaticer 导出、单条人设对象及 SillyTavern personas 字典）。 */
export function parseImportedPersonas(
	rawText: string,
	filename: string,
): CreatePersonaRequest[] {
	const parsed = parseJsonObjectOrArray(rawText);
	const fallbackName = baseFilename(filename, "导入人设");

	const toReq = (
		raw: Record<string, unknown>,
		idx: number,
	): CreatePersonaRequest => {
		const name =
			asString(raw.name).trim() ||
			(idx === 0 ? fallbackName : `${fallbackName} ${idx + 1}`);
		const description = asString(raw.description).trim();
		if (!description) {
			throw new Error(`人设「${name}」缺少简介（description）`);
		}
		return {
			name,
			description,
			defaultRoleSlot: asString(raw.defaultRoleSlot).trim() || null,
			avatarMediaId: asString(raw.avatarMediaId).trim() || null,
			injectPosition: asString(raw.injectPosition).trim() || null,
			injectDepth: asNonNegIntOrNull(raw.injectDepth),
			injectRole: asString(raw.injectRole).trim() || null,
		};
	};

	if (Array.isArray(parsed)) {
		const list = parsed.filter(isRecord).map((item, idx) => toReq(item, idx));
		if (list.length === 0) throw new Error("导入文件中没有有效的主角人设");
		return list;
	}
	if (!isRecord(parsed)) {
		throw new Error("人设 JSON 顶层必须是对象或数组");
	}
	if (Array.isArray(parsed.personas)) {
		const list = parsed.personas
			.filter(isRecord)
			.map((item, idx) => toReq(item, idx));
		if (list.length === 0) throw new Error("personas 列表为空");
		return list;
	}
	if (isRecord(parsed.personas) && isRecord(parsed.persona_descriptions)) {
		const out: CreatePersonaRequest[] = [];
		for (const [key, rawName] of Object.entries(parsed.personas)) {
			const descObj = parsed.persona_descriptions[key];
			const description = isRecord(descObj)
				? asString(descObj.description).trim()
				: "";
			const name = asString(rawName).trim() || key;
			if (name && description) {
				out.push({ name, description });
			}
		}
		if (out.length === 0) throw new Error("SillyTavern 人设字典中没有有效描述");
		return out;
	}
	return [toReq(parsed, 0)];
}

function normalizeQuickReplyItem(
	raw: Record<string, unknown>,
	idx: number,
): QuickReplyItemDto {
	return {
		id: asString(raw.id).trim() || `qr-${Date.now()}-${idx}`,
		label: asString(raw.label).trim() || `快捷指令 ${idx + 1}`,
		message: asString(raw.message),
		...(typeof raw.title === "string" ? { title: raw.title } : {}),
		...(typeof raw.preventAutoExecute === "boolean"
			? { preventAutoExecute: raw.preventAutoExecute }
			: {}),
		order:
			typeof raw.order === "number" && Number.isFinite(raw.order)
				? Math.round(raw.order)
				: idx,
	};
}

function normalizeQuickReplySet(
	raw: Record<string, unknown>,
	idx: number,
	fallbackName: string,
): CreateQuickReplySetRequest {
	const scope: QuickReplyScope =
		raw.scope === "profile" || raw.scope === "story" ? raw.scope : "global";
	const items = Array.isArray(raw.items) ? raw.items.filter(isRecord) : [];
	return {
		name: asString(raw.name).trim() || `${fallbackName} ${idx + 1}`,
		scope,
		scopeId: scope === "global" ? null : asString(raw.scopeId).trim() || null,
		description: asString(raw.description),
		enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
		items: items.map((item, itemIdx) => normalizeQuickReplyItem(item, itemIdx)),
	};
}

/** 解析快捷指令 JSON（兼容 Dramaticer 导出包、指令集数组与单条指令集对象）。 */
export function parseImportedQuickReplySets(
	rawText: string,
	filename: string,
): CreateQuickReplySetRequest[] {
	const parsed = parseJsonObjectOrArray(rawText);
	const fallbackName = baseFilename(filename, "导入快捷指令集");
	if (Array.isArray(parsed)) {
		const list = parsed
			.filter(isRecord)
			.map((item, idx) => normalizeQuickReplySet(item, idx, fallbackName));
		if (list.length === 0) throw new Error("导入文件中没有有效的快捷指令集");
		return list;
	}
	if (!isRecord(parsed)) {
		throw new Error("快捷指令 JSON 顶层必须是对象或数组");
	}
	if (Array.isArray(parsed.sets)) {
		const list = parsed.sets
			.filter(isRecord)
			.map((item, idx) => normalizeQuickReplySet(item, idx, fallbackName));
		if (list.length === 0) throw new Error("sets 列表为空");
		return list;
	}
	return [normalizeQuickReplySet(parsed, 0, fallbackName)];
}
