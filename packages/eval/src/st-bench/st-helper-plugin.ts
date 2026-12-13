import {
	collectStDisplayRegexes,
	createStCardFloorRenderer,
	discoverStHelperScripts,
} from "@dramaticer/st-compat";
import type { CoexistAfterTurnInput, CoexistPluginAdapter } from "./coexist.js";
import { buildStContentCoexistResult } from "./st-content-plugin.js";

export const ST_HELPER_PLUGIN_ID = "st-helper-host";

/**
 * `st-helper-host` 在共存评测里的适配器（统一接入生产 `st-renderer` 底座）。
 * 两组都用同一份 ST 内容映射，关闭组只去掉本插件。脚本在浏览器 iframe 里执行，
 * Node 里的批次没有 iframe，所以开启组按回合做的宿主工作只有脚本库发现与
 * `createStCardFloorRenderer` 状态栏渲染请求：两者都不进入 prompt、不写楼层原文与台账。
 */
export const ST_HELPER_COEXIST_PLUGIN: CoexistPluginAdapter = {
	id: ST_HELPER_PLUGIN_ID,
	apply: (input) => buildStContentCoexistResult(input),
	baseline: (input) => buildStContentCoexistResult(input),
	afterTurn: (input: CoexistAfterTurnInput) => {
		const scripts = discoverStHelperScripts(input.card);
		const enabledScripts = scripts.filter((script) => script.enabled);
		const node = input.store.getNode(input.nodeId);
		const renderer = createStCardFloorRenderer({
			version: 1,
			characterName: input.card.name,
			regexEnabled: true,
			helperEnabled: enabledScripts.length > 0,
			regexes: collectStDisplayRegexes(input.card),
			scripts: enabledScripts.map((script) => ({
				id: script.id,
				name: script.name,
				content: script.content,
			})),
		});
		const rendered =
			renderer === null || node === null
				? null
				: renderer.render({
						nodeId: input.nodeId,
						raw: node.raw,
						blocks: [],
						state: {},
					});
		const renderCount = rendered === null ? 0 : 1;
		return [
			`${ST_HELPER_PLUGIN_ID}：脚本库 ${scripts.length} 条（启用 ${enabledScripts.length} 条），状态栏渲染请求 ${renderCount} 次${renderCount === 0 ? "" : "（等待 iframe）"}`,
		];
	},
};
