import {
	type StoryExtensionPluginFactory,
	type StoryStore,
	isJsonObject,
} from "@dramaticer/core";
import { parsePresetJson } from "../preset.js";
import { createStMacroEngine } from "../st-content/macros.js";
import {
	applyPromptOrderAndSPreset,
	parseSPresetConfig,
} from "../st-content/spreset.js";
import { ST_PRESET_RAW_KV_KEY } from "./importer.js";
import { resolveStoryUserName } from "./persona-name.js";

export const ST_PRESET_PLUGIN_ID = "compat.st-preset";

/**
 * 兼容预设与 SPreset 编排子插件（`compat.st-preset`，故事级 / 默认关 / additive）：
 * - 注册 `StoryTransportRewriterContribution(order=100)`，按导入预设的 `prompt_order`
 *   及 SPreset 指令（MacroNest / ChatSquash / MessageInjections / RegexBinding）改写序列并标 `cache.degraded=true`；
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
				return;
			}
			const preset = parsePresetJson(JSON.stringify(rawPreset));
			const spreset = parseSPresetConfig(preset);

			ctx.registerTransportRewriter({
				pluginId: ST_PRESET_PLUGIN_ID,
				order: 100,
				rewriter(baseIR) {
					const settings = store.getStorySettings(storyId);
					const macroEngine = createStMacroEngine({
						char: settings.cardName ?? "角色",
						user: resolveStoryUserName(store, storyId, "玩家"),
						messages: baseIR.historyBlocks.map((block) => ({
							text: block.content,
							isUser: block.role === "user",
							isSystem: block.role === "system",
						})),
						maxMacroRecursionDepth: 8,
						maxMacroExpansions: 200,
					});
					return applyPromptOrderAndSPreset({
						baseIR,
						preset,
						spreset,
						substitute: macroEngine.substitute,
						characterName: settings.cardName,
						maxMacroRecursionDepth: 8,
						maxMacroExpansions: 200,
					});
				},
			});
		},
	};
}
