import { hashDeterministicHex } from "../domain/compiled-turn.js";
import type { JsonValue } from "../json.js";
import type { TokenEstimator } from "../tokens.js";
import { createTokenEstimator } from "../tokens.js";
import {
	DEFAULT_HISTORY_BLOCK_POLICY,
	type HistoryBlockPolicy,
	type HistoryViewOmission,
	renderHistoryView,
} from "./history.js";
import type { BlockTypeDefinition, BlockTypeRegistry } from "./types.js";

/**
 * 楼层派生 prompt 视图的解析器版本号（§2.3）。
 * 调整块解析/剥离语义时递增，避免静默击穿或复用过期派生视图。
 */
export const PROMPT_VIEW_PARSER_VERSION = 1;

/** 故事级自定义剥离标签与写作修订号在 story_kv 中的键名。 */
export const CUSTOM_STRIP_TAGS_KV_KEY = "prompt.custom_strip_tags";
const WRITING_REVISION_KV_KEY = "context.writing_revision";

const DEFAULT_CACHE_CAPACITY = 2_048;
const FENCED_CODE = /```[\s\S]*?(?:```|$)/g;
const VALID_TAG_NAME = /^[\p{L}\p{N}_-]+$/u;

export interface PromptViewCacheKeyInput {
	readonly parserVersion?: number;
	readonly policy?: HistoryBlockPolicy;
	/** 是否处于忽略显示类块的旧楼层桶（depth >= recentRawFloors）。 */
	readonly omitDisplayBlocks: boolean;
	readonly customStripTags?: readonly string[];
	/** 启用的 prompt 正则指纹；未启用时为空字符串。 */
	readonly regexFingerprint?: string;
}

export interface CachedNodePromptView {
	readonly text: string;
	readonly viewCacheKey: string;
	readonly omitted: readonly HistoryViewOmission[];
}

export interface NodePromptViewRenderInput {
	readonly nodeId: string;
	readonly raw: string;
	readonly depth: number;
	readonly policy?: HistoryBlockPolicy;
	readonly recentRawFloors?: number;
	readonly customStripTags?: readonly string[];
	readonly regexFingerprint?: string;
	readonly parserVersion?: number;
	readonly estimator?: TokenEstimator;
	readonly types?: readonly BlockTypeDefinition[];
	readonly registry?: BlockTypeRegistry;
	readonly cache?: PromptViewCache;
}

/** 归一化自定义剥离标签列表（去重、小写、排序）。 */
export function normalizeCustomStripTags(
	tags: readonly string[] | undefined,
): readonly string[] {
	if (tags === undefined || tags.length === 0) return [];
	const seen = new Set<string>();
	for (const raw of tags) {
		const trimmed = raw.trim().toLowerCase();
		if (trimmed.length === 0) continue;
		if (!VALID_TAG_NAME.test(trimmed)) {
			throw new Error(`自定义剥离标签名不合法：${raw}`);
		}
		seen.add(trimmed);
	}
	return [...seen].sort();
}

export function hashCustomStripTags(
	tags: readonly string[] | undefined,
): string {
	const normalized = normalizeCustomStripTags(tags);
	if (normalized.length === 0) return "none";
	return hashDeterministicHex(JSON.stringify(normalized), 16);
}

/** 计算节点级派生 prompt 视图缓存键（parserVersion + customStripTagsHash + regexFingerprint + policy）。 */
export function computePromptViewCacheKey(
	input: PromptViewCacheKeyInput,
): string {
	const policy = input.policy ?? DEFAULT_HISTORY_BLOCK_POLICY;
	const sortedOverrides = Object.keys(policy.overrides)
		.sort()
		.map((name) => [name, policy.overrides[name]]);
	const payload = JSON.stringify({
		v: input.parserVersion ?? PROMPT_VIEW_PARSER_VERSION,
		mode: policy.mode,
		overrides: sortedOverrides,
		omitDisplay: input.omitDisplayBlocks,
		strip: hashCustomStripTags(input.customStripTags),
		regex: input.regexFingerprint ?? "",
	});
	return hashDeterministicHex(payload, 24);
}

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripTagsFromChunk(
	chunk: string,
	tags: readonly string[],
	onStrip: (tag: string, matched: string) => void,
): string {
	let output = chunk;
	for (const tag of tags) {
		const pattern = new RegExp(
			`<${escapeRegExp(tag)}(?:\\s[^>]*)?>[\\s\\S]*?</${escapeRegExp(tag)}>`,
			"gi",
		);
		output = output.replace(pattern, (matched) => {
			onStrip(tag, matched);
			return "";
		});
	}
	return output;
}

/** 按围栏代码块安全剥离自定义标签，不改写原文（I8）。 */
export function stripCustomTags(
	text: string,
	tags: readonly string[] | undefined,
	onStrip?: (tag: string, matched: string) => void,
): string {
	const normalized = normalizeCustomStripTags(tags);
	if (normalized.length === 0 || text.length === 0) return text;
	const callback = onStrip ?? (() => {});
	let result = "";
	let last = 0;
	for (const match of text.matchAll(FENCED_CODE)) {
		const start = match.index;
		result += stripTagsFromChunk(text.slice(last, start), normalized, callback);
		result += match[0];
		last = start + match[0].length;
	}
	result += stripTagsFromChunk(text.slice(last), normalized, callback);
	return result.replace(/\n{3,}/g, "\n\n").trim();
}

/** 有界 LRU 节点派生 prompt 视图缓存：同一 nodeId + cacheKey 命中零重复解析。 */
export class PromptViewCache {
	readonly #capacity: number;
	readonly #entries = new Map<string, CachedNodePromptView>();
	#hits = 0;
	#misses = 0;

	constructor(capacity = DEFAULT_CACHE_CAPACITY) {
		if (!Number.isInteger(capacity) || capacity < 1) {
			throw new Error("PromptViewCache 容量必须是正整数");
		}
		this.#capacity = capacity;
	}

	get hits(): number {
		return this.#hits;
	}

	get misses(): number {
		return this.#misses;
	}

	get size(): number {
		return this.#entries.size;
	}

	get(
		nodeId: string,
		viewCacheKey: string,
		rawHash = "",
	): CachedNodePromptView | undefined {
		const key = `${nodeId}\u0000${rawHash}\u0000${viewCacheKey}`;
		const found = this.#entries.get(key);
		if (found === undefined) {
			this.#misses += 1;
			return undefined;
		}
		this.#hits += 1;
		this.#entries.delete(key);
		this.#entries.set(key, found);
		return found;
	}

	set(nodeId: string, value: CachedNodePromptView, rawHash = ""): void {
		const key = `${nodeId}\u0000${rawHash}\u0000${value.viewCacheKey}`;
		if (this.#entries.has(key)) {
			this.#entries.delete(key);
		} else if (this.#entries.size >= this.#capacity) {
			const oldest = this.#entries.keys().next().value;
			if (oldest !== undefined) this.#entries.delete(oldest);
		}
		this.#entries.set(key, value);
	}

	clear(): void {
		this.#entries.clear();
		this.#hits = 0;
		this.#misses = 0;
	}
}

const DEFAULT_PROMPT_VIEW_CACHE = new PromptViewCache();

export function defaultPromptViewCache(): PromptViewCache {
	return DEFAULT_PROMPT_VIEW_CACHE;
}

/** 渲染并缓存单个楼层节点的派生 prompt 视图。 */
export function renderCachedNodePromptView(
	input: NodePromptViewRenderInput,
): CachedNodePromptView {
	const policy = input.policy ?? DEFAULT_HISTORY_BLOCK_POLICY;
	const recentRawFloors = input.recentRawFloors ?? 1;
	const omitDisplayBlocks =
		policy.mode === "default" && input.depth >= recentRawFloors;
	const viewCacheKey = computePromptViewCacheKey({
		parserVersion: input.parserVersion,
		policy,
		omitDisplayBlocks,
		customStripTags: input.customStripTags,
		regexFingerprint: input.regexFingerprint,
	});
	const rawHash = hashDeterministicHex(input.raw, 16);
	const cache = input.cache ?? DEFAULT_PROMPT_VIEW_CACHE;
	const cached = cache.get(input.nodeId, viewCacheKey, rawHash);
	if (cached !== undefined) return cached;

	const estimator = input.estimator ?? createTokenEstimator();
	const view = renderHistoryView([{ raw: input.raw, depth: input.depth }], {
		policy,
		recentRawFloors,
		estimator,
		types: input.types,
		registry: input.registry,
	});
	const baseText = view.texts[0] ?? "";
	const omittedMap = new Map<string, { characters: number; tokens: number }>();
	for (const item of view.trace.omitted) {
		omittedMap.set(item.blockType, {
			characters: item.characters,
			tokens: item.tokens,
		});
	}
	const text = stripCustomTags(
		baseText,
		input.customStripTags,
		(tag, matched) => {
			const label = `自定义:${tag}`;
			const cur = omittedMap.get(label) ?? { characters: 0, tokens: 0 };
			cur.characters += matched.length;
			cur.tokens += estimator(matched);
			omittedMap.set(label, cur);
		},
	);
	const omitted = [...omittedMap.entries()]
		.map(([blockType, stat]) => ({ blockType, ...stat }))
		.sort(
			(left, right) =>
				right.characters - left.characters ||
				left.blockType.localeCompare(right.blockType),
		);
	const entry: CachedNodePromptView = Object.freeze({
		text,
		viewCacheKey,
		omitted: Object.freeze(omitted),
	});
	cache.set(input.nodeId, entry, rawHash);
	return entry;
}

export interface StoryKvReader {
	getStoryValue(storyId: string, key: string): JsonValue | null;
}

export interface StoryKvWriter extends StoryKvReader {
	setStoryValue(storyId: string, key: string, value: JsonValue | null): void;
}

/** 读取故事配置的自定义剥离标签；未配置或损坏时返回空数组。 */
export function readStoryCustomStripTags(
	store: StoryKvReader,
	storyId: string,
): readonly string[] {
	const value = store.getStoryValue(storyId, CUSTOM_STRIP_TAGS_KV_KEY);
	if (!Array.isArray(value)) return [];
	const strings = value.filter(
		(item): item is string => typeof item === "string",
	);
	try {
		return normalizeCustomStripTags(strings);
	} catch {
		return [];
	}
}

/** 构造与历史槽位一致的节点级 prompt 视图 token 计量回调。 */
export function createPromptViewNodeTokenEstimator(
	store: StoryKvReader,
	storyId: string,
	options: {
		readonly policy?: HistoryBlockPolicy;
		readonly recentRawFloors?: number;
		readonly customStripTags?: readonly string[];
		readonly regexFingerprint?: string;
		readonly estimator?: TokenEstimator;
		readonly cache?: PromptViewCache;
	} = {},
): (
	node: { readonly id: string; readonly raw: string },
	index: number,
	windowNodes: readonly { readonly id: string }[],
) => number {
	const estimator = options.estimator ?? createTokenEstimator();
	const policy = options.policy ?? DEFAULT_HISTORY_BLOCK_POLICY;
	const recentRawFloors = options.recentRawFloors ?? 1;
	const customStripTags =
		options.customStripTags ?? readStoryCustomStripTags(store, storyId);
	return (node, index, windowNodes) => {
		const depth = windowNodes.length - 1 - index;
		const view = renderCachedNodePromptView({
			nodeId: node.id,
			raw: node.raw,
			depth,
			policy,
			recentRawFloors,
			customStripTags,
			regexFingerprint: options.regexFingerprint,
			estimator,
			cache: options.cache,
		});
		return view.text.trim().length === 0 ? 0 : estimator(view.text);
	};
}

/** 写入故事级自定义剥离标签并校验合法性，同时递增 writing_revision。 */
export function writeStoryCustomStripTags(
	store: StoryKvWriter,
	storyId: string,
	tags: readonly string[],
): readonly string[] {
	const normalized = normalizeCustomStripTags(tags);
	store.setStoryValue(
		storyId,
		CUSTOM_STRIP_TAGS_KV_KEY,
		normalized.length === 0 ? null : [...normalized],
	);
	const current = store.getStoryValue(storyId, WRITING_REVISION_KV_KEY);
	const next =
		typeof current === "number" && Number.isInteger(current) && current >= 0
			? current + 1
			: 1;
	store.setStoryValue(storyId, WRITING_REVISION_KV_KEY, next);
	return normalized;
}
