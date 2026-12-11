import {
	assertJsonValue,
	assertPlainObject,
	rejectUnknownKeys,
} from "../json.js";
import { parseContextCondition } from "./context.js";
import {
	DECLARATIVE_PLUGIN_FORMAT,
	DECLARATIVE_PLUGIN_FORMAT_VERSION,
	DECLARATIVE_PLUGIN_KINDS,
	type DeclarativeDependency,
	type DeclarativePlugin,
	type DeclarativePluginKind,
	type DeclarativeRequirements,
	type DirectorConfigPayload,
	type EventPoolPayload,
	LEDGER_FIELD_TYPES,
	type LedgerFieldSchema,
	type LedgerFieldType,
	type LedgerSchemaPayload,
	type PlotBeatPayload,
	SANDBOX_UI_PLUGIN_KINDS,
	SKILL_AUDIENCES,
	type SandboxUiPluginKind,
	type SkillAudience,
	type SkillPayload,
	type SkillPlugin,
	isSkillAudience,
	readDeclarativeNonEmptyString,
	readDeclarativeOptionalNumber,
	readPluginName,
	readPluginVersion,
	readVersionRange,
} from "./declarative-plugins.js";
import {
	parseBlockRendererPayload,
	parseContextTemplatePayload,
	parseFloorRendererPayload,
} from "./declarative-renderers.js";
import {
	DEFAULT_DIRECTOR_CONFIG,
	type DirectorConfig,
	assertDirectorConfig,
	parseDramaticerEventDefinitions,
} from "./director.js";
import { splitFrontmatter } from "./frontmatter.js";
import { isLedgerNamespace } from "./ledger-schema.js";
import { assertStagePanelPayload } from "./stage-panel.js";

const PLUGIN_KEYS = [
	"format",
	"formatVersion",
	"name",
	"version",
	"kind",
	"title",
	"description",
	"payload",
];
/**
 * 解析一个声明式插件。输入先按 JSON 值校验，因此函数、类实例与其他
 * 可执行内容无法通过；随后按 `kind` 走对应类型的严格 schema。
 */
export function parseDeclarativePlugin(
	value: unknown,
	path = "declarativePlugin",
): DeclarativePlugin {
	assertJsonValue(value, path);
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(object, PLUGIN_KEYS, path);
	if (object.format !== DECLARATIVE_PLUGIN_FORMAT) {
		throw new Error(`${path}.format 必须是 ${DECLARATIVE_PLUGIN_FORMAT}`);
	}
	if (object.formatVersion !== DECLARATIVE_PLUGIN_FORMAT_VERSION) {
		throw new Error(
			`${path}.formatVersion 只支持 ${DECLARATIVE_PLUGIN_FORMAT_VERSION}`,
		);
	}
	const name = readPluginName(object.name, `${path}.name`);
	const version = readPluginVersion(object.version, `${path}.version`);
	const title =
		object.title === undefined
			? undefined
			: readDeclarativeNonEmptyString(object.title, `${path}.title`);
	const description =
		object.description === undefined
			? undefined
			: readDeclarativeNonEmptyString(
					object.description,
					`${path}.description`,
				);
	const kind = object.kind;
	if (
		typeof kind !== "string" ||
		(!(DECLARATIVE_PLUGIN_KINDS as readonly string[]).includes(kind) &&
			!(SANDBOX_UI_PLUGIN_KINDS as readonly string[]).includes(kind))
	) {
		throw new Error(
			`${path}.kind 必须是 ${[...DECLARATIVE_PLUGIN_KINDS, ...SANDBOX_UI_PLUGIN_KINDS].join("、")} 之一`,
		);
	}
	if (!Object.hasOwn(object, "payload")) {
		throw new Error(`${path}.payload 必须提供`);
	}
	const payloadPath = `${path}.payload`;
	const base = {
		format: DECLARATIVE_PLUGIN_FORMAT,
		formatVersion: DECLARATIVE_PLUGIN_FORMAT_VERSION,
		name,
		version,
		...(title === undefined ? {} : { title }),
		...(description === undefined ? {} : { description }),
	} as const;
	switch (kind as DeclarativePluginKind | SandboxUiPluginKind) {
		case "ledger-schema":
			return {
				...base,
				kind: "ledger-schema",
				payload: parseLedgerSchemaPayload(object.payload, payloadPath),
			};
		case "plot-beat":
			return {
				...base,
				kind: "plot-beat",
				payload: parsePlotBeatPayload(object.payload, payloadPath),
			};
		case "context-template":
			return {
				...base,
				kind: "context-template",
				payload: parseContextTemplatePayload(object.payload, payloadPath),
			};
		case "block-renderer":
			return {
				...base,
				kind: "block-renderer",
				payload: parseBlockRendererPayload(object.payload, payloadPath),
			};
		case "floor-renderer": {
			const payload = parseFloorRendererPayload(object.payload, payloadPath);
			return {
				...base,
				kind: "floor-renderer",
				payload: { ...payload, id: payload.id === "" ? name : payload.id },
			};
		}
		case "skill":
			return {
				...base,
				kind: "skill",
				payload: parseSkillPayload(object.payload, payloadPath),
			};
		case "director-config":
			return {
				...base,
				kind: "director-config",
				payload: parseDirectorConfigPayload(object.payload, payloadPath),
			};
		case "event-pool":
			return {
				...base,
				kind: "event-pool",
				payload: parseEventPoolPayload(object.payload, payloadPath),
			};
		case "stage-panel":
			return {
				...base,
				kind: "stage-panel",
				payload: assertStagePanelPayload(object.payload, payloadPath),
			};
	}
}

/** 解析一组插件；名字重复时整组拒绝，避免后加载的静默覆盖前一个。 */
export function parseDeclarativePlugins(
	value: unknown,
	path = "declarativePlugins",
): DeclarativePlugin[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new Error(`${path} 必须是数组`);
	}
	const names = new Set<string>();
	return value.map((item, index) => {
		const itemPath = `${path}[${index}]`;
		const plugin = parseDeclarativePlugin(item, itemPath);
		if (names.has(plugin.name)) {
			throw new Error(`${itemPath}.name 重复：${plugin.name}`);
		}
		names.add(plugin.name);
		return plugin;
	});
}

/** 解析卡片的插件与玩法包声明；`undefined` 表示没有声明。 */
export function parseDeclarativeRequirements(
	value: unknown,
	path = "requirements",
): DeclarativeRequirements {
	if (value === undefined || value === null) return EMPTY_REQUIREMENTS;
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(object, ["plugins", "playpacks"], path);
	return {
		plugins: parseDependencyList(object.plugins, `${path}.plugins`),
		playpacks: parseDependencyList(object.playpacks, `${path}.playpacks`),
	};
}

const EMPTY_REQUIREMENTS: DeclarativeRequirements = {
	plugins: [],
	playpacks: [],
};

function parseDependencyList(
	value: unknown,
	path: string,
): DeclarativeDependency[] {
	if (value === undefined) return [];
	if (!Array.isArray(value)) {
		throw new Error(`${path} 必须是数组`);
	}
	const names = new Set<string>();
	return value.map((item, index) => {
		const itemPath = `${path}[${index}]`;
		const object = assertPlainObject(item, itemPath);
		rejectUnknownKeys(object, ["name", "versionRange"], itemPath);
		const name = readPluginName(object.name, `${itemPath}.name`);
		const versionRange =
			object.versionRange === undefined
				? undefined
				: readVersionRange(object.versionRange, `${itemPath}.versionRange`);
		if (names.has(name)) {
			throw new Error(`${itemPath}.name 重复：${name}`);
		}
		names.add(name);
		return versionRange === undefined ? { name } : { name, versionRange };
	});
}

function parseLedgerSchemaPayload(
	value: unknown,
	path: string,
): LedgerSchemaPayload {
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(object, ["namespace", "fields"], path);
	const namespace = object.namespace;
	if (typeof namespace !== "string" || !isLedgerNamespace(namespace)) {
		throw new Error(
			`${path}.namespace 不是已知台账命名空间：${String(namespace)}`,
		);
	}
	if (!Array.isArray(object.fields) || object.fields.length === 0) {
		throw new Error(`${path}.fields 必须是非空数组`);
	}
	const paths = new Set<string>();
	const fields = object.fields.map((item, index) => {
		const fieldPath = `${path}.fields[${index}]`;
		const field = parseLedgerField(item, fieldPath);
		const key = JSON.stringify(field.path);
		if (paths.has(key)) {
			throw new Error(`${fieldPath}.path 重复：${field.path.join(" / ")}`);
		}
		paths.add(key);
		return field;
	});
	return { namespace, fields };
}

function parseLedgerField(value: unknown, path: string): LedgerFieldSchema {
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(
		object,
		["path", "type", "values", "min", "max", "maxLength"],
		path,
	);
	if (!Array.isArray(object.path) || object.path.length === 0) {
		throw new Error(`${path}.path 必须是非空字符串数组`);
	}
	const fieldPath = object.path.map((segment, index) => {
		if (typeof segment !== "string" || segment.trim().length === 0) {
			throw new Error(`${path}.path[${index}] 必须是非空字符串`);
		}
		return segment;
	});
	const type = object.type;
	if (
		typeof type !== "string" ||
		!(LEDGER_FIELD_TYPES as readonly string[]).includes(type)
	) {
		throw new Error(
			`${path}.type 必须是 ${LEDGER_FIELD_TYPES.join("、")} 之一`,
		);
	}
	const fieldType = type as LedgerFieldType;
	const has = (key: string) => Object.hasOwn(object, key);
	switch (fieldType) {
		case "enum": {
			if (has("min") || has("max") || has("maxLength")) {
				throw new Error(`${path} 的 enum 字段只允许 values`);
			}
			if (!Array.isArray(object.values) || object.values.length === 0) {
				throw new Error(`${path}.values 必须是非空数组`);
			}
			const values = object.values.map((item, index) => {
				if (typeof item !== "string" || item.trim().length === 0) {
					throw new Error(`${path}.values[${index}] 必须是非空字符串`);
				}
				return item;
			});
			if (new Set(values).size !== values.length) {
				throw new Error(`${path}.values 不能重复`);
			}
			return { path: fieldPath, type: fieldType, values };
		}
		case "number":
		case "integer": {
			if (has("values") || has("maxLength")) {
				throw new Error(`${path} 的数值字段不允许 values 或 maxLength`);
			}
			const min = readDeclarativeOptionalNumber(object.min, `${path}.min`);
			const max = readDeclarativeOptionalNumber(object.max, `${path}.max`);
			if (min !== undefined && max !== undefined && min > max) {
				throw new Error(`${path}.min 不能大于 max`);
			}
			return {
				path: fieldPath,
				type: fieldType,
				...(min === undefined ? {} : { min }),
				...(max === undefined ? {} : { max }),
			};
		}
		case "string": {
			if (has("values") || has("min") || has("max")) {
				throw new Error(`${path} 的字符串字段只允许 maxLength`);
			}
			const maxLength = object.maxLength;
			if (
				maxLength !== undefined &&
				(typeof maxLength !== "number" ||
					!Number.isInteger(maxLength) ||
					maxLength < 1)
			) {
				throw new Error(`${path}.maxLength 必须是正整数`);
			}
			return {
				path: fieldPath,
				type: fieldType,
				...(maxLength === undefined ? {} : { maxLength }),
			};
		}
		case "boolean":
			if (has("values") || has("min") || has("max") || has("maxLength")) {
				throw new Error(`${path} 的布尔字段不接受额外约束`);
			}
			return { path: fieldPath, type: fieldType };
		case "string-array":
			if (has("values") || has("min") || has("max") || has("maxLength")) {
				throw new Error(`${path} 的字符串数组字段不接受额外约束`);
			}
			return { path: fieldPath, type: fieldType };
	}
}

function parsePlotBeatPayload(value: unknown, path: string): PlotBeatPayload {
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(object, ["id", "title", "text", "preconditions"], path);
	const preconditions =
		object.preconditions === undefined || object.preconditions === null
			? null
			: parseContextCondition(object.preconditions, `${path}.preconditions`);
	return {
		id: readDeclarativeNonEmptyString(object.id, `${path}.id`),
		title: readDeclarativeNonEmptyString(object.title, `${path}.title`),
		text: readDeclarativeNonEmptyString(object.text, `${path}.text`),
		preconditions,
	};
}

function parseSkillAudience(value: unknown, path: string): SkillAudience {
	if (!isSkillAudience(value)) {
		throw new Error(
			`${path} 必须是 ${SKILL_AUDIENCES.join("、")} 之一，实际为 ${JSON.stringify(value)}`,
		);
	}
	return value;
}

function parseSkillBannedWords(
	value: unknown,
	path: string,
): readonly string[] {
	if (!Array.isArray(value)) {
		throw new Error(`${path} 必须是字符串数组`);
	}
	const out: string[] = [];
	const seen = new Set<string>();
	for (let index = 0; index < value.length; index += 1) {
		const word = readDeclarativeNonEmptyString(
			value[index],
			`${path}[${index}]`,
		);
		if (!seen.has(word)) {
			seen.add(word);
			out.push(word);
		}
	}
	return out;
}

function parseSkillPayload(value: unknown, path: string): SkillPayload {
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(
		object,
		["name", "description", "audience", "bannedWords", "content"],
		path,
	);
	const audience =
		object.audience === undefined
			? undefined
			: parseSkillAudience(object.audience, `${path}.audience`);
	const bannedWords =
		object.bannedWords === undefined
			? undefined
			: parseSkillBannedWords(object.bannedWords, `${path}.bannedWords`);
	return {
		name: readDeclarativeNonEmptyString(object.name, `${path}.name`),
		description: readDeclarativeNonEmptyString(
			object.description,
			`${path}.description`,
		),
		...(audience === undefined ? {} : { audience }),
		...(bannedWords === undefined ? {} : { bannedWords }),
		content: readDeclarativeNonEmptyString(object.content, `${path}.content`),
	};
}

export interface SkillMarkdownDefaults {
	readonly id?: string;
	readonly version?: string;
	readonly name?: string;
	readonly description?: string;
	readonly audience?: SkillAudience;
}

export interface ParsedSkillMarkdownDocument {
	readonly plugin: SkillPlugin;
	readonly enabled?: boolean;
	readonly source?: "manual" | "card" | "pack";
}

const SKILL_MARKDOWN_FRONTMATTER_KEYS = [
	"id",
	"name",
	"version",
	"title",
	"description",
	"audience",
	"bannedWords",
	"enabled",
	"source",
] as const;

function fnv1aHex(text: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i += 1) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}

function deriveSkillPluginId(name: string): string {
	const ascii = name
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^[._-]+|[._-]+$/g, "")
		.slice(0, 48);
	if (ascii.length > 0 && /^[a-z0-9]/.test(ascii)) {
		return `skill.${ascii}`;
	}
	return `skill-${fnv1aHex(name)}`;
}

/** 解析标准 `SKILL.md`（YAML frontmatter + 正文）及其可选持久化元信息。 */
export function parseSkillMarkdownDocument(
	rawText: string,
	defaults: SkillMarkdownDefaults = {},
): ParsedSkillMarkdownDocument {
	if (typeof rawText !== "string") {
		throw new Error("SKILL.md 内容必须是字符串");
	}
	const { data, body } = splitFrontmatter(rawText);
	const path = "skillMarkdown";
	const frontmatter = assertPlainObject(data, `${path}.frontmatter`);
	rejectUnknownKeys(
		frontmatter,
		SKILL_MARKDOWN_FRONTMATTER_KEYS,
		`${path}.frontmatter`,
	);

	const displayName = readDeclarativeNonEmptyString(
		frontmatter.name ?? defaults.name,
		`${path}.frontmatter.name`,
	);
	const description = readDeclarativeNonEmptyString(
		frontmatter.description ?? defaults.description,
		`${path}.frontmatter.description`,
	);
	const pluginIdRaw =
		frontmatter.id ?? defaults.id ?? deriveSkillPluginId(displayName);
	const pluginName = readPluginName(pluginIdRaw, `${path}.frontmatter.id`);
	const version = readPluginVersion(
		frontmatter.version ?? defaults.version ?? "1.0.0",
		`${path}.frontmatter.version`,
	);
	const title =
		frontmatter.title === undefined
			? undefined
			: readDeclarativeNonEmptyString(
					frontmatter.title,
					`${path}.frontmatter.title`,
				);
	const audienceRaw = frontmatter.audience ?? defaults.audience;
	const audience =
		audienceRaw === undefined
			? undefined
			: parseSkillAudience(audienceRaw, `${path}.frontmatter.audience`);
	const bannedWords =
		frontmatter.bannedWords === undefined
			? undefined
			: parseSkillBannedWords(
					frontmatter.bannedWords,
					`${path}.frontmatter.bannedWords`,
				);
	const content = readDeclarativeNonEmptyString(body, `${path}.content`);
	let enabled: boolean | undefined;
	if (frontmatter.enabled !== undefined) {
		if (typeof frontmatter.enabled !== "boolean") {
			throw new Error(`${path}.frontmatter.enabled 必须是布尔值`);
		}
		enabled = frontmatter.enabled;
	}
	let source: "manual" | "card" | "pack" | undefined;
	if (frontmatter.source !== undefined) {
		if (
			frontmatter.source !== "manual" &&
			frontmatter.source !== "card" &&
			frontmatter.source !== "pack"
		) {
			throw new Error(`${path}.frontmatter.source 必须是 manual、card 或 pack`);
		}
		source = frontmatter.source;
	}

	const plugin: SkillPlugin = {
		format: DECLARATIVE_PLUGIN_FORMAT,
		formatVersion: DECLARATIVE_PLUGIN_FORMAT_VERSION,
		name: pluginName,
		version,
		...(title === undefined ? {} : { title }),
		kind: "skill",
		payload: {
			name: displayName,
			description,
			...(audience === undefined ? {} : { audience }),
			...(bannedWords === undefined ? {} : { bannedWords }),
			content,
		},
	};
	return {
		plugin,
		...(enabled === undefined ? {} : { enabled }),
		...(source === undefined ? {} : { source }),
	};
}

/** 解析标准 `SKILL.md`（YAML frontmatter + 正文）为声明式 `SkillPlugin`。 */
export function parseSkillMarkdown(
	rawText: string,
	defaults?: SkillMarkdownDefaults,
): SkillPlugin {
	return parseSkillMarkdownDocument(rawText, defaults).plugin;
}

function parseDirectorConfigPayload(
	value: unknown,
	path: string,
): DirectorConfigPayload {
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(object, ["config"], path);
	const config = assertPlainObject(object.config, `${path}.config`);
	rejectUnknownKeys(
		config,
		Object.keys(DEFAULT_DIRECTOR_CONFIG),
		`${path}.config`,
	);
	assertDirectorConfig({
		...DEFAULT_DIRECTOR_CONFIG,
		...config,
	});
	return { config: config as Partial<DirectorConfig> };
}

function parseEventPoolPayload(value: unknown, path: string): EventPoolPayload {
	const object = assertPlainObject(value, path);
	rejectUnknownKeys(object, ["events"], path);
	if (!Array.isArray(object.events) || object.events.length === 0) {
		throw new Error(`${path}.events 必须是非空数组`);
	}
	return {
		events: parseDramaticerEventDefinitions(object.events, `${path}.events`),
	};
}
