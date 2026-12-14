import {
	CORDIS_PLUGIN_CATALOG,
	type StoryStore,
	type UpdateStoryPluginScopeInput,
	type UpdateStoryPluginScopeResult,
	isStoryPluginProfileId,
	readGlobalPluginSettings,
	readStoryPluginScopeState,
	resolveStoryPluginSet,
	updateStoryPluginScope,
} from "@dramaticer/core";
import { HttpError } from "./http.js";

function isSafeModeEnabled(): boolean {
	const value = process.env.DRAMATICER_SAFE_MODE?.trim();
	return value === "1" || value === "true" || value === "TRUE";
}

function findNewlyEnabledPluginIds(
	store: StoryStore,
	storyId: string,
	input: UpdateStoryPluginScopeInput,
): string[] {
	const current = readStoryPluginScopeState(store, storyId);
	if (input.profileId !== undefined && input.profileId !== null) {
		if (!isStoryPluginProfileId(input.profileId)) return [];
		// 组合切换会重置逐项开关，因此按候选组合完整解析后再比较。
		const candidate = resolveStoryPluginSet(
			CORDIS_PLUGIN_CATALOG,
			readGlobalPluginSettings(store),
			{ profileId: input.profileId, switches: input.switches ?? {} },
		);
		return Object.entries(candidate.switches)
			.filter(
				([id, enabled]) =>
					enabled === true && current.resolved.switches[id] !== true,
			)
			.map(([id]) => id);
	}
	return Object.entries(input.switches ?? {})
		.filter(
			([id, enabled]) =>
				enabled === true &&
				Object.hasOwn(current.resolved.switches, id) &&
				current.resolved.switches[id] !== true,
		)
		.map(([id]) => id);
}

/** 安全模式下允许关闭插件，拒绝任何会重新启用插件的故事级覆写。 */
export function updateStoryPluginScopeWithSafeMode(
	store: StoryStore,
	storyId: string,
	input: UpdateStoryPluginScopeInput,
	log: (line: string) => void,
): UpdateStoryPluginScopeResult {
	if (!isSafeModeEnabled())
		return updateStoryPluginScope(store, storyId, input);
	const blockedIds = findNewlyEnabledPluginIds(store, storyId, input);
	if (blockedIds.length > 0) {
		log(
			`安全模式已拦截故事 ${JSON.stringify(storyId)} 的插件启用请求：${blockedIds.join("、")}`,
		);
		throw new HttpError(403, "forbidden", "安全模式已开启，无法启用插件", {
			pluginIds: blockedIds,
		});
	}
	return updateStoryPluginScope(store, storyId, input);
}
