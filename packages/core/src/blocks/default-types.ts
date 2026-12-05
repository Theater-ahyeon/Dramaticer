import { IMAGE_BLOCK_TEMPLATE } from "./templates.js";
import {
	type BlockTypeDefinition,
	type BlockTypeRegistry,
	createBlockTypeRegistry,
} from "./types.js";

/** DESIGN §6 的原生协议块与 §11 的写入类文本标签；顺序即注册顺序。 */
export const DEFAULT_BLOCK_TYPES: readonly BlockTypeDefinition[] = [
	{
		name: "thinking",
		display: { kind: "hidden" },
		context: { kind: "drop" },
		semantics: { kind: "none" },
	},
	{
		name: "选项",
		display: { kind: "native", component: "options" },
		context: { kind: "keep" },
		semantics: { kind: "none" },
	},
	{
		name: "状态栏",
		display: { kind: "native", component: "status" },
		context: { kind: "keep" },
		semantics: { kind: "none" },
	},
	{
		name: "变量更新",
		display: { kind: "hidden" },
		context: { kind: "drop" },
		semantics: { kind: "none" },
	},
	{
		name: "分析",
		display: { kind: "native", component: "analysis" },
		context: { kind: "keep" },
		semantics: { kind: "none" },
	},
	{
		name: "图片",
		display: { kind: "html", template: IMAGE_BLOCK_TEMPLATE },
		context: { kind: "keep" },
		semantics: { kind: "none" },
	},
	{
		name: "页眉",
		display: { kind: "native", component: "header" },
		context: { kind: "keep" },
		semantics: { kind: "none" },
	},
	{
		name: "悄悄话",
		display: { kind: "native", component: "whisper" },
		context: { kind: "keep" },
		semantics: { kind: "none" },
	},
	{
		name: "旁白",
		display: { kind: "native", component: "narration" },
		context: { kind: "keep" },
		semantics: { kind: "none" },
	},
	{
		name: "备忘",
		display: { kind: "native", component: "memo" },
		context: { kind: "keep" },
		semantics: { kind: "none" },
	},
	{
		name: "state_update",
		display: { kind: "hidden" },
		context: { kind: "drop" },
		semantics: { kind: "none" },
	},
	{
		name: "plot_note",
		display: { kind: "hidden" },
		context: { kind: "drop" },
		semantics: { kind: "none" },
	},
	{
		name: "background",
		display: { kind: "native", component: "background" },
		context: { kind: "drop" },
		semantics: { kind: "none" },
	},
];

const DEFAULT_REGISTRY: BlockTypeRegistry =
	createBlockTypeRegistry(DEFAULT_BLOCK_TYPES);

/** 缺省块类型注册表；解析器与历史视图在没有传块类型时从这里取。 */
export function defaultBlockTypeRegistry(): BlockTypeRegistry {
	return DEFAULT_REGISTRY;
}
