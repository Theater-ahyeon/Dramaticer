// StoriesRepo：故事、媒体、插件安装、故事设置与上下文模板仓储。
import { randomUUID } from "node:crypto";
import type { PluginInstallationRecord } from "../../domain/card-dependencies.js";
import { CasConflictError } from "../../domain/cas.js";
import { DEFAULT_CONTEXT_TEMPLATE_ID } from "../../domain/context.js";
import {
	EMPTY_FEATURE_SWITCH_OVERRIDES,
	assertFeatureSwitchOverrides,
} from "../../domain/features.js";
import {
	type ContextTemplateRecord,
	type CreateContextTemplateInput,
	DEFAULT_STORY_SETTINGS_VALUES,
	STORY_SETTINGS_UPDATE_KEYS,
	type StorySettings,
	type StorySettingsUpdate,
	type UpdateContextTemplateInput,
	assertStorySettingsUpdate,
	parseStoryPluginOverrides,
} from "../../domain/story-settings.js";
import { type JsonValue, rejectUnknownKeys } from "../../json.js";
import type { Story } from "../../timeline.js";
import { serializeJsonValue } from "../json-value.js";
import {
	WRITING_REVISION_KV_KEY,
	bumpStoryRevisionByDb,
} from "../revisions.js";
import type {
	NewStoryMediaInput,
	StoryMediaRecord,
	StoryMediaSlot,
} from "../story-media.js";
import { StoreRepo } from "./base.js";
import { assertNonEmptyString } from "./shared.js";
import {
	clearStoryMedia,
	deleteCodePluginInstallation,
	getAppValue,
	getCodePluginInstallation,
	getStoryMedia,
	getStoryValue,
	insertStoryMedia,
	listCodePluginInstallations,
	listStoryMedia,
	saveCodePluginInstallation,
	setAppValue,
	setStoryValue,
} from "./stories-media.js";
import {
	type StorySettingsRow,
	rowToStorySettings,
	serializeDirectorConfig,
	serializeHistoryBlockPolicy,
} from "./stories-settings-codec.js";
import {
	createContextTemplate,
	deleteContextTemplate,
	findStoryUsingContextTemplate,
	getContextTemplate,
	listContextTemplates,
	updateContextTemplate,
} from "./stories-templates.js";
import {
	type ListStoriesOptions,
	archiveActiveStory,
	listStoriesWithArchiveFilter,
	restoreArchivedStory,
} from "./story-archive.js";

interface StoryRow {
	readonly id: string;
	readonly title: string;
	readonly created_at: string;
	readonly card_id: string | null;
}

export interface CreateStoryInput {
	readonly id?: string;
	readonly title: string;
	readonly createdAt?: string;
	readonly cardId?: string | null;
}

function rowToStory(row: StoryRow): Story {
	return {
		id: row.id,
		title: row.title,
		createdAt: row.created_at,
		...(row.card_id === null ? {} : { cardId: row.card_id }),
	};
}

export class StoriesRepo extends StoreRepo {
	createStory(input: CreateStoryInput): Story {
		assertNonEmptyString(input.title, "故事标题");
		const id = input.id ?? randomUUID();
		assertNonEmptyString(id, "故事 id");
		const createdAt = input.createdAt ?? new Date().toISOString();
		if (input.cardId !== undefined && input.cardId !== null) {
			assertNonEmptyString(input.cardId, "角色卡 id");
		}
		if (this.getStory(id)) {
			throw new Error(`故事已存在：${id}`);
		}
		this.db
			.prepare(
				"INSERT INTO stories (id, title, created_at, card_id) VALUES (?, ?, ?, ?)",
			)
			.run(id, input.title, createdAt, input.cardId ?? null);
		const story = this.getStory(id);
		if (!story) {
			throw new Error(`故事写入后读取失败：${id}`);
		}
		return story;
	}

	getStory(id: string): Story | null {
		const row = this.db
			.prepare(
				"SELECT id, title, created_at, card_id FROM stories WHERE id = ? AND archived_at IS NULL",
			)
			.get(id) as StoryRow | undefined;
		return row ? rowToStory(row) : null;
	}

	updateStoryTitle(id: string, title: string): Story {
		assertNonEmptyString(title, "故事标题");
		if (!this.getStory(id)) {
			throw new Error(`故事不存在：${id}`);
		}
		this.db
			.prepare(
				"UPDATE stories SET title = ? WHERE id = ? AND archived_at IS NULL",
			)
			.run(title, id);
		const story = this.getStory(id);
		if (!story) {
			throw new Error(`故事更新后读取失败：${id}`);
		}
		return story;
	}

	archiveStory(id: string): void {
		archiveActiveStory(this.db, id);
	}

	restoreStory(id: string): Story {
		return restoreArchivedStory(this.db, id);
	}

	listStories(options?: ListStoriesOptions): Story[] {
		return listStoriesWithArchiveFilter(this.db, options);
	}

	getStoryCardId(storyId: string): string | null {
		assertNonEmptyString(storyId, "故事 id");
		const row = this.db
			.prepare("SELECT card_id FROM stories WHERE id = ?")
			.get(storyId) as { readonly card_id: string | null } | undefined;
		if (!row) throw new Error(`故事不存在：${storyId}`);
		return row.card_id;
	}

	updateStoryCardId(storyId: string, cardId: string | null): void {
		assertNonEmptyString(storyId, "故事 id");
		if (cardId !== null) assertNonEmptyString(cardId, "角色卡 id");
		const info = this.db
			.prepare("UPDATE stories SET card_id = ? WHERE id = ?")
			.run(cardId, storyId);
		if (info.changes === 0) throw new Error(`故事不存在：${storyId}`);
	}

	listStoriesByCard(
		cardId: string,
		archived?: ListStoriesOptions["archived"],
	): Story[] {
		assertNonEmptyString(cardId, "角色卡 id");
		return listStoriesWithArchiveFilter(this.db, { archived }, cardId);
	}

	/**
	 * 写入一张故事图片。同位置同名重复写入覆盖文件引用，用于重新导入同一张卡。
	 * 事务由调用方负责：一次导入的删除与写入要一起生效。
	 */
	insertStoryMedia(
		storyId: string,
		input: NewStoryMediaInput,
	): StoryMediaRecord {
		return insertStoryMedia(
			this.db,
			(id) => this.getStory(id) !== null,
			storyId,
			input,
		);
	}

	/** 删除一个故事的全部图片记录；返回删除的行数。 */
	clearStoryMedia(storyId: string): number {
		return clearStoryMedia(this.db, storyId);
	}

	getStoryMedia(
		storyId: string,
		slot: StoryMediaSlot,
		name: string,
	): StoryMediaRecord | null {
		return getStoryMedia(this.db, storyId, slot, name);
	}

	/** 故事的图片记录；不传位置时返回封面与全部立绘。 */
	listStoryMedia(storyId: string, slot?: StoryMediaSlot): StoryMediaRecord[] {
		return listStoryMedia(this.db, storyId, slot);
	}

	/** 读取一个声明式插件的安装记录；没有安装过时返回 null。 */
	getCodePluginInstallation(name: string): PluginInstallationRecord | null {
		return getCodePluginInstallation(this.db, name);
	}

	listCodePluginInstallations(): PluginInstallationRecord[] {
		return listCodePluginInstallations(this.db);
	}

	/** 写入或更新安装记录；安装与升级都覆盖同一行。 */
	saveCodePluginInstallation(
		record: PluginInstallationRecord,
	): PluginInstallationRecord {
		return saveCodePluginInstallation(this.db, record);
	}

	/** 删除安装记录；插件卸载时调用，记录不存在时返回 false。 */
	deleteCodePluginInstallation(name: string): boolean {
		return deleteCodePluginInstallation(this.db, name);
	}

	/** 故事没有保存过设置时返回默认值，不写入数据库。 */
	getStorySettings(storyId: string): StorySettings {
		assertNonEmptyString(storyId, "故事 id");
		const story = this.getStory(storyId);
		if (!story) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const row = this.db
			.prepare("SELECT * FROM story_settings WHERE story_id = ?")
			.get(storyId) as StorySettingsRow | undefined;
		if (row) return rowToStorySettings(row);
		return {
			storyId,
			cardName: null,
			characterPrompt: null,
			persona: null,
			templateId: null,
			model: null,
			budgetTokens: DEFAULT_STORY_SETTINGS_VALUES.budgetTokens,
			structuredOutput: DEFAULT_STORY_SETTINGS_VALUES.structuredOutput,
			temperature: DEFAULT_STORY_SETTINGS_VALUES.temperature,
			maxTokens: DEFAULT_STORY_SETTINGS_VALUES.maxTokens,
			reasoning: DEFAULT_STORY_SETTINGS_VALUES.reasoning,
			turnMode: DEFAULT_STORY_SETTINGS_VALUES.turnMode,
			maxReadRounds: DEFAULT_STORY_SETTINGS_VALUES.maxReadRounds,
			deepMaxToolCalls: DEFAULT_STORY_SETTINGS_VALUES.deepMaxToolCalls,
			deepTimeoutMs: DEFAULT_STORY_SETTINGS_VALUES.deepTimeoutMs,
			deepContextTokenLimit:
				DEFAULT_STORY_SETTINGS_VALUES.deepContextTokenLimit,
			deepRecentToolSteps: DEFAULT_STORY_SETTINGS_VALUES.deepRecentToolSteps,
			viewpoint: null,
			directorConfig: DEFAULT_STORY_SETTINGS_VALUES.directorConfig,
			directorOrganization: DEFAULT_STORY_SETTINGS_VALUES.directorOrganization,
			historyBlockPolicy: DEFAULT_STORY_SETTINGS_VALUES.historyBlockPolicy,
			contextLayout: DEFAULT_STORY_SETTINGS_VALUES.contextLayout,
			sceneLogEnabled: DEFAULT_STORY_SETTINGS_VALUES.sceneLogEnabled,
			gapPlanSeconds: DEFAULT_STORY_SETTINGS_VALUES.gapPlanSeconds,
			imageConfig: DEFAULT_STORY_SETTINGS_VALUES.imageConfig,
			pluginOverrides: DEFAULT_STORY_SETTINGS_VALUES.pluginOverrides,
			worldModel: DEFAULT_STORY_SETTINGS_VALUES.worldModel,
			importMode: DEFAULT_STORY_SETTINGS_VALUES.importMode,
			blueprintSpoilers: DEFAULT_STORY_SETTINGS_VALUES.blueprintSpoilers,
			featureTier: DEFAULT_STORY_SETTINGS_VALUES.featureTier,
			featureSwitches: DEFAULT_STORY_SETTINGS_VALUES.featureSwitches,
			excludedLorePatterns: DEFAULT_STORY_SETTINGS_VALUES.excludedLorePatterns,
			batchMaxFloors: DEFAULT_STORY_SETTINGS_VALUES.batchMaxFloors,
			updatedAt: story.createdAt,
		};
	}

	/** 故事是否保存过设置；没有保存时 `getStorySettings` 返回默认值。 */
	hasStorySettings(storyId: string): boolean {
		assertNonEmptyString(storyId, "故事 id");
		if (!this.getStory(storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		const row = this.db
			.prepare("SELECT 1 AS present FROM story_settings WHERE story_id = ?")
			.get(storyId) as { readonly present: number } | undefined;
		return row !== undefined;
	}

	/** 合并式更新；`null` 清空可空字段，未出现的字段保持原值。 */
	updateStorySettings(
		storyId: string,
		update: StorySettingsUpdate,
	): StorySettings {
		assertNonEmptyString(storyId, "故事 id");
		if (!this.getStory(storyId)) {
			throw new Error(`故事不存在：${storyId}`);
		}
		rejectUnknownKeys(update, STORY_SETTINGS_UPDATE_KEYS, "故事设置");
		assertStorySettingsUpdate(update);
		if (
			update.templateId !== undefined &&
			update.templateId !== null &&
			update.templateId !== DEFAULT_CONTEXT_TEMPLATE_ID &&
			!this.getContextTemplate(update.templateId)
		) {
			throw new Error(`上下文模板不存在：${update.templateId}`);
		}
		const current = this.getStorySettings(storyId);
		const next = {
			cardName:
				update.cardName !== undefined ? update.cardName : current.cardName,
			characterPrompt:
				update.characterPrompt !== undefined
					? update.characterPrompt
					: current.characterPrompt,
			persona: update.persona !== undefined ? update.persona : current.persona,
			templateId:
				update.templateId !== undefined
					? update.templateId
					: current.templateId,
			model: update.model !== undefined ? update.model : current.model,
			budgetTokens:
				update.budgetTokens !== undefined
					? update.budgetTokens
					: current.budgetTokens,
			structuredOutput:
				update.structuredOutput !== undefined
					? update.structuredOutput
					: current.structuredOutput,
			temperature:
				update.temperature !== undefined
					? update.temperature
					: current.temperature,
			maxTokens:
				update.maxTokens !== undefined ? update.maxTokens : current.maxTokens,
			reasoning:
				update.reasoning !== undefined ? update.reasoning : current.reasoning,
			turnMode:
				update.turnMode !== undefined ? update.turnMode : current.turnMode,
			maxReadRounds:
				update.maxReadRounds !== undefined
					? update.maxReadRounds
					: current.maxReadRounds,
			deepMaxToolCalls:
				update.deepMaxToolCalls !== undefined
					? update.deepMaxToolCalls
					: current.deepMaxToolCalls,
			deepTimeoutMs:
				update.deepTimeoutMs !== undefined
					? update.deepTimeoutMs
					: current.deepTimeoutMs,
			deepContextTokenLimit:
				update.deepContextTokenLimit !== undefined
					? update.deepContextTokenLimit
					: current.deepContextTokenLimit,
			deepRecentToolSteps:
				update.deepRecentToolSteps !== undefined
					? update.deepRecentToolSteps
					: current.deepRecentToolSteps,
			viewpoint:
				update.viewpoint !== undefined ? update.viewpoint : current.viewpoint,
			directorConfig:
				update.directorConfig !== undefined
					? update.directorConfig
					: current.directorConfig,
			directorOrganization:
				update.directorOrganization !== undefined
					? update.directorOrganization
					: current.directorOrganization,
			historyBlockPolicy:
				update.historyBlockPolicy !== undefined
					? update.historyBlockPolicy
					: current.historyBlockPolicy,
			contextLayout:
				update.contextLayout !== undefined
					? update.contextLayout
					: current.contextLayout,
			sceneLogEnabled:
				update.sceneLogEnabled !== undefined
					? update.sceneLogEnabled
					: current.sceneLogEnabled,
			gapPlanSeconds:
				update.gapPlanSeconds !== undefined
					? update.gapPlanSeconds
					: current.gapPlanSeconds,
			imageConfig:
				update.imageConfig !== undefined
					? update.imageConfig
					: current.imageConfig,
			pluginOverrides:
				update.pluginOverrides !== undefined
					? update.pluginOverrides
					: current.pluginOverrides,
			worldModel:
				update.worldModel !== undefined
					? update.worldModel
					: current.worldModel,
			importMode:
				update.importMode !== undefined
					? update.importMode
					: current.importMode,
			blueprintSpoilers:
				update.blueprintSpoilers !== undefined
					? update.blueprintSpoilers
					: current.blueprintSpoilers,
			featureTier:
				update.featureTier !== undefined
					? update.featureTier
					: current.featureTier,
			featureSwitches:
				update.featureSwitches === undefined
					? update.featureTier === undefined
						? current.featureSwitches
						: EMPTY_FEATURE_SWITCH_OVERRIDES
					: update.featureSwitches === null
						? EMPTY_FEATURE_SWITCH_OVERRIDES
						: {
								...(update.featureTier === undefined
									? current.featureSwitches
									: EMPTY_FEATURE_SWITCH_OVERRIDES),
								...update.featureSwitches,
							},
			excludedLorePatterns:
				update.excludedLorePatterns !== undefined
					? update.excludedLorePatterns
					: current.excludedLorePatterns,
			batchMaxFloors:
				update.batchMaxFloors !== undefined
					? update.batchMaxFloors
					: current.batchMaxFloors,
		};
		const updatedAt = new Date().toISOString();
		this.db
			.prepare(
				`INSERT INTO story_settings (story_id, card_name, character_prompt, persona, template_id, model, budget_tokens, structured_output, temperature, max_tokens, reasoning, turn_mode, max_read_rounds, deep_max_tool_calls, deep_timeout_ms, deep_context_token_limit, deep_recent_tool_steps, viewpoint, director_config, history_block_policy, context_layout, scene_log_enabled, gap_plan_seconds, image_config, plugin_overrides, world_model, director_organization, import_mode, blueprint_spoilers, feature_tier, feature_switches, excluded_lore_patterns, batch_max_floors, updated_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(story_id) DO UPDATE SET
					card_name = excluded.card_name,
					character_prompt = excluded.character_prompt,
					persona = excluded.persona,
					template_id = excluded.template_id,
					model = excluded.model,
					budget_tokens = excluded.budget_tokens,
					structured_output = excluded.structured_output,
					temperature = excluded.temperature,
					max_tokens = excluded.max_tokens,
					reasoning = excluded.reasoning,
					turn_mode = excluded.turn_mode,
					max_read_rounds = excluded.max_read_rounds,
					deep_max_tool_calls = excluded.deep_max_tool_calls,
					deep_timeout_ms = excluded.deep_timeout_ms,
					deep_context_token_limit = excluded.deep_context_token_limit,
					deep_recent_tool_steps = excluded.deep_recent_tool_steps,
					viewpoint = excluded.viewpoint,
					director_config = excluded.director_config,
					history_block_policy = excluded.history_block_policy,
					context_layout = excluded.context_layout,
					scene_log_enabled = excluded.scene_log_enabled,
					gap_plan_seconds = excluded.gap_plan_seconds,
					image_config = excluded.image_config,
					plugin_overrides = excluded.plugin_overrides,
					world_model = excluded.world_model,
					director_organization = excluded.director_organization,
					import_mode = excluded.import_mode,
					blueprint_spoilers = excluded.blueprint_spoilers,
					feature_tier = excluded.feature_tier,
					feature_switches = excluded.feature_switches,
					excluded_lore_patterns = excluded.excluded_lore_patterns,
					batch_max_floors = excluded.batch_max_floors,
					updated_at = excluded.updated_at`,
			)
			.run(
				storyId,
				next.cardName,
				next.characterPrompt,
				next.persona,
				next.templateId,
				next.model,
				next.budgetTokens,
				next.structuredOutput,
				next.temperature,
				next.maxTokens,
				next.reasoning,
				next.turnMode,
				next.maxReadRounds,
				next.deepMaxToolCalls,
				next.deepTimeoutMs,
				next.deepContextTokenLimit,
				next.deepRecentToolSteps,
				next.viewpoint,
				serializeDirectorConfig(next.directorConfig),
				serializeHistoryBlockPolicy(next.historyBlockPolicy),
				next.contextLayout,
				next.sceneLogEnabled ? 1 : 0,
				next.gapPlanSeconds,
				next.imageConfig === null
					? null
					: serializeJsonValue(next.imageConfig, "故事设置的 imageConfig"),
				serializeJsonValue(
					parseStoryPluginOverrides(next.pluginOverrides),
					"故事设置的 pluginOverrides",
				),
				next.worldModel,
				next.directorOrganization,
				next.importMode,
				next.blueprintSpoilers,
				next.featureTier,
				serializeJsonValue(
					assertFeatureSwitchOverrides(
						next.featureSwitches,
						"故事设置的 featureSwitches",
					),
					"故事设置的 featureSwitches",
				),
				serializeJsonValue(
					[...next.excludedLorePatterns],
					"故事设置的 excludedLorePatterns",
				),
				next.batchMaxFloors,
				updatedAt,
			);
		if (next.importMode !== current.importMode)
			this.deps.cross.clearContextPacks(storyId);
		bumpStoryRevisionByDb(this.db, storyId, WRITING_REVISION_KV_KEY, updatedAt);
		const saved = this.getStorySettings(storyId);
		if (saved.updatedAt !== updatedAt)
			throw new Error(`故事设置写入后读取失败：${storyId}`);
		return saved;
	}

	createContextTemplate(
		input: CreateContextTemplateInput,
	): ContextTemplateRecord {
		return createContextTemplate(this.db, input);
	}

	getContextTemplate(id: string): ContextTemplateRecord | null {
		return getContextTemplate(this.db, id);
	}

	listContextTemplates(): ContextTemplateRecord[] {
		return listContextTemplates(this.db);
	}

	updateContextTemplate(
		id: string,
		update: UpdateContextTemplateInput,
	): ContextTemplateRecord {
		return updateContextTemplate(this.db, id, update);
	}

	/** 仍被故事设置引用的模板不能删除，否则运行时会找不到模板。 */
	deleteContextTemplate(id: string): void {
		deleteContextTemplate(this.db, id);
	}

	/** 返回引用该模板的第一个故事 id；没有引用时返回 null。 */
	findStoryUsingContextTemplate(id: string): string | null {
		return findStoryUsingContextTemplate(this.db, id);
	}

	/** 故事级的小配置：写作选项、卡的固定版本、提前备好的结果等。 */
	getStoryValue(storyId: string, key: string): JsonValue | null {
		return getStoryValue(this.db, storyId, key);
	}

	setStoryValue(storyId: string, key: string, value: JsonValue | null): void {
		setStoryValue(this.db, storyId, key, value);
	}

	/** 读取故事非树写操作修订号（edit_revision，独立于 head_revision）。 */
	getEditRevision(storyId: string): number {
		assertNonEmptyString(storyId, "故事 id");
		const row = this.db
			.prepare("SELECT edit_revision FROM stories WHERE id = ?")
			.get(storyId) as { readonly edit_revision: number } | undefined;
		if (row === undefined) {
			throw new Error(`故事不存在：${storyId}`);
		}
		return row.edit_revision;
	}

	/** 原子校验可选 expectedEditRevision 并递增 stories.edit_revision（不改动 head_revision）。 */
	bumpEditRevision(storyId: string, expectedEditRevision?: number): number {
		assertNonEmptyString(storyId, "故事 id");
		if (expectedEditRevision !== undefined) {
			if (!Number.isInteger(expectedEditRevision) || expectedEditRevision < 0) {
				throw new Error("expectedEditRevision 必须是非负整数");
			}
			const info = this.db
				.prepare(
					"UPDATE stories SET edit_revision = edit_revision + 1 WHERE id = ? AND edit_revision = ?",
				)
				.run(storyId, expectedEditRevision);
			if (info.changes !== 1) {
				const row = this.db
					.prepare(
						"SELECT head_node_id, edit_revision FROM stories WHERE id = ?",
					)
					.get(storyId) as
					| {
							readonly head_node_id: string | null;
							readonly edit_revision: number;
					  }
					| undefined;
				if (row === undefined) {
					throw new Error(`故事不存在：${storyId}`);
				}
				throw new CasConflictError(
					{
						code: "CAS_CONFLICT",
						storyId,
						actualHeadId: row.head_node_id,
						expectedRevision: expectedEditRevision,
						actualRevision: row.edit_revision,
					},
					`故事 ${storyId} 的 editRevision 发生并发冲突：期望 ${expectedEditRevision}，实际 ${row.edit_revision}`,
				);
			}
			return expectedEditRevision + 1;
		}
		const info = this.db
			.prepare(
				"UPDATE stories SET edit_revision = edit_revision + 1 WHERE id = ?",
			)
			.run(storyId);
		if (info.changes !== 1) {
			throw new Error(`故事不存在：${storyId}`);
		}
		return this.getEditRevision(storyId);
	}

	/** 宿主级全局键值（如全局插件默认开关），统一随 SQLite 主库持久化与备份。 */
	getAppValue(key: string): JsonValue | null {
		return getAppValue(this.db, key);
	}

	setAppValue(key: string, value: JsonValue | null): void {
		setAppValue(this.db, key, value);
	}
}
