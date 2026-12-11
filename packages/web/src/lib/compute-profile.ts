/**
 * D18 / I11 运行时后台算力档位前端手动选择持久化：
 * - 默认严格为 `lean`（每楼常规后台调用 ≤ 2 次）；
 * - 仅允许玩家手动切换为 `rich` / `abundant`，程序永不自动升档。
 */

export const RUNTIME_COMPUTE_PROFILES = ["lean", "rich", "abundant"] as const;
export type RuntimeComputeProfile = (typeof RUNTIME_COMPUTE_PROFILES)[number];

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
	} catch {
		// 隐私模式回落默认值
	}
	return DEFAULT_RUNTIME_COMPUTE_PROFILE;
}

export function saveRuntimeComputeProfile(
	profile: RuntimeComputeProfile,
	options: {
		readonly manualByPlayer: boolean;
		readonly storyId?: string;
		readonly storage?: Pick<Storage, "setItem" | "removeItem"> | null;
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
		options.storage === undefined
			? typeof localStorage !== "undefined"
				? localStorage
				: null
			: options.storage;
	if (storage) {
		try {
			const targetKey = keyFor(options.storyId);
			if (profile === "lean") storage.removeItem(targetKey);
			else storage.setItem(targetKey, profile);
		} catch {
			// 忽略隐私模式写入错误
		}
	}
	return profile;
}
