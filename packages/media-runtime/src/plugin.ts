import {
	type BackgroundJobPlugin,
	type HostExtensions,
	type JsonObject,
	type StoryExtensionPluginFactory,
	type StoryStore,
	backgroundJobPlugin,
} from "@dramaticer/core";
import { IMAGE_ORGANIZER_JOB_KIND } from "@dramaticer/protocol";
import type { MediaGenerationPort } from "@dramaticer/visual-stage";
import type { ImageClientFactory } from "./client.js";
import { type ImagesConfig, emptyImagesConfig } from "./config.js";
import { assertImageConfig } from "./domain-config.js";
import {
	createImageOrganizerHandler,
	imageOrganizerNeedsRun,
} from "./organizer.js";
import {
	VISUAL_STAGE_PACK_SECTION_ID,
	createVisualStageStoryPackSectionCodec,
} from "./pack-codec.js";
import {
	VISUAL_PROFILE_JOB_KIND,
	createVisualProfileHandler,
	visualProfileNeedsRun,
} from "./profiles.js";
import {
	ILLUSTRATE_JOB_KIND,
	createIllustrateHandler,
	illustrateNeedsRun,
} from "./queue.js";
import {
	STAGE_BACKGROUND_JOB_KIND,
	createStageBackgroundJobHandler,
	stageBackgroundNeedsRun,
} from "./stage-background-job.js";
import {
	ILLUSTRATE_TOOL,
	ILLUSTRATE_TOOL_NAME,
	type IllustrateTurnOptions,
	applyIllustrateCalls,
	resolveIllustrateTool,
} from "./tool.js";
import { VISUAL_STAGE_PLUGIN_ID } from "./types.js";
import { visualStageStore } from "./visual-stage-store.js";

export {
	VISUAL_STAGE_PACK_SECTION_ID,
	VISUAL_STAGE_PLUGIN_ID,
	createVisualStageStoryPackSectionCodec,
};

export interface VisualStagePluginOptions {
	readonly imagesConfig?: ImagesConfig;
	readonly mediaDir?: string;
	readonly createImageClient?: ImageClientFactory;
	readonly mediaPort?: MediaGenerationPort;
	readonly illustrateOverride?: IllustrateTurnOptions | null;
}

function resolveTurnIllustrateOptions(
	store: StoryStore,
	storyId: string,
	options: VisualStagePluginOptions,
): IllustrateTurnOptions {
	if (
		options.illustrateOverride !== undefined &&
		options.illustrateOverride !== null
	) {
		return options.illustrateOverride;
	}
	const raw = store.getStorySettings(storyId).imageConfig as Record<
		string,
		unknown
	> | null;
	const workflowId =
		typeof raw?.workflowId === "string" ? raw.workflowId.trim() : "";
	const workflow =
		workflowId.length === 0
			? null
			: visualStageStore(store.extensionDb).getImageWorkflow(workflowId);
	const imagesConfig = options.imagesConfig ?? emptyImagesConfig();
	const providerConfigured =
		workflow !== null && imagesConfig.providers.has(workflow.provider);
	return {
		mode:
			raw?.mode === "auto" || raw?.mode === "manual" || raw?.mode === "off"
				? raw.mode
				: "off",
		workflowId,
		maxPerFloor: typeof raw?.maxPerFloor === "number" ? raw.maxPerFloor : 1,
		minFloorsBetween:
			typeof raw?.minFloorsBetween === "number" ? raw.minFloorsBetween : 3,
		providerConfigured,
	};
}

/** 构造 `native.visual-stage` 故事作用域插件工厂（工具 + 提交钩子 + 3 个后台任务）。 */
export function createVisualStageStoryPluginFactory(
	options: VisualStagePluginOptions = {},
): StoryExtensionPluginFactory<StoryStore> {
	const imagesConfig = options.imagesConfig ?? emptyImagesConfig();
	const mediaDir = options.mediaDir ?? "images";

	return {
		pluginId: VISUAL_STAGE_PLUGIN_ID,
		apply(context) {
			const store = context.store;
			const illustrateOptions = resolveTurnIllustrateOptions(
				store,
				context.storyId,
				options,
			);
			const toolSpec = resolveIllustrateTool(
				store,
				context.storyId,
				illustrateOptions,
			);
			if (toolSpec.disabledReason === undefined) {
				context.registerTool(toolSpec, () => "已登记，后台会处理。", [
					"fast",
					"deep",
				]);
			} else {
				context.registerDisabledTool?.(toolSpec, ["fast", "deep"]);
			}

			context.registerTurnCommitHook({
				pluginId: VISUAL_STAGE_PLUGIN_ID,
				onFloorCommit(input) {
					const calls = (input.toolCalls ?? []).filter(
						(call) => call.name === ILLUSTRATE_TOOL_NAME,
					);
					if (calls.length === 0) return;
					if (input.writesLedger === false) {
						const reason = "本回合不写入楼层，不能登记 illustrate";
						return {
							handledToolNames: [ILLUSTRATE_TOOL_NAME],
							toolTraces: calls.map(() => ({
								name: ILLUSTRATE_TOOL_NAME,
								ok: false,
								error: reason,
								permission: "side_effect" as const,
							})),
							images: { accepted: 0, rejected: calls.map(() => reason) },
						};
					}
					const result = applyIllustrateCalls({
						ports: input.ports,
						store,
						storyId: input.storyId,
						nodeId: input.assistantNodeId,
						calls,
						options: illustrateOptions,
					});
					return {
						handledToolNames: [ILLUSTRATE_TOOL_NAME],
						toolTraces: result.calls.map((c) => ({
							...c,
							permission: "side_effect" as const,
						})),
						images: {
							accepted: result.accepted,
							rejected: result.rejected,
						},
					};
				},
			});

			context.registerBackgroundJob(VISUAL_PROFILE_JOB_KIND, {
				handler: createVisualProfileHandler(),
				enqueue: "story",
				tier: "gap",
				needsRun: visualProfileNeedsRun,
			});
			context.registerBackgroundJob(IMAGE_ORGANIZER_JOB_KIND, {
				handler: createImageOrganizerHandler(),
				enqueue: "story",
				tier: "gap",
				needsRun: imageOrganizerNeedsRun,
			});
			context.registerBackgroundJob(ILLUSTRATE_JOB_KIND, {
				handler: createIllustrateHandler({
					config: imagesConfig,
					mediaDir,
					...(options.createImageClient === undefined
						? {}
						: { createClient: options.createImageClient }),
				}),
				enqueue: "story",
				tier: "gap",
				needsRun: illustrateNeedsRun,
			});
			context.registerBackgroundJob(STAGE_BACKGROUND_JOB_KIND, {
				handler: createStageBackgroundJobHandler({
					config: imagesConfig,
					mediaDir,
					...(options.createImageClient === undefined
						? {}
						: { createClient: options.createImageClient }),
				}),
				enqueue: "story",
				tier: "gap",
				budgetCategory: "exempt_illustration",
				needsRun: stageBackgroundNeedsRun,
			});
		},
	};
}

export function createVisualStageBackgroundPlugins(
	options: VisualStagePluginOptions = {},
): readonly BackgroundJobPlugin[] {
	const imagesConfig = options.imagesConfig ?? emptyImagesConfig();
	const mediaDir = options.mediaDir ?? "images";
	return [
		backgroundJobPlugin("background.visual-profile", VISUAL_PROFILE_JOB_KIND, {
			handler: createVisualProfileHandler(),
			enqueue: "story",
			tier: "gap",
			needsRun: visualProfileNeedsRun,
		}),
		backgroundJobPlugin(
			"background.image-organizer",
			IMAGE_ORGANIZER_JOB_KIND,
			{
				handler: createImageOrganizerHandler(),
				enqueue: "story",
				tier: "gap",
				needsRun: imageOrganizerNeedsRun,
			},
		),
		backgroundJobPlugin("background.illustrate", ILLUSTRATE_JOB_KIND, {
			handler: createIllustrateHandler({
				config: imagesConfig,
				mediaDir,
				...(options.createImageClient === undefined
					? {}
					: { createClient: options.createImageClient }),
				...(options.mediaPort === undefined
					? {}
					: { mediaPort: options.mediaPort }),
			}),
			enqueue: "story",
			tier: "gap",
			needsRun: illustrateNeedsRun,
		}),
		backgroundJobPlugin(
			"background.stage-background",
			STAGE_BACKGROUND_JOB_KIND,
			{
				handler: createStageBackgroundJobHandler({
					config: imagesConfig,
					mediaDir,
					...(options.createImageClient === undefined
						? {}
						: { createClient: options.createImageClient }),
				}),
				enqueue: "story",
				tier: "gap",
				budgetCategory: "exempt_illustration",
				needsRun: stageBackgroundNeedsRun,
			},
		),
	];
}

/** 将 `native.visual-stage` 扩展合并到现有 `HostExtensions` 中（幂等去重）。 */
export function withVisualStageHostExtensions(
	base: HostExtensions<StoryStore>,
	options: VisualStagePluginOptions = {},
): HostExtensions<StoryStore> {
	const existingPlugins = base.storyPlugins ?? [];
	const filteredPlugins = existingPlugins.filter(
		(plugin) => plugin.pluginId !== VISUAL_STAGE_PLUGIN_ID,
	);
	const existingSections = base.storyPackSections ?? [];
	const filteredSections = existingSections.filter(
		(section) => section.sectionId !== VISUAL_STAGE_PACK_SECTION_ID,
	);
	return {
		...base,
		storyPlugins: [
			...filteredPlugins,
			createVisualStageStoryPluginFactory(options),
		],
		storyPackSections: [
			...filteredSections,
			createVisualStageStoryPackSectionCodec(),
		],
		validateImageConfig: (value: unknown, label?: string) =>
			JSON.parse(JSON.stringify(assertImageConfig(value, label))) as JsonObject,
	};
}

export { ILLUSTRATE_TOOL, ILLUSTRATE_TOOL_NAME };
