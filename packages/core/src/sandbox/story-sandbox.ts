import { parseDeclarativePlugin } from "../domain/declarative-parsers.js";
import type { FloorRendererPlugin } from "../domain/declarative-plugins.js";
import {
	type SandboxBridgeCapability,
	isHighPrivilegeSandboxCapability,
} from "../domain/extensions.js";
import { type JsonObject, type JsonValue, isJsonObject } from "../json.js";
import type { StoryStore } from "../store/story-store.js";
import {
	type SandboxDomainGroup,
	type SandboxDomainGroups,
	assertSandboxDomain,
	isSandboxDomainGroup,
	mergeSandboxDomainHint,
	scanSandboxDomains,
} from "./domains.js";

const ALLOWED_DOMAINS_KEY = "sandbox.allowedDomains";
const ALLOWED_DOMAIN_GROUPS_KEY = "sandbox.allowedDomainGroups";
const DETECTED_DOMAINS_KEY = "sandbox.detectedDomains";
const DETECTED_DOMAIN_HINTS_KEY = "sandbox.detectedDomainHints";
const GRANTED_CAPABILITIES_KEY = "sandbox.grantedCapabilities";
const ALLOW_DYNAMIC_EVAL_KEY = "sandbox.allowDynamicEval";
const HIDDEN_NODES_KEY = "sandbox.hiddenNodes";
const RENDERERS_KEY = "sandbox.renderers";

export const SANDBOX_RENDERER_SOURCES = ["card", "player"] as const;

export type SandboxRendererSource = (typeof SANDBOX_RENDERER_SOURCES)[number];

export interface StoredFloorRenderer {
	readonly id: string;
	/** 声明式插件名；同一张卡升级时按它替换。 */
	readonly plugin: string;
	readonly name: string;
	readonly source: SandboxRendererSource;
	readonly installedAt: string;
	/** 玩家可以关掉某个渲染器；关掉后楼层回到原生正文显示。 */
	readonly enabled: boolean;
	readonly definition: FloorRendererPlugin;
}

export interface StorySandboxRendererSummary {
	readonly id: string;
	readonly plugin: string;
	readonly name: string;
	readonly permissions: readonly SandboxBridgeCapability[];
	readonly enabled: boolean;
}

/** 故事级的联网允许名单（三分组）与检测结果；默认都不联网。 */
export function readStorySandboxDomains(
	store: StoryStore,
	storyId: string,
): {
	readonly allowed: readonly string[];
	readonly allowedGroups: SandboxDomainGroups;
	readonly detected: readonly string[];
} {
	const allowedGroups = readDomainGroups(store, storyId);
	const union = [
		...new Set([
			...allowedGroups.media,
			...allowedGroups.cdn,
			...allowedGroups.api,
		]),
	].sort();
	return {
		allowed: union,
		allowedGroups,
		detected: readDomainList(store, storyId, DETECTED_DOMAINS_KEY),
	};
}

function readDomainGroups(
	store: StoryStore,
	storyId: string,
): SandboxDomainGroups {
	const raw = store.getStoryValue(storyId, ALLOWED_DOMAIN_GROUPS_KEY);
	if (raw === null) {
		const legacy = readDomainList(store, storyId, ALLOWED_DOMAINS_KEY);
		return { media: legacy, cdn: [], api: [] };
	}
	if (!isJsonObject(raw)) {
		throw new Error(`故事的 ${ALLOWED_DOMAIN_GROUPS_KEY} 必须是对象`);
	}
	const readGroup = (key: SandboxDomainGroup): string[] => {
		const val = raw[key];
		if (val === undefined || val === null) return [];
		if (!Array.isArray(val)) {
			throw new Error(`故事的 ${ALLOWED_DOMAIN_GROUPS_KEY}.${key} 必须是数组`);
		}
		return [
			...new Set(
				val.map((item, index) =>
					assertSandboxDomain(
						item,
						`${ALLOWED_DOMAIN_GROUPS_KEY}.${key}[${index}]`,
					),
				),
			),
		].sort();
	};
	return {
		media: readGroup("media"),
		cdn: readGroup("cdn"),
		api: readGroup("api"),
	};
}

function writeDomainGroups(
	store: StoryStore,
	storyId: string,
	groups: SandboxDomainGroups,
): { readonly allowed: string[]; readonly allowedGroups: SandboxDomainGroups } {
	const normalized: SandboxDomainGroups = {
		media: [...new Set(groups.media.map((d) => assertSandboxDomain(d)))].sort(),
		cdn: [...new Set(groups.cdn.map((d) => assertSandboxDomain(d)))].sort(),
		api: [...new Set(groups.api.map((d) => assertSandboxDomain(d)))].sort(),
	};
	const union = [
		...new Set([...normalized.media, ...normalized.cdn, ...normalized.api]),
	].sort();
	store.setStoryValue(storyId, ALLOWED_DOMAIN_GROUPS_KEY, {
		media: [...normalized.media],
		cdn: [...normalized.cdn],
		api: [...normalized.api],
	});
	store.setStoryValue(storyId, ALLOWED_DOMAINS_KEY, [...union]);
	return { allowed: union, allowedGroups: normalized };
}

function readDomainList(
	store: StoryStore,
	storyId: string,
	key: string,
): string[] {
	const value = store.getStoryValue(storyId, key);
	if (value === null) return [];
	if (!Array.isArray(value)) {
		throw new Error(`故事的 ${key} 必须是数组`);
	}
	return value.map((item, index) =>
		assertSandboxDomain(item, `${key}[${index}]`),
	);
}

function writeDomainList(
	store: StoryStore,
	storyId: string,
	key: string,
	domains: readonly string[],
): string[] {
	const unique = [...new Set(domains.map((item) => assertSandboxDomain(item)))];
	unique.sort();
	store.setStoryValue(storyId, key, unique as JsonValue);
	return unique;
}

/** 玩家逐个允许或取消允许；只动这一条，保存后立即生效。默认安全落入 `media` 分组。 */
export function allowStorySandboxDomain(
	store: StoryStore,
	storyId: string,
	domain: unknown,
	allowed: boolean,
	group?: SandboxDomainGroup,
): string[] {
	if (group !== undefined && !isSandboxDomainGroup(group)) {
		throw new Error(`未知的沙箱域名分组：${String(group)}`);
	}
	const normalized = assertSandboxDomain(domain);
	const current = readDomainGroups(store, storyId);
	if (allowed) {
		const targetGroup: SandboxDomainGroup = group ?? "media";
		const nextGroups: SandboxDomainGroups = {
			media:
				targetGroup === "media"
					? [...current.media, normalized]
					: [...current.media],
			cdn:
				targetGroup === "cdn" ? [...current.cdn, normalized] : [...current.cdn],
			api:
				targetGroup === "api" ? [...current.api, normalized] : [...current.api],
		};
		return writeDomainGroups(store, storyId, nextGroups).allowed;
	}
	const nextGroups: SandboxDomainGroups = {
		media:
			group === undefined || group === "media"
				? current.media.filter((item) => item !== normalized)
				: [...current.media],
		cdn:
			group === undefined || group === "cdn"
				? current.cdn.filter((item) => item !== normalized)
				: [...current.cdn],
		api:
			group === undefined || group === "api"
				? current.api.filter((item) => item !== normalized)
				: [...current.api],
	};
	return writeDomainGroups(store, storyId, nextGroups).allowed;
}

export function setStorySandboxAllowedDomains(
	store: StoryStore,
	storyId: string,
	domains: readonly string[],
	group: SandboxDomainGroup = "media",
): string[] {
	const current = readDomainGroups(store, storyId);
	const nextGroups: SandboxDomainGroups = {
		media: group === "media" ? domains : current.media,
		cdn: group === "cdn" ? domains : current.cdn,
		api: group === "api" ? domains : current.api,
	};
	return writeDomainGroups(store, storyId, nextGroups).allowed;
}

/** 沙箱脚本设置的楼层隐藏列表（仅影响显示视图，不动 nodes.raw）。 */
export function readStoryHiddenFloorIds(
	store: StoryStore,
	storyId: string,
): string[] {
	const value = store.getStoryValue(storyId, HIDDEN_NODES_KEY);
	if (value === null) return [];
	if (!Array.isArray(value)) return [];
	return [
		...new Set(
			value.filter(
				(item): item is string => typeof item === "string" && item.length > 0,
			),
		),
	];
}

export function setStoryFloorHidden(
	store: StoryStore,
	storyId: string,
	nodeId: string,
	hidden: boolean,
): string[] {
	if (typeof nodeId !== "string" || nodeId.trim().length === 0) {
		throw new Error("nodeId 必须是非空字符串");
	}
	const current = readStoryHiddenFloorIds(store, storyId);
	const next = hidden
		? current.includes(nodeId)
			? current
			: [...current, nodeId]
		: current.filter((id) => id !== nodeId);
	store.setStoryValue(storyId, HIDDEN_NODES_KEY, next as JsonValue);
	return next;
}

/** 检测结果只增不减：脚本改过后旧域名仍列着，玩家可以自己取消允许。 */
export function recordStorySandboxDetectedDomains(
	store: StoryStore,
	storyId: string,
	domains: readonly string[],
): string[] {
	const current = readDomainList(store, storyId, DETECTED_DOMAINS_KEY);
	return writeDomainList(store, storyId, DETECTED_DOMAINS_KEY, [
		...current,
		...domains,
	]);
}

/** 读取已持久化的域名分组提示（供扩展在导入期按完整脚本文本预分类，含解压后载荷）。 */
export function readStorySandboxDetectedDomainHints(
	store: StoryStore,
	storyId: string,
): Record<string, SandboxDomainGroup> {
	const raw = store.getStoryValue(storyId, DETECTED_DOMAIN_HINTS_KEY);
	if (!isJsonObject(raw)) return {};
	const out: Record<string, SandboxDomainGroup> = {};
	for (const [domain, group] of Object.entries(raw)) {
		if (!isSandboxDomainGroup(group)) continue;
		try {
			out[assertSandboxDomain(domain)] = group;
		} catch {
			// 忽略历史异常键
		}
	}
	return out;
}

/** 合并并持久化检测到的域名分组提示（只升级高风险级别：`api` > `cdn` > `media`）。 */
export function recordStorySandboxDetectedDomainHints(
	store: StoryStore,
	storyId: string,
	hints: Readonly<Record<string, SandboxDomainGroup>>,
): Record<string, SandboxDomainGroup> {
	const merged = readStorySandboxDetectedDomainHints(store, storyId);
	const touched: string[] = [];
	for (const [rawDomain, group] of Object.entries(hints)) {
		if (!isSandboxDomainGroup(group)) continue;
		const domain = assertSandboxDomain(rawDomain);
		merged[domain] = mergeSandboxDomainHint(merged[domain], group);
		touched.push(domain);
	}
	if (touched.length > 0) {
		recordStorySandboxDetectedDomains(store, storyId, touched);
		store.setStoryValue(storyId, DETECTED_DOMAIN_HINTS_KEY, merged);
	}
	return merged;
}

/** 故事级显式授予的高权限沙箱能力；默认空列表（全部关闭，I18）。 */
export function readStorySandboxGrantedCapabilities(
	store: StoryStore,
	storyId: string,
): SandboxBridgeCapability[] {
	const value = store.getStoryValue(storyId, GRANTED_CAPABILITIES_KEY);
	if (value === null) return [];
	if (!Array.isArray(value)) {
		throw new Error(`故事的 ${GRANTED_CAPABILITIES_KEY} 必须是数组`);
	}
	const seen = new Set<SandboxBridgeCapability>();
	for (const [index, item] of value.entries()) {
		if (typeof item !== "string" || !isHighPrivilegeSandboxCapability(item)) {
			throw new Error(
				`${GRANTED_CAPABILITIES_KEY}[${index}] 必须是高权限沙箱能力`,
			);
		}
		seen.add(item as SandboxBridgeCapability);
	}
	return [...seen];
}

/** 开启或关闭一项故事级高权限沙箱能力授权（I18）。 */
export function setStorySandboxCapabilityGranted(
	store: StoryStore,
	storyId: string,
	capability: SandboxBridgeCapability,
	granted: boolean,
): SandboxBridgeCapability[] {
	if (!isHighPrivilegeSandboxCapability(capability)) {
		throw new Error(`只有高权限沙箱能力需要显式授权：${capability}`);
	}
	if (typeof granted !== "boolean") {
		throw new Error("granted 必须是布尔值");
	}
	const current = readStorySandboxGrantedCapabilities(store, storyId);
	const next = granted
		? current.includes(capability)
			? current
			: [...current, capability]
		: current.filter((item) => item !== capability);
	store.setStoryValue(storyId, GRANTED_CAPABILITIES_KEY, next);
	return next;
}

/** 故事级动态脚本求值（CSP `'unsafe-eval'`）显式开关；默认关闭（I18）。 */
export function readStorySandboxDynamicEval(
	store: StoryStore,
	storyId: string,
): boolean {
	return store.getStoryValue(storyId, ALLOW_DYNAMIC_EVAL_KEY) === true;
}

/** 开启或关闭单故事动态脚本求值（仅影响该故事 CSP，仍无同源/Cookie/密钥暴露，I18）。 */
export function setStorySandboxDynamicEval(
	store: StoryStore,
	storyId: string,
	allowed: boolean,
): boolean {
	if (typeof allowed !== "boolean") {
		throw new Error("allowDynamicEval 必须是布尔值");
	}
	store.setStoryValue(storyId, ALLOW_DYNAMIC_EVAL_KEY, allowed);
	return allowed;
}

/** 从卡的 `extensions.dramaticer.plugins` 里安装随卡带的渲染器；其它插件类型忽略。 */
export function installStoryFloorRenderer(
	store: StoryStore,
	storyId: string,
	plugin: FloorRendererPlugin,
	source: SandboxRendererSource,
): StoredFloorRenderer {
	if (plugin.kind !== "floor-renderer") {
		throw new Error(`插件 ${plugin.name} 不是楼层渲染器`);
	}
	const renderers = [...readStoryFloorRenderers(store, storyId)];
	const collision = renderers.find(
		(entry) => entry.id === plugin.payload.id && entry.plugin !== plugin.name,
	);
	if (collision !== undefined) {
		throw new Error(
			`楼层渲染器 id 重复：${plugin.payload.id}（已经由 ${collision.plugin} 声明）`,
		);
	}
	const previous = renderers.find((entry) => entry.plugin === plugin.name);
	const record: StoredFloorRenderer = {
		id: plugin.payload.id,
		plugin: plugin.name,
		name: plugin.payload.name,
		source,
		installedAt: new Date().toISOString(),
		enabled: previous?.enabled ?? true,
		definition: plugin,
	};
	const next = renderers.filter((entry) => entry.plugin !== plugin.name);
	next.push(record);
	store.setStoryValue(
		storyId,
		RENDERERS_KEY,
		next.map((entry) => serializeRenderer(entry)),
	);
	recordStorySandboxDetectedDomains(
		store,
		storyId,
		scanFloorRendererDomains(plugin),
	);
	return record;
}

export function readStoryFloorRenderers(
	store: StoryStore,
	storyId: string,
): readonly StoredFloorRenderer[] {
	const value = store.getStoryValue(storyId, RENDERERS_KEY);
	if (value === null) return [];
	if (!Array.isArray(value)) {
		throw new Error(`故事的 ${RENDERERS_KEY} 必须是数组`);
	}
	return value.map((item, index) =>
		readRenderer(item, `${RENDERERS_KEY}[${index}]`),
	);
}

export function storySandboxRendererSummaries(
	store: StoryStore,
	storyId: string,
): StorySandboxRendererSummary[] {
	return readStoryFloorRenderers(store, storyId).map((entry) => ({
		id: entry.id,
		plugin: entry.plugin,
		name: entry.name,
		permissions: entry.definition.payload.permissions,
		enabled: entry.enabled,
	}));
}

/** 开启或关掉一个已安装的楼层渲染器；关掉后这个渲染器不再认领楼层。 */
export function setStoryFloorRendererEnabled(
	store: StoryStore,
	storyId: string,
	id: string,
	enabled: boolean,
): StoredFloorRenderer {
	if (typeof enabled !== "boolean") {
		throw new Error("enabled 必须是布尔值");
	}
	const renderers = [...readStoryFloorRenderers(store, storyId)];
	const index = renderers.findIndex((entry) => entry.id === id);
	if (index < 0) {
		throw new Error(`楼层渲染器不存在：${id}`);
	}
	const updated: StoredFloorRenderer = {
		...(renderers[index] as StoredFloorRenderer),
		enabled,
	};
	renderers[index] = updated;
	store.setStoryValue(
		storyId,
		RENDERERS_KEY,
		renderers.map((entry) => serializeRenderer(entry)),
	);
	return updated;
}

/** 渲染器模板、脚本与样式里出现的外部域名。 */
export function scanFloorRendererDomains(
	plugin: FloorRendererPlugin,
): string[] {
	const found = new Set<string>();
	for (const text of [
		plugin.payload.template,
		plugin.payload.script ?? "",
		plugin.payload.style ?? "",
	]) {
		for (const domain of scanSandboxDomains(text)) found.add(domain);
	}
	return [...found].sort();
}

function serializeFloorRendererPlugin(plugin: FloorRendererPlugin): JsonObject {
	const { payload } = plugin;
	return {
		format: plugin.format,
		formatVersion: plugin.formatVersion,
		name: plugin.name,
		version: plugin.version,
		...(plugin.title === undefined ? {} : { title: plugin.title }),
		...(plugin.description === undefined
			? {}
			: { description: plugin.description }),
		kind: plugin.kind,
		payload: {
			id: payload.id,
			name: payload.name,
			blockTypes: [...payload.blockTypes],
			patterns: [...payload.patterns],
			permissions: [...payload.permissions],
			...(payload.allowedStatePrefixes === undefined
				? {}
				: { allowedStatePrefixes: [...payload.allowedStatePrefixes] }),
			template: payload.template,
			...(payload.script === undefined ? {} : { script: payload.script }),
			...(payload.style === undefined ? {} : { style: payload.style }),
		},
	};
}

function serializeRenderer(entry: StoredFloorRenderer): JsonObject {
	return {
		id: entry.id,
		plugin: entry.plugin,
		name: entry.name,
		source: entry.source,
		installedAt: entry.installedAt,
		enabled: entry.enabled,
		definition: serializeFloorRendererPlugin(entry.definition),
	};
}

function readRenderer(value: unknown, path: string): StoredFloorRenderer {
	if (!isJsonObject(value)) {
		throw new Error(`${path} 必须是对象`);
	}
	const pluginName = value.plugin;
	if (typeof pluginName !== "string" || pluginName.length === 0) {
		throw new Error(`${path}.plugin 必须是非空字符串`);
	}
	const source = value.source;
	if (source !== "card" && source !== "player") {
		throw new Error(`${path}.source 只能是 card 或 player`);
	}
	const installedAt = value.installedAt;
	if (typeof installedAt !== "string" || installedAt.length === 0) {
		throw new Error(`${path}.installedAt 必须是非空字符串`);
	}
	// 旧记录没有 enabled；按开启处理，不因为升级存储格式而丢掉渲染器。
	if (value.enabled !== undefined && typeof value.enabled !== "boolean") {
		throw new Error(`${path}.enabled 必须是布尔值`);
	}
	const enabled = value.enabled !== false;
	const parsed = parseDeclarativePlugin(value.definition, `${path}.definition`);
	if (parsed.kind !== "floor-renderer") {
		throw new Error(`${path}.definition 必须是楼层渲染器`);
	}
	if (value.id !== parsed.payload.id || value.name !== parsed.payload.name) {
		throw new Error(`${path} 的 id 或显示名与定义不一致`);
	}
	return {
		id: parsed.payload.id,
		plugin: parsed.name,
		name: parsed.payload.name,
		source,
		installedAt,
		enabled,
		definition: parsed,
	};
}
