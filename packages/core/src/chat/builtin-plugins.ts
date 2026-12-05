import { BACKGROUND_JOB_PLUGINS } from "../background/job-plugins.js";
import type { HistoryBlockPolicy } from "../blocks/history.js";
import type {
	ContextSlotProvider,
	ContextSlotProviders,
} from "../context/assembler.js";
import { CONTEXT_SLOT_NAMES, type ContextSlotName } from "../domain/context.js";
import type { WorldModelKind } from "../domain/world-model.js";
import type { EmbeddingClient } from "../llm/embeddings.js";
import type { RerankClient } from "../llm/rerank.js";
import { BLOCK_TYPE_PLUGINS } from "../plugins/block-types.js";
import type { PluginDefinition, PluginKernel } from "../plugins/contracts.js";
import { createPluginKernel } from "../plugins/runtime.js";
import type { StoryStore } from "../store/story-store.js";
import { TOOL_PLUGINS } from "../tools/tool-plugins.js";
import {
	BLUEPRINT_SLOT_PLUGIN,
	CHARACTER_SLOT_PLUGIN,
	HISTORY_SLOT_PLUGIN,
	LORE_CONSTANT_SLOT_PLUGIN,
	LORE_DYNAMIC_SLOT_PLUGIN,
	LORE_SLOT_PLUGIN,
	MEMORY_SLOT_PLUGIN,
	NAIVE_SLOT_PLUGINS,
	PAGES_SLOT_PLUGIN,
	PERSONA_SLOT_PLUGIN,
	PROFILE_SLOT_PLUGIN,
	RAW_HISTORY_SLOT_PLUGIN,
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

/**
 * 内置插件清单：内核按数组顺序装载。块类型、工具与后台任务类型是
 * 静态插件，没有配置与依赖；槽位插件需要运行环境提供存储与选项，缺配置的
 * 内置插件在快照里标为失败。
 */
export const BUILTIN_PLUGINS: readonly PluginDefinition[] = [
	...BLOCK_TYPE_PLUGINS,
	...TOOL_PLUGINS,
	...BACKGROUND_JOB_PLUGINS,
	...SLOT_PLUGINS,
];

/** 一组槽位插件装载后的产物：内核负责生命周期，提供者快照供组装器使用。 */
export interface ChatSlotSet {
	readonly kernel: PluginKernel;
	readonly providers: ContextSlotProviders;
}

/**
 * 从内核读出当前每个槽位的提供者；同一槽位若有多个按优先级注册的提供者，
 * 按优先级降序依次尝试，返回第一个非 null 结果（扩展插件可覆盖或回落到核心实现）。
 */
export function collectSlotProviders(
	kernel: PluginKernel,
): ContextSlotProviders {
	const providers: Partial<Record<ContextSlotName, ContextSlotProvider>> = {};
	for (const name of CONTEXT_SLOT_NAMES) {
		const entries = kernel.slotProviderEntries(name);
		if (entries.length === 0) continue;
		const first = entries[0];
		if (entries.length === 1 && first !== undefined) {
			providers[name] = {
				...first.provider,
				plugin: first.provider.plugin ?? first.plugin,
			};
			continue;
		}
		const packKeys = entries
			.map((entry) => entry.provider.packKey)
			.filter(
				(key): key is string => typeof key === "string" && key.length > 0,
			);
		providers[name] = {
			...(packKeys.length > 0 ? { packKey: packKeys.join("+") } : {}),
			...(first !== undefined
				? { plugin: first.provider.plugin ?? first.plugin }
				: {}),
			async provide(request) {
				for (const entry of entries) {
					const content = await entry.provider.provide(request);
					if (content !== null) return content;
				}
				return null;
			},
		};
	}
	return providers;
}

async function composeSlotSet(
	plugins: readonly PluginDefinition[],
	configs: Readonly<Record<string, unknown>>,
): Promise<ChatSlotSet> {
	const kernel = await createPluginKernel({ plugins, configs });
	const failed = kernel
		.snapshot()
		.plugins.filter((plugin) => plugin.state !== "active");
	if (failed.length > 0) {
		const reasons = failed
			.map((plugin) => `${plugin.name}：${plugin.reason ?? "没有激活"}`)
			.join("；");
		await kernel.dispose();
		throw new Error(`槽位插件没有激活：${reasons}`);
	}
	return { kernel, providers: collectSlotProviders(kernel) };
}

export interface NaiveChatSlotsOptions {
	readonly store: StoryStore;
	/** 为空表示故事还没有导入角色卡，角色槽位记为缺失。 */
	readonly characterPrompt: string | null;
	/** 玩家人设；为空时 persona 槽位记为缺失。 */
	readonly persona: string | null;
	/** 最多带最近多少楼原文，默认 20。 */
	readonly historyLimit?: number;
}

/**
 * 朴素模式（B0）的槽位集合：角色、persona 与最近若干楼原文。
 * 不提供台账、记忆、lore、摘要、现场分析与导演槽位。
 */
export async function createNaiveChatSlots(
	options: NaiveChatSlotsOptions,
): Promise<ChatSlotSet> {
	return composeSlotSet(NAIVE_SLOT_PLUGINS, {
		[CHARACTER_SLOT_PLUGIN]: { prompt: options.characterPrompt },
		[PERSONA_SLOT_PLUGIN]: {
			persona: options.persona,
			store: options.store,
		},
		[RAW_HISTORY_SLOT_PLUGIN]: {
			store: options.store,
			limit: options.historyLimit,
		},
	});
}

export interface StandardChatSlotsOptions {
	readonly store: StoryStore;
	/** 为空表示故事还没有导入角色卡，角色槽位记为缺失。 */
	readonly characterPrompt: string | null;
	/** 玩家人设；扮演原著人物时随游标章节解锁。 */
	readonly persona?: string | null;
	readonly embedder?: EmbeddingClient | null;
	readonly reranker?: RerankClient | null;
	/** 块的 prompt 视图策略；不设置时使用默认策略。 */
	readonly historyBlockPolicy?: HistoryBlockPolicy;
	/** 世界模型的表示方式；不设置时使用台账。 */
	readonly worldModel?: WorldModelKind;
}

/** 生产对话与回放评测共用的槽位集合；人设槽位由朴素模式装载。 */
export async function createStandardChatSlots(
	options: StandardChatSlotsOptions,
): Promise<ChatSlotSet> {
	const embedder = options.embedder ?? null;
	const reranker = options.reranker ?? null;
	return composeSlotSet(BUILTIN_PLUGINS, {
		[CHARACTER_SLOT_PLUGIN]: { prompt: options.characterPrompt },
		[PERSONA_SLOT_PLUGIN]: {
			persona: options.persona ?? null,
			store: options.store,
		},
		[HISTORY_SLOT_PLUGIN]: {
			store: options.store,
			policy: options.historyBlockPolicy,
		},
		[STATE_SLOT_PLUGIN]: {
			store: options.store,
			worldModel: options.worldModel,
		},
		[SITUATION_SLOT_PLUGIN]: { store: options.store },
		[WORLD_INDEX_SLOT_PLUGIN]: { store: options.store },
		[PAGES_SLOT_PLUGIN]: { store: options.store },
		[SUMMARY_SLOT_PLUGIN]: { store: options.store },
		[MEMORY_SLOT_PLUGIN]: {
			store: options.store,
			embedder,
			reranker,
		},
		[LORE_SLOT_PLUGIN]: { store: options.store },
		[LORE_CONSTANT_SLOT_PLUGIN]: { store: options.store },
		[LORE_DYNAMIC_SLOT_PLUGIN]: { store: options.store },
		[SCENE_SLOT_PLUGIN]: { store: options.store },
		[PROFILE_SLOT_PLUGIN]: { store: options.store },
		[REUNION_SLOT_PLUGIN]: {
			store: options.store,
		},
		[SCENE_CARD_SLOT_PLUGIN]: { store: options.store },
		[BLUEPRINT_SLOT_PLUGIN]: { store: options.store },
		[USER_WILL_SLOT_PLUGIN]: { store: options.store },
	});
}
