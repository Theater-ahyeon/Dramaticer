import type {
	BlockContextStrategy,
	BlockDisplayStrategy,
	BlockParserOptions,
	BlockSemanticsStrategy,
	BlockTypeDefinition,
	BlockTypeRegistry,
	ParsedBlock,
	ParsedContent,
} from "@dramaticer/core";

/** HTML 显示模板里的占位符；显示层把它替换成转义后的块原文。 */
export const BLOCK_TEMPLATE_CONTENT_TOKEN = "{{content}}";

/**
 * 图片块的沙箱模板：只加载经过父页面校验的单个地址，点击后请求放大。
 * 模板在 iframe 里执行，块原文始终按文本转义后替换。
 */
export const IMAGE_BLOCK_TEMPLATE = `<style>
img {
	display: block;
	max-width: 100%;
	height: auto;
	border-radius: 8px;
	cursor: zoom-in;
}
</style>
<img src="${BLOCK_TEMPLATE_CONTENT_TOKEN}" alt="剧情插图">
<script>
(function () {
	var image = document.querySelector("img");
	image.addEventListener("click", function () {
		parent.postMessage({ type: "action", action: { kind: "zoom" } }, "*");
	});
})();
</script>`;

/** 选项块每行一个选项；界面点击与导出配对共用同一处切分规则。 */
export const OPTION_BLOCK_NAME = "选项";

/** 把一个选项块的原文切成选项行：去掉首尾空白，跳过空行。 */
export function splitOptionLines(raw: string): readonly string[] {
	const lines: string[] = [];
	for (const line of raw.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.length > 0) lines.push(trimmed);
	}
	return lines;
}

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

function assertBlockName(name: string): void {
	if (typeof name !== "string" || name.length === 0) {
		throw new Error("块类型名必须是非空字符串");
	}
	if (/[<>/\s]/.test(name)) {
		throw new Error(`块类型名不能包含 '<'、'>'、'/' 或空白：${name}`);
	}
}

function assertDisplayStrategy(
	display: BlockDisplayStrategy,
	name: string,
): void {
	if (display.kind === "native") {
		if (display.component.length === 0) {
			throw new Error(`块类型 ${name} 的 native 组件名不能为空`);
		}
		return;
	}
	if (display.kind === "html") {
		if (display.template.length === 0) {
			throw new Error(`块类型 ${name} 的 html 模板不能为空`);
		}
		return;
	}
	if (display.kind !== "hidden") {
		throw new Error(`块类型 ${name} 的显示策略未知：${String(display)}`);
	}
}

function assertContextStrategy(
	context: BlockContextStrategy,
	name: string,
): void {
	if (context.kind === "keep-depth") {
		if (!Number.isInteger(context.depth) || context.depth < 1) {
			throw new Error(`块类型 ${name} 的 keep-depth 深度必须是正整数`);
		}
		return;
	}
	if (
		context.kind !== "keep" &&
		context.kind !== "drop" &&
		context.kind !== "compress"
	) {
		throw new Error(`块类型 ${name} 的上下文策略未知：${String(context)}`);
	}
}

function assertSemanticsStrategy(
	semantics: BlockSemanticsStrategy,
	name: string,
): void {
	if (semantics.kind === "handler") {
		if (typeof semantics.apply !== "function") {
			throw new Error(`块类型 ${name} 的语义处理器必须是函数`);
		}
		return;
	}
	if (semantics.kind !== "none") {
		throw new Error(`块类型 ${name} 的语义策略未知：${String(semantics)}`);
	}
}

/** 创建跨端块类型注册表（零 Node 依赖，与 core 保持逐字语义一致）。 */
export function createBlockTypeRegistry(
	types: readonly BlockTypeDefinition[],
): BlockTypeRegistry {
	const byName = new Map<string, BlockTypeDefinition>();
	for (const type of types) {
		assertBlockName(type.name);
		if (byName.has(type.name)) {
			throw new Error(`块类型重复注册：${type.name}`);
		}
		assertDisplayStrategy(type.display, type.name);
		assertContextStrategy(type.context, type.name);
		assertSemanticsStrategy(type.semantics, type.name);
		byName.set(type.name, type);
	}
	return {
		get(name: string): BlockTypeDefinition | null {
			return byName.get(name) ?? null;
		},
		names: [...byName.keys()],
	};
}

const DEFAULT_REGISTRY: BlockTypeRegistry =
	createBlockTypeRegistry(DEFAULT_BLOCK_TYPES);

/** 缺省块类型注册表；前端与协议层在没有传块类型时从这里取。 */
export function defaultBlockTypeRegistry(): BlockTypeRegistry {
	return DEFAULT_REGISTRY;
}

interface MutableText {
	kind: "text";
	text: string;
}

interface MutableBlock {
	kind: "block";
	name: string;
	type: BlockTypeDefinition;
	complete: boolean;
	content: MutableContent[];
}

type MutableContent = MutableText | MutableBlock;

function cloneContent(items: readonly MutableContent[]): ParsedContent[] {
	return items.map((item) =>
		item.kind === "text" ? { kind: "text", text: item.text } : cloneBlock(item),
	);
}

function cloneBlock(block: MutableBlock): ParsedBlock {
	const content = cloneContent(block.content);
	return {
		kind: "block",
		name: block.name,
		type: block.type,
		complete: block.complete,
		content,
		raw: content
			.map((item) => (item.kind === "text" ? item.text : item.raw))
			.join(""),
	};
}

/** 跨端增量标签块解析器（纯 JS，零 Node 原生依赖）。 */
export class BlockParser {
	readonly #registry: BlockTypeRegistry;
	readonly #tags: readonly string[];
	readonly #root: MutableContent[] = [];
	readonly #stack: MutableBlock[] = [];
	#pending = "";
	#raw = "";
	#finished = false;

	constructor(options: BlockParserOptions = {}) {
		if (options.types !== undefined && options.registry !== undefined) {
			throw new Error("块解析器不能同时指定 types 与 registry");
		}
		this.#registry =
			options.registry ??
			(options.types
				? createBlockTypeRegistry(options.types)
				: defaultBlockTypeRegistry());
		this.#tags = this.#registry.names
			.flatMap((name) => [`<${name}>`, `</${name}>`])
			.sort((left, right) => right.length - left.length);
	}

	get raw(): string {
		return this.#raw;
	}

	push(chunk: string): void {
		if (this.#finished) {
			throw new Error("块解析器已经结束，不能再推入文本");
		}
		if (typeof chunk !== "string") {
			throw new TypeError("推入块解析器的内容必须是字符串");
		}
		this.#raw += chunk;
		const input = this.#pending + chunk;
		this.#pending = "";
		this.#scan(input);
	}

	snapshot(): readonly ParsedContent[] {
		return cloneContent(this.#root);
	}

	finish(): readonly ParsedContent[] {
		if (!this.#finished) {
			if (this.#pending.length > 0) {
				this.#appendText(this.#pending);
				this.#pending = "";
			}
			this.#finished = true;
		}
		return this.snapshot();
	}

	#scan(input: string): void {
		let index = 0;
		while (index < input.length) {
			if (input[index] !== "<") {
				const next = input.indexOf("<", index);
				if (next === -1) {
					this.#appendText(input.slice(index));
					return;
				}
				this.#appendText(input.slice(index, next));
				index = next;
				continue;
			}
			const rest = input.slice(index);
			const tag = this.#matchTag(rest);
			if (tag !== null) {
				this.#handleTag(tag);
				index += tag.length;
				continue;
			}
			if (this.#isTagPrefix(rest)) {
				this.#pending = rest;
				return;
			}
			this.#appendText("<");
			index += 1;
		}
	}

	#matchTag(rest: string): string | null {
		for (const tag of this.#tags) {
			if (rest.startsWith(tag)) return tag;
		}
		return null;
	}

	#isTagPrefix(rest: string): boolean {
		for (const tag of this.#tags) {
			if (rest.length < tag.length && tag.startsWith(rest)) return true;
		}
		return false;
	}

	#handleTag(tag: string): void {
		if (tag.startsWith("</")) {
			const name = tag.slice(2, -1);
			const top = this.#stack.at(-1);
			if (top !== undefined && top.name === name) {
				top.complete = true;
				this.#stack.pop();
			} else {
				this.#appendText(tag);
			}
			return;
		}
		const name = tag.slice(1, -1);
		const type = this.#registry.get(name);
		if (type === null) {
			this.#appendText(tag);
			return;
		}
		const block: MutableBlock = {
			kind: "block",
			name,
			type,
			complete: false,
			content: [],
		};
		this.#children().push(block);
		this.#stack.push(block);
	}

	#children(): MutableContent[] {
		const top = this.#stack.at(-1);
		return top === undefined ? this.#root : top.content;
	}

	#appendText(text: string): void {
		if (text.length === 0) return;
		const children = this.#children();
		const last = children.at(-1);
		if (last !== undefined && last.kind === "text") {
			last.text += text;
			return;
		}
		children.push({ kind: "text", text });
	}
}

/** 一次性解析完整文本；与 core `parseBlocks` 保持跨端逐字一致。 */
export function parseBlocks(
	text: string,
	options: BlockParserOptions = {},
): readonly ParsedContent[] {
	const parser = new BlockParser(options);
	parser.push(text);
	return parser.finish();
}
