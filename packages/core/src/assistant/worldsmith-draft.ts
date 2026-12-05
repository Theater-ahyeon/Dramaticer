import { randomUUID } from "node:crypto";
import { parseSkillMarkdownDocument } from "../domain/declarative-parsers.js";
import type {
	SkillAudience,
	SkillPlugin,
} from "../domain/declarative-plugins.js";
import {
	DECLARATIVE_PLUGIN_FORMAT,
	DECLARATIVE_PLUGIN_FORMAT_VERSION,
	isSkillAudience,
} from "../domain/declarative-plugins.js";
import { type EntityKind, isEntityKind } from "../domain/entity.js";
import {
	type CodexRoleInStory,
	type CodexSecret,
	type OpenThreadStatus,
	isCodexRoleInStory,
	isOpenThreadStatus,
} from "../domain/world-codex.js";
import { isJsonObject } from "../json.js";

export interface WorldsmithAxiomDraft {
	readonly key: string;
	readonly title: string;
	readonly content: string;
	readonly enabled: boolean;
}

export interface WorldsmithEntityDraft {
	readonly key: string;
	readonly kind: EntityKind;
	readonly name: string;
	readonly aliases: readonly string[];
	readonly roleInStory: CodexRoleInStory;
	readonly summary: string;
	readonly publicProfile: string;
	readonly deepProfile: string;
	readonly secrets: readonly CodexSecret[];
	readonly habits: readonly string[];
}

export interface WorldsmithRelationDraft {
	readonly key: string;
	readonly sourceKey: string;
	readonly relationType: string;
	readonly targetKey: string;
	readonly note: string;
}

export interface WorldsmithOpenThreadDraft {
	readonly key: string;
	readonly title: string;
	readonly status: OpenThreadStatus;
	readonly entityKeys: readonly string[];
	readonly locationKey: string | null;
}

export interface WorldsmithSkillDraft {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly audience: SkillAudience;
	readonly bannedWords: readonly string[];
	readonly content: string;
	readonly enabled: boolean;
}

export interface WorldsmithDraft {
	readonly title: string;
	readonly summary: string;
	readonly protagonistKey: string | null;
	readonly openingGreeting: string;
	readonly personaId: string | null;
	readonly personaText: string;
	readonly worldAxioms: readonly WorldsmithAxiomDraft[];
	readonly entities: readonly WorldsmithEntityDraft[];
	readonly relations: readonly WorldsmithRelationDraft[];
	readonly openThreads: readonly WorldsmithOpenThreadDraft[];
	readonly styleExemplars: readonly string[];
	readonly skills: readonly WorldsmithSkillDraft[];
}

export type WorldsmithDraftPatch = Partial<WorldsmithDraft>;

export function emptyWorldsmithDraft(title = "未命名故事"): WorldsmithDraft {
	return {
		title: title.trim() || "未命名故事",
		summary: "",
		protagonistKey: null,
		openingGreeting: "",
		personaId: null,
		personaText: "",
		worldAxioms: [],
		entities: [],
		relations: [],
		openThreads: [],
		styleExemplars: [],
		skills: [],
	};
}

function readString(value: unknown, fallback = ""): string {
	return typeof value === "string" ? value.trim() : fallback;
}

function readNullableString(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function readStringList(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		if (typeof item !== "string") continue;
		const trimmed = item.trim();
		if (trimmed.length === 0 || seen.has(trimmed)) continue;
		seen.add(trimmed);
		out.push(trimmed);
	}
	return out;
}

export function makeWorldsmithKey(
	raw: string | undefined,
	prefix: string,
): string {
	const cleaned = (raw ?? "")
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^[._-]+|[._-]+$/g, "")
		.slice(0, 48);
	if (cleaned.length > 0 && /^[a-z0-9]/.test(cleaned)) {
		return cleaned;
	}
	return `${prefix}-${randomUUID().slice(0, 8)}`;
}

export function toWorldsmithSkillPlugin(
	skill: WorldsmithSkillDraft,
): SkillPlugin {
	const id = makeWorldsmithKey(skill.id || skill.name, "skill");
	return {
		format: DECLARATIVE_PLUGIN_FORMAT,
		formatVersion: DECLARATIVE_PLUGIN_FORMAT_VERSION,
		name: id,
		version: "1.0.0",
		kind: "skill",
		payload: {
			name: skill.name.trim() || id,
			description: skill.description.trim() || skill.name.trim() || id,
			audience: skill.audience,
			...(skill.bannedWords.length > 0
				? { bannedWords: [...skill.bannedWords] }
				: {}),
			content: skill.content.trim() || `# ${skill.name.trim() || id}`,
		},
	};
}

export function parseWorldsmithSkillMarkdown(
	markdown: string,
	fallbackName?: string,
): WorldsmithSkillDraft {
	const strippedFallback = fallbackName
		?.replace(/\.(md|markdown)$/i, "")
		.trim();
	const defaults =
		strippedFallback && strippedFallback.length > 0
			? { name: strippedFallback, description: strippedFallback }
			: {};
	const parsed = parseSkillMarkdownDocument(markdown, defaults);
	return {
		id: makeWorldsmithKey(parsed.plugin.name, "skill"),
		name: parsed.plugin.payload.name,
		description: parsed.plugin.payload.description,
		audience: parsed.plugin.payload.audience ?? "writer",
		bannedWords: parsed.plugin.payload.bannedWords
			? [...parsed.plugin.payload.bannedWords]
			: [],
		content: parsed.plugin.payload.content,
		enabled: parsed.enabled ?? true,
	};
}

function normalizeSecrets(value: unknown): CodexSecret[] {
	if (!Array.isArray(value)) return [];
	const out: CodexSecret[] = [];
	for (const item of value) {
		if (!isJsonObject(item)) continue;
		const fact = readString(item.fact);
		if (fact.length === 0) continue;
		const id = readString(item.id) || `secret-${randomUUID().slice(0, 6)}`;
		const knownBy = readStringList(item.knownBy);
		const mistakenBeliefs: Record<string, string> = {};
		if (isJsonObject(item.mistakenBeliefs)) {
			for (const [actor, belief] of Object.entries(item.mistakenBeliefs)) {
				const cleanActor = actor.trim();
				const cleanBelief = readString(belief);
				if (cleanActor.length > 0 && cleanBelief.length > 0) {
					mistakenBeliefs[cleanActor] = cleanBelief;
				}
			}
		}
		const unlockWhen = readNullableString(item.unlockWhen);
		out.push({
			id,
			fact,
			knownBy,
			mistakenBeliefs,
			...(unlockWhen === null ? {} : { unlockWhen }),
		});
	}
	return out;
}

export function normalizeWorldsmithDraft(raw: unknown): WorldsmithDraft {
	if (!isJsonObject(raw)) return emptyWorldsmithDraft();
	const worldAxioms: WorldsmithAxiomDraft[] = [];
	if (Array.isArray(raw.worldAxioms)) {
		for (const item of raw.worldAxioms) {
			if (!isJsonObject(item)) continue;
			const title = readString(item.title);
			const content = readString(item.content);
			if (title.length === 0 || content.length === 0) continue;
			worldAxioms.push({
				key: readString(item.key) || makeWorldsmithKey(title, "axiom"),
				title,
				content,
				enabled: item.enabled !== false,
			});
		}
	}
	const entities: WorldsmithEntityDraft[] = [];
	if (Array.isArray(raw.entities)) {
		for (const item of raw.entities) {
			if (!isJsonObject(item)) continue;
			const name = readString(item.name);
			if (name.length === 0) continue;
			entities.push({
				key: readString(item.key) || makeWorldsmithKey(name, "entity"),
				kind: isEntityKind(item.kind) ? item.kind : "character",
				name,
				aliases: readStringList(item.aliases),
				roleInStory: isCodexRoleInStory(item.roleInStory)
					? item.roleInStory
					: "supporting",
				summary: readString(item.summary),
				publicProfile: readString(item.publicProfile),
				deepProfile: readString(item.deepProfile),
				secrets: normalizeSecrets(item.secrets),
				habits: readStringList(item.habits),
			});
		}
	}
	const relations: WorldsmithRelationDraft[] = [];
	if (Array.isArray(raw.relations)) {
		for (const item of raw.relations) {
			if (!isJsonObject(item)) continue;
			const sourceKey = readString(item.sourceKey);
			const targetKey = readString(item.targetKey);
			const relationType = readString(item.relationType);
			if (!sourceKey || !targetKey || !relationType) continue;
			relations.push({
				key:
					readString(item.key) ||
					makeWorldsmithKey(`${sourceKey}-${targetKey}`, "rel"),
				sourceKey,
				relationType,
				targetKey,
				note: readString(item.note),
			});
		}
	}
	const openThreads: WorldsmithOpenThreadDraft[] = [];
	if (Array.isArray(raw.openThreads)) {
		for (const item of raw.openThreads) {
			if (!isJsonObject(item)) continue;
			const title = readString(item.title);
			if (!title) continue;
			openThreads.push({
				key: readString(item.key) || makeWorldsmithKey(title, "thread"),
				title,
				status: isOpenThreadStatus(item.status) ? item.status : "open",
				entityKeys: readStringList(item.entityKeys),
				locationKey: readNullableString(item.locationKey),
			});
		}
	}
	const skills: WorldsmithSkillDraft[] = [];
	if (Array.isArray(raw.skills)) {
		for (const item of raw.skills) {
			if (!isJsonObject(item)) continue;
			const name = readString(item.name);
			const content = readString(item.content);
			if (!name || !content) continue;
			const id = makeWorldsmithKey(readString(item.id) || name, "skill");
			skills.push({
				id,
				name,
				description: readString(item.description) || name,
				audience: isSkillAudience(item.audience) ? item.audience : "writer",
				bannedWords: readStringList(item.bannedWords),
				content,
				enabled: item.enabled !== false,
			});
		}
	}
	return {
		title: readString(raw.title) || "未命名故事",
		summary: readString(raw.summary),
		protagonistKey: readNullableString(raw.protagonistKey),
		openingGreeting:
			typeof raw.openingGreeting === "string" ? raw.openingGreeting.trim() : "",
		personaId: readNullableString(raw.personaId),
		personaText:
			typeof raw.personaText === "string" ? raw.personaText.trim() : "",
		worldAxioms,
		entities,
		relations,
		openThreads,
		styleExemplars: readStringList(raw.styleExemplars),
		skills,
	};
}

export function patchWorldsmithDraft(
	current: WorldsmithDraft,
	patch: WorldsmithDraftPatch,
): WorldsmithDraft {
	return normalizeWorldsmithDraft({
		title: patch.title ?? current.title,
		summary: patch.summary ?? current.summary,
		protagonistKey:
			patch.protagonistKey !== undefined
				? patch.protagonistKey
				: current.protagonistKey,
		openingGreeting: patch.openingGreeting ?? current.openingGreeting,
		personaId:
			patch.personaId !== undefined ? patch.personaId : current.personaId,
		personaText: patch.personaText ?? current.personaText,
		worldAxioms: patch.worldAxioms ?? current.worldAxioms,
		entities: patch.entities ?? current.entities,
		relations: patch.relations ?? current.relations,
		openThreads: patch.openThreads ?? current.openThreads,
		styleExemplars: patch.styleExemplars ?? current.styleExemplars,
		skills: patch.skills ?? current.skills,
	});
}
