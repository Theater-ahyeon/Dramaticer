import type { StoryExtensionPluginFactory, StoryStore } from "@dramaticer/core";

export const ST_CARD_SANDBOX_PLUGIN_ID = "compat.st-card-sandbox";

/**
 * Cordis 故事级 `compat.st-card-sandbox` 子插件（additive，可与全套原生大脑自由混搭）。
 * 楼层渲染器 `st-card-ui` 与故事级常驻宿主 `StorySandboxHost` 均受该插件开关门控，
 * 停用时保持 `retain` 策略保留 `sandbox_storage` 与渲染配置不丢失。
 */
export function createStCardSandboxPluginFactory(): StoryExtensionPluginFactory<StoryStore> {
	return {
		pluginId: ST_CARD_SANDBOX_PLUGIN_ID,
		apply(ctx) {
			ctx.onDispose(() => {
				// 故事卸载或插件热切换时无需破坏已持久化的 sandbox_storage（M5 retain 契约）。
			});
		},
	};
}
