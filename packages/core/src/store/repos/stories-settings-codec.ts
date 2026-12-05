import {
	type HistoryBlockPolicy,
	assertHistoryBlockPolicy,
} from "../../domain/blocks.js";
import { assertBlueprintSpoilerMode } from "../../domain/blueprint-suggestions.js";
import { isTurnMode } from "../../domain/chat.js";
import { assertContextLayout } from "../../domain/context.js";
import {
	DEFAULT_DIRECTOR_CONFIG,
	type DirectorConfig,
	assertDirectorConfig,
	assertDirectorOrganizationKind,
} from "../../domain/director.js";
import {
	assertFeatureSwitchOverrides,
	assertFeatureTier,
} from "../../domain/features.js";
import { isLlmReasoningLevel } from "../../domain/llm.js";
import {
	DEFAULT_BATCH_MAX_FLOORS,
	DEFAULT_EXCLUDED_LORE_PATTERNS,
	DIRECTOR_CONFIG_KEYS,
	type StorySettings,
	assertBatchMaxFloors,
	assertExcludedLorePatterns,
	assertImportMode,
	parseStoryPluginOverrides,
} from "../../domain/story-settings.js";
import { isStructuredOutputMode } from "../../domain/structured.js";
import { assertWorldModelKind } from "../../domain/world-model.js";
import {
	type JsonObject,
	assertPlainObject,
	rejectUnknownKeys,
} from "../../json.js";
import { serializeJsonValue } from "../json-value.js";
import { readBooleanColumn } from "./shared.js";

export interface StorySettingsRow {
	readonly story_id: string;
	readonly card_name: string | null;
	readonly character_prompt: string | null;
	readonly persona: string | null;
	readonly template_id: string | null;
	readonly model: string | null;
	readonly budget_tokens: number;
	readonly structured_output: string;
	readonly temperature: number;
	readonly max_tokens: number;
	readonly reasoning: string;
	readonly turn_mode: string;
	readonly max_read_rounds: number;
	readonly deep_max_tool_calls: number;
	readonly deep_timeout_ms: number;
	readonly deep_context_token_limit: number;
	readonly deep_recent_tool_steps: number;
	readonly viewpoint: string | null;
	readonly director_config: string;
	readonly director_organization: string;
	readonly history_block_policy: string;
	readonly context_layout: string;
	readonly scene_log_enabled: number;
	readonly gap_pass_enabled: number;
	readonly gap_plan_seconds: number;
	readonly image_config: string | null;
	readonly plugin_overrides: string;
	readonly world_model: string;
	readonly import_mode: string;
	readonly blueprint_spoilers: string;
	readonly feature_tier: string;
	readonly feature_switches: string;
	readonly excluded_lore_patterns?: string;
	readonly batch_max_floors?: number;
	readonly updated_at: string;
}

function readStoredImageConfig(value: string | null): JsonObject | null {
	if (value === null || value.trim().length === 0) return null;
	const parsed = JSON.parse(value) as unknown;
	if (parsed === null) return null;
	return assertPlainObject(parsed, "故事设置的 imageConfig") as JsonObject;
}

function readStoredDirectorConfig(value: unknown): DirectorConfig {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		throw new Error("故事设置的 director_config 必须是对象");
	}
	const { enabled, ...stored } = value as Record<string, unknown>;
	if (stored.mode === undefined && enabled !== undefined) {
		if (typeof enabled !== "boolean") {
			throw new Error("旧导演配置的 enabled 必须是布尔值");
		}
		stored.mode = enabled ? "transparent" : "off";
	}
	const config: DirectorConfig = {
		...DEFAULT_DIRECTOR_CONFIG,
		...(stored as Partial<DirectorConfig>),
	};
	assertDirectorConfig(config);
	return config;
}

function parseJsonValueRaw(text: string): unknown {
	return JSON.parse(text);
}

export function rowToStorySettings(row: StorySettingsRow): StorySettings {
	if (!isStructuredOutputMode(row.structured_output)) {
		throw new Error(
			`故事 ${row.story_id} 的 structured_output 不合法：${row.structured_output}`,
		);
	}
	if (!isLlmReasoningLevel(row.reasoning)) {
		throw new Error(
			`故事 ${row.story_id} 的 reasoning 不合法：${row.reasoning}`,
		);
	}
	if (!isTurnMode(row.turn_mode)) {
		throw new Error(
			`故事 ${row.story_id} 的 turn_mode 不合法：${row.turn_mode}`,
		);
	}
	// 旧版本保存的配置没有后来新增的字段，读取时用默认值补齐；
	// 更早的版本用 enabled 布尔值表示开关，读取时换成 mode 并丢掉 enabled。
	const parsedDirectorConfig = readStoredDirectorConfig(
		JSON.parse(row.director_config) as unknown,
	);
	const parsedHistoryBlockPolicy: unknown = JSON.parse(
		row.history_block_policy,
	);
	assertHistoryBlockPolicy(parsedHistoryBlockPolicy);
	return {
		storyId: row.story_id,
		cardName: row.card_name,
		characterPrompt: row.character_prompt,
		persona: row.persona,
		templateId: row.template_id,
		model: row.model,
		budgetTokens: row.budget_tokens,
		structuredOutput: row.structured_output,
		temperature: row.temperature,
		maxTokens: row.max_tokens,
		reasoning: row.reasoning,
		turnMode: row.turn_mode,
		maxReadRounds: row.max_read_rounds,
		deepMaxToolCalls: row.deep_max_tool_calls,
		deepTimeoutMs: row.deep_timeout_ms,
		deepContextTokenLimit: row.deep_context_token_limit,
		deepRecentToolSteps: row.deep_recent_tool_steps,
		viewpoint: row.viewpoint,
		directorConfig: parsedDirectorConfig,
		directorOrganization: assertDirectorOrganizationKind(
			row.director_organization,
			`故事 ${row.story_id} 的 directorOrganization`,
		),
		historyBlockPolicy: parsedHistoryBlockPolicy,
		contextLayout: assertContextLayout(
			row.context_layout,
			`故事 ${row.story_id} 的 contextLayout`,
		),
		sceneLogEnabled: readBooleanColumn(
			row.scene_log_enabled,
			`故事 ${row.story_id} 的 scene_log_enabled`,
		),
		gapPassEnabled: readBooleanColumn(
			row.gap_pass_enabled,
			`故事 ${row.story_id} 的 gap_pass_enabled`,
		),
		gapPlanSeconds: row.gap_plan_seconds,
		imageConfig: readStoredImageConfig(row.image_config),
		pluginOverrides: parseStoryPluginOverrides(
			JSON.parse(row.plugin_overrides) as unknown,
		),
		worldModel: assertWorldModelKind(
			row.world_model,
			`故事 ${row.story_id} 的 worldModel`,
		),
		importMode: assertImportMode(
			row.import_mode,
			`故事 ${row.story_id} 的 importMode`,
		),
		blueprintSpoilers: assertBlueprintSpoilerMode(
			row.blueprint_spoilers,
			`故事 ${row.story_id} 的 blueprintSpoilers`,
		),
		featureTier: assertFeatureTier(
			row.feature_tier,
			`故事 ${row.story_id} 的 featureTier`,
		),
		featureSwitches: assertFeatureSwitchOverrides(
			JSON.parse(row.feature_switches) as unknown,
			`故事 ${row.story_id} 的 featureSwitches`,
		),
		excludedLorePatterns:
			row.excluded_lore_patterns === undefined
				? DEFAULT_EXCLUDED_LORE_PATTERNS
				: assertExcludedLorePatterns(
						parseJsonValueRaw(row.excluded_lore_patterns),
						`故事 ${row.story_id} 的 excludedLorePatterns`,
					),
		batchMaxFloors:
			row.batch_max_floors === undefined
				? DEFAULT_BATCH_MAX_FLOORS
				: assertBatchMaxFloors(
						row.batch_max_floors,
						`故事 ${row.story_id} 的 batchMaxFloors`,
					),
		updatedAt: row.updated_at,
	};
}

export function serializeDirectorConfig(config: DirectorConfig): string {
	rejectUnknownKeys(
		config as unknown as Record<string, unknown>,
		DIRECTOR_CONFIG_KEYS,
		"故事设置的 directorConfig",
	);
	const defined: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(config)) {
		if (value !== undefined) defined[key] = value;
	}
	return serializeJsonValue(defined, "故事设置的 directorConfig");
}

export function serializeHistoryBlockPolicy(
	policy: HistoryBlockPolicy,
): string {
	assertHistoryBlockPolicy(policy, "故事设置的 historyBlockPolicy");
	return JSON.stringify(policy);
}
