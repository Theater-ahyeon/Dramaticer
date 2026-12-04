import {
	type BackgroundJobPlugin,
	createBackgroundJobPlugins,
} from "../background/job-plugins.js";
import { PLAN_PREPARE_JOB_KIND } from "../background/plan-prepare.js";
import { PLAN_REVIEW_JOB_KIND } from "../background/plan-review.js";
import type {
	BackgroundJobRegistry,
	BackgroundJobType,
} from "../background/types.js";
import type { HistoryBlockPolicy } from "../blocks/history.js";
import type {
	ContextSlotContent,
	ContextSlotProvider,
	ContextSlotProviders,
} from "../context/assembler.js";
import type { TransportRewriter } from "../domain/compiled-turn.js";
import {
	CORE_BUS_SERVICES,
	type CordisPluginDescriptor,
	type ResolvedStoryPluginSet,
} from "../domain/extensions.js";
import {
	type FloorRendererWritePolicy,
	type HostExtensions,
	emptyHostExtensions,
} from "../domain/host-extensions.js";
import type { LlmClient } from "../domain/llm.js";
import { SCENE_LOG_JOB_KIND } from "../domain/scene-log.js";
import { SCENE_ARCHIVE_JOB_KIND } from "../domain/scene-records.js";
import { IMAGE_ORGANIZER_JOB_KIND } from "../images/organizer.js";
import { VISUAL_PROFILE_JOB_KIND } from "../images/profiles.js";
import {
	ILLUSTRATE_JOB_KIND,
	type IllustrateHandlerOptions,
} from "../images/queue.js";
import { MEMORY_REVISION_JOB_KIND } from "../ledger/revision.js";
import { SETTLE_JOB_KIND } from "../ledger/settle.js";
import { USER_WILL_JOB_KIND } from "../ledger/user-will.js";
import type { EmbeddingClient } from "../llm/embeddings.js";
import type { RerankClient } from "../llm/rerank.js";
import { COMPRESSION_JOB_KIND } from "../memory/compression.js";
import { EMBEDDINGS_JOB_KIND } from "../memory/embed.js";
import { IMPORT_KIND_JOB_KIND } from "../memory/import-kind-suggest.js";
import { LORE_PREFILTER_JOB_KIND } from "../memory/lore-prefilter.js";
import { NOTEBOOK_INIT_JOB_KIND } from "../memory/notebook.js";
import { NPC_AGENDA_JOB_KIND } from "../memory/npc-agenda.js";
import { ROLLING_ARCHIVE_JOB_KIND } from "../memory/rolling-archive.js";
import { SCENE_JOB_KIND } from "../memory/scene.js";
import { BLOCK_TYPE_PLUGINS } from "../plugins/block-types.js";
import type { PluginDefinition, PluginKernel } from "../plugins/contracts.js";
import { createDeclarativeFloorRendererPlugin } from "../plugins/floor-renderers.js";
import { LiteKernel } from "../plugins/lite-kernel.js";
import { readStoryFloorRenderers } from "../sandbox/index.js";
import {
	readStagedWorldAxioms,
	readStoryPluginScopeState,
} from "../settings/story-plugins.js";
import type { StoryStore } from "../store/story-store.js";
import { createTokenEstimator } from "../tokens.js";
import {
	HISTORY_READ_TOOL_PLUGIN,
	LEDGER_READ_TOOL_PLUGIN,
	LORE_LOOKUP_TOOL_PLUGIN,
	MEMORY_SEARCH_TOOL_PLUGIN,
	NOTE_READ_TOOL_PLUGIN,
	STATE_GET_TOOL_PLUGIN,
	TOOL_PLUGINS,
} from "../tools/tool-plugins.js";
import type { WorldModelKind } from "../world-model/types.js";
import { collectSlotProviders } from "./builtin-plugins.js";
import {
	BLUEPRINT_SLOT_PLUGIN,
	CANON_WINDOW_SLOT_PLUGIN,
	CHARACTER_SLOT_PLUGIN,
	HISTORY_SLOT_PLUGIN,
	LORE_CONSTANT_SLOT_PLUGIN,
	LORE_DYNAMIC_SLOT_PLUGIN,
	LORE_SLOT_PLUGIN,
	MEMORY_SLOT_PLUGIN,
	PAGES_SLOT_PLUGIN,
	PERSONA_SLOT_PLUGIN,
	PROFILE_SLOT_PLUGIN,
	REUNION_SLOT_PLUGIN,
	SCENE_CARD_SLOT_PLUGIN,
	SCENE_SLOT_PLUGIN,
	SITUATION_SLOT_PLUGIN,
	SLOT_PLUGINS,
	STATE_SLOT_PLUGIN,
	SUMMARY_SLOT_PLUGIN,
	USER_WILL_SLOT_PLUGIN,
	WORLD_INDEX_SLOT_PLUGIN,
} from "./slot-plugins.js";

export interface StoryPluginAssemblerOptions {
	readonly store: StoryStore;
	readonly storyId: string;
	readonly characterPrompt: string | null;
	readonly persona?: string | null;
	readonly embedder?: EmbeddingClient | null;
	readonly reranker?: RerankClient | null;
	readonly historyBlockPolicy?: HistoryBlockPolicy;
	readonly worldModel?: WorldModelKind;
	readonly plannerClient?: LlmClient | null;
	readonly illustrate?: IllustrateHandlerOptions | null;
	readonly extensions?: HostExtensions<StoryStore>;
	readonly globalDefaults?: Readonly<Record<string, boolean>>;
}

export interface AssembledFloorRendererFailure {
	readonly renderer: string;
	readonly error: string;
}

/** 故事级隔离装配产物（§1.4.1）；每个故事独占内核、槽位、后台注册表、写域守卫与回收句柄。 */
export interface StoryAssembledScope {
	readonly storyId: string;
	readonly scopeRevision: number;
	readonly resolved: Extract<ResolvedStoryPluginSet, { readonly ok: true }>;
	readonly activePluginIds: ReadonlySet<string>;
	readonly kernel: PluginKernel;
	readonly providers: ContextSlotProviders;
	readonly backgroundRegistry: BackgroundJobRegistry;
	readonly transportRewriter: TransportRewriter | null;
	readonly rendererLoadFailures: readonly AssembledFloorRendererFailure[];
	isPluginEnabled(pluginId: string): boolean;
	getWritePolicy(rendererId: string): FloorRendererWritePolicy | null;
	dispose(): Promise<void>;
}

const ALWAYS_ON_SLOTS: ReadonlySet<string> = new Set([
	CHARACTER_SLOT_PLUGIN,
	PERSONA_SLOT_PLUGIN,
	HISTORY_SLOT_PLUGIN,
	CANON_WINDOW_SLOT_PLUGIN,
]);

const ALWAYS_ON_READ_TOOLS: ReadonlySet<string> = new Set([
	STATE_GET_TOOL_PLUGIN,
	LEDGER_READ_TOOL_PLUGIN,
	HISTORY_READ_TOOL_PLUGIN,
	NOTE_READ_TOOL_PLUGIN,
]);

const ALWAYS_ON_JOBS: ReadonlySet<string> = new Set([
	ROLLING_ARCHIVE_JOB_KIND,
	IMPORT_KIND_JOB_KIND,
	EMBEDDINGS_JOB_KIND,
]);

const WORLD_CODEX_SLOTS: ReadonlySet<string> = new Set([
	WORLD_INDEX_SLOT_PLUGIN,
	PAGES_SLOT_PLUGIN,
	PROFILE_SLOT_PLUGIN,
	REUNION_SLOT_PLUGIN,
	STATE_SLOT_PLUGIN,
]);

const ST_WORLDBOOK_SLOTS: ReadonlySet<string> = new Set([
	LORE_SLOT_PLUGIN,
	LORE_CONSTANT_SLOT_PLUGIN,
	LORE_DYNAMIC_SLOT_PLUGIN,
]);

const MEMORY_SCENE_SLOTS: ReadonlySet<string> = new Set([
	SUMMARY_SLOT_PLUGIN,
	MEMORY_SLOT_PLUGIN,
	SITUATION_SLOT_PLUGIN,
	SCENE_SLOT_PLUGIN,
]);

const LIVING_WORLD_SLOTS: ReadonlySet<string> = new Set([
	SCENE_CARD_SLOT_PLUGIN,
	BLUEPRINT_SLOT_PLUGIN,
]);

const MEMORY_SCENE_JOBS: ReadonlySet<string> = new Set([
	"events",
	"summary",
	COMPRESSION_JOB_KIND,
	SETTLE_JOB_KIND,
	SCENE_JOB_KIND,
	MEMORY_REVISION_JOB_KIND,
	"gap_pass",
	SCENE_LOG_JOB_KIND,
	SCENE_ARCHIVE_JOB_KIND,
]);

const LIVING_WORLD_JOBS: ReadonlySet<string> = new Set([
	NPC_AGENDA_JOB_KIND,
	"opening",
	"opening_candidates",
	"director_plan",
	"chapter_plan",
	"blueprint_suggestion",
	"candidate_actions",
]);

const VISUAL_STAGE_JOBS: ReadonlySet<string> = new Set([
	VISUAL_PROFILE_JOB_KIND,
	IMAGE_ORGANIZER_JOB_KIND,
	ILLUSTRATE_JOB_KIND,
]);

function isSlotPluginActive(
	slotPluginName: string,
	enabled: ReadonlySet<string>,
): boolean {
	if (ALWAYS_ON_SLOTS.has(slotPluginName)) return true;
	if (WORLD_CODEX_SLOTS.has(slotPluginName)) {
		return enabled.has("native.world-codex");
	}
	if (ST_WORLDBOOK_SLOTS.has(slotPluginName)) {
		return enabled.has("compat.st-worldbook");
	}
	if (MEMORY_SCENE_SLOTS.has(slotPluginName)) {
		return enabled.has("native.memory-scene");
	}
	if (LIVING_WORLD_SLOTS.has(slotPluginName)) {
		return enabled.has("native.living-world");
	}
	if (slotPluginName === USER_WILL_SLOT_PLUGIN) {
		return enabled.has("native.narrative-craft");
	}
	return true;
}

function isToolPluginActive(
	toolPluginName: string,
	enabled: ReadonlySet<string>,
): boolean {
	if (ALWAYS_ON_READ_TOOLS.has(toolPluginName)) return true;
	if (toolPluginName === LORE_LOOKUP_TOOL_PLUGIN) {
		return (
			enabled.has("native.world-codex") || enabled.has("compat.st-worldbook")
		);
	}
	if (toolPluginName === MEMORY_SEARCH_TOOL_PLUGIN) {
		return enabled.has("native.memory-scene");
	}
	return enabled.has("native.narrative-craft");
}

function isBackgroundJobActive(
	jobKind: string,
	enabled: ReadonlySet<string>,
): boolean {
	if (ALWAYS_ON_JOBS.has(jobKind)) return true;
	if (jobKind === NOTEBOOK_INIT_JOB_KIND) {
		return enabled.has("native.world-codex");
	}
	if (jobKind === LORE_PREFILTER_JOB_KIND) {
		return enabled.has("compat.st-worldbook");
	}
	if (MEMORY_SCENE_JOBS.has(jobKind)) {
		return enabled.has("native.memory-scene");
	}
	if (jobKind === USER_WILL_JOB_KIND) {
		return enabled.has("native.narrative-craft");
	}
	if (LIVING_WORLD_JOBS.has(jobKind)) {
		return enabled.has("native.living-world");
	}
	if (jobKind === PLAN_PREPARE_JOB_KIND || jobKind === PLAN_REVIEW_JOB_KIND) {
		return (
			enabled.has("native.plan-mode") || enabled.has("native.narrative-craft")
		);
	}
	if (VISUAL_STAGE_JOBS.has(jobKind)) {
		return enabled.has("native.visual-stage");
	}
	return true;
}

function createStagedAxiomsSlotPlugin(
	store: StoryStore,
	storyId: string,
): PluginDefinition {
	const estimator = createTokenEstimator();
	return {
		name: "slot.world-codex-axioms",
		apply(context) {
			const provider: ContextSlotProvider = {
				packKey: "world_codex_axioms",
				provide(request): ContextSlotContent | null {
					if (request.storyId !== storyId) return null;
					const axioms = readStagedWorldAxioms(store, request.storyId);
					if (axioms.length === 0) return null;
					const lines = axioms.map(
						(axiom) => `【世界设定·${axiom.title}】${axiom.content}`,
					);
					const text = `世界公理与设定：\n${lines.join("\n")}`;
					return {
						messages: [{ role: "system", content: text }],
						source: `world_codex:暂存公理 ${axioms.length} 条`,
						items: axioms.map((axiom, index) => ({
							label: axiom.title,
							tokens: estimator(lines[index] ?? axiom.content),
							source: {
								kind: "segment",
								segmentId: "lore_constant",
							},
						})),
					};
				},
			};
			context.slot("lore_constant", provider);
		},
	};
}

/**
 * Cordis 故事作用域装配器（§1.4.1）：
 * 将原本全局共享的槽位、后台任务、渲染器提供者与写域守卫下沉至单故事独立 `LiteKernel` 实例并支持 `dispose()`。
 */
export class StoryPluginAssembler {
	async assemble(
		options: StoryPluginAssemblerOptions,
	): Promise<StoryAssembledScope> {
		const { store, storyId } = options;
		const extensions = options.extensions ?? emptyHostExtensions<StoryStore>();
		const scopeState = readStoryPluginScopeState(
			store,
			storyId,
			options.globalDefaults ?? {},
		);
		if (!scopeState.resolved.ok) {
			const first =
				scopeState.resolved.conflicts[0]?.message ?? "故事插件配置存在冲突";
			throw new Error(first);
		}
		const resolved = scopeState.resolved;
		const activePluginIds = new Set<string>(resolved.enabledIds);

		const kernel = new LiteKernel();
		try {
			for (const blockPlugin of BLOCK_TYPE_PLUGINS) {
				kernel.installSync(blockPlugin);
			}
			for (const toolPlugin of TOOL_PLUGINS) {
				if (isToolPluginActive(toolPlugin.name, activePluginIds)) {
					kernel.installSync(toolPlugin);
				}
			}

			const jobPlugins: readonly BackgroundJobPlugin[] =
				createBackgroundJobPlugins({
					embedder: options.embedder ?? null,
					plannerClient: options.plannerClient ?? null,
					illustrate: options.illustrate ?? null,
				});
			for (const jobPlugin of jobPlugins) {
				if (isBackgroundJobActive(jobPlugin.kind, activePluginIds)) {
					kernel.installSync(jobPlugin);
				}
			}

			const slotConfigs: Record<string, unknown> = {
				[CHARACTER_SLOT_PLUGIN]: { prompt: options.characterPrompt },
				[PERSONA_SLOT_PLUGIN]: {
					persona: options.persona ?? null,
					store,
				},
				[HISTORY_SLOT_PLUGIN]: {
					store,
					policy: options.historyBlockPolicy,
				},
				[STATE_SLOT_PLUGIN]: {
					store,
					worldModel: options.worldModel,
				},
				[SITUATION_SLOT_PLUGIN]: { store },
				[WORLD_INDEX_SLOT_PLUGIN]: { store },
				[PAGES_SLOT_PLUGIN]: { store },
				[CANON_WINDOW_SLOT_PLUGIN]: { store },
				[SUMMARY_SLOT_PLUGIN]: { store },
				[MEMORY_SLOT_PLUGIN]: {
					store,
					embedder: options.embedder ?? null,
					reranker: options.reranker ?? null,
				},
				[LORE_SLOT_PLUGIN]: { store },
				[LORE_CONSTANT_SLOT_PLUGIN]: { store },
				[LORE_DYNAMIC_SLOT_PLUGIN]: { store },
				[SCENE_SLOT_PLUGIN]: { store },
				[PROFILE_SLOT_PLUGIN]: { store },
				[REUNION_SLOT_PLUGIN]: { store },
				[SCENE_CARD_SLOT_PLUGIN]: { store },
				[BLUEPRINT_SLOT_PLUGIN]: { store },
				[USER_WILL_SLOT_PLUGIN]: { store },
			};
			for (const slotPlugin of SLOT_PLUGINS) {
				if (!isSlotPluginActive(slotPlugin.name, activePluginIds)) continue;
				const status = await kernel.load(
					slotPlugin,
					slotConfigs[slotPlugin.name],
				);
				if (status.state !== "active") {
					throw new Error(
						`故事插件装配槽位 ${slotPlugin.name} 失败：${status.reason ?? "未激活"}`,
					);
				}
			}
			if (
				activePluginIds.has("native.world-codex") &&
				!activePluginIds.has("compat.st-worldbook")
			) {
				const stagedAxioms = readStagedWorldAxioms(store, storyId);
				if (stagedAxioms.length > 0) {
					const status = await kernel.load(
						createStagedAxiomsSlotPlugin(store, storyId),
					);
					if (status.state !== "active") {
						throw new Error(
							`原生世界公理槽位装配失败：${status.reason ?? "未激活"}`,
						);
					}
				}
			}

			// 声明式与宿主楼层渲染器：st-card-ui 严格受 compat.st-card-sandbox 门控。
			const rendererLoadFailures: AssembledFloorRendererFailure[] = [];
			const storedRenderers = activePluginIds.has("native.stage-panel")
				? readStoryFloorRenderers(store, storyId).filter(
						(entry) => entry.enabled,
					)
				: [];
			const declarativePolicies = new Map<string, FloorRendererWritePolicy>();
			for (const entry of storedRenderers) {
				const status = await kernel.load(
					createDeclarativeFloorRendererPlugin(entry.definition),
				);
				if (status.state !== "active") {
					rendererLoadFailures.push({
						renderer: entry.id,
						error: status.reason ?? "渲染器没有激活",
					});
				} else {
					const prefixes = entry.definition.payload.allowedStatePrefixes;
					declarativePolicies.set(entry.id, {
						permissions: entry.definition.payload.permissions,
						...(prefixes === undefined
							? {}
							: { allowedStatePrefixes: prefixes }),
					});
				}
			}

			const cardSandboxEnabled = activePluginIds.has("compat.st-card-sandbox");
			for (const provider of extensions.floorRenderers.providers) {
				if (provider.id === "st-card-ui" && !cardSandboxEnabled) {
					continue;
				}
				const extRenderer = provider.createFloorRenderer(store, storyId);
				if (extRenderer === null) continue;
				const status = await kernel.load({
					name: extRenderer.plugin,
					apply(context) {
						context.floorRenderer(extRenderer.definition);
					},
				});
				if (status.state !== "active") {
					rendererLoadFailures.push({
						renderer: extRenderer.definition.id,
						error: status.reason ?? "渲染器没有激活",
					});
				}
			}

			const backgroundRegistry = new Map<string, BackgroundJobType>();
			for (const job of kernel.backgroundJobs()) {
				backgroundRegistry.set(job.kind, job.type);
			}

			const providers = collectSlotProviders(kernel);
			const transportRewriter =
				kernel.service<TransportRewriter>(
					CORE_BUS_SERVICES.TRANSPORT_REWRITER,
				) ?? null;

			return {
				storyId,
				scopeRevision: scopeState.scopeRevision,
				resolved,
				activePluginIds,
				kernel,
				providers,
				backgroundRegistry,
				transportRewriter,
				rendererLoadFailures,
				isPluginEnabled(pluginId: string): boolean {
					return activePluginIds.has(pluginId);
				},
				getWritePolicy(rendererId: string): FloorRendererWritePolicy | null {
					const declarative = declarativePolicies.get(rendererId);
					if (declarative !== undefined) return declarative;
					if (!cardSandboxEnabled) {
						const stProvider = extensions.floorRenderers.providers.find(
							(provider) => provider.id === "st-card-ui",
						);
						if (stProvider?.ownsRendererId(rendererId)) {
							return null;
						}
					}
					return extensions.floorRenderers.getWritePolicy(
						store,
						storyId,
						rendererId,
					);
				},
				async dispose(): Promise<void> {
					await kernel.dispose();
				},
			};
		} catch (error) {
			await kernel.dispose();
			throw error;
		}
	}
}

export type { CordisPluginDescriptor };
