import {
	isRegisteredExternalBlockTag,
	listRegisteredExternalBlockAliases,
} from "../domain/blocks.js";
import { defaultBlockTypeRegistry } from "./default-types.js";
import {
	type BlockTypeDefinition,
	type BlockTypeRegistry,
	type ParsedBlock,
	type ParsedContent,
	createBlockTypeRegistry,
} from "./types.js";

export interface BlockParserOptions {
	/** 自定义块类型；与 `registry` 只能二选一。 */
	readonly types?: readonly BlockTypeDefinition[];
	readonly registry?: BlockTypeRegistry;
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

/** 增量解析标签块。推入的文本可以切在任意位置，包括标签中间。 */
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

	/** 已经推入的全部原文，包括尚未确定的标签前缀。 */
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

	/**
	 * 当前解析结果。末尾正好切在标签中间的字符还不确定，不会出现在结果里。
	 * 返回的是快照，后续 push 不会修改它。
	 */
	snapshot(): readonly ParsedContent[] {
		return cloneContent(this.#root);
	}

	/** 结束输入：把未完成的标签前缀当作普通文本，未闭合的块保留为 complete=false。 */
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
				// 不配对的闭合标签保留为原文，避免把内层块错误地结束掉。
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

/** 一次性解析完整文本；内部与增量解析走同一条路径。 */
export function parseBlocks(
	text: string,
	options: BlockParserOptions = {},
): readonly ParsedContent[] {
	const parser = new BlockParser(options);
	parser.push(text);
	return parser.finish();
}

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

interface TagToken {
	readonly start: number;
	readonly end: number;
	readonly isClose: boolean;
	readonly selfClosing?: boolean;
	readonly name: string;
}

function matchExternalAliasTagAt(raw: string, start: number): TagToken | null {
	if (raw[start] !== "<") return null;
	const len = raw.length;
	let cursor = start + 1;
	const isClose = cursor < len && raw[cursor] === "/";
	if (isClose) cursor += 1;
	const nameStart = cursor;
	while (cursor < len && !/[<>/\s]/.test(raw[cursor] ?? "")) {
		cursor += 1;
	}
	if (cursor === nameStart) return null;
	const name = raw.slice(nameStart, cursor);
	if (!isRegisteredExternalBlockTag(name)) return null;
	const closeGt = raw.indexOf(">", cursor);
	if (closeGt === -1) return null;
	const tail = raw.slice(cursor, closeGt).trim();
	if (isClose && tail.length > 0) return null;
	const selfClosing = !isClose && tail.endsWith("/");
	return {
		start,
		end: closeGt + 1,
		isClose,
		...(selfClosing ? { selfClosing: true } : {}),
		name: name.toLowerCase(),
	};
}

function scanTagTokens(
	raw: string,
	options: BlockParserOptions = {},
): readonly TagToken[] {
	const registry =
		options.registry ??
		(options.types
			? createBlockTypeRegistry(options.types)
			: defaultBlockTypeRegistry());
	const includeExternalAliases =
		options.registry === undefined &&
		options.types === undefined &&
		listRegisteredExternalBlockAliases().length > 0;
	const tags = registry.names
		.flatMap((name) => [`<${name}>`, `</${name}>`])
		.sort((left, right) => right.length - left.length);
	const tokens: TagToken[] = [];
	let index = 0;
	while (index < raw.length) {
		if (raw[index] !== "<") {
			const next = raw.indexOf("<", index);
			if (next === -1) break;
			index = next;
		}
		const rest = raw.slice(index);
		let matched: string | null = null;
		for (const tag of tags) {
			if (rest.startsWith(tag)) {
				matched = tag;
				break;
			}
		}
		if (matched !== null) {
			const isClose = matched.startsWith("</");
			tokens.push({
				start: index,
				end: index + matched.length,
				isClose,
				name: isClose ? matched.slice(2, -1) : matched.slice(1, -1),
			});
			index += matched.length;
		} else if (includeExternalAliases) {
			const extToken = matchExternalAliasTagAt(raw, index);
			if (extToken !== null) {
				tokens.push(extToken);
				index = extToken.end;
			} else {
				index += 1;
			}
		} else {
			index += 1;
		}
	}
	return tokens;
}

function hasIncompleteBlock(items: readonly ParsedContent[]): boolean {
	for (const item of items) {
		if (item.kind !== "block") continue;
		if (!item.complete || hasIncompleteBlock(item.content)) return true;
	}
	return false;
}

/**
 * 校验局部重写或截断续写的字符区间（I4 段落边界守卫）：
 * - 禁止把块标签字面量切开；
 * - 禁止跨越未闭合的块标签（或落在未闭合块内部截断）；
 * - 局部重写禁止跨越空行段落边界只选半段。
 */
export function validateBlockSpanBoundary(
	raw: string,
	start: number,
	end: number,
	mode: "replace" | "truncate_continue",
	options: BlockParserOptions = {},
): void {
	if (
		!Number.isInteger(start) ||
		!Number.isInteger(end) ||
		start < 0 ||
		end > raw.length ||
		start >= end
	) {
		throw new Error("选中的字符范围超出楼层原文边界");
	}
	const tokens = scanTagTokens(raw, options);
	for (const token of tokens) {
		if (
			(start > token.start && start < token.end) ||
			(end > token.start && end < token.end)
		) {
			throw new Error("选中范围不能切开块标签");
		}
	}
	if (mode === "truncate_continue") {
		const prefixParsed = parseBlocks(raw.slice(0, end), options);
		if (hasIncompleteBlock(prefixParsed)) {
			throw new Error("截断位置不能落在未闭合的块标签内");
		}
		return;
	}
	const openStackBefore = (pos: number): string[] => {
		const stack: string[] = [];
		for (const token of tokens) {
			if (token.end > pos) break;
			if (token.selfClosing) continue;
			if (!token.isClose) {
				stack.push(token.name);
			} else if (stack.at(-1) === token.name) {
				stack.pop();
			}
		}
		return stack;
	};
	const beforeStack = openStackBefore(start);
	const afterStack = openStackBefore(end);
	if (
		beforeStack.length !== afterStack.length ||
		beforeStack.some((name, idx) => afterStack[idx] !== name)
	) {
		throw new Error("选中范围不能跨越未闭合的块标签");
	}
	const sliceTokens = tokens.filter(
		(token) => token.start >= start && token.end <= end,
	);
	const innerStack: string[] = [];
	for (const token of sliceTokens) {
		if (token.selfClosing) continue;
		if (!token.isClose) {
			innerStack.push(token.name);
		} else if (innerStack.at(-1) === token.name) {
			innerStack.pop();
		} else {
			throw new Error("选中范围不能包含不配对的闭合块标签");
		}
	}
	if (innerStack.length > 0) {
		throw new Error("选中范围不能跨越未闭合的块标签");
	}
	const selected = raw.slice(start, end);
	if (/\r?\n\s*\r?\n/.test(selected)) {
		const alignedStart = start === 0 || raw[start - 1] === "\n";
		const alignedEnd =
			end === raw.length || raw[end] === "\n" || raw[end] === "\r";
		if (!alignedStart || !alignedEnd) {
			throw new Error(
				"局部重写不能跨段落只选半句，请对齐完整段落或在单段内框选",
			);
		}
	}
}
