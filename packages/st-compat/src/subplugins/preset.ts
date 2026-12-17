import {
	type JsonObject,
	type StoryExtensionPluginFactory,
	type StoryStore,
	isHistoryFloor,
	isJsonObject,
	serializeCompiledTurnIR,
} from "@dramaticer/core";
import { type StPreset, parsePresetJson } from "../preset.js";
import {
	type SPresetConfig,
	applyChatSquash,
	applyPromptOrderAndSPreset,
	parseSPresetConfig,
} from "../st-content/spreset.js";
import { ST_PRESET_RAW_KV_KEY } from "./importer.js";
import {
	type StEjsBatchItem,
	hasStEjsMarkup,
	registerStCardEjsSlotIfLeader,
} from "./st-ejs-plugin.js";
import { createStStoryMacroRuntime } from "./story-macros.js";

export const ST_PRESET_PLUGIN_ID = "compat.st-preset";

interface PreparedPresetEjsTurn {
	readonly promptsByIndex: ReadonlyMap<number, string>;
	readonly injectionsByIndex: ReadonlyMap<number, string>;
}

const MAX_PREPARED_PRESET_NODES = 32;

function presetContainsEjs(preset: StPreset, spreset: SPresetConfig): boolean {
	return (
		preset.prompts.some((p) => hasStEjsMarkup(p.content)) ||
		spreset.messageInjections.some((m) => hasStEjsMarkup(m.content))
	);
}

/**
 * 兼容预设与 SPreset 编排子插件（`compat.st-preset`，故事级 / 默认关 / additive）：
 * - 注册 `StoryTransportRewriterContribution(order=100)`，按导入预设的 `prompt_order`
 *   及 SPreset 指令（MacroNest / ChatSquash / MessageInjections / RegexBinding）改写序列并标 `cache.degraded=true`；
 * - 对含 EJS 标记的预设条目、SPreset 注入与角色卡字段在沙箱预算内执行只读模板求值；
 * - 启用意图时由 `turn-compiler.ts` 抑制原生 `writing.entries` / `writing:写作选项` / `craft:style-exemplars`，
 *   停用后 `scopeRevision++` 立即恢复原生设置。
 */
export function createStPresetPluginFactory(): StoryExtensionPluginFactory<StoryStore> {
	return {
		pluginId: ST_PRESET_PLUGIN_ID,
		apply(ctx) {
			const { store, storyId } = ctx;
			const rawPreset = store.getStoryValue(storyId, ST_PRESET_RAW_KV_KEY);
			if (!isJsonObject(rawPreset)) {
				registerStCardEjsSlotIfLeader(ctx, ST_PRESET_PLUGIN_ID);
				return;
			}
			const preset = parsePresetJson(JSON.stringify(rawPreset));
			const spreset = parseSPresetConfig(preset);
			const hasPresetEjs = presetContainsEjs(preset, spreset);
			const preparedByNode = new Map<string, PreparedPresetEjsTurn>();
			let lastPreparedKey: string | null = null;

			const rememberPrepared = (
				key: string,
				value: PreparedPresetEjsTurn,
			): void => {
				if (preparedByNode.size >= MAX_PREPARED_PRESET_NODES) {
					const oldest = preparedByNode.keys().next().value;
					if (oldest !== undefined) preparedByNode.delete(oldest);
				}
				preparedByNode.set(key, value);
				lastPreparedKey = key;
			};

			registerStCardEjsSlotIfLeader(ctx, ST_PRESET_PLUGIN_ID, {
				preset,
				hasPresetEjs,
				collectPresetBatchItems(): StEjsBatchItem[] {
					if (!hasPresetEjs) return [];
					const items: StEjsBatchItem[] = [];
					for (let i = 0; i < preset.prompts.length; i += 1) {
						const prompt = preset.prompts[i];
						if (
							prompt === undefined ||
							prompt.marker ||
							!hasStEjsMarkup(prompt.content)
						) {
							continue;
						}
						items.push({
							id: `preset:prompt:${i}`,
							text: prompt.content,
							source: `st-preset:${prompt.identifier}`,
						});
					}
					for (let i = 0; i < spreset.messageInjections.length; i += 1) {
						const inj = spreset.messageInjections[i];
						if (inj === undefined || !hasStEjsMarkup(inj.content)) {
							continue;
						}
						items.push({
							id: `preset:inj:${i}`,
							text: inj.content,
							source: `st-preset:spreset:${inj.identifier}`,
						});
					}
					return items;
				},
				commitPresetBatchResults(request, results) {
					const promptsByIndex = new Map<number, string>();
					const injectionsByIndex = new Map<number, string>();
					for (let i = 0; i < preset.prompts.length; i += 1) {
						const val = results.get(`preset:prompt:${i}`);
						if (val !== undefined) promptsByIndex.set(i, val);
					}
					for (let i = 0; i < spreset.messageInjections.length; i += 1) {
						const val = results.get(`preset:inj:${i}`);
						if (val !== undefined) injectionsByIndex.set(i, val);
					}
					rememberPrepared(`${storyId}:${request.nodeId ?? "-"}`, {
						promptsByIndex,
						injectionsByIndex,
					});
				},
			});

			ctx.registerTransportRewriter({
				pluginId: ST_PRESET_PLUGIN_ID,
				order: 100,
				rewriter(baseIR) {
					const settings = store.getStorySettings(storyId);
					const headNodeId = store.getHead(storyId)?.id ?? null;
					const lastBlock = baseIR.historyBlocks.findLast(isHistoryFloor);
					const prepared =
						(headNodeId !== null
							? preparedByNode.get(`${storyId}:${headNodeId}`)
							: undefined) ??
						(lastBlock !== undefined
							? preparedByNode.get(`${storyId}:${lastBlock.nodeId}`)
							: undefined) ??
						(lastPreparedKey !== null
							? preparedByNode.get(lastPreparedKey)
							: undefined);
					const effectivePreset: StPreset =
						prepared === undefined || prepared.promptsByIndex.size === 0
							? preset
							: {
									...preset,
									prompts: preset.prompts.map((prompt, idx) => {
										const rendered = prepared.promptsByIndex.get(idx);
										return rendered === undefined
											? prompt
											: { ...prompt, content: rendered };
									}),
								};
					const effectiveSpreset: SPresetConfig =
						prepared === undefined || prepared.injectionsByIndex.size === 0
							? spreset
							: {
									...spreset,
									messageInjections: spreset.messageInjections.map(
										(inj, idx) => {
											const rendered = prepared.injectionsByIndex.get(idx);
											return rendered === undefined
												? inj
												: { ...inj, content: rendered };
										},
									),
								};

					const macroRuntime = createStStoryMacroRuntime(
						store,
						storyId,
						headNodeId,
						{
							characterPrompt: ctx.characterPrompt,
							persona: ctx.persona,
						},
					);
					const result = applyPromptOrderAndSPreset({
						baseIR,
						preset: effectivePreset,
						spreset: { ...effectiveSpreset, chatSquash: false },
						substitute: macroRuntime.engine.substitute,
						characterName: settings.cardName,
						maxMacroRecursionDepth: 8,
						maxMacroExpansions: 200,
					});
					if (macroRuntime.engine.getFuelStats().totalExpansions > 0) {
						macroRuntime.persist();
					}
					return result;
				},
			});

			// 同角色合并会消除楼层边界，排在所有深度插入之后。
			if (spreset.chatSquash) {
				ctx.registerTransportRewriter({
					pluginId: ST_PRESET_PLUGIN_ID,
					order: 400,
					rewriter: (ir) => ({
						messages: applyChatSquash(serializeCompiledTurnIR(ir)),
						degraded: true,
						degradationReason: "合并相邻同角色消息",
						breakFloor: 1,
					}),
				});
			}

			ctx.onDispose(() => {
				preparedByNode.clear();
			});
		},
	};
}
