import {
	type JsonValue,
	SANDBOX_PROMPT_INJECTIONS_KV_KEY,
	type SandboxBridgeCapability,
	type SandboxDomainGroup,
	type SandboxPromptInjection,
	type StoryStore,
	classifySandboxDomainHint,
	createTokenEstimator,
	isJsonObject,
	mergeSandboxDomainHint,
	readStorySandboxPromptInjections,
	scanSandboxDomains,
} from "@dramaticer/core";
import type { StCharacterCard } from "../character-card.js";
import type { StRegexScript } from "../preset.js";
import {
	type StDisplayRegex,
	collectStDisplayRegexes,
	scanDisplayRegexDomains,
	toStDisplayRegexes,
} from "./display.js";
import {
	extractGzipDecodedTexts,
	scanGzipEncodedDomains,
} from "./gzip-scan.js";
import { discoverStHelperScripts } from "./helper-scripts.js";
import { containsDirectStHtml } from "./renderer.js";

/** ST 兼容层在故事上的渲染配置；核心不读这个键，只有 st-compat 认识。 */
export const ST_CARD_UI_KEY = "st.compat.cardUi";

export const ST_CONTENT_RENDERER_ID = "st-content-regex";
export const ST_HELPER_RENDERER_ID = "st-helper-host";

export const ST_RENDERER_IDS = [
	ST_CONTENT_RENDERER_ID,
	ST_HELPER_RENDERER_ID,
] as const;

export type StRendererId = (typeof ST_RENDERER_IDS)[number];

/**
 * ST 卡片渲染器声明的 L0 13 能力列表（高权限能力在运行时默认关闭，须玩家显式授予 I18）。
 */
export const ST_RENDERER_PERMISSIONS: readonly SandboxBridgeCapability[] = [
	"readState",
	"openImage",
	"storage",
	"events",
	"overlay",
	"readFloors",
	"readLore",
	"fillInput",
	"sendMessage",
	"writeState",
	"mutateFloors",
	"writeLore",
	"backgroundGenerate",
];

/** ST 渲染器写域严格锁定在 `mvu.*`，严禁覆写原生 `character.*` / `scene.*`（§2.2、I15）。 */
export const ST_RENDERER_ALLOWED_STATE_PREFIXES: readonly string[] = ["mvu"];

const ST_RENDERER_NAMES: Readonly<Record<StRendererId, string>> = {
	[ST_CONTENT_RENDERER_ID]: "酒馆美化正则",
	[ST_HELPER_RENDERER_ID]: "酒馆助手脚本",
};

export interface StCardUiScript {
	readonly id: string;
	readonly name: string;
	readonly content: string;
}

export interface StCardUiConfig {
	readonly version: 1;
	readonly characterName: string;
	readonly characterDescription?: string;
	readonly regexEnabled: boolean;
	readonly helperEnabled: boolean;
	/** 无正则与脚本、但开场白含直出 HTML 的纯 HTML 卡片兜底标记。 */
	readonly directHtmlEnabled?: boolean;
	readonly regexes: readonly StDisplayRegex[];
	readonly scripts: readonly StCardUiScript[];
}

export interface StRendererSummary {
	readonly id: StRendererId;
	readonly plugin: string;
	readonly name: string;
	readonly permissions: readonly SandboxBridgeCapability[];
	readonly enabled: boolean;
}

export interface StCardUiImportResult {
	readonly config: StCardUiConfig | null;
	readonly domains: readonly string[];
	readonly domainHints?: Readonly<Record<string, SandboxDomainGroup>>;
}

export function isStRendererId(value: unknown): value is StRendererId {
	return (
		typeof value === "string" &&
		(ST_RENDERER_IDS as readonly string[]).includes(value)
	);
}

export function readStCardUiConfig(
	store: StoryStore,
	storyId: string,
): StCardUiConfig | null {
	const value = store.getStoryValue(storyId, ST_CARD_UI_KEY);
	if (value === null) return null;
	if (!isJsonObject(value)) {
		throw new Error(`故事的 ${ST_CARD_UI_KEY} 必须是对象`);
	}
	if (value.version !== 1) {
		throw new Error(`${ST_CARD_UI_KEY}.version 只支持 1`);
	}
	const characterName = readString(value.characterName, "characterName");
	const regexEnabled = readBoolean(value.regexEnabled, "regexEnabled");
	const helperEnabled = readBoolean(value.helperEnabled, "helperEnabled");
	if (!Array.isArray(value.regexes)) {
		throw new Error(`${ST_CARD_UI_KEY}.regexes 必须是数组`);
	}
	const regexes = value.regexes.map((item, index) =>
		readRegex(item, `regexes[${index}]`),
	);
	if (!Array.isArray(value.scripts)) {
		throw new Error(`${ST_CARD_UI_KEY}.scripts 必须是数组`);
	}
	const scripts = value.scripts.map((item, index) =>
		readScript(item, `scripts[${index}]`),
	);
	const directHtmlEnabled =
		value.directHtmlEnabled === undefined
			? false
			: readBoolean(value.directHtmlEnabled, "directHtmlEnabled");
	const characterDescription =
		value.characterDescription === undefined
			? undefined
			: readString(value.characterDescription, "characterDescription");
	return {
		version: 1,
		characterName,
		...(characterDescription !== undefined ? { characterDescription } : {}),
		regexEnabled,
		helperEnabled,
		...(directHtmlEnabled ? { directHtmlEnabled: true } : {}),
		regexes,
		scripts,
	};
}

function saveStCardUiConfig(
	store: StoryStore,
	storyId: string,
	config: StCardUiConfig,
): StCardUiConfig {
	store.setStoryValue(storyId, ST_CARD_UI_KEY, config as unknown as JsonValue);
	return config;
}

/**
 * 导入角色卡时把显示层正则与启用的助手脚本转成 st-compat 的渲染配置。
 * 卡里没有这两类内容时清掉旧配置；升级卡时保留玩家已经调好的开关。
 */
export function importStCardUi(
	store: StoryStore,
	storyId: string,
	card: StCharacterCard,
	options: { readonly presetRegexScripts?: readonly StRegexScript[] } = {},
): StCardUiImportResult {
	const previous = readStCardUiConfig(store, storyId);
	const regexes = collectStDisplayRegexes(
		card,
		options.presetRegexScripts ?? [],
	);
	const scripts = discoverStHelperScripts(card)
		.filter((script) => script.enabled && script.type === "script")
		.map((script) => ({
			id: script.id,
			name: script.name,
			content: script.content,
		}));
	const greetings = [
		card.firstMessage,
		...card.alternateGreetings,
		...card.groupOnlyGreetings,
	].filter((text) => text.length > 0);
	const hasDirectHtml = greetings.some((text) => containsDirectStHtml(text));
	if (regexes.length === 0 && scripts.length === 0 && !hasDirectHtml) {
		store.setStoryValue(storyId, ST_CARD_UI_KEY, null);
		return { config: null, domains: [], domainHints: {} };
	}
	const config: StCardUiConfig = {
		version: 1,
		characterName: card.name,
		...(card.description.length > 0
			? { characterDescription: card.description }
			: {}),
		regexEnabled: previous?.regexEnabled ?? true,
		helperEnabled: previous?.helperEnabled ?? true,
		...(hasDirectHtml ? { directHtmlEnabled: true } : {}),
		regexes,
		scripts,
	};
	const scanned = scanStCardUiDomainsWithHints(
		regexes,
		scripts,
		hasDirectHtml ? greetings : [],
	);
	return {
		config: saveStCardUiConfig(store, storyId, config),
		domains: scanned.domains,
		domainHints: scanned.domainHints,
	};
}

/** 预设里带的显示层正则并进当前故事；没有卡配置时也能单独启用。 */
export function importStPresetRegexes(
	store: StoryStore,
	storyId: string,
	presetScripts: readonly StRegexScript[],
	characterName: string,
): StCardUiImportResult {
	const incoming = toStDisplayRegexes(presetScripts);
	if (incoming.length === 0) return { config: null, domains: [] };
	const previous = readStCardUiConfig(store, storyId);
	const seen = new Set<string>();
	const regexes: StDisplayRegex[] = [];
	for (const entry of [...(previous?.regexes ?? []), ...incoming]) {
		if (seen.has(entry.id)) continue;
		seen.add(entry.id);
		regexes.push(entry);
	}
	const config: StCardUiConfig = {
		version: 1,
		characterName: previous?.characterName ?? characterName,
		regexEnabled: previous?.regexEnabled ?? true,
		helperEnabled: previous?.helperEnabled ?? false,
		regexes,
		scripts: previous?.scripts ?? [],
	};
	return {
		config: saveStCardUiConfig(store, storyId, config),
		domains: scanDisplayRegexDomains(incoming),
	};
}

/** 设定页的开关：只改一个渲染插件，另一个保持原样。 */
export function setStRendererEnabled(
	store: StoryStore,
	storyId: string,
	id: StRendererId,
	enabled: boolean,
): StCardUiConfig {
	if (typeof enabled !== "boolean") {
		throw new Error("enabled 必须是布尔值");
	}
	const config = readStCardUiConfig(store, storyId);
	if (config === null) {
		throw new Error("这个故事没有酒馆卡片渲染配置");
	}
	if (id === ST_CONTENT_RENDERER_ID) {
		if (config.regexes.length === 0 && config.directHtmlEnabled !== true) {
			throw new Error("这张卡没有可用的美化正则");
		}
		return saveStCardUiConfig(store, storyId, {
			...config,
			regexEnabled: enabled,
		});
	}
	if (config.scripts.length === 0) {
		throw new Error("这张卡没有启用的酒馆助手脚本");
	}
	return saveStCardUiConfig(store, storyId, {
		...config,
		helperEnabled: enabled,
	});
}

/** 渲染器列表里只列真的有内容的插件。 */
export function stRendererSummaries(
	config: StCardUiConfig | null,
): StRendererSummary[] {
	if (config === null) return [];
	const summaries: StRendererSummary[] = [];
	if (config.regexes.length > 0 || config.directHtmlEnabled === true) {
		summaries.push(summary(ST_CONTENT_RENDERER_ID, config.regexEnabled));
	}
	if (config.scripts.length > 0) {
		summaries.push(summary(ST_HELPER_RENDERER_ID, config.helperEnabled));
	}
	return summaries;
}

function summary(id: StRendererId, enabled: boolean): StRendererSummary {
	return {
		id,
		plugin: id,
		name: ST_RENDERER_NAMES[id],
		permissions: ST_RENDERER_PERMISSIONS,
		enabled,
	};
}

/** 写状态的权限查询；不认识的 id 与关掉的插件都返回 null。 */
export function stRendererPermissions(
	store: StoryStore,
	storyId: string,
	id: string,
): readonly SandboxBridgeCapability[] | null {
	const config = readStCardUiConfig(store, storyId);
	if (config === null) return null;
	for (const entry of stRendererSummaries(config)) {
		if (entry.id === id) return entry.enabled ? entry.permissions : null;
	}
	return null;
}

/** ST 渲染器的写域前缀策略；未启用或非 ST 渲染器返回 null。 */
export function stRendererAllowedStatePrefixes(
	store: StoryStore,
	storyId: string,
	id: string,
): readonly string[] | null {
	return stRendererPermissions(store, storyId, id) === null
		? null
		: ST_RENDERER_ALLOWED_STATE_PREFIXES;
}

function scanStCardUiDomainsWithHints(
	regexes: readonly StDisplayRegex[],
	scripts: readonly StCardUiScript[],
	extraTexts: readonly string[] = [],
): {
	readonly domains: string[];
	readonly domainHints: Record<string, SandboxDomainGroup>;
} {
	const found = new Set(scanDisplayRegexDomains(regexes));
	const contextTexts: string[] = [];
	for (const entry of regexes) {
		contextTexts.push(entry.replaceString);
		for (const decoded of extractGzipDecodedTexts(entry.replaceString)) {
			contextTexts.push(decoded);
			for (const domain of scanSandboxDomains(decoded)) found.add(domain);
		}
	}
	for (const script of scripts) {
		contextTexts.push(script.content);
		for (const domain of scanSandboxDomains(script.content)) found.add(domain);
		for (const decoded of extractGzipDecodedTexts(script.content)) {
			contextTexts.push(decoded);
			for (const domain of scanSandboxDomains(decoded)) found.add(domain);
		}
	}
	for (const text of extraTexts) {
		contextTexts.push(text);
		for (const domain of scanSandboxDomains(text)) found.add(domain);
		for (const domain of scanGzipEncodedDomains(text)) found.add(domain);
		for (const decoded of extractGzipDecodedTexts(text)) {
			contextTexts.push(decoded);
		}
	}
	const domains = [...found].sort();
	const domainHints: Record<string, SandboxDomainGroup> = {};
	for (const domain of domains) {
		domainHints[domain] = mergeSandboxDomainHint(
			domainHints[domain],
			classifySandboxDomainHint(domain, contextTexts),
		);
	}
	return { domains, domainHints };
}

function readRegex(value: unknown, path: string): StDisplayRegex {
	if (!isJsonObject(value)) {
		throw new Error(`${ST_CARD_UI_KEY}.${path} 必须是对象`);
	}
	return {
		id: readString(value.id, `${path}.id`),
		name: readString(value.name, `${path}.name`),
		findRegex: readNonEmptyString(value.findRegex, `${path}.findRegex`),
		replaceString: readString(value.replaceString, `${path}.replaceString`),
		trimStrings: readStringArray(value.trimStrings, `${path}.trimStrings`),
		substituteRegex:
			value.substituteRegex === null || value.substituteRegex === undefined
				? null
				: readNumber(value.substituteRegex, `${path}.substituteRegex`),
		...(Array.isArray(value.placement)
			? {
					placement: value.placement.map((item, index) =>
						readNumber(item, `${path}.placement[${index}]`),
					),
				}
			: {}),
		...(value.minDepth === null || value.minDepth === undefined
			? {}
			: { minDepth: readNumber(value.minDepth, `${path}.minDepth`) }),
		...(value.maxDepth === null || value.maxDepth === undefined
			? {}
			: { maxDepth: readNumber(value.maxDepth, `${path}.maxDepth`) }),
		...(value.markdownOnly === undefined
			? {}
			: {
					markdownOnly: readBoolean(value.markdownOnly, `${path}.markdownOnly`),
				}),
	};
}

function readScript(value: unknown, path: string): StCardUiScript {
	if (!isJsonObject(value)) {
		throw new Error(`${ST_CARD_UI_KEY}.${path} 必须是对象`);
	}
	return {
		id: readString(value.id, `${path}.id`),
		name: readString(value.name, `${path}.name`),
		content: readString(value.content, `${path}.content`),
	};
}

function readString(value: unknown, path: string): string {
	if (typeof value !== "string") {
		throw new Error(`${ST_CARD_UI_KEY}.${path} 必须是字符串`);
	}
	return value;
}

function readNonEmptyString(value: unknown, path: string): string {
	const text = readString(value, path);
	if (text.length === 0) {
		throw new Error(`${ST_CARD_UI_KEY}.${path} 不能为空`);
	}
	return text;
}

function readBoolean(value: unknown, path: string): boolean {
	if (typeof value !== "boolean") {
		throw new Error(`${ST_CARD_UI_KEY}.${path} 必须是布尔值`);
	}
	return value;
}

function readNumber(value: unknown, path: string): number {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new Error(`${ST_CARD_UI_KEY}.${path} 必须是数字`);
	}
	return value;
}

function readStringArray(value: unknown, path: string): string[] {
	if (!Array.isArray(value)) {
		throw new Error(`${ST_CARD_UI_KEY}.${path} 必须是数组`);
	}
	return value.map((item, index) => readString(item, `${path}[${index}]`));
}

export interface SandboxPromptPlanItem {
	readonly injection: SandboxPromptInjection;
	readonly tokens: number;
}

export interface SandboxPromptPlan {
	readonly fingerprint: string;
	readonly items: readonly SandboxPromptPlanItem[];
}

const EMPTY_SANDBOX_PROMPT_PLAN: SandboxPromptPlan = Object.freeze({
	fingerprint: "empty",
	items: Object.freeze([]),
});

const sandboxPromptPlanCache = new WeakMap<
	object,
	Map<string, SandboxPromptPlan>
>();

/**
 * 惰性增量重算并缓存故事的沙箱临时注入计划（`SANDBOX_PROMPT_INJECTIONS_KV_KEY`）。
 * 注入池未变化时直接命中缓存（空池 O(1) 返回），变更时仅重算注入列表与 token 估算，
 * 避免拆毁并重建整个 `StoryRuntime` / `StoryAssembledScope`。
 */
export function readLazySandboxPromptPlan(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): SandboxPromptPlan {
	const raw = store.getStoryValue(storyId, SANDBOX_PROMPT_INJECTIONS_KV_KEY);
	if (raw === null || (Array.isArray(raw) && raw.length === 0)) {
		const byStory = sandboxPromptPlanCache.get(store);
		byStory?.delete(storyId);
		return EMPTY_SANDBOX_PROMPT_PLAN;
	}
	const fingerprint = JSON.stringify(raw);
	let byStory = sandboxPromptPlanCache.get(store);
	if (byStory === undefined) {
		byStory = new Map();
		sandboxPromptPlanCache.set(store, byStory);
	}
	const cached = byStory.get(storyId);
	if (cached !== undefined && cached.fingerprint === fingerprint) {
		return cached;
	}
	const estimator = createTokenEstimator();
	const items: SandboxPromptPlanItem[] = readStorySandboxPromptInjections(
		store,
		storyId,
	)
		.filter(
			(item) => item.position !== "none" && item.content.trim().length > 0,
		)
		.map((item, idx) => ({ item, idx }))
		.sort((a, b) => a.item.order - b.item.order || a.idx - b.idx)
		.map(({ item }) => ({
			injection: item,
			tokens: estimator(item.content),
		}));
	const plan: SandboxPromptPlan = { fingerprint, items };
	if (byStory.size >= 64) {
		const oldest = byStory.keys().next().value;
		if (oldest !== undefined) byStory.delete(oldest);
	}
	byStory.set(storyId, plan);
	return plan;
}

export function invalidateLazySandboxPromptPlan(
	store: object,
	storyId: string,
): void {
	sandboxPromptPlanCache.get(store)?.delete(storyId);
}
