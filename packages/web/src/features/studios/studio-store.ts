import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useSyncExternalStore,
} from "react";
import { type AssetsApi, assetsApi } from "../../api/assets";
import {
	type ResourceEntry,
	type ResourceStore,
	createResourceStore,
} from "../../lib/resource-store";
import { downloadTextFile } from "../../lib/story-export";

export const STUDIO_RESOURCE_KEYS = {
	stories: "assets:stories",
	profiles: "assets:profiles",
	loreLibraries: "assets:lore-libraries",
	presets: "assets:presets",
	textTransforms: "assets:text-transforms",
	personas: "assets:personas",
	quickReplies: "assets:quick-replies",
} as const;

export const defaultStudioResourceStore: ResourceStore = createResourceStore({
	defaultStaleTimeMs: 30_000,
});

export interface StudioDeps {
	readonly api: AssetsApi;
	readonly store: ResourceStore;
}

export const StudioDepsContext = createContext<StudioDeps>({
	api: assetsApi,
	store: defaultStudioResourceStore,
});

export function useStudioDeps(): StudioDeps {
	return useContext(StudioDepsContext);
}

/** 基于中立 ResourceStore + useSyncExternalStore 的资源订阅钩子（零旧加载钩子与全局事件）。 */
export function useStudioResource<T>(
	key: string,
	fetcher: () => Promise<T>,
): ResourceEntry<T> & { readonly refresh: (force?: boolean) => Promise<void> } {
	const { store } = useStudioDeps();

	const subscribe = useCallback(
		(onStoreChange: () => void) => store.subscribe(key, onStoreChange),
		[store, key],
	);
	const getSnapshot = useCallback(() => store.getEntry<T>(key), [store, key]);

	const entry = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

	useEffect(() => {
		const unregister = store.registerFetcher(key, fetcher);
		const current = store.getEntry<T>(key);
		// 书架会在资产库卸载期间新建、归档或删除故事，重新进入时必须校验可绑定的目标。
		if (key === STUDIO_RESOURCE_KEYS.stories && !current.fetching) {
			store.invalidate(key);
		} else if (current.status === "idle" || current.stale) {
			void store.fetch(key, fetcher).catch(() => {});
		}
		return unregister;
	}, [store, key, fetcher]);

	const refresh = useCallback(
		async (force = true) => {
			await store.fetch(key, fetcher, { force });
		},
		[store, key, fetcher],
	);

	return { ...entry, refresh };
}

export function splitCsv(raw: string): string[] {
	return raw
		.split(/[,，\n]/)
		.map((item) => item.trim())
		.filter((item) => item.length > 0);
}

export function readErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function fileToBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const result = typeof reader.result === "string" ? reader.result : "";
			const comma = result.indexOf(",");
			resolve(comma >= 0 ? result.slice(comma + 1) : result);
		};
		reader.onerror = () => reject(new Error("读取本地文件失败"));
		reader.readAsDataURL(file);
	});
}

export function downloadJson(filename: string, payload: unknown): void {
	downloadTextFile(
		filename,
		JSON.stringify(payload, null, 2),
		"application/json;charset=utf-8",
	);
}
