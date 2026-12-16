import type { StorySettings } from "@dramaticer/protocol";
import { reportRuntimeDiagnostic } from "./runtime-diagnostics";

export type OnDemandModuleId =
	| "native.canon"
	| "native.visual-stage"
	| "native.living-world"
	| "native.mcp";

export interface OnDemandModuleDescriptor {
	readonly id: OnDemandModuleId;
	readonly label: string;
	readonly description: string;
	readonly defaultEnabled: boolean;
}

/** 服务端托管模块按服务端插件清单解析出的三态；纯前端模块只看本机开关，不会返回 unknown。 */
export type OnDemandModuleState = "enabled" | "disabled" | "unknown";

export interface OnDemandPluginFlag {
	readonly id: string;
	readonly enabled: boolean;
}

export const ON_DEMAND_MODULES: readonly OnDemandModuleDescriptor[] =
	Object.freeze([
		{
			id: "native.canon",
			label: "原著同人引擎",
			description:
				"按需加载原著小说分章导入、游标窗口、防剧透切片与蝴蝶效应偏离追踪。",
			defaultEnabled: false,
		},
		{
			id: "native.visual-stage",
			label: "视觉舞台与插图",
			description: "按需加载角色视觉档案、立绘舞台、生图工作流与多角色配音。",
			defaultEnabled: false,
		},
		{
			id: "native.living-world",
			label: "活体世界与群聊",
			description: "按需开启离场人物动向推演、世界节拍与群聊协调。",
			defaultEnabled: false,
		},
		{
			id: "native.mcp",
			label: "MCP 工具服务",
			description:
				"按需加载本地 stdio 与远端 HTTP/SSE MCP 服务管理、连通探测与工具授权。",
			defaultEnabled: false,
		},
	]);

/** 判断按需模块是否对应服务端 Cordis 插件开关（`native.mcp` 为纯前端按需面板，无需写 Cordis 开关）。 */
export function isServerBackedOnDemandModule(id: OnDemandModuleId): boolean {
	return id !== "native.mcp";
}

/**
 * 服务端托管模块只认服务端插件清单 `plugins[].enabled`。
 * 清单缺失（未传入、为空、或没有该模块条目）都返回 `unknown`，调用方必须 fail-closed。
 */
export function resolveServerModuleState(
	moduleId: OnDemandModuleId,
	plugins?: readonly OnDemandPluginFlag[],
): OnDemandModuleState {
	if (!isServerBackedOnDemandModule(moduleId)) return "unknown";
	if (!plugins || plugins.length === 0) return "unknown";
	const item = plugins.find((plugin) => plugin.id === moduleId);
	if (item === undefined) return "unknown";
	return item.enabled ? "enabled" : "disabled";
}

const STORAGE_KEY = "dramaticer.onDemandModules";

type StorageLike = Pick<Storage, "getItem" | "setItem"> | null;

function defaultStorage(): StorageLike {
	return typeof localStorage !== "undefined" ? localStorage : null;
}

function readStoredMap(storage: StorageLike): Partial<Record<string, boolean>> {
	if (!storage) return {};
	try {
		const raw = storage.getItem(STORAGE_KEY);
		if (!raw) return {};
		const parsed: unknown = JSON.parse(raw);
		if (
			typeof parsed !== "object" ||
			parsed === null ||
			Array.isArray(parsed)
		) {
			return {};
		}
		const clean: Record<string, boolean> = {};
		for (const mod of ON_DEMAND_MODULES) {
			const val = (parsed as Record<string, unknown>)[mod.id];
			if (typeof val === "boolean") {
				clean[mod.id] = val;
			}
		}
		return clean;
	} catch {
		return {};
	}
}

export function hasExplicitOnDemandModuleSwitch(
	id: OnDemandModuleId,
	storage: StorageLike = defaultStorage(),
): boolean {
	const map = readStoredMap(storage);
	return typeof map[id] === "boolean";
}

export function loadOnDemandModuleSwitch(
	id: OnDemandModuleId,
	fallback = false,
	storage: StorageLike = defaultStorage(),
): boolean {
	const map = readStoredMap(storage);
	const val = map[id];
	return typeof val === "boolean" ? val : fallback;
}

export function loadOnDemandModuleSwitches(
	storage: StorageLike = defaultStorage(),
): Record<OnDemandModuleId, boolean> {
	const map = readStoredMap(storage);
	return {
		"native.canon": map["native.canon"] ?? false,
		"native.visual-stage": map["native.visual-stage"] ?? false,
		"native.living-world": map["native.living-world"] ?? false,
		"native.mcp": map["native.mcp"] ?? false,
	};
}

const switchListeners = new Set<
	(switches: Record<OnDemandModuleId, boolean>) => void
>();

export function subscribeOnDemandModuleSwitches(
	listener: (switches: Record<OnDemandModuleId, boolean>) => void,
): () => void {
	switchListeners.add(listener);
	return () => {
		switchListeners.delete(listener);
	};
}

export function saveOnDemandModuleSwitch(
	id: OnDemandModuleId,
	enabled: boolean,
	storage: StorageLike = defaultStorage(),
): Record<OnDemandModuleId, boolean> {
	const next: Record<OnDemandModuleId, boolean> = {
		...loadOnDemandModuleSwitches(storage),
		[id]: enabled,
	};
	if (storage) {
		try {
			storage.setItem(STORAGE_KEY, JSON.stringify(next));
		} catch (error) {
			reportRuntimeDiagnostic({
				source: "web",
				operation: "on-demand-modules.write",
				fallback: "仅保留内存模块状态",
				error,
			});
		}
	}
	for (const listener of switchListeners) {
		listener(next);
	}
	return next;
}

export interface ResolvePlayModuleOptions {
	readonly capabilities?: readonly string[];
	readonly settings: StorySettings | null;
	readonly hasServerCanonBinding?: boolean;
	readonly storyId?: string;
	readonly plugins?: readonly OnDemandPluginFlag[];
}

/**
 * 解析模块在故事页的启用状态：
 * - 服务端托管模块只认 `plugins[].enabled`，`settings.pluginOverrides` 与 localStorage 不参与；
 * - 已有 `story_canon` 绑定的 `native.canon` 保留服务端绑定回退；
 * - 清单缺失返回 `unknown`，调用方一律 fail-closed；
 * - 纯前端模块 `native.mcp` 仍由显式开关决定。
 */
export function resolvePlayModuleState(
	moduleId: OnDemandModuleId,
	input: ResolvePlayModuleOptions,
): OnDemandModuleState {
	if (input.capabilities !== undefined) {
		return input.capabilities.includes(moduleId) ? "enabled" : "disabled";
	}
	if (isServerBackedOnDemandModule(moduleId)) {
		if (moduleId === "native.canon" && input.hasServerCanonBinding === true) {
			return "enabled";
		}
		return resolveServerModuleState(moduleId, input.plugins);
	}
	const storySwitch = input.settings?.pluginOverrides?.switches?.[moduleId];
	if (typeof storySwitch === "boolean") {
		return storySwitch ? "enabled" : "disabled";
	}
	if (hasExplicitOnDemandModuleSwitch(moduleId)) {
		return loadOnDemandModuleSwitch(moduleId, false) ? "enabled" : "disabled";
	}
	return "disabled";
}
