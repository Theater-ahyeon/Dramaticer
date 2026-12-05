import {
	type FloorRendererProvider,
	type FloorRendererSummary,
	type FloorRendererWritePolicy,
	type HostExtensions,
	type RegisteredFloorRenderer,
	type StoryStore,
	createFloorRendererProviderRegistry,
} from "@dramaticer/core";
import {
	isStRendererId,
	readStCardUiConfig,
	setStRendererEnabled,
	stRendererAllowedStatePrefixes,
	stRendererPermissions,
	stRendererSummaries,
} from "./st-renderer/config.js";
import { createStCardFloorRenderer } from "./st-renderer/renderer.js";
import {
	createStCardContentCodec,
	createStChatContentCodec,
	createStImageImportCodec,
	createStImporterPluginFactory,
	createStMvuPluginFactory,
	createStPresetContentCodec,
	createStPresetPluginFactory,
	createStWorldbookPluginFactory,
} from "./subplugins/index.js";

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
};

/**
 * 装配 SillyTavern 生态的编解码、正交子插件与楼层渲染适配扩展，仅由服务端组合根挂载（I15）。
 * 拆分为 4 个正交 Cordis 子插件：`compat.st-importer` / `compat.st-worldbook` / `compat.st-preset` / `compat.st-mvu`。
 */
export function createStCompatHostExtensions(): HostExtensions<StoryStore> {
	return {
		content: {
			card: createStCardContentCodec(),
			preset: createStPresetContentCodec(),
			chat: createStChatContentCodec(),
			imageImport: createStImageImportCodec(),
		},
		floorRenderers: createFloorRendererProviderRegistry([
			stFloorRendererProvider,
		]),
		storyPlugins: [
			createStImporterPluginFactory(),
			createStWorldbookPluginFactory(),
			createStPresetPluginFactory(),
			createStMvuPluginFactory(),
		],
	};
}
