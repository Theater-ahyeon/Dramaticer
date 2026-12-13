import {
	type FloorRendererProvider,
	type FloorRendererSummary,
	type FloorRendererWritePolicy,
	type HostExtensions,
	type RegisteredFloorRenderer,
	type StorySandboxHostPayload,
	type StorySandboxHostPayloadInput,
	type StoryStore,
	createFloorRendererProviderRegistry,
	isJsonObject,
	readStoryPluginScopeState,
} from "@dramaticer/core";
import { registerStCompatCoreHooks } from "./block-aliases.js";
import { createStPersonaContentCodec } from "./st-content/persona.js";
import {
	ST_HELPER_RENDERER_ID,
	ST_RENDERER_ALLOWED_STATE_PREFIXES,
	ST_RENDERER_PERMISSIONS,
	isStRendererId,
	readStCardUiConfig,
	setStRendererEnabled,
	stRendererAllowedStatePrefixes,
	stRendererPermissions,
	stRendererSummaries,
} from "./st-renderer/config.js";
import { ST_HELPER_TAVERN_EVENTS } from "./st-renderer/helper-scripts.js";
import { createStCardFloorRenderer } from "./st-renderer/renderer.js";
import {
	type StCardUiFloorWindowItem,
	type StCardUiLoreItem,
	buildStCardUiScript,
	isEsModuleScript,
	wrapStCompatClassicScript,
	wrapStCompatModuleScript,
} from "./st-renderer/shim.js";
import { ST_PRESET_RAW_KV_KEY } from "./subplugins/importer.js";
import {
	createStCardContentCodec,
	createStCardSandboxPluginFactory,
	createStChatContentCodec,
	createStImageImportCodec,
	createStImporterPluginFactory,
	createStMvuPluginFactory,
	createStPresetContentCodec,
	createStPresetPluginFactory,
	createStTextTransformTester,
	createStWorldbookPluginFactory,
} from "./subplugins/index.js";
import { resolveStoryUserName } from "./subplugins/persona-name.js";
import { createStStoryMacroRuntime } from "./subplugins/story-macros.js";

const stFloorRendererProvider: FloorRendererProvider<StoryStore> = {
	id: "st-card-ui",
	listSummaries(store: StoryStore, storyId: string): FloorRendererSummary[] {
		return stRendererSummaries(readStCardUiConfig(store, storyId));
	},
	ownsRendererId(id: string): boolean {
		return isStRendererId(id);
	},
	setEnabled(
		store: StoryStore,
		storyId: string,
		id: string,
		enabled: boolean,
	): void {
		if (!isStRendererId(id)) {
			throw new Error(`未知的楼层渲染器：${id}`);
		}
		setStRendererEnabled(store, storyId, id, enabled);
	},
	createFloorRenderer(
		store: StoryStore,
		storyId: string,
	): RegisteredFloorRenderer | null {
		const definition = createStCardFloorRenderer(
			readStCardUiConfig(store, storyId),
			{
				userName: resolveStoryUserName(store, storyId, "你"),
				depthForNode(nodeId) {
					const path = store.getPathToHead(storyId);
					const index = path.findIndex((node) => node.id === nodeId);
					return index < 0 ? 0 : path.length - 1 - index;
				},
				createSubstitute(nodeId) {
					return createStStoryMacroRuntime(store, storyId, nodeId).engine
						.substitute;
				},
			},
		);
		return definition === null ? null : { plugin: "st-card-ui", definition };
	},
	getWritePolicy(
		store: StoryStore,
		storyId: string,
		id: string,
	): FloorRendererWritePolicy | null {
		if (!isStRendererId(id)) return null;
		const permissions = stRendererPermissions(store, storyId, id);
		if (permissions === null) return null;
		const allowedStatePrefixes = stRendererAllowedStatePrefixes(
			store,
			storyId,
			id,
		);
		return {
			permissions,
			...(allowedStatePrefixes === null ? {} : { allowedStatePrefixes }),
		};
	},
	createHostPayload(
		store: StoryStore,
		storyId: string,
		input: StorySandboxHostPayloadInput,
	): StorySandboxHostPayload | null {
		const config = readStCardUiConfig(store, storyId);
		if (
			config === null ||
			!config.helperEnabled ||
			config.scripts.length === 0
		) {
			return null;
		}
		const stateObj = isJsonObject(input.state) ? input.state : null;
		const mvu =
			stateObj !== null && isJsonObject(stateObj.mvu) ? stateObj.mvu : {};
		const rawLoreEntries =
			input.loreEntries as unknown as readonly StCardUiLoreItem[];
		let inlineLoreChars = 0;
		for (const item of rawLoreEntries) {
			inlineLoreChars +=
				typeof item?.content === "string" ? item.content.length : 0;
			if (inlineLoreChars > 128_000) break;
		}
		const scopeState = readStoryPluginScopeState(store, storyId);
		const enabledIds = scopeState.resolved.ok
			? scopeState.resolved.enabledIds
			: [];
		const ejsActive = enabledIds.includes("compat.st-worldbook");
		const mvuActive = enabledIds.includes("compat.st-mvu");
		const worldbookName =
			rawLoreEntries.length > 0 || ejsActive ? config.characterName : "";
		const rawPreset = store.getStoryValue(storyId, ST_PRESET_RAW_KV_KEY);
		const presetObj = isJsonObject(rawPreset) ? rawPreset : null;
		const presetName =
			presetObj && typeof presetObj.name === "string"
				? presetObj.name
				: undefined;
		const presetPrompts =
			presetObj && Array.isArray(presetObj.prompts)
				? presetObj.prompts
				: undefined;
		const presetExtensions =
			presetObj && isJsonObject(presetObj.extensions)
				? presetObj.extensions
				: undefined;
		const bootstrapScript = buildStCardUiScript({
			storyId,
			rendererId: ST_HELPER_RENDERER_ID,
			nodeId: input.headNodeId ?? storyId,
			characterName: config.characterName,
			...(config.characterDescription !== undefined
				? { characterDescription: config.characterDescription }
				: {}),
			...(presetName !== undefined ? { presetName } : {}),
			...(presetPrompts !== undefined ? { presetPrompts } : {}),
			...(presetExtensions !== undefined ? { presetExtensions } : {}),
			userName: resolveStoryUserName(store, storyId, "你"),
			raw: "",
			mvu,
			nativeState: input.nativeProjection,
			floorsWindow:
				input.floorsWindow as unknown as readonly StCardUiFloorWindowItem[],
			// 超大世界书（>128 KB）不内联塞进 bootstrap 脚本，避免 2.9 MB 阻塞首屏；脚本通过 readLore 桥按需异步读取。
			loreEntries: inlineLoreChars > 128_000 ? [] : rawLoreEntries,
			scripts: [],
			events: ST_HELPER_TAVERN_EVENTS,
			regexEnabled: config.regexEnabled,
			ejsActive,
			mvuActive,
			worldbookName,
			cardScriptsMeta: config.scripts.map((s) => ({
				id: s.id,
				name: s.name,
				enabled: true,
				type: "script",
			})),
			tavernRegexes: config.regexes.map((entry) => ({
				id: entry.id,
				name: entry.name,
				findRegex: entry.findRegex,
				replaceString: entry.replaceString,
				trimStrings: entry.trimStrings,
				enabled: config.regexEnabled,
				scope: "character" as const,
			})),
		});
		return {
			renderer: ST_HELPER_RENDERER_ID,
			characterName: config.characterName,
			permissions: [...ST_RENDERER_PERMISSIONS],
			allowedStatePrefixes: [...ST_RENDERER_ALLOWED_STATE_PREFIXES],
			bootstrapScript,
			scripts: config.scripts.map((s) => {
				const isModule = isEsModuleScript(s.content);
				return {
					id: s.id,
					name: s.name,
					content: isModule
						? wrapStCompatModuleScript(s.content, s.name, s.id)
						: wrapStCompatClassicScript(s.name, s.content, s.id),
					isModule,
				};
			}),
			events: ST_HELPER_TAVERN_EVENTS,
		};
	},
};

/**
 * 装配 SillyTavern 生态的编解码、正交子插件与楼层渲染适配扩展，仅由服务端组合根挂载（I15）。
 * 拆分为 5 个正交 Cordis 子插件：`compat.st-importer` / `compat.st-worldbook` / `compat.st-preset` / `compat.st-mvu` / `compat.st-card-sandbox`。
 */
export function createStCompatHostExtensions(): HostExtensions<StoryStore> {
	registerStCompatCoreHooks();
	return {
		content: {
			card: createStCardContentCodec(),
			preset: createStPresetContentCodec(),
			chat: createStChatContentCodec(),
			imageImport: createStImageImportCodec(),
			persona: createStPersonaContentCodec(),
		},
		floorRenderers: createFloorRendererProviderRegistry([
			stFloorRendererProvider,
		]),
		storyPlugins: [
			createStImporterPluginFactory(),
			createStWorldbookPluginFactory(),
			createStPresetPluginFactory(),
			createStMvuPluginFactory(),
			createStCardSandboxPluginFactory(),
		],
		textTransformTester: createStTextTransformTester(),
	};
}
