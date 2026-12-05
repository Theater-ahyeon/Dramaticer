import {
	type SkillMarkdownDefaults,
	parseDeclarativePlugin,
	parseSkillMarkdownDocument,
} from "../domain/declarative-parsers.js";
import {
	type SkillAudience,
	type SkillPlugin,
	normalizeSkillAudience,
} from "../domain/declarative-plugins.js";
import { type JsonObject, type JsonValue, isJsonObject } from "../json.js";
import { bumpWritingRevision } from "../store/revisions.js";
import type { StoryStore } from "../store/story-store.js";

export const STORY_SKILLS_KV_KEY = "plugins.skills";

export const STORY_SKILL_SOURCES = ["manual", "card", "pack"] as const;

export type StorySkillSource = (typeof STORY_SKILL_SOURCES)[number];

export interface StoredStorySkill {
	readonly id: string;
	readonly version: string;
	readonly name: string;
	readonly description: string;
	readonly audience: SkillAudience;
	readonly bannedWords: readonly string[];
	readonly content: string;
	readonly source: StorySkillSource;
	readonly enabled: boolean;
	readonly installedAt: string;
	readonly updatedAt: string;
	readonly definition: SkillPlugin;
}

export interface WriterSkillPromptItem {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly content: string;
}

export interface AuditorSkillItem {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly audience: "auditor" | "both";
	readonly bannedWords: readonly string[];
	readonly content: string;
}

export type StorySkillStore = Pick<
	StoryStore,
	"getStoryValue" | "setStoryValue"
>;

function isStorySkillSource(value: unknown): value is StorySkillSource {
	return (
		typeof value === "string" &&
		(STORY_SKILL_SOURCES as readonly string[]).includes(value)
	);
}

function normalizeBannedWords(words: readonly string[] | undefined): string[] {
	if (words === undefined) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of words) {
		const trimmed = item.trim();
		if (trimmed.length === 0 || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
	}
	return out;
}

export function buildStoredStorySkill(input: {
	readonly plugin: SkillPlugin;
	readonly source: StorySkillSource;
	readonly enabled: boolean;
	readonly installedAt: string;
	readonly updatedAt: string;
}): StoredStorySkill {
	const audience = normalizeSkillAudience(input.plugin.payload.audience);
	const bannedWords = normalizeBannedWords(input.plugin.payload.bannedWords);
	return {
		id: input.plugin.name,
		version: input.plugin.version,
		name: input.plugin.payload.name,
		description: input.plugin.payload.description,
		audience,
		bannedWords,
		content: input.plugin.payload.content,
		source: input.source,
		enabled: input.enabled,
		installedAt: input.installedAt,
		updatedAt: input.updatedAt,
		definition: input.plugin,
	};
}

export function serializeStoredStorySkill(
	record: StoredStorySkill,
): JsonObject {
	const payload: JsonObject = {
		name: record.definition.payload.name,
		description: record.definition.payload.description,
		...(record.definition.payload.audience === undefined
			? {}
			: { audience: record.definition.payload.audience }),
		...(record.definition.payload.bannedWords === undefined
			? {}
			: { bannedWords: [...record.definition.payload.bannedWords] }),
		content: record.definition.payload.content,
	};
	const definition: JsonObject = {
		format: record.definition.format,
		formatVersion: record.definition.formatVersion,
		name: record.definition.name,
		version: record.definition.version,
		...(record.definition.title === undefined
			? {}
			: { title: record.definition.title }),
		...(record.definition.description === undefined
			? {}
			: { description: record.definition.description }),
		kind: "skill",
		payload,
	};
	return {
		id: record.id,
		version: record.version,
		name: record.name,
		description: record.description,
		audience: record.audience,
		bannedWords: [...record.bannedWords],
		content: record.content,
		source: record.source,
		enabled: record.enabled,
		installedAt: record.installedAt,
		updatedAt: record.updatedAt,
		definition,
	};
}

function parseStoredStorySkill(value: unknown, path: string): StoredStorySkill {
	if (!isJsonObject(value)) {
		throw new Error(`${path} 必须是对象`);
	}
	const parsed = parseDeclarativePlugin(value.definition, `${path}.definition`);
	if (parsed.kind !== "skill") {
		throw new Error(`${path}.definition 必须是 skill 插件`);
	}
	const source = isStorySkillSource(value.source) ? value.source : "manual";
	const enabled = typeof value.enabled === "boolean" ? value.enabled : true;
	const nowIso = new Date().toISOString();
	const installedAt =
		typeof value.installedAt === "string" && value.installedAt.length > 0
			? value.installedAt
			: nowIso;
	const updatedAt =
		typeof value.updatedAt === "string" && value.updatedAt.length > 0
			? value.updatedAt
			: installedAt;
	return buildStoredStorySkill({
		plugin: parsed,
		source,
		enabled,
		installedAt,
		updatedAt,
	});
}

export function readStorySkills(
	store: Pick<StorySkillStore, "getStoryValue">,
	storyId: string,
): StoredStorySkill[] {
	const raw = store.getStoryValue(storyId, STORY_SKILLS_KV_KEY);
	if (raw === null) return [];
	if (!Array.isArray(raw)) {
		throw new Error(`故事的 ${STORY_SKILLS_KV_KEY} 必须是数组`);
	}
	return raw.map((item, index) =>
		parseStoredStorySkill(item, `${STORY_SKILLS_KV_KEY}[${index}]`),
	);
}

export function writeStorySkills(
	store: StorySkillStore,
	storyId: string,
	skills: readonly StoredStorySkill[],
): StoredStorySkill[] {
	const seen = new Set<string>();
	const normalized: StoredStorySkill[] = [];
	for (const skill of skills) {
		const parsed = parseDeclarativePlugin(
			skill.definition,
			`skills[${skill.id}]`,
		);
		if (parsed.kind !== "skill") {
			throw new Error(`技能 ${skill.id} 必须是 skill 类型`);
		}
		if (seen.has(parsed.name)) {
			throw new Error(`技能 id 重复：${parsed.name}`);
		}
		seen.add(parsed.name);
		normalized.push(
			buildStoredStorySkill({
				plugin: parsed,
				source: skill.source,
				enabled: skill.enabled,
				installedAt: skill.installedAt,
				updatedAt: skill.updatedAt,
			}),
		);
	}
	const value: JsonValue | null =
		normalized.length === 0
			? null
			: normalized.map((item) => serializeStoredStorySkill(item));
	store.setStoryValue(storyId, STORY_SKILLS_KV_KEY, value);
	bumpWritingRevision(store, storyId);
	return normalized;
}

export function installStorySkill(
	store: StorySkillStore,
	storyId: string,
	plugin: SkillPlugin,
	source: StorySkillSource,
	options: { readonly enabled?: boolean } = {},
): StoredStorySkill {
	const parsed = parseDeclarativePlugin(plugin, `skill.${plugin.name}`);
	if (parsed.kind !== "skill") {
		throw new Error(`插件 ${plugin.name} 不是 skill`);
	}
	const existing = readStorySkills(store, storyId);
	const previous = existing.find((item) => item.id === parsed.name);
	const nowIso = new Date().toISOString();
	const record = buildStoredStorySkill({
		plugin: parsed,
		source,
		enabled: options.enabled ?? previous?.enabled ?? true,
		installedAt: previous?.installedAt ?? nowIso,
		updatedAt: nowIso,
	});
	const next = existing.filter((item) => item.id !== parsed.name);
	next.push(record);
	writeStorySkills(store, storyId, next);
	return record;
}

export function installStorySkillMarkdown(
	store: StorySkillStore,
	storyId: string,
	rawMarkdown: string,
	source: StorySkillSource,
	defaults?: SkillMarkdownDefaults,
): StoredStorySkill {
	const doc = parseSkillMarkdownDocument(rawMarkdown, defaults);
	return installStorySkill(store, storyId, doc.plugin, doc.source ?? source, {
		...(doc.enabled === undefined ? {} : { enabled: doc.enabled }),
	});
}

export function setStorySkillEnabled(
	store: StorySkillStore,
	storyId: string,
	skillId: string,
	enabled: boolean,
): StoredStorySkill {
	if (typeof enabled !== "boolean") {
		throw new Error("enabled 必须是布尔值");
	}
	const existing = readStorySkills(store, storyId);
	const index = existing.findIndex((item) => item.id === skillId);
	if (index < 0) {
		throw new Error(`技能不存在：${skillId}`);
	}
	const target = existing[index] as StoredStorySkill;
	const updated: StoredStorySkill = {
		...target,
		enabled,
		updatedAt: new Date().toISOString(),
	};
	const next = [...existing];
	next[index] = updated;
	writeStorySkills(store, storyId, next);
	return updated;
}

export function deleteStorySkill(
	store: StorySkillStore,
	storyId: string,
	skillId: string,
): boolean {
	const existing = readStorySkills(store, storyId);
	const next = existing.filter((item) => item.id !== skillId);
	if (next.length === existing.length) return false;
	writeStorySkills(store, storyId, next);
	return true;
}

/**
 * 写手侧受众隔离读取器（I7、§2.5）：
 * 只返回启用的 `writer` 与 `both` 技能，并剥离 `bannedWords` 与 `audience` 字段，
 * 保证主写手提示词 `CompiledTurnIR` 与 `auditor` 规则、禁词表 0 字节接触。
 */
export function readWriterSkills(
	store: Pick<StorySkillStore, "getStoryValue">,
	storyId: string,
): WriterSkillPromptItem[] {
	return readStorySkills(store, storyId)
		.filter(
			(skill) =>
				skill.enabled &&
				(skill.audience === "writer" || skill.audience === "both"),
		)
		.map((skill) => ({
			id: skill.id,
			name: skill.name,
			description: skill.description,
			content: skill.content,
		}));
}

/**
 * 审计侧受众隔离读取器（I7、§2.5）：
 * 返回启用的 `auditor` 与 `both` 技能（含禁词表与完整审校规范）。
 */
export function readAuditorSkills(
	store: Pick<StorySkillStore, "getStoryValue">,
	storyId: string,
): AuditorSkillItem[] {
	return readStorySkills(store, storyId)
		.filter(
			(
				skill,
			): skill is StoredStorySkill & {
				readonly audience: "auditor" | "both";
			} =>
				skill.enabled &&
				(skill.audience === "auditor" || skill.audience === "both"),
		)
		.map((skill) => ({
			id: skill.id,
			name: skill.name,
			description: skill.description,
			audience: skill.audience,
			bannedWords: skill.bannedWords,
			content: skill.content,
		}));
}

/** 从启用的 `auditor` 与 `both` 技能汇总去重后的禁用词表。 */
export function readAuditorBannedWords(
	store: Pick<StorySkillStore, "getStoryValue">,
	storyId: string,
): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const skill of readAuditorSkills(store, storyId)) {
		for (const word of skill.bannedWords) {
			if (!seen.has(word)) {
				seen.add(word);
				out.push(word);
			}
		}
	}
	return out;
}

export function formatWriterSkillsPrompt(
	skills: readonly WriterSkillPromptItem[],
): string | null {
	if (skills.length === 0) return null;
	const sections = skills.map((skill) => `## ${skill.name}\n${skill.content}`);
	return `【写作技能参考】\n${sections.join("\n\n")}`;
}

export function formatAuditorSkillsPrompt(
	skills: readonly AuditorSkillItem[],
	extraBannedWords: readonly string[] = [],
): string | null {
	const bannedSet = new Set<string>();
	for (const skill of skills) {
		for (const w of skill.bannedWords) bannedSet.add(w);
	}
	for (const w of extraBannedWords) {
		const trimmed = w.trim();
		if (trimmed.length > 0) bannedSet.add(trimmed);
	}
	const banned = [...bannedSet];
	if (skills.length === 0 && banned.length === 0) return null;
	const parts: string[] = ["【审稿技能与合规红线】"];
	for (const skill of skills) {
		parts.push(`## ${skill.name}\n${skill.content}`);
	}
	if (banned.length > 0) {
		parts.push(`禁用词清单（正文不得出现）：${banned.join("、")}`);
	}
	return parts.join("\n\n");
}
