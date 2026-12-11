import type { JsonValue } from "../json.js";
import { isJsonObject } from "../json.js";

/**
 * D18 / HUMAN-30：运行时后台算力档位。
 * - `lean`（默认）：严守 I11 每确认楼层 ≤ 2 次常规后台调用；
 * - `rich`（仅玩家手动开启）：放宽至 ≤ 6 次/楼；
 * - `abundant`（仅玩家手动开启）：取消每楼常规次数上限，并允许默认启用单次后置审稿任务。
 */
export const RUNTIME_COMPUTE_PROFILES = ["lean", "rich", "abundant"] as const;

export type RuntimeComputeProfile = (typeof RUNTIME_COMPUTE_PROFILES)[number];

export const DEFAULT_RUNTIME_COMPUTE_PROFILE: RuntimeComputeProfile = "lean";

export const RUNTIME_COMPUTE_PROFILE_KV_KEY = "background.compute_profile";

export interface RuntimeComputeProfileSpec {
	readonly profile: RuntimeComputeProfile;
	readonly callsPerFloor: number | null;
	readonly uncapped: boolean;
	readonly allowTurnAuditDefault: boolean;
}

export const RUNTIME_COMPUTE_PROFILE_SPECS: Readonly<
	Record<RuntimeComputeProfile, RuntimeComputeProfileSpec>
> = Object.freeze({
	lean: Object.freeze({
		profile: "lean",
		callsPerFloor: 2,
		uncapped: false,
		allowTurnAuditDefault: false,
	}),
	rich: Object.freeze({
		profile: "rich",
		callsPerFloor: 6,
		uncapped: false,
		allowTurnAuditDefault: false,
	}),
	abundant: Object.freeze({
		profile: "abundant",
		callsPerFloor: null,
		uncapped: true,
		allowTurnAuditDefault: true,
	}),
});

export interface RuntimeComputeProfileKvStore {
	getStoryValue(storyId: string, key: string): JsonValue | null;
	setStoryValue(storyId: string, key: string, value: JsonValue | null): void;
}

export function isRuntimeComputeProfile(
	value: unknown,
): value is RuntimeComputeProfile {
	return (
		typeof value === "string" &&
		(RUNTIME_COMPUTE_PROFILES as readonly string[]).includes(value)
	);
}

/** 读取故事当前生效的算力档位；未配置或未标记手动启用时始终回落为默认 `lean`。 */
export function readRuntimeComputeProfile(
	store: Pick<RuntimeComputeProfileKvStore, "getStoryValue">,
	storyId: string,
): RuntimeComputeProfile {
	const raw = store.getStoryValue(storyId, RUNTIME_COMPUTE_PROFILE_KV_KEY);
	if (raw === null) return DEFAULT_RUNTIME_COMPUTE_PROFILE;
	if (isJsonObject(raw)) {
		if (
			isRuntimeComputeProfile(raw.profile) &&
			(raw.profile === "lean" || raw.manualByPlayer === true)
		) {
			return raw.profile;
		}
		return DEFAULT_RUNTIME_COMPUTE_PROFILE;
	}
	return DEFAULT_RUNTIME_COMPUTE_PROFILE;
}

/**
 * 持久化故事的算力档位。
 * 守牢 I11 / D18：仅允许在 `manualByPlayer: true` 时切换到 `rich` 或 `abundant`，禁止程序自动升档。
 */
export function setRuntimeComputeProfile(
	store: Pick<RuntimeComputeProfileKvStore, "setStoryValue">,
	storyId: string,
	profile: RuntimeComputeProfile,
	options: { readonly manualByPlayer: boolean },
): RuntimeComputeProfile {
	if (!isRuntimeComputeProfile(profile)) {
		throw new Error(`不支持的算力档位：${String(profile)}`);
	}
	if (profile !== "lean" && options.manualByPlayer !== true) {
		throw new Error(
			`I11 约束：仅允许由玩家手动切换到 ${profile} 算力档位，程序不得自动放宽后台预算`,
		);
	}
	if (profile === "lean") {
		store.setStoryValue(storyId, RUNTIME_COMPUTE_PROFILE_KV_KEY, null);
		return "lean";
	}
	store.setStoryValue(storyId, RUNTIME_COMPUTE_PROFILE_KV_KEY, {
		profile,
		manualByPlayer: true,
	});
	return profile;
}

/** 根据有效楼层数与当前算力档位计算常规后台调用上限。 */
export function computeRegularBudgetLimit(
	budgetFloors: number,
	profile: RuntimeComputeProfile,
): number {
	const spec = RUNTIME_COMPUTE_PROFILE_SPECS[profile];
	if (spec.uncapped || spec.callsPerFloor === null) {
		return Number.MAX_SAFE_INTEGER;
	}
	return Math.max(0, budgetFloors) * spec.callsPerFloor;
}
