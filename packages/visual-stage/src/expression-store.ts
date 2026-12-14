import {
	type Entity,
	type StoryMediaRecord,
	type StoryStore,
	normalizeEntityName,
} from "@dramaticer/core";
import {
	type CharacterVisualProfile,
	STAGE_CANONICAL_EMOTIONS,
	type StageExpressionCharacterGroupView,
	type StageExpressionItemView,
	type StageExpressionsView,
} from "@dramaticer/protocol";
import {
	extractMoodEmotionKeys,
	normalizeEmotionLabel,
} from "./expression-pack.js";

export const EXPRESSION_MEDIA_SEPARATOR = "::";
const CANONICAL_ORDER = new Map<string, number>(
	STAGE_CANONICAL_EMOTIONS.map((emotion, index) => [emotion, index]),
);

const portraitUrl = (storyId: string, name: string) =>
	`/api/stories/${encodeURIComponent(storyId)}/media/portrait/${encodeURIComponent(name)}`;

interface ExpressionGroupBucket {
	readonly characterName: string;
	defaultPortrait: StoryMediaRecord | null;
	readonly expressions: StageExpressionItemView[];
}

export interface StoryExpressionIndex {
	readonly groupsByNorm: ReadonlyMap<string, ExpressionGroupBucket>;
	readonly portraitByName: ReadonlyMap<string, StoryMediaRecord>;
}

/** 建立故事内表情立绘索引，兼容表情包与 CharX v3 附带立绘。 */
export function buildStoryExpressionIndex(
	store: StoryStore,
	storyId: string,
	options: {
		readonly characterEntities?: readonly Entity[];
		readonly visualProfiles?: readonly CharacterVisualProfile[];
	} = {},
): StoryExpressionIndex {
	const portraits = store.listStoryMedia(storyId, "portrait");
	const cover = store.getStoryMedia(storyId, "cover", "cover");
	const portraitByName = new Map(
		portraits.map((record) => [record.name, record]),
	);
	const cardName = store.getStorySettings(storyId).cardName?.trim() || null;
	const entities =
		options.characterEntities ??
		store.listEntities(storyId, { kind: "character" });
	const known = new Map<string, string>();
	const addKnown = (name: string, aliases: readonly string[] = []) => {
		const clean = name.trim();
		const norm = normalizeEntityName(clean);
		if (!norm) return;
		if (!known.has(norm)) known.set(norm, clean);
		for (const alias of aliases) {
			const aliasNorm = normalizeEntityName(alias);
			if (aliasNorm && !known.has(aliasNorm)) known.set(aliasNorm, clean);
		}
	};
	if (cardName) addKnown(cardName);
	for (const entity of entities) addKnown(entity.name, entity.aliases);
	for (const profile of options.visualProfiles ?? [])
		addKnown(profile.character);
	for (const record of portraits) {
		const separator = record.name.lastIndexOf(EXPRESSION_MEDIA_SEPARATOR);
		if (separator > 0) addKnown(record.name.slice(0, separator));
	}
	const uniqueKnown = [...new Set(known.values())].sort(
		(left, right) => right.length - left.length,
	);
	const primary =
		cardName ?? (uniqueKnown.length === 1 ? (uniqueKnown[0] ?? null) : null);
	const groupsByNorm = new Map<string, ExpressionGroupBucket>();
	const getGroup = (name: string) => {
		const canonical = known.get(normalizeEntityName(name)) ?? name.trim();
		const key = normalizeEntityName(canonical);
		let bucket = groupsByNorm.get(key);
		if (bucket === undefined) {
			bucket = {
				characterName: canonical,
				defaultPortrait: null,
				expressions: [],
			};
			groupsByNorm.set(key, bucket);
		}
		return bucket;
	};
	for (const record of portraits) {
		const separator = record.name.lastIndexOf(EXPRESSION_MEDIA_SEPARATOR);
		if (separator > 0 && separator + 2 < record.name.length) {
			const group = getGroup(record.name.slice(0, separator));
			group.expressions.push({
				characterName: group.characterName,
				emotion: normalizeEmotionLabel(
					record.name.slice(separator + 2),
					group.characterName,
				),
				mediaName: record.name,
				url: portraitUrl(storyId, record.name),
				mediaType: record.mediaType,
				byteSize: record.byteSize,
				source: "pack",
				createdAt: record.createdAt,
			});
			continue;
		}
		const matchedKnown = known.get(normalizeEntityName(record.name));
		if (matchedKnown !== undefined) {
			getGroup(matchedKnown).defaultPortrait = record;
			continue;
		}
		if (cover !== null && record.fileName === cover.fileName) continue;
		let prefixHit: { readonly charName: string; readonly rest: string } | null =
			null;
		for (const knownName of uniqueKnown) {
			const escaped = knownName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			const match = new RegExp(`^${escaped}[\\s_\\-·:：]+(.+)$`, "i").exec(
				record.name,
			);
			if (match?.[1]) {
				prefixHit = { charName: knownName, rest: match[1] };
				break;
			}
		}
		const target = prefixHit?.charName ?? primary;
		if (!target) continue;
		const group = getGroup(target);
		group.expressions.push({
			characterName: group.characterName,
			emotion: normalizeEmotionLabel(
				prefixHit?.rest ?? record.name,
				group.characterName,
			),
			mediaName: record.name,
			url: portraitUrl(storyId, record.name),
			mediaType: record.mediaType,
			byteSize: record.byteSize,
			source: "charx",
			createdAt: record.createdAt,
		});
	}
	for (const group of groupsByNorm.values()) {
		group.expressions.sort((left, right) => {
			const leftOrder = CANONICAL_ORDER.get(left.emotion) ?? 99;
			const rightOrder = CANONICAL_ORDER.get(right.emotion) ?? 99;
			return leftOrder !== rightOrder
				? leftOrder - rightOrder
				: left.emotion.localeCompare(right.emotion, "zh-CN");
		});
	}
	return { groupsByNorm, portraitByName };
}

export function listStoryStageExpressions(
	store: StoryStore,
	storyId: string,
	visualProfiles: readonly CharacterVisualProfile[] = [],
): StageExpressionsView {
	const index = buildStoryExpressionIndex(store, storyId, { visualProfiles });
	const characters: StageExpressionCharacterGroupView[] = [
		...index.groupsByNorm.values(),
	]
		.filter((group) => group.expressions.length > 0)
		.sort((left, right) =>
			left.characterName.localeCompare(right.characterName, "zh-CN"),
		)
		.map((group) => ({
			characterName: group.characterName,
			defaultPortraitUrl: group.defaultPortrait
				? portraitUrl(storyId, group.defaultPortrait.name)
				: null,
			expressions: group.expressions,
		}));
	return {
		storyId,
		characters,
		totalExpressions: characters.reduce(
			(sum, group) => sum + group.expressions.length,
			0,
		),
	};
}

/** 按角色当前神态匹配表情立绘，无匹配时回退默认立绘。 */
export function resolveStageCharacterPortraitUrl(
	index: StoryExpressionIndex,
	input: {
		readonly storyId: string;
		readonly characterName: string;
		readonly aliases?: readonly string[];
		readonly mood?: string | null;
	},
): string | null {
	const norms = [input.characterName, ...(input.aliases ?? [])]
		.map(normalizeEntityName)
		.filter((norm) => norm.length > 0);
	const group = norms
		.map((norm) => index.groupsByNorm.get(norm))
		.find((item) => item !== undefined);
	if (group && input.mood?.trim() && group.expressions.length > 0) {
		for (const key of extractMoodEmotionKeys(input.mood)) {
			const hit =
				group.expressions.find(
					(entry) => entry.emotion === key && entry.source === "pack",
				) ?? group.expressions.find((entry) => entry.emotion === key);
			if (hit) return hit.url;
		}
	}
	const direct =
		group?.defaultPortrait ??
		index.portraitByName.get(input.characterName) ??
		null;
	if (direct) return portraitUrl(input.storyId, direct.name);
	const neutral =
		group?.expressions.find(
			(entry) => entry.emotion === "neutral" && entry.source === "pack",
		) ?? group?.expressions.find((entry) => entry.emotion === "neutral");
	return neutral?.url ?? null;
}
