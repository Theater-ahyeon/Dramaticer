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
} from "@dramaticer/core";
import { createStPersonaContentCodec } from "./st-content/persona.js";
import { ST_HELPER_TAVERN_EVENTS } from "./st-helper-host/events.js";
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
import { createStCardFloorRenderer } from "./st-renderer/renderer.js";
import {
	type StCardUiFloorWindowItem,
	type StCardUiLoreItem,
	buildStCardUiScript,
	wrapStCompatClassicScript,
	wrapStCompatModuleScript,
} from "./st-renderer/shim.js";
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
			{ userName: resolveStoryUserName(store, storyId, "你") },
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
		const bootstrapScript = buildStCardUiScript({
			storyId,
			rendererId: ST_HELPER_RENDERER_ID,
			nodeId: input.headNodeId ?? storyId,
			characterName: config.characterName,
			userName: resolveStoryUserName(store, storyId, "你"),
			raw: "",
			mvu,
			nativeState: input.nativeProjection,
			floorsWindow:
				input.floorsWindow as unknown as readonly StCardUiFloorWindowItem[],
			loreEntries: input.loreEntries as unknown as readonly StCardUiLoreItem[],
			scripts: [],
			events: ST_HELPER_TAVERN_EVENTS,
			regexEnabled: config.regexEnabled,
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
				const isModule =
					/^\s*(?:import(?:\s+[\s\S]*?\s+from\s+|\s*["'])|export\s+)/m.test(
						s.content,
					);
				return {
					id: s.id,
					name: s.name,
					content: isModule
						? wrapStCompatModuleScript(s.content)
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
