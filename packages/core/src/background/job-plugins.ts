import { createPromptViewNodeTokenEstimator } from "../blocks/prompt-view-cache.js";
import {
	CANDIDATE_ACTIONS_JOB_KIND,
	createCandidateActionsHandler,
} from "../direction/candidates.js";
import {
	CHAPTER_PLAN_JOB_KIND,
	chapterPlanNeedsRun,
	createChapterPlanHandler,
} from "../direction/chapter-plan.js";
import {
	OPENING_CANDIDATES_JOB_KIND,
	createOpeningCandidatesHandler,
	openingCandidatesNeedRun,
} from "../direction/opening-candidates.js";
import {
	OPENING_JOB_KIND,
	createOpeningHandler,
	openingPackNeedsRun,
} from "../direction/opening.js";
import {
	DIRECTOR_PLAN_JOB_KIND,
	createDirectorPlanHandler,
	directorPlanNeedsRun,
} from "../direction/planner.js";
import {
	BLUEPRINT_SUGGESTION_JOB_KIND,
	blueprintSuggestionNeedsRun,
	createBlueprintSuggestionHandler,
} from "../direction/suggestions.js";
import type { StoryTurnCommitHook } from "../domain/host-extensions.js";
import type { LlmClient } from "../domain/llm.js";
import {
	IMAGE_ORGANIZER_JOB_KIND,
	createImageOrganizerHandler,
	imageOrganizerNeedsRun,
} from "../images/organizer.js";
import {
	VISUAL_PROFILE_JOB_KIND,
	createVisualProfileHandler,
	visualProfileNeedsRun,
} from "../images/profiles.js";
import {
	ILLUSTRATE_JOB_KIND,
	type IllustrateHandlerOptions,
	createIllustrateHandler,
	illustrateNeedsRun,
} from "../images/queue.js";
import {
	MEMORY_REVISION_JOB_KIND,
	createMemoryRevisionHandler,
} from "../ledger/revision.js";
import { SETTLE_JOB_KIND, createSettleHandler } from "../ledger/settle.js";
import {
	USER_WILL_JOB_KIND,
	createUserWillHandler,
} from "../ledger/user-will.js";
import type { EmbeddingClient } from "../llm/embeddings.js";
import {
	COMPRESSION_JOB_KIND,
	createCompressionHandler,
} from "../memory/compression.js";
import {
	EMBEDDINGS_JOB_KIND,
	createEmbeddingsHandler,
} from "../memory/embed.js";
import { createEventExtractionHandler } from "../memory/extract.js";
import {
	IMPORT_KIND_JOB_KIND,
	createImportKindSuggestionHandler,
	importKindSuggestionsNeedRun,
} from "../memory/import-kind-suggest.js";
import {
	OFFSCREEN_TICK_JOB_KIND,
	createOffscreenTickHandler,
} from "../memory/living-world.js";
import {
	LORE_PREFILTER_JOB_KIND,
	createLorePrefilterHandler,
} from "../memory/lore-prefilter.js";
import {
	NOTEBOOK_INIT_JOB_KIND,
	ensureNotebookInit,
	notebookInitNeedsRun,
} from "../memory/notebook.js";
import {
	NPC_AGENDA_JOB_KIND,
	createNpcAgendaHandler,
} from "../memory/npc-agenda.js";
import {
	ROLLING_ARCHIVE_JOB_KIND,
	createRollingArchiveHandler,
	rollingArchiveNeedsRun,
} from "../memory/rolling-archive.js";
import { SCENE_JOB_KIND, createSceneHandler } from "../memory/scene.js";
import { createSummaryHandler } from "../memory/summarize.js";
import type { PluginDefinition } from "../plugins/contracts.js";
import { createStaticKernel } from "../plugins/static-kernel.js";
import type { StoryStore } from "../store/story-store.js";
import { GAP_PASS_JOB_KIND, createGapPassHandler } from "./gap-pass.js";
import {
	PLAN_PREPARE_JOB_KIND,
	createPlanPrepareHandler,
	planPrepareNeedsRun,
} from "./plan-prepare.js";
import {
	PLAN_REVIEW_JOB_KIND,
	createPlanReviewHandler,
	planReviewNeedsRun,
} from "./plan-review.js";
import type { BackgroundJobEntry } from "./registry.js";
import {
	SCENE_ARCHIVE_JOB_KIND,
	createSceneArchiveHandler,
	createSceneArchiveNeedsRun,
} from "./scene-archive-job.js";
import { createSceneLogHandler } from "./scene-log-job.js";
import { SCENE_LOG_JOB_KIND, readSituationParts } from "./scene-log-parse.js";
import type { BackgroundJobRegistry, BackgroundJobType } from "./types.js";

/** 内置后台任务插件：每个插件向内核注册一种任务类型。 */
export interface BackgroundJobPlugin extends PluginDefinition {
	readonly kind: string;
	readonly entry: BackgroundJobEntry;
}

export const EVENTS_JOB_PLUGIN = "background.events";
export const SUMMARY_JOB_PLUGIN = "background.summary";
export const COMPRESSION_JOB_PLUGIN = "background.compression";
export const NPC_AGENDA_JOB_PLUGIN = "background.npc-agenda";
export const LORE_PREFILTER_JOB_PLUGIN = "background.lore-prefilter";
export const IMPORT_KIND_JOB_PLUGIN = "background.import-kind";
export const SETTLE_JOB_PLUGIN = "background.settle";
export const SCENE_JOB_PLUGIN = "background.scene";
export const USER_WILL_JOB_PLUGIN = "background.user-will";
export const MEMORY_REVISION_JOB_PLUGIN = "background.memory-revision";
export const GAP_PASS_JOB_PLUGIN = "background.gap-pass";
export const SCENE_LOG_JOB_PLUGIN = "background.scene-log";
export const SCENE_ARCHIVE_JOB_PLUGIN = "background.scene-archive";
export const ROLLING_ARCHIVE_JOB_PLUGIN = "background.rolling-archive";
export const OPENING_JOB_PLUGIN = "background.opening";
export const OPENING_CANDIDATES_JOB_PLUGIN = "background.opening-candidates";
export const VISUAL_PROFILE_JOB_PLUGIN = "background.visual-profile";
export const IMAGE_ORGANIZER_JOB_PLUGIN = "background.image-organizer";
export const ILLUSTRATE_JOB_PLUGIN = "background.illustrate";
export const DIRECTOR_PLAN_JOB_PLUGIN = "background.director-plan";
export const CHAPTER_PLAN_JOB_PLUGIN = "background.chapter-plan";
export const BLUEPRINT_SUGGESTION_JOB_PLUGIN =
	"background.blueprint-suggestion";
export const CANDIDATE_ACTIONS_JOB_PLUGIN = "background.candidate-actions";
export const OFFSCREEN_TICK_JOB_PLUGIN = "background.offscreen-tick";
export const EMBEDDINGS_JOB_PLUGIN = "background.embeddings";
export const NOTEBOOK_INIT_JOB_PLUGIN = "background.notebook-init";

/** 建立插件定义；入队条件、档位与 needsRun 由内核注册表校验。 */
export function backgroundJobPlugin(
	plugin: string,
	kind: string,
	entry: BackgroundJobEntry,
): BackgroundJobPlugin {
	return {
		name: plugin,
		kind,
		entry,
		apply(context) {
			context.backgroundJob(kind, entry);
		},
	};
}

/** 没有运行环境依赖的内置任务类型。 */
export const BACKGROUND_JOB_PLUGINS: readonly BackgroundJobPlugin[] = [
	backgroundJobPlugin(EVENTS_JOB_PLUGIN, "events", {
		handler: createEventExtractionHandler(),
		tier: "deferred",
	}),
	backgroundJobPlugin(SUMMARY_JOB_PLUGIN, "summary", {
		handler: createSummaryHandler(),
		tier: "deferred",
	}),
	backgroundJobPlugin(COMPRESSION_JOB_PLUGIN, COMPRESSION_JOB_KIND, {
		handler: createCompressionHandler(),
		tier: "deferred",
	}),
	backgroundJobPlugin(NPC_AGENDA_JOB_PLUGIN, NPC_AGENDA_JOB_KIND, {
		handler: createNpcAgendaHandler(),
		tier: "deferred",
	}),
	backgroundJobPlugin(OFFSCREEN_TICK_JOB_PLUGIN, OFFSCREEN_TICK_JOB_KIND, {
		handler: createOffscreenTickHandler(),
		enqueue: "settled",
		tier: "gap",
	}),
	backgroundJobPlugin(LORE_PREFILTER_JOB_PLUGIN, LORE_PREFILTER_JOB_KIND, {
		handler: createLorePrefilterHandler(),
		enqueue: "settled",
		tier: "gap",
	}),
	backgroundJobPlugin(IMPORT_KIND_JOB_PLUGIN, IMPORT_KIND_JOB_KIND, {
		handler: createImportKindSuggestionHandler(),
		enqueue: "story",
		tier: "gap",
		needsRun: importKindSuggestionsNeedRun,
	}),
	backgroundJobPlugin(SETTLE_JOB_PLUGIN, SETTLE_JOB_KIND, {
		handler: createSettleHandler(),
		enqueue: "settled",
	}),
	backgroundJobPlugin(SCENE_JOB_PLUGIN, SCENE_JOB_KIND, {
		handler: createSceneHandler(),
		enqueue: "settled",
	}),
	backgroundJobPlugin(USER_WILL_JOB_PLUGIN, USER_WILL_JOB_KIND, {
		handler: createUserWillHandler(),
		enqueue: "settled",
	}),
	backgroundJobPlugin(MEMORY_REVISION_JOB_PLUGIN, MEMORY_REVISION_JOB_KIND, {
		handler: createMemoryRevisionHandler(),
		enqueue: "settled",
	}),
	backgroundJobPlugin(GAP_PASS_JOB_PLUGIN, GAP_PASS_JOB_KIND, {
		handler: createGapPassHandler(),
		enqueue: "settled",
	}),
	backgroundJobPlugin(SCENE_LOG_JOB_PLUGIN, SCENE_LOG_JOB_KIND, {
		handler: createSceneLogHandler({ parts: readSituationParts }),
		enqueue: "settled",
	}),
	backgroundJobPlugin(SCENE_ARCHIVE_JOB_PLUGIN, SCENE_ARCHIVE_JOB_KIND, {
		handler: createSceneArchiveHandler(),
		enqueue: "story",
		tier: "gap",
		needsRun: createSceneArchiveNeedsRun(),
	}),
	backgroundJobPlugin(ROLLING_ARCHIVE_JOB_PLUGIN, ROLLING_ARCHIVE_JOB_KIND, {
		handler: async (ctx) =>
			createRollingArchiveHandler({
				estimateNodeTokens: createPromptViewNodeTokenEstimator(
					ctx.store,
					ctx.job.storyId,
				),
			})(ctx),
		enqueue: "story",
		tier: "gap",
		needsRun: (store, storyId) =>
			rollingArchiveNeedsRun(store, storyId, {
				estimateNodeTokens: createPromptViewNodeTokenEstimator(store, storyId),
			}),
	}),
	backgroundJobPlugin(NOTEBOOK_INIT_JOB_PLUGIN, NOTEBOOK_INIT_JOB_KIND, {
		handler: ({ store, job }) => {
			ensureNotebookInit(store, job.storyId);
		},
		enqueue: "story",
		tier: "gap",
		needsRun: notebookInitNeedsRun,
	}),
	backgroundJobPlugin(OPENING_JOB_PLUGIN, OPENING_JOB_KIND, {
		handler: createOpeningHandler(),
		enqueue: "story",
		needsRun: openingPackNeedsRun,
	}),
	backgroundJobPlugin(
		OPENING_CANDIDATES_JOB_PLUGIN,
		OPENING_CANDIDATES_JOB_KIND,
		{
			handler: createOpeningCandidatesHandler(),
			enqueue: "story",
			needsRun: openingCandidatesNeedRun,
		},
	),
	backgroundJobPlugin(VISUAL_PROFILE_JOB_PLUGIN, VISUAL_PROFILE_JOB_KIND, {
		handler: createVisualProfileHandler(),
		enqueue: "story",
		tier: "gap",
		needsRun: visualProfileNeedsRun,
	}),
	backgroundJobPlugin(IMAGE_ORGANIZER_JOB_PLUGIN, IMAGE_ORGANIZER_JOB_KIND, {
		handler: createImageOrganizerHandler(),
		enqueue: "story",
		tier: "gap",
		needsRun: imageOrganizerNeedsRun,
	}),
];

export interface BackgroundJobPluginOptions {
	/** 没有 embedding 客户端时不注册向量任务。 */
	readonly embedder?: EmbeddingClient | null;
	/** 规划器专用客户端；不设置时规划任务使用任务上下文里的后台客户端。 */
	readonly plannerClient?: LlmClient | null;
	/** 生图队列；不设置时不注册 illustrate 任务。 */
	readonly illustrate?: IllustrateHandlerOptions | null;
	/** 扩展注册的楼层提交/场景观察钩子。 */
	readonly turnCommitHooks?: readonly StoryTurnCommitHook<StoryStore>[];
}

/** 运行时依赖按选项补齐任务类型；不设置依赖时不注册对应任务。 */
export function createBackgroundJobPlugins(
	options: BackgroundJobPluginOptions = {},
): readonly BackgroundJobPlugin[] {
	const embedder = options.embedder ?? null;
	const plannerClient = options.plannerClient ?? null;
	const plannerClientOption =
		plannerClient === null ? {} : { client: plannerClient };
	const illustrate = options.illustrate ?? null;
	const turnCommitHooks = options.turnCommitHooks;
	const plugins: BackgroundJobPlugin[] = BACKGROUND_JOB_PLUGINS.map(
		(plugin) => {
			if (plugin.name === SCENE_LOG_JOB_PLUGIN) {
				return backgroundJobPlugin(SCENE_LOG_JOB_PLUGIN, SCENE_LOG_JOB_KIND, {
					handler: createSceneLogHandler({
						parts: readSituationParts,
						turnCommitHooks,
					}),
					enqueue: "settled",
				});
			}
			if (plugin.name === SCENE_ARCHIVE_JOB_PLUGIN) {
				return backgroundJobPlugin(
					SCENE_ARCHIVE_JOB_PLUGIN,
					SCENE_ARCHIVE_JOB_KIND,
					{
						handler: createSceneArchiveHandler(),
						...plannerClientOption,
						enqueue: "story",
						tier: "gap",
						needsRun: createSceneArchiveNeedsRun(),
					},
				);
			}
			return plugin;
		},
	);
	if (illustrate !== null) {
		plugins.push(
			backgroundJobPlugin(ILLUSTRATE_JOB_PLUGIN, ILLUSTRATE_JOB_KIND, {
				handler: createIllustrateHandler(illustrate),
				enqueue: "story",
				tier: "gap",
				needsRun: illustrateNeedsRun,
			}),
		);
	}
	plugins.push(
		backgroundJobPlugin(DIRECTOR_PLAN_JOB_PLUGIN, DIRECTOR_PLAN_JOB_KIND, {
			handler: createDirectorPlanHandler(),
			...plannerClientOption,
			enqueue: "story",
			tier: "deferred",
			needsRun: directorPlanNeedsRun,
		}),
		backgroundJobPlugin("job:plan-prepare", PLAN_PREPARE_JOB_KIND, {
			handler: createPlanPrepareHandler(),
			enqueue: "story",
			tier: "gap",
			needsRun: planPrepareNeedsRun,
		}),
		backgroundJobPlugin("job:plan-review", PLAN_REVIEW_JOB_KIND, {
			handler: createPlanReviewHandler(),
			enqueue: "story",
			tier: "gap",
			needsRun: planReviewNeedsRun,
		}),
		backgroundJobPlugin(CHAPTER_PLAN_JOB_PLUGIN, CHAPTER_PLAN_JOB_KIND, {
			handler: createChapterPlanHandler(),
			...plannerClientOption,
			enqueue: "story",
			tier: "deferred",
			needsRun: chapterPlanNeedsRun,
		}),
		backgroundJobPlugin(
			BLUEPRINT_SUGGESTION_JOB_PLUGIN,
			BLUEPRINT_SUGGESTION_JOB_KIND,
			{
				handler: createBlueprintSuggestionHandler(),
				...plannerClientOption,
				enqueue: "story",
				tier: "gap",
				needsRun: blueprintSuggestionNeedsRun,
			},
		),
		backgroundJobPlugin(
			CANDIDATE_ACTIONS_JOB_PLUGIN,
			CANDIDATE_ACTIONS_JOB_KIND,
			{
				handler: createCandidateActionsHandler(),
				...plannerClientOption,
				enqueue: "settled",
				tier: "gap",
			},
		),
	);
	if (embedder !== null) {
		plugins.push(
			backgroundJobPlugin(EMBEDDINGS_JOB_PLUGIN, EMBEDDINGS_JOB_KIND, {
				handler: createEmbeddingsHandler({ embedder }),
			}),
		);
	}
	return plugins;
}

/**
 * 建立任务注册表：每个插件都必须装载成功，缺失的任务类型直接抛错，
 * 不静默降级。
 */
export function createBackgroundJobRegistryFromPlugins(
	plugins: readonly BackgroundJobPlugin[],
): BackgroundJobRegistry {
	const kernel = createStaticKernel(plugins);
	const registry = new Map<string, BackgroundJobType>();
	for (const plugin of plugins) {
		const status = kernel.status(plugin.name);
		if (status.state !== "active") {
			throw new Error(
				`后台任务插件 ${plugin.name} 没有激活：${status.reason ?? "未知原因"}`,
			);
		}
		const type = kernel.backgroundJob(plugin.kind);
		if (type === null) {
			throw new Error(
				`后台任务插件 ${plugin.name} 没有注册类型 ${plugin.kind}`,
			);
		}
		registry.set(plugin.kind, type);
	}
	return registry;
}
