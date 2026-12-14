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
 * 判断当前故事在服务端插件作用域中是否已启用指定模块。
 * 当尚未加载到服务端插件清单（如独立组件单测）时返回 `true`，避免多余同步请求。
 */
export function isStoryServerModuleEnabled(
	moduleId: OnDemandModuleId,
	input: {
		readonly settings: StorySettings | null;
		readonly plugins?: readonly {
			readonly id: string;
			readonly enabled: boolean;
		}[];
	},
): boolean {
	const storySwitch = input.settings?.pluginOverrides?.switches?.[moduleId];
	if (typeof storySwitch === "boolean") return storySwitch;
	if (!input.plugins || input.plugins.length === 0) return true;
	const item = input.plugins.find((plugin) => plugin.id === moduleId);
	return item === undefined ? true : item.enabled;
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
	readonly plugins?: readonly {
		readonly id: string;
		readonly enabled: boolean;
	}[];
}

export function resolvePlayModuleEnabled(
	moduleId: OnDemandModuleId,
	input: ResolvePlayModuleOptions,
): boolean {
	if (input.capabilities !== undefined) {
		return input.capabilities.includes(moduleId);
	}
	const storySwitch = input.settings?.pluginOverrides?.switches?.[moduleId];
	if (typeof storySwitch === "boolean") {
		return storySwitch;
	}
	if (hasExplicitOnDemandModuleSwitch(moduleId)) {
		return loadOnDemandModuleSwitch(moduleId, false);
	}
	if (
		input.plugins?.some((plugin) => plugin.id === moduleId && plugin.enabled)
	) {
		return true;
	}
	if (moduleId === "native.canon") {
		let hasLocalCursor = false;
		if (input.storyId && typeof localStorage !== "undefined") {
			try {
				hasLocalCursor =
					localStorage.getItem(`dramaticer.canonCursor:${input.storyId}`) !==
					null;
			} catch {
				hasLocalCursor = false;
			}
		}
		return (input.hasServerCanonBinding ?? false) || hasLocalCursor;
	}
	return false;
}

export function resolvePlayCanonEnabled(input: {
	readonly capabilities?: readonly string[];
	readonly settings: StorySettings | null;
	readonly hasServerCanonBinding: boolean;
	readonly storyId?: string;
	readonly plugins?: readonly {
		readonly id: string;
		readonly enabled: boolean;
	}[];
}): boolean {
	return resolvePlayModuleEnabled("native.canon", input);
}

export function resolvePlayStageCapabilities<TCanon>(input: {
	readonly capabilities?: readonly string[];
	readonly settings: StorySettings | null;
	readonly canon: TCanon | null | undefined;
	readonly storyId?: string;
	readonly plugins?: readonly {
		readonly id: string;
		readonly enabled: boolean;
	}[];
}): {
	readonly visualStageEnabled: boolean;
	readonly canonEnabled: boolean;
	readonly visibleCanonInfo: TCanon | null;
} {
	const visualStageEnabled = resolvePlayModuleEnabled(
		"native.visual-stage",
		input,
	);
	const canonEnabled = resolvePlayCanonEnabled({
		capabilities: input.capabilities,
		settings: input.settings,
		hasServerCanonBinding: (input.canon ?? null) !== null,
		storyId: input.storyId,
		plugins: input.plugins,
	});
	return {
		visualStageEnabled,
		canonEnabled,
		visibleCanonInfo: canonEnabled ? (input.canon ?? null) : null,
	};
}
