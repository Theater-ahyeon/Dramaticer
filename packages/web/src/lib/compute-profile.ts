import type {
	RuntimeComputeProfileDto,
	StoryComputeProfileResponse,
	StoryComputeProfileUpdateRequest,
} from "@dramaticer/protocol";
import { reportRuntimeDiagnostic } from "./runtime-diagnostics";

/**
 * D18 / I11 运行时后台算力档位前端持久化与后端同步：
 * - 默认严格为 `lean`（每楼常规后台调用 ≤ 2 次）；
 * - 仅允许玩家手动切换为 `rich` / `abundant`，程序永不自动升档；
 * - 真实读写后端 `GET/PUT /api/stories/:id/background/compute-profile`，驱动后端间隙调度预算，
 *   localStorage 仅作本地同步缓存而非唯一真源。
 */

export const RUNTIME_COMPUTE_PROFILES = ["lean", "rich", "abundant"] as const;
export type RuntimeComputeProfile = RuntimeComputeProfileDto;

export const DEFAULT_RUNTIME_COMPUTE_PROFILE: RuntimeComputeProfile = "lean";

export interface RuntimeComputeProfileOption {
	readonly id: RuntimeComputeProfile;
	readonly label: string;
	readonly badge: string;
	readonly summary: string;
}

export const RUNTIME_COMPUTE_PROFILE_OPTIONS: readonly RuntimeComputeProfileOption[] =
	Object.freeze([
		{
			id: "lean",
			label: "精简（默认）",
			badge: "≤ 2 次/楼",
			summary: "严守 I11 每确认楼层平均 ≤ 2 次常规后台调用，平衡速度与成本。",
		},
		{
			id: "rich",
			label: "充裕（手动）",
			badge: "≤ 6 次/楼",
			summary: "手动放宽后台间隙预算至 ≤ 6 次/楼，适合复杂长线多角色世界。",
		},
		{
			id: "abundant",
			label: "全量（手动）",
			badge: "不限次 + 审稿",
			summary: "手动解除常规每楼次数上限，并允许后台后置审稿任务运行。",
		},
	]);

const GLOBAL_STORAGE_KEY = "dramaticer.runtimeComputeProfile";

export type ComputeProfileFetch = (
	input: string,
	init?: RequestInit,
) => Promise<Response>;

export function computeProfileEndpoint(storyId: string): string {
	return `/api/stories/${encodeURIComponent(storyId)}/background/compute-profile`;
}

export function isRuntimeComputeProfile(
	value: unknown,
): value is RuntimeComputeProfile {
	return (
		typeof value === "string" &&
		(RUNTIME_COMPUTE_PROFILES as readonly string[]).includes(value)
	);
}

function keyFor(storyId?: string): string {
	return storyId ? `${GLOBAL_STORAGE_KEY}:${storyId}` : GLOBAL_STORAGE_KEY;
}

function writeLocalCache(
	profile: RuntimeComputeProfile,
	storyId: string | undefined,
	storage: Pick<Storage, "setItem" | "removeItem"> | null,
): void {
	if (!storage) return;
	try {
		const targetKey = keyFor(storyId);
		if (profile === "lean") storage.removeItem(targetKey);
		else storage.setItem(targetKey, profile);
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "compute-profile.cache.write",
			fallback: "仅保留本次会话档位",
			error,
		});
	}
}

function resolveDefaultStorage(): Pick<
	Storage,
	"setItem" | "removeItem"
> | null {
	return typeof localStorage !== "undefined" ? localStorage : null;
}

function resolveFetch(
	customFetch?: ComputeProfileFetch | null,
): ComputeProfileFetch | null {
	if (customFetch === null) return null;
	if (typeof customFetch === "function") return customFetch;
	return typeof globalThis.fetch === "function"
		? (input, init) => globalThis.fetch(input, init)
		: null;
}

function defaultPersistErrorReporter(error: unknown): void {
	const msg = error instanceof Error ? error.message : String(error);
	console.warn(`[compute-profile] 后端算力档位同步失败：${msg}`);
}

export function loadRuntimeComputeProfile(
	storyId?: string,
	storage: Pick<Storage, "getItem"> | null = typeof localStorage !== "undefined"
		? localStorage
		: null,
): RuntimeComputeProfile {
	if (!storage) return DEFAULT_RUNTIME_COMPUTE_PROFILE;
	try {
		const storyRaw = storyId ? storage.getItem(keyFor(storyId)) : null;
		if (isRuntimeComputeProfile(storyRaw)) return storyRaw;
		const globalRaw = storage.getItem(GLOBAL_STORAGE_KEY);
		if (isRuntimeComputeProfile(globalRaw)) return globalRaw;
	} catch (error) {
		reportRuntimeDiagnostic({
			source: "web",
			operation: "compute-profile.cache.read",
			fallback: DEFAULT_RUNTIME_COMPUTE_PROFILE,
			error,
		});
	}
	return DEFAULT_RUNTIME_COMPUTE_PROFILE;
}

/** 从后端读取指定故事已持久化的算力档位，并同步刷新本地缓存。 */
export async function fetchRuntimeComputeProfile(
	storyId: string,
	options: {
		readonly fetch?: ComputeProfileFetch;
		readonly storage?: Pick<Storage, "setItem" | "removeItem"> | null;
	} = {},
): Promise<StoryComputeProfileResponse> {
	const fetcher = resolveFetch(options.fetch);
	if (fetcher === null) {
		throw new Error("当前运行环境缺少 fetch，无法从后端读取算力档位");
	}
	const resp = await fetcher(computeProfileEndpoint(storyId), {
		method: "GET",
		headers: { accept: "application/json" },
	});
	if (!resp.ok) {
		const detail = await resp.text();
		throw new Error(
			`读取后端算力档位失败（HTTP ${resp.status}）：${detail || resp.statusText}`,
		);
	}
	const data = (await resp.json()) as StoryComputeProfileResponse;
	const profile = isRuntimeComputeProfile(data.profile)
		? data.profile
		: DEFAULT_RUNTIME_COMPUTE_PROFILE;
	const storage =
		options.storage === undefined ? resolveDefaultStorage() : options.storage;
	writeLocalCache(profile, storyId, storage);
	return { ...data, profile };
}

/** 将玩家手动切换的算力档位真实持久化到后端（驱动后端间隙调度预算）并更新本地缓存。 */
export async function persistRuntimeComputeProfile(
	profile: RuntimeComputeProfile,
	options: {
		readonly storyId: string;
		readonly manualByPlayer: boolean;
		readonly fetch?: ComputeProfileFetch;
		readonly storage?: Pick<Storage, "setItem" | "removeItem"> | null;
	},
): Promise<StoryComputeProfileResponse> {
	if (!isRuntimeComputeProfile(profile)) {
		throw new Error(`不支持的算力档位：${String(profile)}`);
	}
	if (profile !== "lean" && options.manualByPlayer !== true) {
		throw new Error(
			"I11 约束：仅允许玩家手动切换高配算力档位，程序不得自动放宽后台预算",
		);
	}
	const fetcher = resolveFetch(options.fetch);
	if (fetcher === null) {
		throw new Error("当前运行环境缺少 fetch，无法将算力档位持久化到后端");
	}
	const payload: StoryComputeProfileUpdateRequest = {
		profile,
		manualByPlayer: options.manualByPlayer,
	};
	const resp = await fetcher(computeProfileEndpoint(options.storyId), {
		method: "PUT",
		headers: {
			"content-type": "application/json",
			accept: "application/json",
		},
		body: JSON.stringify(payload),
	});
	if (!resp.ok) {
		const detail = await resp.text();
		throw new Error(
			`保存后端算力档位失败（HTTP ${resp.status}）：${detail || resp.statusText}`,
		);
	}
	const saved = (await resp.json()) as StoryComputeProfileResponse;
	const confirmed = isRuntimeComputeProfile(saved.profile)
		? saved.profile
		: profile;
	const storage =
		options.storage === undefined ? resolveDefaultStorage() : options.storage;
	writeLocalCache(confirmed, options.storyId, storage);
	return { ...saved, profile: confirmed };
}

export function saveRuntimeComputeProfile(
	profile: RuntimeComputeProfile,
	options: {
		readonly manualByPlayer: boolean;
		readonly storyId?: string;
		readonly storage?: Pick<Storage, "setItem" | "removeItem"> | null;
		readonly fetch?: ComputeProfileFetch | null;
		readonly persist?: boolean;
		readonly onPersistError?: (error: unknown) => void;
	},
): RuntimeComputeProfile {
	if (!isRuntimeComputeProfile(profile)) {
		return DEFAULT_RUNTIME_COMPUTE_PROFILE;
	}
	if (profile !== "lean" && options.manualByPlayer !== true) {
		throw new Error(
			"I11 约束：仅允许玩家手动切换高配算力档位，程序不得自动放宽后台预算",
		);
	}
	const storage =
		options.storage === undefined ? resolveDefaultStorage() : options.storage;
	writeLocalCache(profile, options.storyId, storage);

	const shouldPersistToBackend =
		options.storyId !== undefined &&
		options.storyId.trim().length > 0 &&
		options.persist !== false &&
		(options.fetch !== undefined || options.storage === undefined);

	if (shouldPersistToBackend && options.storyId !== undefined) {
		const fetcher = resolveFetch(options.fetch);
		if (fetcher !== null) {
			const reportError = options.onPersistError ?? defaultPersistErrorReporter;
			void persistRuntimeComputeProfile(profile, {
				storyId: options.storyId,
				manualByPlayer: options.manualByPlayer,
				fetch: fetcher,
				storage,
			}).catch((error: unknown) => {
				reportError(error);
			});
		}
	}
	return profile;
}
