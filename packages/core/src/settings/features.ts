import {
	DEFAULT_FEATURE_TIER,
	EMPTY_FEATURE_SWITCH_OVERRIDES,
	FEATURE_CAPABILITIES,
	FEATURE_SWITCHES,
	FEATURE_SWITCH_GROUPS,
	FEATURE_SWITCH_GROUP_LABELS,
	FEATURE_TIERS,
	FEATURE_TIER_LABELS,
	type FeatureCapabilities,
	type FeatureCapability,
	type FeatureDirectorValue,
	type FeatureDrawValue,
	type FeatureState,
	type FeatureStateInput,
	type FeatureSwitchChoice,
	type FeatureSwitchDefinition,
	type FeatureSwitchGroup,
	type FeatureSwitchId,
	type FeatureSwitchOverrides,
	type FeatureSwitchState,
	type FeatureSwitchValue,
	type FeatureSwitchValueMap,
	type FeatureThinkValue,
	type FeatureTier,
	HIDDEN_FEATURE_SWITCHES,
	NO_FEATURE_CAPABILITIES,
	type StoryFeatureGroupView,
	type StoryFeatureSwitchView,
	type StoryFeatureView,
	WIRED_FEATURE_SWITCHES,
	assertFeatureSwitchOverrides,
	assertFeatureTier,
	buildStoryFeatureView,
	computeStoryFeatureCapabilities,
	computeStoryPromiseLimit,
	getFeatureSwitch,
	isFeatureSwitchId,
	isFeatureSwitchVisible,
	isFeatureTier,
	readFeatureTierDefaults,
	resolveFeatureState,
	sanitizeFeatureSwitchOverrides,
} from "../domain/features.js";
import type { StoryStore } from "../store/story-store.js";

export {
	DEFAULT_FEATURE_TIER,
	EMPTY_FEATURE_SWITCH_OVERRIDES,
	FEATURE_CAPABILITIES,
	FEATURE_SWITCHES,
	FEATURE_SWITCH_GROUPS,
	FEATURE_SWITCH_GROUP_LABELS,
	FEATURE_TIERS,
	FEATURE_TIER_LABELS,
	type FeatureCapabilities,
	type FeatureCapability,
	type FeatureDirectorValue,
	type FeatureDrawValue,
	type FeatureState,
	type FeatureStateInput,
	type FeatureSwitchChoice,
	type FeatureSwitchDefinition,
	type FeatureSwitchGroup,
	type FeatureSwitchId,
	type FeatureSwitchOverrides,
	type FeatureSwitchState,
	type FeatureSwitchValue,
	type FeatureSwitchValueMap,
	type FeatureThinkValue,
	type FeatureTier,
	HIDDEN_FEATURE_SWITCHES,
	NO_FEATURE_CAPABILITIES,
	type StoryFeatureGroupView,
	type StoryFeatureSwitchView,
	type StoryFeatureView,
	WIRED_FEATURE_SWITCHES,
	assertFeatureSwitchOverrides,
	assertFeatureTier,
	buildStoryFeatureView,
	getFeatureSwitch,
	isFeatureSwitchId,
	isFeatureSwitchVisible,
	isFeatureTier,
	readFeatureTierDefaults,
	resolveFeatureState,
	sanitizeFeatureSwitchOverrides,
};

export type StoryFeatureStore = Pick<
	StoryStore,
	| "listImportAuditEntries"
	| "listLoreEntries"
	| "listEntities"
	| "listStoryRules"
	| "getStorySettings"
>;

/** 从导入分型、实体、规则声明与世界书推出这张卡自带的能力。 */
export function readStoryFeatureCapabilities(
	store: Pick<
		StoryStore,
		| "listImportAuditEntries"
		| "listLoreEntries"
		| "listEntities"
		| "listStoryRules"
	>,
	storyId: string,
): FeatureCapabilities {
	const auditEntries = store.listImportAuditEntries(storyId);
	const lore = store.listLoreEntries(storyId);
	return computeStoryFeatureCapabilities({
		auditEntries,
		loreCount: lore.length,
		entityCount: store.listEntities(storyId).length,
		ruleCount: store.listStoryRules(storyId).length,
	});
}

/** 故事当前生效的开关状态；`turnOverrides` 只影响这一次解析。 */
export function readStoryFeatureState(
	store: StoryFeatureStore,
	storyId: string,
	turnOverrides?: FeatureSwitchOverrides,
): FeatureState {
	const settings = store.getStorySettings(storyId);
	return resolveFeatureState({
		tier: settings.featureTier,
		overrides: settings.featureSwitches,
		capabilities: readStoryFeatureCapabilities(store, storyId),
		...(turnOverrides === undefined ? {} : { turnOverrides }),
	});
}

export function readStoryFeatureView(
	store: StoryStore,
	storyId: string,
): StoryFeatureView {
	const settings = store.getStorySettings(storyId);
	const state = readStoryFeatureState(store, storyId);
	return buildStoryFeatureView(storyId, settings.featureTier, state);
}

/** 未兑现伏笔上限以功能页为准；`directorConfig.maxOpenPromises` 不再生效。 */
export function readStoryPromiseLimit(
	store: StoryStore,
	storyId: string,
): number {
	const settings = store.getStorySettings(storyId);
	return computeStoryPromiseLimit({
		tier: settings.featureTier,
		overrides: settings.featureSwitches,
		capabilities: readStoryFeatureCapabilities(store, storyId),
	});
}
