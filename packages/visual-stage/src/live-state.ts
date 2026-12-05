import {
	type JsonObject,
	type StoryStore,
	isJsonObject,
	normalizeEntityName,
	readLedger,
	readStateValue,
} from "@dramaticer/core";
import type { CharacterVisualProfile } from "@dramaticer/protocol";
import {
	classifyVisualTagField,
	resolveEffectiveLockedFields,
} from "./domain-profiles.js";

export interface LiveCharacterVisualState {
	readonly character: string;
	readonly outfit: string | null;
	readonly appearance: string | null;
	readonly injuries: string | null;
	readonly mood: string | null;
	readonly posture: string | null;
	readonly status: string | null;
	readonly publicTraits: readonly string[];
}

export interface LiveSceneVisualState {
	readonly place: string | null;
	readonly atmosphere: string | null;
	readonly weather: string | null;
}

export interface LiveVisualContext {
	readonly state: JsonObject;
	readonly characters: Readonly<Record<string, LiveCharacterVisualState>>;
	readonly normalizedIndex: Readonly<Record<string, string>>;
	readonly scene: LiveSceneVisualState;
}

const TAG_SPLIT_RE = /[,，;；、\n]+/;

function readOptionalText(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length === 0 ? null : trimmed;
}

function splitTagSegments(text: string): string[] {
	if (text.trim().length === 0) return [];
	return text
		.split(TAG_SPLIT_RE)
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

function extractTraitSegments(value: unknown): string[] {
	if (typeof value === "string") {
		return splitTagSegments(value);
	}
	if (Array.isArray(value)) {
		const out: string[] = [];
		for (const item of value) {
			out.push(...extractTraitSegments(item));
		}
		return out;
	}
	if (isJsonObject(value)) {
		const out: string[] = [];
		for (const [key, entry] of Object.entries(value)) {
			if (entry === true) {
				out.push(...splitTagSegments(key));
			} else {
				out.push(...extractTraitSegments(entry));
			}
		}
		return out;
	}
	return [];
}

function readTraitFieldText(value: unknown): string | null {
	const segments = extractTraitSegments(value);
	return segments.length === 0 ? null : segments.join(", ");
}

function splitPublicTraits(text: string): string[] {
	return splitTagSegments(text).filter((item) => item.length <= 60);
}

/**
 * 读取楼层末端真实台账状态与实体公开设定（认识论隔离：仅读 `summary` 与
 * `publicProfile`，绝不读取 `deepProfile` / `secrets`）。
 */
export function collectLiveVisualContext(
	store: StoryStore,
	storyId: string,
	nodeId: string,
): LiveVisualContext {
	const ledger = readLedger(store, nodeId);
	const state: JsonObject = isJsonObject(ledger) ? ledger : {};
	const charSection = isJsonObject(state.character) ? state.character : {};
	const sceneSection = isJsonObject(state.scene) ? state.scene : {};
	const sceneCurrent = isJsonObject(sceneSection.current)
		? sceneSection.current
		: sceneSection;

	const characters: Record<string, LiveCharacterVisualState> = {};
	const normalizedIndex: Record<string, string> = {};

	const registerEntry = (
		name: string,
		entry: LiveCharacterVisualState,
		aliases: readonly string[] = [],
	): void => {
		characters[name] = entry;
		normalizedIndex[normalizeEntityName(name)] = name;
		for (const alias of aliases) {
			normalizedIndex[normalizeEntityName(alias)] = name;
		}
	};

	// 1. 从实体与公开档案读取 `summary` 与 `publicProfile`（绝不读 `deepProfile` / `secrets`）。
	const entities = store.listEntities(storyId, { kind: "character" });
	for (const entity of entities) {
		const entityProfile = store.getEntityProfile(entity.id);
		const publicTraits: string[] = [];
		if (entityProfile !== null) {
			publicTraits.push(
				...splitPublicTraits(entityProfile.summary),
				...splitPublicTraits(entityProfile.publicProfile),
			);
		}
		const stateEntry = isJsonObject(charSection[entity.name])
			? (charSection[entity.name] as JsonObject)
			: null;
		registerEntry(
			entity.name,
			{
				character: entity.name,
				outfit: readOptionalText(stateEntry?.outfit),
				appearance: readTraitFieldText(stateEntry?.appearance),
				injuries: readTraitFieldText(stateEntry?.injuries),
				mood: readTraitFieldText(stateEntry?.mood),
				posture: readTraitFieldText(stateEntry?.posture),
				status: readTraitFieldText(stateEntry?.status),
				publicTraits,
			},
			entity.aliases,
		);
	}

	// 2. 补充只存在于台账 `character.<name>` 里的角色状态。
	for (const [key, rawValue] of Object.entries(charSection)) {
		if (!isJsonObject(rawValue)) continue;
		const norm = normalizeEntityName(key);
		const existingKey = normalizedIndex[norm];
		if (existingKey !== undefined) {
			const prev = characters[existingKey] as LiveCharacterVisualState;
			characters[existingKey] = {
				...prev,
				outfit: prev.outfit ?? readOptionalText(rawValue.outfit),
				appearance: prev.appearance ?? readTraitFieldText(rawValue.appearance),
				injuries: prev.injuries ?? readTraitFieldText(rawValue.injuries),
				mood: prev.mood ?? readTraitFieldText(rawValue.mood),
				posture: prev.posture ?? readTraitFieldText(rawValue.posture),
				status: prev.status ?? readTraitFieldText(rawValue.status),
			};
			continue;
		}
		registerEntry(key, {
			character: key,
			outfit: readOptionalText(rawValue.outfit),
			appearance: readTraitFieldText(rawValue.appearance),
			injuries: readTraitFieldText(rawValue.injuries),
			mood: readTraitFieldText(rawValue.mood),
			posture: readTraitFieldText(rawValue.posture),
			status: readTraitFieldText(rawValue.status),
			publicTraits: [],
		});
	}

	const scene: LiveSceneVisualState = {
		place: readOptionalText(
			readStateValue(sceneCurrent, ["place"]) ??
				readStateValue(sceneCurrent, ["location"]),
		),
		atmosphere: readOptionalText(readStateValue(sceneCurrent, ["atmosphere"])),
		weather: readOptionalText(readStateValue(sceneCurrent, ["weather"])),
	};

	return { state, characters, normalizedIndex, scene };
}

export function findLiveCharacterState(
	liveContext: LiveVisualContext | undefined,
	character: string,
): LiveCharacterVisualState | null {
	if (liveContext === undefined) return null;
	const direct = liveContext.characters[character];
	if (direct !== undefined) return direct;
	const mappedName =
		liveContext.normalizedIndex[normalizeEntityName(character)];
	if (mappedName === undefined) return null;
	return liveContext.characters[mappedName] ?? null;
}

/**
 * 为单个角色过滤实时状态标签：凡是被 `lockedFields`（或 `locked: true`）锁定的字段
 * 对应的标签一律丢弃，保证锁定视觉 DNA 绝对不被台账或公开档案覆盖。
 */
export function resolveUnlockedLiveTraitsForCharacter(
	profile: CharacterVisualProfile,
	liveContext: LiveVisualContext | undefined,
): { readonly outfitOverride: string | null; readonly extraTraits: string[] } {
	const live = findLiveCharacterState(liveContext, profile.character);
	if (live === null) return { outfitOverride: null, extraTraits: [] };
	const locks = new Set(resolveEffectiveLockedFields(profile));
	const outfitOverride = locks.has("outfit") ? null : live.outfit;
	const candidates = [
		...live.publicTraits,
		live.appearance,
		live.injuries,
		live.mood,
		live.posture,
		live.status,
	].filter((item): item is string => item !== null && item.trim().length > 0);
	const extraTraits: string[] = [];
	const seen = new Set<string>();
	for (const raw of candidates) {
		for (const segment of splitTagSegments(raw)) {
			const field = classifyVisualTagField(segment);
			if (field !== null && locks.has(field)) continue;
			if (seen.has(segment)) continue;
			seen.add(segment);
			extraTraits.push(segment);
		}
	}
	return { outfitOverride, extraTraits };
}
