import {
	DEFAULT_OUTPUT_MAX_TOKENS_BY_REASONING,
	DEFAULT_STORY_SETTINGS_VALUES,
	type StorySettings,
	type StoryStore,
	WRITING_PRESET_SOURCE_DIGEST_KV_KEY,
	isJsonObject,
	isPlanWritingMode,
	writingPresetJsonSourceDigest,
} from "@dramaticer/core";
import {
	DEFAULT_IMAGE_CONFIG,
	type ImageConfig,
	type WritingModeSettingsView,
} from "@dramaticer/protocol";

/** 旧故事只有默认数值。保存过明确上限的故事无需根据数值猜测。 */
export function adaptiveOutputLimit(
	store: StoryStore,
	settings: StorySettings,
): number | undefined {
	if (
		settings.followModelOutputLimit !== undefined ||
		settings.maxTokens !== DEFAULT_STORY_SETTINGS_VALUES.maxTokens
	)
		return undefined;
	if (settings.reasoning === "off" && store.hasStorySettings(settings.storyId))
		return undefined;
	return DEFAULT_OUTPUT_MAX_TOKENS_BY_REASONING[settings.reasoning];
}

function presetSource(store: StoryStore, storyId: string) {
	const summary = store.getStoryValue(storyId, "writing.preset");
	const presetName =
		isJsonObject(summary) && typeof summary.name === "string"
			? summary.name
			: null;
	const id = store.getStoryValue(storyId, "writing.preset_library_id");
	const digest = store.getStoryValue(
		storyId,
		WRITING_PRESET_SOURCE_DIGEST_KV_KEY,
	);
	const record =
		typeof id === "string" && typeof digest === "string"
			? store.getWritingPreset(id)
			: null;
	// 库预设可以改名、改正文或删除。已套用的故事始终有自己的独立副本。
	const presetLibraryId =
		record && writingPresetJsonSourceDigest(record.rawJson) === digest
			? record.id
			: null;
	return { presetName, presetLibraryId };
}

/** 创建、导入、读档与设置保存都使用同一故事视图。 */
export function withWritingMode(
	store: StoryStore,
	settings: StorySettings,
	validateImageConfig?: (value: unknown, label?: string) => unknown,
): WritingModeSettingsView {
	const imageConfig =
		settings.imageConfig === null
			? DEFAULT_IMAGE_CONFIG
			: { ...DEFAULT_IMAGE_CONFIG, ...settings.imageConfig };
	const turnMode =
		settings.turnMode === "fast" && isPlanWritingMode(store, settings.storyId)
			? "plan"
			: settings.turnMode;
	return {
		...settings,
		...presetSource(store, settings.storyId),
		adaptiveOutputLimit: adaptiveOutputLimit(store, settings),
		turnMode,
		imageConfig: (settings.imageConfig !== null && validateImageConfig
			? validateImageConfig(imageConfig, "故事设置的 imageConfig")
			: imageConfig) as ImageConfig,
	};
}
