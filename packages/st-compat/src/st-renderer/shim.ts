import type { JsonValue } from "@dramaticer/core";
import type { StHelperScript } from "../st-helper-host/scripts.js";
import type { StDisplayRegexDiagnostic } from "./display.js";
import { rewriteStCompatParentRefs } from "./parent-rewrite.js";
import { buildShimChatRuntime } from "./shim-chat.js";
import {
	buildShimEventsRuntime,
	buildShimHostMessageListenerRuntime,
} from "./shim-events.js";
import { buildShimHostGlobalsRuntime } from "./shim-host-globals.js";
import { buildShimLoreRuntime } from "./shim-lore.js";
import { buildShimParentProxyRuntime } from "./shim-parent-proxy.js";
import {
	buildShimScriptRunnerRuntime,
	isEsModuleScript,
} from "./shim-script-runner.js";
import { buildShimSlashRuntime } from "./shim-slash.js";
import {
	buildShimApiExportRuntime,
	buildShimStContextRuntime,
} from "./shim-st-context.js";
import { buildShimStorageRuntime } from "./shim-storage.js";

export { rewriteStCompatParentRefs } from "./parent-rewrite.js";
export {
	isEsModuleScript,
	wrapStCompatClassicScript,
	wrapStCompatModuleScript,
} from "./shim-script-runner.js";

export interface StCardUiRegexSummary {
	readonly id: string;
	readonly name: string;
	readonly findRegex: string;
	readonly replaceString: string;
	readonly trimStrings?: readonly string[];
	readonly enabled: boolean;
	readonly scope?: "character" | "global" | "preset";
}

export interface StCardUiFloorWindowItem {
	readonly message_id: number;
	readonly nodeId?: string;
	readonly role: "system" | "user" | "assistant";
	readonly name: string;
	readonly message: string;
	readonly is_hidden: boolean;
	readonly swipe_id: number;
	readonly swipes?: readonly string[];
}

export interface StCardUiLoreItem {
	readonly id: string;
	readonly name: string;
	readonly content: string;
	readonly constant: boolean;
	readonly keywords: readonly string[];
	readonly edited?: boolean;
	readonly disabled?: boolean;
	readonly locked?: boolean;
}

/**
 * 楼层沙箱与故事级常驻沙箱共用的酒馆前端垫片：
 * - 变量落 `mvu.*` 经受守网关校验（I16），`$native` 与 `SillyTavern.getContext()` 严格只读冻结；
 * - 提供 `window.Mvu`、完整只读 `SillyTavern.getContext()`、`injectPrompts`/`uninjectPrompts`、
 *   `getChatMessages`/`setChatMessages`/`createChatMessages`/`deleteChatMessages`（I4 仅隐藏/分支）、
 *   `getLorebookEntries`/`setLorebookEntries`/`createLorebookEntries`/`getWorldbook`/`setWorldbook`、
 *   带 `|` 管道的 `triggerSlash`、`generate`/`generateRaw`/`generateQuiet`（I18 + I11 门控）与 `overlay`；
 * - 每个脚本独立隔离执行，捕获 `SecurityError`（如访问 `parent.document`/`top.document`）不波及同页其它脚本。
 */
export interface StCardUiScriptInput {
	readonly storyId?: string;
	readonly rendererId?: string;
	readonly nodeId: string;
	readonly characterName: string;
	readonly userName?: string;
	readonly raw: string;
	readonly mvu: JsonValue;
	readonly nativeState?: JsonValue;
	readonly floorsWindow?: readonly StCardUiFloorWindowItem[];
	readonly loreEntries?: readonly StCardUiLoreItem[];
	readonly scripts: readonly Pick<StHelperScript, "id" | "name" | "content">[];
	readonly events: Readonly<Record<string, string>>;
	readonly maxContext?: number;
	readonly regexEnabled?: boolean;
	readonly tavernRegexes?: readonly StCardUiRegexSummary[];
	readonly regexDiagnostics?: readonly StDisplayRegexDiagnostic[];
	/** 当前故事真实启用的原生兼容能力声明（绝不虚报未启用项）。 */
	readonly ejsActive?: boolean;
	readonly mvuActive?: boolean;
	readonly worldbookName?: string;
	readonly cardScriptsMeta?: readonly {
		readonly id: string;
		readonly name: string;
		readonly enabled: boolean;
		readonly type: string;
	}[];
}

export function buildStCardUiScript(input: StCardUiScriptInput): string {
	const fallbackMessage: StCardUiFloorWindowItem = {
		message_id: 0,
		nodeId: input.nodeId,
		role: "assistant",
		name: input.characterName,
		message: input.raw,
		is_hidden: false,
		swipe_id: 0,
		swipes: [input.raw],
	};
	const initialFloors =
		input.floorsWindow && input.floorsWindow.length > 0
			? input.floorsWindow
			: [fallbackMessage];
	const bootstrap = JSON.stringify({
		storyId: input.storyId ?? "",
		rendererId: input.rendererId ?? "st-helper-host",
		nodeId: input.nodeId,
		characterName: input.characterName,
		userName: input.userName ?? "你",
		raw: input.raw,
		mvu: input.mvu,
		nativeState: input.nativeState ?? {},
		floorsWindow: initialFloors,
		loreEntries: input.loreEntries ?? [],
		events: input.events,
		maxContext: input.maxContext ?? 8192,
		regexEnabled: input.regexEnabled !== false,
		tavernRegexes: (input.tavernRegexes ?? []).map((entry) => ({
			id: entry.id,
			script_name: entry.name,
			name: entry.name,
			enabled: entry.enabled,
			run_on_edit: false,
			scope: entry.scope ?? "character",
			find_regex: entry.findRegex,
			replace_string: entry.replaceString,
			trim_strings: entry.trimStrings ? [...entry.trimStrings] : [],
			source: {
				user_input: false,
				ai_output: true,
				slash_command: false,
				world_info: false,
				reasoning: false,
			},
			destination: {
				display: true,
				prompt: false,
			},
			min_depth: null,
			max_depth: null,
		})),
		regexDiagnostics: input.regexDiagnostics ?? [],
		ejsActive: input.ejsActive === true,
		mvuActive: input.mvuActive === true,
		worldbookName: input.worldbookName ?? "",
		cardScriptsMeta: input.cardScriptsMeta ?? [],
	}).replaceAll("<", "\\u003c");
	const scriptsJson = JSON.stringify(
		input.scripts.map((script) => {
			const isModule = isEsModuleScript(script.content);
			return {
				id: script.id,
				name: script.name,
				content: rewriteStCompatParentRefs(script.content, {
					rewriteBareParentKnownProps: isModule,
				}),
				isModule,
			};
		}),
	).replaceAll("<", "\\u003c");

	return [
		"(function () {",
		buildShimStorageRuntime(bootstrap),
		"",
		buildShimEventsRuntime(),
		"",
		buildShimChatRuntime(),
		"",
		buildShimLoreRuntime(),
		"",
		buildShimSlashRuntime(),
		buildShimHostGlobalsRuntime(),
		"",
		buildShimStContextRuntime(),
		"",
		buildShimHostMessageListenerRuntime(),
		"",
		buildShimApiExportRuntime(),
		"",
		buildShimParentProxyRuntime(),
		"",
		buildShimScriptRunnerRuntime(scriptsJson),
		"})();",
	].join("\n");
}
