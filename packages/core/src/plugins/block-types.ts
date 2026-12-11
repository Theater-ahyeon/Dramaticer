import { DEFAULT_BLOCK_TYPES } from "../blocks/default-types.js";
import type {
	BlockTypeDefinition,
	BlockTypeRegistry,
} from "../blocks/types.js";
import { createBlockTypeRegistry } from "../blocks/types.js";
import type { PluginDefinition, PluginKernel } from "./contracts.js";
import { createStaticKernel } from "./static-kernel.js";

export {
	DEFAULT_BLOCK_TYPES,
	defaultBlockTypeRegistry,
} from "../blocks/default-types.js";
export {
	type ExternalBlockAliasRegistration,
	listRegisteredExternalBlockAliases,
	registerExternalBlockAliases,
	unregisterExternalBlockAliases,
} from "../domain/blocks.js";

/** 内置块类型插件：每个插件向内核注册一个块类型。 */
export interface BlockTypePlugin extends PluginDefinition {
	readonly definition: BlockTypeDefinition;
}

function blockTypePlugin(
	plugin: string,
	definition: BlockTypeDefinition,
): BlockTypePlugin {
	return {
		name: plugin,
		definition,
		apply(context) {
			context.blockType(definition);
		},
	};
}

const BLOCK_TYPE_PLUGIN_NAMES: Readonly<Record<string, string>> = {
	thinking: "block.thinking",
	选项: "block.options",
	状态栏: "block.status",
	变量更新: "block.variables",
	分析: "block.analysis",
	图片: "block.image",
	页眉: "block.header",
	悄悄话: "block.whisper",
	旁白: "block.narration",
	备忘: "block.memo",
	state_update: "block.state-update",
	plot_note: "block.plot-note",
	background: "block.background",
};

/** DESIGN §6 的原生协议块与 §11 的写入类文本标签；顺序即注册顺序。 */
export const BLOCK_TYPE_PLUGINS: readonly BlockTypePlugin[] =
	DEFAULT_BLOCK_TYPES.map((definition) => {
		const pluginName = BLOCK_TYPE_PLUGIN_NAMES[definition.name];
		if (pluginName === undefined) {
			throw new Error(`未知内置块类型：${definition.name}`);
		}
		return blockTypePlugin(pluginName, definition);
	});

/** 只装载内置块类型的内核；解析器的缺省块类型从这里取。 */
export const DEFAULT_BLOCK_TYPE_KERNEL: PluginKernel =
	createStaticKernel(BLOCK_TYPE_PLUGINS);

/** 按内核注册顺序读出块类型并复用 core 的块类型校验。 */
export function blockTypeRegistryFromKernel(
	kernel: PluginKernel,
): BlockTypeRegistry {
	const types = kernel.blockTypes().map((name) => {
		const definition = kernel.blockType(name);
		if (definition === null) {
			throw new Error(`块类型注册表缺少 ${name}`);
		}
		return definition;
	});
	return createBlockTypeRegistry(types);
}
