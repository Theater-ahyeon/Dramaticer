import { parseBlocks } from "../blocks/parser.js";
import type { ParsedContent } from "../blocks/types.js";
import {
	type FloorRenderBlock,
	type FloorRenderInput,
	type FloorRendererDefinition,
	assertSandboxBridgeCapabilities,
} from "../domain/extensions.js";
import {
	assertAllowedStatePrefixes,
	parseFloorRendererPattern,
} from "../domain/sandbox.js";
import type { PluginDefinition } from "./contracts.js";
import type {
	FloorRendererPayload,
	FloorRendererPlugin,
} from "./declarative.js";

export {
	DEFAULT_FLOOR_RENDER_BUDGET_MS,
	type FloorRenderBlock,
	type FloorRenderFailure,
	type FloorRenderInput,
	type FloorRenderOutcome,
	type FloorRenderRequest,
	type FloorRenderedContent,
	type FloorRenderedFloor,
	type FloorRendererDefinition,
	type RegisteredFloorRenderer,
	SANDBOX_BRIDGE_CAPABILITIES,
	type SandboxBridgeCapability,
	assertSandboxBridgeCapabilities,
	assertSandboxBridgeCapability,
	isSandboxBridgeCapability,
} from "../domain/extensions.js";
export {
	assertAllowedStatePrefixes,
	parseFloorRendererPattern,
} from "../domain/sandbox.js";

export function assertFloorRendererDefinition(
	definition: FloorRendererDefinition,
): void {
	if (typeof definition.id !== "string" || definition.id.trim().length === 0) {
		throw new Error("楼层渲染器的 id 必须是非空字符串");
	}
	if (
		typeof definition.name !== "string" ||
		definition.name.trim().length === 0
	) {
		throw new Error(`楼层渲染器 ${definition.id} 的显示名必须是非空字符串`);
	}
	if (typeof definition.render !== "function") {
		throw new Error(`楼层渲染器 ${definition.id} 必须有 render 方法`);
	}
	const blockTypes = definition.blockTypes ?? [];
	for (const [index, name] of blockTypes.entries()) {
		if (typeof name !== "string" || name.trim().length === 0) {
			throw new Error(
				`楼层渲染器 ${definition.id} 的 blockTypes[${index}] 必须是非空字符串`,
			);
		}
	}
	const patterns = definition.patterns ?? [];
	for (const [index, pattern] of patterns.entries()) {
		if (!(pattern instanceof RegExp)) {
			throw new Error(
				`楼层渲染器 ${definition.id} 的 patterns[${index}] 必须是正则`,
			);
		}
	}
	if (blockTypes.length === 0 && patterns.length === 0) {
		throw new Error(
			`楼层渲染器 ${definition.id} 至少要声明 blockTypes 或 patterns`,
		);
	}
	assertSandboxBridgeCapabilities(
		definition.permissions,
		`楼层渲染器 ${definition.id} 的 permissions`,
	);
	if (definition.allowedStatePrefixes !== undefined) {
		assertAllowedStatePrefixes(
			definition.allowedStatePrefixes,
			`楼层渲染器 ${definition.id} 的 allowedStatePrefixes`,
		);
	}
}

/** 楼层是否被认领：块类型命中任意一个，或正则命中原文。 */
export function floorRendererClaims(
	definition: FloorRendererDefinition,
	input: FloorRenderInput,
): boolean {
	for (const pattern of definition.patterns ?? []) {
		// 正则可能带 g 标志；每次匹配前复位，避免上一次的 lastIndex 影响判断。
		pattern.lastIndex = 0;
		if (pattern.test(input.raw)) return true;
	}
	for (const name of definition.blockTypes ?? []) {
		if (input.blocks.some((block) => block.name === name)) return true;
	}
	return false;
}

/** 把楼层原文解析成块列表；渲染器只读这些名字与块内原文。 */
export function readFloorRenderBlocks(
	raw: string,
): readonly FloorRenderBlock[] {
	const blocks: FloorRenderBlock[] = [];
	const visit = (items: readonly ParsedContent[]): void => {
		for (const item of items) {
			if (item.kind !== "block") continue;
			blocks.push({ name: item.name, raw: item.raw });
			visit(item.content);
		}
	};
	visit(parseBlocks(raw));
	return blocks;
}

export function escapeFloorHtml(text: string): string {
	return text
		.split("&")
		.join("&amp;")
		.split("<")
		.join("&lt;")
		.split(">")
		.join("&gt;")
		.split('"')
		.join("&quot;")
		.split("'")
		.join("&#39;");
}

/** 声明式渲染器：模板里的 `{{content}}` 换成转义后的楼层原文。 */
export function createDeclarativeFloorRenderer(
	plugin: FloorRendererPlugin,
): FloorRendererDefinition {
	const payload: FloorRendererPayload = plugin.payload;
	return {
		id: payload.id,
		name: payload.name,
		blockTypes: payload.blockTypes,
		patterns: payload.patterns.map((source) =>
			parseFloorRendererPattern(source),
		),
		permissions: payload.permissions,
		...(payload.allowedStatePrefixes === undefined
			? {}
			: { allowedStatePrefixes: payload.allowedStatePrefixes }),
		render: (input) => ({
			html: payload.template
				.split("{{content}}")
				.join(escapeFloorHtml(input.raw)),
			script: payload.script ?? null,
			style: payload.style ?? null,
		}),
	};
}

/** 声明式插件变成内核插件：装载时注册楼层渲染器，卸载时由内核回收。 */
export function createDeclarativeFloorRendererPlugin(
	plugin: FloorRendererPlugin,
): PluginDefinition {
	const definition = createDeclarativeFloorRenderer(plugin);
	return {
		name: `floor-renderer/${plugin.name}`,
		apply(context) {
			context.floorRenderer(definition);
		},
	};
}
