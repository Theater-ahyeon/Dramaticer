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
import type { ContextSlotProviders } from "../context/assembler.js";
import {
	type ContextTemplate,
	DEFAULT_CONTEXT_TEMPLATE_ID,
} from "../context/template.js";
import type { DomainBackgroundJobContext } from "../domain/background.js";
import {
	type CompiledPromptMessage,
	type TransportRewriter,
	createCompiledTurnIR,
} from "../domain/compiled-turn.js";
import type { ContextSlotName } from "../domain/context.js";
import { CORDIS_PLUGIN_CATALOG } from "../domain/cordis-plugins.js";
import {
	CORE_BUS_SERVICES,
	type CordisPluginDescriptor,
	type ResolvedStoryPluginSet,
	resolveSandboxBridgeCapabilities,
} from "../domain/extensions.js";
import {
	type FloorRendererWritePolicy,
	type HostExtensions,
	type StoryAfterTurnHook,
	type StoryBackgroundJobRegistration,
	type StoryDirectionContributor,
	type StorySlotProvider,
	type StoryTransportRewriterContribution,
	type StoryTurnCommitHook,
	type WorldSchemaAndGuard,
	emptyHostExtensions,
} from "../domain/host-extensions.js";
import type { LlmMessage } from "../domain/llm.js";
import type { LlmClient } from "../domain/llm.js";
import { SCENE_LOG_JOB_KIND } from "../domain/scene-log.js";
import { SCENE_ARCHIVE_JOB_KIND } from "../domain/scene-records.js";
import type {
	DeepToolDefinition,
	StoryToolExecutor,
	ToolPhase,
} from "../domain/tools.js";
import type { WorldModelKind } from "../domain/world-model.js";
import { MEMORY_REVISION_JOB_KIND } from "../ledger/revision.js";
import { SETTLE_JOB_KIND } from "../ledger/settle.js";
import { USER_WILL_JOB_KIND } from "../ledger/user-will.js";
import type { EmbeddingClient } from "../llm/embeddings.js";
import type { RerankClient } from "../llm/rerank.js";
import { COMPRESSION_JOB_KIND } from "../memory/compression.js";
import { EMBEDDINGS_JOB_KIND } from "../memory/embed.js";
import { IMPORT_KIND_JOB_KIND } from "../memory/import-kind-suggest.js";
import { OFFSCREEN_TICK_JOB_KIND } from "../memory/living-world.js";
import { NOTEBOOK_INIT_JOB_KIND } from "../memory/notebook.js";
import { ROLLING_ARCHIVE_JOB_KIND } from "../memory/rolling-archive.js";
import { SCENE_JOB_KIND } from "../memory/scene.js";
import { BLOCK_TYPE_PLUGINS } from "../plugins/block-types.js";
import type { PluginKernel } from "../plugins/contracts.js";
import { createDeclarativeFloorRendererPlugin } from "../plugins/floor-renderers.js";
import { LiteKernel } from "../plugins/lite-kernel.js";
import {
	readStoryFloorRenderers,
	readStorySandboxGrantedCapabilities,
} from "../sandbox/index.js";
import { readStoryPluginScopeState } from "../settings/story-plugins.js";
import type { StoryStore } from "../store/story-store.js";
import {
	AUDIT_DRAFT_TOOL_PLUGIN,
	CODEX_LOOKUP_TOOL_PLUGIN,
	HISTORY_READ_TOOL_PLUGIN,
	LEDGER_READ_TOOL_PLUGIN,
	LORE_LOOKUP_TOOL_PLUGIN,
	MEMORY_SEARCH_TOOL_PLUGIN,
	NOTE_READ_TOOL_PLUGIN,
	STATE_GET_TOOL_PLUGIN,
	TOOL_PLUGINS,
} from "../tools/tool-plugins.js";
import { collectSlotProviders } from "./builtin-plugins.js";
import {
	BLUEPRINT_SLOT_PLUGIN,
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
	codexCharacterSlotPlugin,
	codexConstantSlotPlugin,
	codexDynamicSlotPlugin,
} from "./slot-plugins.js";
import { DEFAULT_CONTEXT_SEGMENT_ORDER } from "./template.js";
import type { TurnAssemblyCache } from "./turn-types.js";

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
	readonly extensions?: HostExtensions<StoryStore>;
	readonly globalDefaults?: Readonly<Record<string, boolean>>;
	readonly template?: ContextTemplate;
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
	readonly toolsByPhase: Readonly<
		Record<ToolPhase, readonly DeepToolDefinition[]>
	>;
	readonly disabledToolsByPhase: Readonly<
		Record<ToolPhase, readonly DeepToolDefinition[]>
	>;
	readonly directionContributors: readonly StoryDirectionContributor<StoryStore>[];
	readonly turnCommitHooks: readonly StoryTurnCommitHook<StoryStore>[];
	readonly transportRewriter: TransportRewriter | null;
	readonly worldGuards: readonly WorldSchemaAndGuard[];
	readonly afterTurnHooks: readonly StoryAfterTurnHook[];
	readonly rendererLoadFailures: readonly AssembledFloorRendererFailure[];
	isPluginEnabled(pluginId: string): boolean;
	getWritePolicy(rendererId: string): FloorRendererWritePolicy | null;
	dispose(): Promise<void>;
}

const ALWAYS_ON_SLOTS: ReadonlySet<string> = new Set([
	PERSONA_SLOT_PLUGIN,
	HISTORY_SLOT_PLUGIN,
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

const STATE_EXTENSION_PLUGIN_IDS: readonly string[] =
	CORDIS_PLUGIN_CATALOG.filter(
		(plugin) => plugin.capabilityGroup === "state-extension",
	).map((plugin) => plugin.id);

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
	SCENE_LOG_JOB_KIND,
	SCENE_ARCHIVE_JOB_KIND,
]);

const LIVING_WORLD_JOBS: ReadonlySet<string> = new Set([
	OFFSCREEN_TICK_JOB_KIND,
	"opening",
	"opening_candidates",
	"director_plan",
	"chapter_plan",
	"blueprint_suggestion",
	"candidate_actions",
]);

const LEGACY_TEMPLATE_SLOT_BY_PLUGIN: Readonly<
	Record<string, ContextSlotName>
> = {
	[STATE_SLOT_PLUGIN]: "state",
	[SCENE_SLOT_PLUGIN]: "scene",
	[PROFILE_SLOT_PLUGIN]: "profile",
	[REUNION_SLOT_PLUGIN]: "reunion",
	[SCENE_CARD_SLOT_PLUGIN]: "scene_card",
	[BLUEPRINT_SLOT_PLUGIN]: "blueprint",
};

function resolveActiveTemplateSlotNames(
	store: StoryStore,
	storyId: string,
	explicitTemplate?: ContextTemplate,
): ReadonlySet<ContextSlotName> {
	let template = explicitTemplate ?? null;
	const settings = template === null ? store.getStorySettings(storyId) : null;
	if (
		template === null &&
		settings !== null &&
		settings.templateId !== null &&
		settings.templateId !== DEFAULT_CONTEXT_TEMPLATE_ID
	) {
		template = store.getContextTemplate(settings.templateId)?.template ?? null;
	}
	if (template !== null) {
		const slots = new Set<ContextSlotName>();
		for (const segment of template.segments) {
			if (segment.kind === "slot") slots.add(segment.slot);
		}
		return slots;
	}
	const layout = settings?.contextLayout ?? "volatility";
	return new Set(
		DEFAULT_CONTEXT_SEGMENT_ORDER[layout] as readonly ContextSlotName[],
	);
}

function isSlotPluginActive(
	slotPluginName: string,
	enabled: ReadonlySet<string>,
	activeTemplateSlots: ReadonlySet<ContextSlotName>,
): boolean {
	const legacySlot = LEGACY_TEMPLATE_SLOT_BY_PLUGIN[slotPluginName];
	if (legacySlot !== undefined && !activeTemplateSlots.has(legacySlot)) {
		return false;
	}
	if (ALWAYS_ON_SLOTS.has(slotPluginName)) return true;
	if (slotPluginName === CHARACTER_SLOT_PLUGIN) {
		return !enabled.has("native.world-codex");
	}
	if (WORLD_CODEX_SLOTS.has(slotPluginName)) {
		return enabled.has("native.world-codex");
	}
	if (ST_WORLDBOOK_SLOTS.has(slotPluginName)) {
		return enabled.has("compat.st-worldbook");
	}
	if (MEMORY_SCENE_SLOTS.has(slotPluginName)) {
		if (enabled.has("native.memory-scene")) return true;
		return (
			slotPluginName === SITUATION_SLOT_PLUGIN &&
			STATE_EXTENSION_PLUGIN_IDS.some((pluginId) => enabled.has(pluginId))
		);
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
	if (toolPluginName === CODEX_LOOKUP_TOOL_PLUGIN) {
		return enabled.has("native.world-codex");
	}
	if (toolPluginName === LORE_LOOKUP_TOOL_PLUGIN) {
		return enabled.has("compat.st-worldbook");
	}
	if (toolPluginName === MEMORY_SEARCH_TOOL_PLUGIN) {
		return enabled.has("native.memory-scene");
	}
	if (toolPluginName === AUDIT_DRAFT_TOOL_PLUGIN) {
		return enabled.has("native.narrative-craft");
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
		return enabled.has("native.plan-mode");
	}
	return true;
}

/**
 * Cordis 故事作用域装配器（§1.4.1）：
 * 将原本全局共享的槽位、后台任务、渲染器提供者与写域守卫下沉至单故事独立 `LiteKernel` 实例并支持 `dispose()`。
 */
function toPromptMessages(
	messages: readonly LlmMessage[],
): CompiledPromptMessage[] {
	return messages.map((m) => ({
		role:
			m.role === "system" || m.role === "user" || m.role === "assistant"
				? m.role
				: "system",
		content: m.content,
	}));
}

function buildStageCompiledTurnIR(
	baseIR: Parameters<TransportRewriter>[0],
	messages: ReturnType<TransportRewriter>["messages"],
	degraded: boolean,
	degradationReason: string,
	breakFloor: number | null,
) {
	const firstNonSystem = messages.findIndex((m) => m.role !== "system");
	let coldPrefix: CompiledPromptMessage[] = [];
	let historyMsgs: CompiledPromptMessage[] = [];
	let hotSuffix: CompiledPromptMessage[] = [];

	if (firstNonSystem === -1) {
		hotSuffix = toPromptMessages(messages);
	} else {
		coldPrefix = toPromptMessages(messages.slice(0, firstNonSystem));
		let lastDialogueIdx = firstNonSystem - 1;
		for (let i = messages.length - 1; i >= firstNonSystem; i -= 1) {
			if (messages[i]?.role === "user" || messages[i]?.role === "assistant") {
				lastDialogueIdx = i;
				break;
			}
		}
		historyMsgs = toPromptMessages(
			messages.slice(firstNonSystem, lastDialogueIdx + 1),
		);
		hotSuffix = toPromptMessages(messages.slice(lastDialogueIdx + 1));
	}

	const lastBaseNodeId =
		baseIR.historyBlocks[baseIR.historyBlocks.length - 1]?.nodeId;
	const historyBlocks = historyMsgs.map((msg, idx) => ({
		nodeId:
			idx === historyMsgs.length - 1 && lastBaseNodeId !== undefined
				? lastBaseNodeId
				: (baseIR.historyBlocks[idx]?.nodeId ?? `stage-msg-${idx}`),
		role: msg.role,
		content: msg.content,
	}));

	return createCompiledTurnIR({
		coldPrefix,
		chapterArchives: [],
		historyBlocks,
		hotSuffix,
		contract: null,
		assistantPrefill: null,
		cache: {
			degraded,
			degradationReason,
			breakFloor,
			coldPrefixHash: baseIR.cache.coldPrefixHash,
			zoneTokens: baseIR.cache.zoneTokens,
		},
	});
}

function composeTransportRewriters(
	contributions: readonly StoryTransportRewriterContribution[],
): TransportRewriter {
	const sorted = [...contributions].sort(
		(a, b) => a.order - b.order || a.pluginId.localeCompare(b.pluginId),
	);
	const first = sorted[0];
	if (first === undefined) {
		throw new Error("至少需要一个传输改写器贡献项");
	}
	if (sorted.length === 1) {
		return first.rewriter;
	}
	return (baseIR) => {
		let current = first.rewriter(baseIR);
		let anyDegraded = current.degraded;
		const reasons: string[] = [current.degradationReason];
		let earliestBreakFloor: number | null = current.breakFloor;

		for (let i = 1; i < sorted.length; i += 1) {
			const next = sorted[i];
			if (next === undefined) continue;
			const stageIR = buildStageCompiledTurnIR(
				baseIR,
				current.messages,
				anyDegraded,
				reasons.join("；"),
				earliestBreakFloor,
			);
			current = next.rewriter(stageIR);
			anyDegraded = anyDegraded || current.degraded;
			if (!reasons.includes(current.degradationReason)) {
				reasons.push(current.degradationReason);
			}
			if (current.breakFloor !== null) {
				earliestBreakFloor =
					earliestBreakFloor === null
						? current.breakFloor
						: Math.min(earliestBreakFloor, current.breakFloor);
			}
		}

		return {
			messages: current.messages,
			degraded: anyDegraded,
			degradationReason: reasons.join("；"),
			breakFloor: earliestBreakFloor,
		};
	};
}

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

		const pluginDisposers: (() => void | Promise<void>)[] = [];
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

			const codexActive =
				activePluginIds.has("native.world-codex") &&
				!activePluginIds.has("compat.st-worldbook");
			const turnCache: TurnAssemblyCache = {
				reconciledByKey: new Map(),
				historyWindowNodeIdsByNodeId: new Map(),
				renderedHistoryNodeIdsByNodeId: new Map(),
				codexSceneL1ByNodeId: new Map(),
			};
			const slotConfigs: Record<string, unknown> = {
				[CHARACTER_SLOT_PLUGIN]: { prompt: options.characterPrompt },
				[PERSONA_SLOT_PLUGIN]: {
					persona: options.persona ?? null,
					store,
				},
				[HISTORY_SLOT_PLUGIN]: {
					store,
					policy: options.historyBlockPolicy,
					turnCache,
				},
				[STATE_SLOT_PLUGIN]: {
					store,
					worldModel: options.worldModel,
				},
				[SITUATION_SLOT_PLUGIN]: {
					store,
					skipCodexDuplicates: codexActive,
				},
				[WORLD_INDEX_SLOT_PLUGIN]: {
					store,
					suppressWhenCodexDirectoryActive: codexActive,
				},
				[PAGES_SLOT_PLUGIN]: {
					store,
					skipPresentWhenCodexActive: codexActive,
				},
				[SUMMARY_SLOT_PLUGIN]: { store, turnCache },
				[MEMORY_SLOT_PLUGIN]: {
					store,
					embedder: options.embedder ?? null,
					reranker: options.reranker ?? null,
					codexFallback: codexActive,
					turnCache,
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
			const activeTemplateSlots = resolveActiveTemplateSlotNames(
				store,
				storyId,
				options.template,
			);
			for (const slotPlugin of SLOT_PLUGINS) {
				if (
					ST_WORLDBOOK_SLOTS.has(slotPlugin.name) &&
					activePluginIds.has("compat.st-worldbook")
				) {
					continue;
				}
				if (
					!isSlotPluginActive(
						slotPlugin.name,
						activePluginIds,
						activeTemplateSlots,
					)
				) {
					continue;
				}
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
			if (codexActive) {
				for (const [plugin, config] of [
					[
						codexCharacterSlotPlugin,
						{ store, prompt: options.characterPrompt },
					],
					[codexConstantSlotPlugin, { store }],
					[codexDynamicSlotPlugin, { store, turnCache }],
				] as const) {
					const status = await kernel.load(plugin, config);
					if (status.state !== "active") {
						throw new Error(
							`原生世界图谱槽位 ${plugin.name} 装配失败：${status.reason ?? "未激活"}`,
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

			const rewriterContributions: StoryTransportRewriterContribution[] = [];
			const worldGuards: WorldSchemaAndGuard[] = [];
			const afterTurnHooks: StoryAfterTurnHook[] = [];
			const directionContributors: StoryDirectionContributor<StoryStore>[] = [];
			const turnCommitHooks: StoryTurnCommitHook<StoryStore>[] = [];
			const registeredPluginJobs: {
				readonly pluginId: string;
				readonly kind: string;
				readonly entry: StoryBackgroundJobRegistration<StoryStore>;
			}[] = [];
			const disabledToolsFast: DeepToolDefinition[] = [];
			const disabledToolsDeep: DeepToolDefinition[] = [];
			for (const factory of extensions.storyPlugins ?? []) {
				if (!activePluginIds.has(factory.pluginId)) continue;
				const pluginOptions =
					scopeState.overrides.options?.[factory.pluginId] ?? {};
				const slotRegistrations: {
					readonly slot: ContextSlotName;
					readonly provider: StorySlotProvider;
					readonly priority: number;
				}[] = [];
				const toolRegistrations: {
					readonly spec: DeepToolDefinition;
					readonly executor: StoryToolExecutor;
					readonly phases: readonly ToolPhase[];
				}[] = [];
				await factory.apply({
					storyId,
					store,
					activePluginIds,
					characterPrompt: options.characterPrompt,
					persona: options.persona ?? null,
					pluginOptions,
					registerSlot(slot, provider, regOpts) {
						slotRegistrations.push({
							slot,
							provider,
							priority: regOpts?.priority ?? 0,
						});
					},
					registerTool(spec, executor, phases) {
						toolRegistrations.push({
							spec,
							executor,
							phases: phases ?? ["fast", "deep"],
						});
					},
					registerDisabledTool(spec, phases) {
						const targetPhases = phases ?? ["fast", "deep"];
						if (targetPhases.includes("fast")) disabledToolsFast.push(spec);
						if (targetPhases.includes("deep")) disabledToolsDeep.push(spec);
					},
					registerBackgroundJob(kind, entry) {
						registeredPluginJobs.push({
							pluginId: factory.pluginId,
							kind,
							entry,
						});
					},
					registerDirectionContributor(contributor) {
						directionContributors.push(contributor);
					},
					registerTurnCommitHook(hook) {
						turnCommitHooks.push(hook);
					},
					registerTransportRewriter(contribution) {
						rewriterContributions.push(contribution);
					},
					registerAfterTurnHook(hook) {
						afterTurnHooks.push(hook);
					},
					registerWorldGuard(guard) {
						worldGuards.push(guard);
					},
					onDispose(cleanup) {
						pluginDisposers.push(cleanup);
					},
				});
				for (const { slot, provider, priority } of slotRegistrations) {
					const status = await kernel.load({
						name: `${factory.pluginId}:slot:${slot}`,
						apply(kCtx) {
							kCtx.slot(
								slot,
								{
									...provider,
									plugin: provider.plugin ?? factory.pluginId,
								},
								{ priority },
							);
						},
					});
					if (status.state !== "active") {
						throw new Error(
							`故事扩展插件 ${factory.pluginId} 槽位 ${slot} 装配失败：${status.reason ?? "未激活"}`,
						);
					}
				}
				for (const { spec, executor, phases } of toolRegistrations) {
					const status = await kernel.load({
						name: `${factory.pluginId}:tool:${spec.name}`,
						apply(kCtx) {
							kCtx.tool(
								{
									...spec,
									execute: (args, context) => {
										if (context === undefined) {
											throw new Error(`工具 ${spec.name} 缺少执行上下文`);
										}
										return executor(args, context);
									},
								},
								phases,
							);
						},
					});
					if (status.state !== "active") {
						throw new Error(
							`故事扩展插件 ${factory.pluginId} 工具 ${spec.name} 装配失败：${status.reason ?? "未激活"}`,
						);
					}
				}
			}

			const jobPlugins: readonly BackgroundJobPlugin[] =
				createBackgroundJobPlugins({
					embedder: options.embedder ?? null,
					plannerClient: options.plannerClient ?? null,
					turnCommitHooks,
				});
			for (const jobPlugin of jobPlugins) {
				if (isBackgroundJobActive(jobPlugin.kind, activePluginIds)) {
					kernel.installSync(jobPlugin);
				}
			}
			for (const { pluginId, kind, entry } of registeredPluginJobs) {
				const status = await kernel.load({
					name: `${pluginId}:job:${kind}`,
					apply(kCtx) {
						kCtx.backgroundJob(kind, {
							handler: async (ctx) => entry.handler(ctx),
							enqueue: entry.enqueue,
							tier: entry.tier,
							budgetCategory: entry.budgetCategory,
							priority: entry.priority,
							needsRun: entry.needsRun,
						});
					},
				});
				if (status.state !== "active") {
					throw new Error(
						`故事扩展插件 ${pluginId} 后台任务 ${kind} 装配失败：${status.reason ?? "未激活"}`,
					);
				}
			}

			if (rewriterContributions.length > 0) {
				const composedRewriter = composeTransportRewriters(
					rewriterContributions,
				);
				const rewriterStatus = await kernel.load({
					name: "host:transport-rewriter-composer",
					provide: [CORE_BUS_SERVICES.TRANSPORT_REWRITER],
					apply(kCtx) {
						kCtx.provide(
							CORE_BUS_SERVICES.TRANSPORT_REWRITER,
							composedRewriter,
						);
					},
				});
				if (rewriterStatus.state !== "active") {
					throw new Error(
						`传输改写器合成服务装配失败：${rewriterStatus.reason ?? "未激活"}`,
					);
				}
			}
			if (worldGuards.length > 0) {
				const guardStatus = await kernel.load({
					name: "host:world-guard-registry",
					provide: [CORE_BUS_SERVICES.WORLD_GUARD_REGISTRY],
					apply(kCtx) {
						kCtx.provide(CORE_BUS_SERVICES.WORLD_GUARD_REGISTRY, worldGuards);
					},
				});
				if (guardStatus.state !== "active") {
					throw new Error(
						`世界守卫注册服务装配失败：${guardStatus.reason ?? "未激活"}`,
					);
				}
			}

			const backgroundRegistry = new Map<string, BackgroundJobType>();
			for (const job of kernel.backgroundJobs()) {
				backgroundRegistry.set(job.kind, job.type);
			}
			const toolsByPhase: Readonly<
				Record<ToolPhase, readonly DeepToolDefinition[]>
			> = {
				fast: kernel.tools("fast"),
				deep: kernel.tools("deep"),
			};
			const disabledToolsByPhase: Readonly<
				Record<ToolPhase, readonly DeepToolDefinition[]>
			> = {
				fast: disabledToolsFast,
				deep: disabledToolsDeep,
			};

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
				toolsByPhase,
				disabledToolsByPhase,
				directionContributors,
				turnCommitHooks,
				transportRewriter,
				worldGuards,
				afterTurnHooks,
				rendererLoadFailures,
				isPluginEnabled(pluginId: string): boolean {
					return activePluginIds.has(pluginId);
				},
				getWritePolicy(rendererId: string): FloorRendererWritePolicy | null {
					const granted = readStorySandboxGrantedCapabilities(store, storyId);
					const declarative = declarativePolicies.get(rendererId);
					if (declarative !== undefined) {
						return {
							...declarative,
							permissions: resolveSandboxBridgeCapabilities(
								declarative.permissions,
								granted,
							),
						};
					}
					if (!cardSandboxEnabled) {
						const stProvider = extensions.floorRenderers.providers.find(
							(provider) => provider.id === "st-card-ui",
						);
						if (stProvider?.ownsRendererId(rendererId)) {
							return null;
						}
					}
					const policy = extensions.floorRenderers.getWritePolicy(
						store,
						storyId,
						rendererId,
					);
					if (policy === null) return null;
					return {
						...policy,
						permissions: resolveSandboxBridgeCapabilities(
							policy.permissions,
							granted,
						),
					};
				},
				async dispose(): Promise<void> {
					try {
						for (const cleanup of [...pluginDisposers].reverse()) {
							await cleanup();
						}
					} finally {
						await kernel.dispose();
					}
				},
			};
		} catch (error) {
			try {
				for (const cleanup of [...pluginDisposers].reverse()) {
					await cleanup();
				}
			} finally {
				await kernel.dispose();
			}
			throw error;
		}
	}
}

export type { CordisPluginDescriptor };
