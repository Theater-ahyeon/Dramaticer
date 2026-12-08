import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
	CORDIS_PLUGIN_CATALOG,
	type CordisPluginDescriptor,
	DEFAULT_STORY_PLUGIN_PROFILE_ID,
	type ResolvedStoryPluginSet,
	STORY_PLUGIN_PROFILES,
	type StoryPluginOverrides,
	type StoryPluginProfileId,
	isStoryPluginProfileId,
	resolveStoryPluginSet,
} from "../domain/extensions.js";
import { type JsonObject, type JsonValue, isJsonObject } from "../json.js";
import {
	PLUGINS_SCOPE_OVERRIDES_KV_KEY,
	bumpPluginsScopeRevision,
	bumpWritingRevision,
	readPluginsScopeRevision,
} from "../store/revisions.js";
import type { StoryStore } from "../store/story-store.js";

export type StoryPluginOverridesStore = Pick<
	StoryStore,
	"getStoryValue" | "setStoryValue"
>;

export interface StagedWorldAxiom {
	readonly id: string;
	readonly sourceEntryId: string;
	readonly title: string;
	readonly content: string;
	readonly kind: string;
	readonly keywords: readonly string[];
	readonly migratedAt: string;
}

export const WORLD_CODEX_STAGED_AXIOMS_KV_KEY = "world_codex.staged_axioms";

export const GLOBAL_PLUGIN_SETTINGS_KV_KEY = "global.plugins";

const GLOBAL_PLUGIN_SETTINGS_CACHE = new WeakMap<
	object,
	Record<string, boolean>
>();

interface AppKvCapableStore {
	getAppValue(key: string): JsonValue | null;
	setAppValue(key: string, value: JsonValue | null): void;
}

function asAppKvStore(store: object): AppKvCapableStore | null {
	if (
		"getAppValue" in store &&
		typeof store.getAppValue === "function" &&
		"setAppValue" in store &&
		typeof store.setAppValue === "function"
	) {
		return store as AppKvCapableStore;
	}
	return null;
}

function resolveGlobalPluginFilePath(store: object): string | null {
	if (
		"isFileBacked" in store &&
		typeof store.isFileBacked === "function" &&
		store.isFileBacked() === true &&
		"getDatabasePath" in store &&
		typeof store.getDatabasePath === "function"
	) {
		const dbPath: unknown = store.getDatabasePath();
		if (typeof dbPath === "string" && dbPath.trim().length > 0) {
			return `${dbPath}.plugins.json`;
		}
	}
	return null;
}

function sanitizeGlobalPluginRecord(raw: unknown): Record<string, boolean> {
	if (!isJsonObject(raw)) return {};
	const clean: Record<string, boolean> = {};
	for (const [key, val] of Object.entries(raw)) {
		if (typeof val === "boolean") {
			clean[key] = val;
		}
	}
	return clean;
}

/**
 * 读取宿主级全局插件默认开关：
 * - 优先走内存缓存与 SQLite `app_kv` 单库持久化（随数据库备份/恢复一致迁移）；
 * - 首次从旧版 `<dbPath>.plugins.json` 升级时自动读入并迁入 SQLite。
 */
export function readGlobalPluginSettings(
	store: object,
): Record<string, boolean> {
	const cached = GLOBAL_PLUGIN_SETTINGS_CACHE.get(store);
	if (cached !== undefined) return { ...cached };

	const kvStore = asAppKvStore(store);
	if (kvStore !== null) {
		const raw = kvStore.getAppValue(GLOBAL_PLUGIN_SETTINGS_KV_KEY);
		if (raw !== null) {
			const loaded = sanitizeGlobalPluginRecord(raw);
			GLOBAL_PLUGIN_SETTINGS_CACHE.set(store, loaded);
			return { ...loaded };
		}
	}

	const filePath = resolveGlobalPluginFilePath(store);
	let loaded: Record<string, boolean> = {};
	if (filePath !== null && existsSync(filePath)) {
		try {
			const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
			loaded = sanitizeGlobalPluginRecord(parsed);
		} catch {
			loaded = {};
		}
		if (kvStore !== null && Object.keys(loaded).length > 0) {
			try {
				kvStore.setAppValue(GLOBAL_PLUGIN_SETTINGS_KV_KEY, loaded);
			} catch {
				// 只读打开或并发升级失败时仍保留读取结果。
			}
		}
	}
	GLOBAL_PLUGIN_SETTINGS_CACHE.set(store, loaded);
	return { ...loaded };
}

/** 写入或合并宿主级全局插件开关；持久化到 SQLite `app_kv` 并返回最新完整映射。 */
export function updateGlobalPluginSettings(
	store: object,
	patch: Readonly<Record<string, boolean>>,
): Record<string, boolean> {
	const current = readGlobalPluginSettings(store);
	const next: Record<string, boolean> = {
		...current,
		...sanitizeGlobalPluginRecord(patch),
	};
	GLOBAL_PLUGIN_SETTINGS_CACHE.set(store, next);
	const kvStore = asAppKvStore(store);
	if (kvStore !== null) {
		kvStore.setAppValue(GLOBAL_PLUGIN_SETTINGS_KV_KEY, next);
		return { ...next };
	}
	const filePath = resolveGlobalPluginFilePath(store);
	if (filePath !== null) {
		writeFileSync(filePath, JSON.stringify(next, null, 2), "utf8");
	}
	return { ...next };
}

/** 查询某个全局级插件当前是否启用；未覆写时遵循目录 `defaultEnabled`。 */
export function isGlobalPluginEnabled(
	store: object,
	pluginId: string,
): boolean {
	const settings = readGlobalPluginSettings(store);
	if (Object.hasOwn(settings, pluginId)) {
		return settings[pluginId] === true;
	}
	const descriptor = CORDIS_PLUGIN_CATALOG.find(
		(entry) => entry.id === pluginId,
	);
	return descriptor?.defaultEnabled ?? true;
}

export function parseStoryPluginOverridesValue(
	value: JsonValue | null,
): StoryPluginOverrides {
	if (value === null || !isJsonObject(value)) {
		return {
			profileId: DEFAULT_STORY_PLUGIN_PROFILE_ID,
			switches: {},
			options: {},
		};
	}
	const profileIdRaw = value.profileId;
	const profileId: StoryPluginProfileId | null =
		profileIdRaw === undefined
			? DEFAULT_STORY_PLUGIN_PROFILE_ID
			: profileIdRaw === null
				? null
				: isStoryPluginProfileId(profileIdRaw)
					? profileIdRaw
					: DEFAULT_STORY_PLUGIN_PROFILE_ID;
	const switches: Record<string, boolean> = {};
	if (isJsonObject(value.switches)) {
		for (const [key, entry] of Object.entries(value.switches)) {
			if (typeof entry === "boolean") switches[key] = entry;
		}
	}
	const options: Record<
		string,
		Record<string, boolean | number | string | null>
	> = {};
	if (isJsonObject(value.options)) {
		for (const [pluginId, rawOpts] of Object.entries(value.options)) {
			if (!isJsonObject(rawOpts)) continue;
			const clean: Record<string, boolean | number | string | null> = {};
			for (const [optKey, optVal] of Object.entries(rawOpts)) {
				if (
					optVal === null ||
					typeof optVal === "boolean" ||
					typeof optVal === "number" ||
					typeof optVal === "string"
				) {
					clean[optKey] = optVal;
				}
			}
			options[pluginId] = clean;
		}
	}
	return { profileId, switches, options };
}

export function readStoryPluginOverrides(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): StoryPluginOverrides {
	return parseStoryPluginOverridesValue(
		store.getStoryValue(storyId, PLUGINS_SCOPE_OVERRIDES_KV_KEY),
	);
}

export interface StoryPluginScopeState {
	readonly storyId: string;
	readonly scopeRevision: number;
	readonly overrides: StoryPluginOverrides;
	readonly resolved: ResolvedStoryPluginSet;
	readonly catalog: readonly CordisPluginDescriptor[];
}

export function readStoryPluginScopeState(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
	globalDefaults: Readonly<Record<string, boolean>> = {},
): StoryPluginScopeState {
	const overrides = readStoryPluginOverrides(store, storyId);
	const scopeRevision = readPluginsScopeRevision(store, storyId);
	const mergedGlobals = {
		...readGlobalPluginSettings(store),
		...globalDefaults,
	};
	const resolved = resolveStoryPluginSet(
		CORDIS_PLUGIN_CATALOG,
		mergedGlobals,
		overrides,
	);
	return {
		storyId,
		scopeRevision,
		overrides,
		resolved,
		catalog: CORDIS_PLUGIN_CATALOG,
	};
}

export function readStoryPluginOption<
	T extends boolean | number | string | null,
>(
	overrides: StoryPluginOverrides,
	pluginId: string,
	key: string,
): T | undefined {
	const value = overrides.options?.[pluginId]?.[key];
	return value as T | undefined;
}

export function readStagedWorldAxioms(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): StagedWorldAxiom[] {
	const raw = store.getStoryValue(storyId, WORLD_CODEX_STAGED_AXIOMS_KV_KEY);
	if (!Array.isArray(raw)) return [];
	const items: StagedWorldAxiom[] = [];
	for (const entry of raw) {
		if (!isJsonObject(entry)) continue;
		if (
			typeof entry.id !== "string" ||
			typeof entry.sourceEntryId !== "string" ||
			typeof entry.title !== "string" ||
			typeof entry.content !== "string"
		) {
			continue;
		}
		items.push({
			id: entry.id,
			sourceEntryId: entry.sourceEntryId,
			title: entry.title,
			content: entry.content,
			kind: typeof entry.kind === "string" ? entry.kind : "common",
			keywords: Array.isArray(entry.keywords)
				? entry.keywords.filter((k): k is string => typeof k === "string")
				: [],
			migratedAt: typeof entry.migratedAt === "string" ? entry.migratedAt : "",
		});
	}
	return items;
}

export interface UpdateStoryPluginScopeInput {
	readonly profileId?: StoryPluginProfileId | null;
	readonly switches?: Readonly<Record<string, boolean>>;
	readonly options?: Readonly<
		Record<string, Readonly<Record<string, boolean | number | string | null>>>
	>;
}

export type UpdateStoryPluginScopeResult =
	| {
			readonly ok: true;
			readonly state: StoryPluginScopeState;
	  }
	| {
			readonly ok: false;
			readonly resolved: Extract<
				ResolvedStoryPluginSet,
				{ readonly ok: false }
			>;
	  };

function serializeOverrides(overrides: StoryPluginOverrides): JsonObject {
	const result: Record<string, JsonValue> = {
		profileId: overrides.profileId ?? null,
		switches: { ...(overrides.switches ?? {}) },
		options: {},
	};
	const opts: Record<string, JsonValue> = {};
	for (const [pluginId, values] of Object.entries(overrides.options ?? {})) {
		opts[pluginId] = { ...values };
	}
	result.options = opts;
	return result;
}

/**
 * 同步校验并原子写入故事级插件作用域覆写：
 * 1. 先执行 `resolveStoryPluginSet` 硬校验互斥与依赖，冲突时零写入并返回中文冲突提示与一键切换建议；
 * 2. 校验通过后在同步 `uow.run` 内写入 `plugins.scope_overrides` 并递增 `plugins.scope_revision` 与 `writing_revision`。
 * 调用方在 `uow.run` 外部异步执行 `await runtimeManager.disposeStory(storyId)` 回收旧故事内核。
 */
export function updateStoryPluginScope(
	store: StoryStore,
	storyId: string,
	input: UpdateStoryPluginScopeInput,
	globalDefaults: Readonly<Record<string, boolean>> = {},
): UpdateStoryPluginScopeResult {
	if (store.getStory(storyId) === null) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const current = readStoryPluginOverrides(store, storyId);
	const nextProfileId =
		input.profileId !== undefined
			? input.profileId
			: (current.profileId ?? DEFAULT_STORY_PLUGIN_PROFILE_ID);

	let nextSwitches: Record<string, boolean>;
	if (input.profileId !== undefined && input.profileId !== null) {
		// 切换预设组合时重置逐项开关覆写，仅叠加本次请求同时显式携带的 switches。
		nextSwitches = { ...(input.switches ?? {}) };
	} else {
		nextSwitches = {
			...(current.switches ?? {}),
			...(input.switches ?? {}),
		};
	}

	const nextOptions: Record<
		string,
		Record<string, boolean | number | string | null>
	> = {};
	for (const [pluginId, values] of Object.entries(current.options ?? {})) {
		nextOptions[pluginId] = { ...values };
	}
	if (input.options !== undefined) {
		for (const [pluginId, values] of Object.entries(input.options)) {
			nextOptions[pluginId] = {
				...(nextOptions[pluginId] ?? {}),
				...values,
			};
		}
	}

	const nextOverrides: StoryPluginOverrides = {
		profileId: nextProfileId,
		switches: nextSwitches,
		options: nextOptions,
	};

	const mergedGlobals = {
		...readGlobalPluginSettings(store),
		...globalDefaults,
	};
	const resolved = resolveStoryPluginSet(
		CORDIS_PLUGIN_CATALOG,
		mergedGlobals,
		nextOverrides,
	);
	if (!resolved.ok) {
		return { ok: false, resolved };
	}

	// 若用户通过 switches 把组合匹配回某个内建组合，保留 profileId 语义不变；
	// 在同步事务内完成覆写落盘与版本号双递增（禁止 async 回调）。
	const serialized = serializeOverrides(nextOverrides);
	const scopeRevision = store.uow.run((ports) => {
		ports.stories.setStoryValue(
			storyId,
			PLUGINS_SCOPE_OVERRIDES_KV_KEY,
			serialized,
		);
		const nextScopeRev = bumpPluginsScopeRevision(ports.stories, storyId);
		bumpWritingRevision(ports.stories, storyId);
		return nextScopeRev;
	});

	return {
		ok: true,
		state: {
			storyId,
			scopeRevision,
			overrides: nextOverrides,
			resolved,
			catalog: CORDIS_PLUGIN_CATALOG,
		},
	};
}

export { STORY_PLUGIN_PROFILES };
