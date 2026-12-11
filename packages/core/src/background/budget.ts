import {
	BACKGROUND_BUDGET_EVENTS_KV_KEY,
	type BackgroundBudgetCategory,
	type BackgroundBudgetEvent,
	type BackgroundBudgetEventCode,
	parseStoredBackgroundBudgetEvents,
} from "../domain/background.js";
import type { JsonValue } from "../json.js";
import type { TimelineNode } from "../timeline.js";
import {
	type RuntimeComputeProfile,
	computeRegularBudgetLimit,
	readRuntimeComputeProfile,
} from "./compute-profile.js";
import type {
	BackgroundJob,
	BackgroundJobRegistry,
	BackgroundJobType,
} from "./types.js";

export {
	BACKGROUND_BUDGET_EVENTS_KV_KEY,
	type BackgroundBudgetEvent,
	type BackgroundBudgetEventCode,
};

/** 持久化在 `story_kv` 中的各楼层常规自动重试已消耗次数（按真实执行计）。 */
export const BACKGROUND_AUTO_RETRIES_KV_KEY = "background.auto_retries";

/** I11 硬预算：每确认楼层均摊常规后台 LLM 调用上限。 */
export const BACKGROUND_BUDGET_PER_FLOOR = 2;

/** I11 自动重试硬上限：单楼自动重试最多 1 次，且计入 2N 配额。 */
export const MAX_BACKGROUND_AUTO_RETRIES_PER_FLOOR = 1;

const MAX_STORED_BUDGET_EVENTS = 200;

/** 显式豁免的一次性导入类任务名集合（独立记账，不占用常规 2N 配额）。 */
export const EXEMPT_IMPORT_JOB_KINDS: ReadonlySet<string> = new Set([
	"opening",
	"opening_candidates",
	"import_kind",
	"import_kind_suggest",
	"visual_profile",
]);

/** 显式豁免的插图类任务名集合（独立记账，不占用常规 2N 配额）。 */
export const EXEMPT_ILLUSTRATION_JOB_KINDS: ReadonlySet<string> = new Set([
	"illustrate",
	"image_generate",
	"image_organize",
]);
/** 显式豁免的用户主动 Replay from Node 任务名集合（独立记账，不占用常规 2N 配额）。 */
export const EXEMPT_REPLAY_JOB_KINDS: ReadonlySet<string> = new Set([
	"replay",
	"replay_settle",
	"replay_scene_log",
]);

const DEFAULT_KIND_PRIORITIES: Readonly<Record<string, number>> = {
	scene_log: 100,
	settle: 95,
	events: 90,
	gap_pass: 85,
	scene_archive: 70,
	rolling_archive: 69,
	summary: 68,
	compression: 65,
	chapter_cleanup: 60,
	memory_revision: 58,
	user_will: 56,
	offscreen_tick: 50,
	npc_agenda: 48,
	director_plan: 40,
	candidate_actions: 35,
	lore_prefilter: 25,
	prepare: 20,
	plan_prepare: 20,
};

/** 运行期触达 I11 常规 2N 预算墙时抛出的内部受控错误（将任务温和延后回 pending）。 */
export class BackgroundBudgetExceededError extends Error {
	readonly regularUsed: number;
	readonly regularLimit: number;

	constructor(regularUsed: number, regularLimit: number) {
		super(
			`I11 后台预算已达上限（已用 ${regularUsed} / 上限 ${regularLimit}），已延后低优任务`,
		);
		this.name = "BackgroundBudgetExceededError";
		this.regularUsed = regularUsed;
		this.regularLimit = regularLimit;
	}
}

export interface BackgroundBudgetExemptUsage {
	readonly import: number;
	readonly illustration: number;
	readonly replay: number;
	readonly total: number;
}

export interface BackgroundBudgetSnapshot {
	/** 当前活动分支上的已确认楼层数（存在子节点的楼层数）。 */
	readonly confirmedFloors: number;
	/** 用于预算核算的有效楼层数（首楼尚未确认前至少为已落定助手楼层数）。 */
	readonly budgetFloors: number;
	/** 当前生效的算力档位（默认始终为 lean ≤ 2N，仅玩家手动开启才放宽）。 */
	readonly computeProfile: RuntimeComputeProfile;
	/** 是否处于玩家手动开启的 abundant 无上限档位。 */
	readonly uncapped: boolean;
	/** 常规间隙后台累计已计费模型调用数（含自动重试）。 */
	readonly regularUsed: number;
	/** 常规间隙后台累计调用上限（lean=2N / rich=6N / abundant=MAX_SAFE_INTEGER）。 */
	readonly regularLimit: number;
	readonly remainingRegular: number;
	/** 显式豁免任务独立记账（不挤占常规 2N 配额）。 */
	readonly exemptUsed: BackgroundBudgetExemptUsage;
	/** 各楼层已消耗的常规自动重试次数（每楼硬上限 1 次）。 */
	readonly floorAutoRetries: Readonly<Record<string, number>>;
	/** 近期因预算或重试上限被延后/拦截的记录。 */
	readonly recentEvents: readonly BackgroundBudgetEvent[];
}

/** 预算核算依赖的最小存储窄接口（零 StoryStore 依赖，防文件级环）。 */
export interface BackgroundBudgetStore {
	getPathToHead(storyId: string): readonly TimelineNode[];
	listBackgroundJobs(options: {
		readonly storyId: string;
	}): readonly BackgroundJob[];
	getStoryValue(storyId: string, key: string): JsonValue | null;
	setStoryValue(storyId: string, key: string, value: JsonValue | null): void;
}

/** 解析后台任务所属预算口径（常规 2N 配额或三类显式豁免之一）。 */
export function resolveBackgroundBudgetCategory(
	kind: string,
	type?: BackgroundJobType,
): BackgroundBudgetCategory {
	if (type?.budgetCategory !== undefined) {
		return type.budgetCategory;
	}
	if (
		EXEMPT_IMPORT_JOB_KINDS.has(kind) ||
		kind.startsWith("import:") ||
		kind.startsWith("import_")
	) {
		return "exempt_import";
	}
	if (
		EXEMPT_ILLUSTRATION_JOB_KINDS.has(kind) ||
		kind.startsWith("illustrate:") ||
		kind.startsWith("illustration_")
	) {
		return "exempt_illustration";
	}
	if (
		EXEMPT_REPLAY_JOB_KINDS.has(kind) ||
		kind.startsWith("replay:") ||
		kind.startsWith("replay_")
	) {
		return "exempt_replay";
	}
	return "regular";
}

/** 解析任务在预算受限时的调度优先级（数值越大越优先执行）。 */
export function resolveBackgroundJobPriority(
	kind: string,
	type?: BackgroundJobType,
): number {
	if (type?.priority !== undefined) return type.priority;
	return DEFAULT_KIND_PRIORITIES[kind] ?? 50;
}

/** 统计当前活动分支上用于 I11 预算核算的已确认楼层数与有效楼层数。 */
export function countBudgetFloors(
	store: BackgroundBudgetStore,
	storyId: string,
): { readonly confirmedFloors: number; readonly budgetFloors: number } {
	const path = store.getPathToHead(storyId);
	if (path.length === 0) {
		return { confirmedFloors: 0, budgetFloors: 0 };
	}
	// 线性活动路径上除末端 head 外，其余节点均已有子节点，即已确认楼层。
	const confirmedFloors = Math.max(0, path.length - 1);
	if (confirmedFloors > 0) {
		return { confirmedFloors, budgetFloors: confirmedFloors };
	}
	// 仅存在开场 1 层且尚未有子节点时，允许开场 settled 后台任务最多 2 次预算。
	const settledAssistants = path.filter(
		(node) => node.role === "assistant",
	).length;
	return {
		confirmedFloors: 0,
		budgetFloors: settledAssistants,
	};
}

/** 读取已持久化在 `story_kv` 中的各楼层常规自动重试已消耗次数。 */
export function readFloorAutoRetries(
	store: Pick<BackgroundBudgetStore, "getStoryValue">,
	storyId: string,
): Record<string, number> {
	const raw = store.getStoryValue(storyId, BACKGROUND_AUTO_RETRIES_KV_KEY);
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
		return {};
	}
	const result: Record<string, number> = {};
	for (const [key, value] of Object.entries(raw)) {
		if (typeof value === "number" && Number.isInteger(value) && value > 0) {
			result[key] = value;
		}
	}
	return result;
}

/** 持久化各楼层常规自动重试已消耗次数至 `story_kv`。 */
export function saveFloorAutoRetries(
	store: Pick<BackgroundBudgetStore, "setStoryValue">,
	storyId: string,
	retries: ReadonlyMap<string, number>,
): void {
	const serialized: Record<string, JsonValue> = {};
	for (const [key, value] of retries) {
		if (Number.isInteger(value) && value > 0) {
			serialized[key] = value;
		}
	}
	store.setStoryValue(storyId, BACKGROUND_AUTO_RETRIES_KV_KEY, serialized);
}

/** 追加预算延后/限流事件至 story_kv 环形缓冲区，供检视器与 Trace 查询（同状态 budget_exhausted 去重）。 */
export function appendBackgroundBudgetEvents(
	store: BackgroundBudgetStore,
	storyId: string,
	events: readonly BackgroundBudgetEvent[],
): readonly BackgroundBudgetEvent[] {
	const existing = parseStoredBackgroundBudgetEvents(
		store.getStoryValue(storyId, BACKGROUND_BUDGET_EVENTS_KV_KEY),
	);
	if (events.length === 0) {
		return existing;
	}
	const merged = [...existing];
	let added = false;
	for (const event of events) {
		if (
			event.code === "budget_exhausted" &&
			merged.some(
				(item) =>
					item.code === "budget_exhausted" &&
					item.kind === event.kind &&
					item.nodeId === event.nodeId &&
					item.regularUsed === event.regularUsed &&
					item.regularLimit === event.regularLimit,
			)
		) {
			continue;
		}
		merged.push(event);
		added = true;
	}
	if (!added) {
		return existing;
	}
	const trimmed = merged.slice(-MAX_STORED_BUDGET_EVENTS);
	const serialized: JsonValue = trimmed.map((event) => ({
		kind: event.kind,
		nodeId: event.nodeId,
		category: event.category,
		code: event.code,
		reason: event.reason,
		regularUsed: event.regularUsed,
		regularLimit: event.regularLimit,
		at: event.at,
	}));
	store.setStoryValue(storyId, BACKGROUND_BUDGET_EVENTS_KV_KEY, serialized);
	return trimmed;
}

/** 计算故事当前的 I11 后台预算快照（常规 2N 配额、单楼自动重试计数与三类豁免独立计数）。 */
export function readBackgroundBudgetSnapshot(
	store: BackgroundBudgetStore,
	storyId: string,
	registry?: BackgroundJobRegistry,
): BackgroundBudgetSnapshot {
	const path = store.getPathToHead(storyId);
	const activeNodeIds = new Set(path.map((node) => node.id));
	const { confirmedFloors, budgetFloors } = countBudgetFloors(store, storyId);
	const computeProfile = readRuntimeComputeProfile(store, storyId);
	const uncapped = computeProfile === "abundant";
	const regularLimit = computeRegularBudgetLimit(budgetFloors, computeProfile);
	const jobs = store.listBackgroundJobs({ storyId });

	let regularUsed = 0;
	let exemptImport = 0;
	let exemptIllustration = 0;
	let exemptReplay = 0;

	for (const job of jobs) {
		const category = resolveBackgroundBudgetCategory(
			job.kind,
			registry?.get(job.kind),
		);
		const calls = job.llmCalls ?? 0;
		if (category === "regular") {
			// 已离开当前活动分支的废弃/划过楼层不挤占当前分支的 2N 常规预算。
			if (job.nodeId !== null && !activeNodeIds.has(job.nodeId)) continue;
			if (
				job.anchorNodeId !== undefined &&
				job.anchorNodeId !== null &&
				!activeNodeIds.has(job.anchorNodeId)
			) {
				continue;
			}
			regularUsed += calls;
		} else if (category === "exempt_import") {
			exemptImport += calls;
		} else if (category === "exempt_illustration") {
			exemptIllustration += calls;
		} else {
			exemptReplay += calls;
		}
	}

	const floorAutoRetries = readFloorAutoRetries(store, storyId);
	const recentEvents = parseStoredBackgroundBudgetEvents(
		store.getStoryValue(storyId, BACKGROUND_BUDGET_EVENTS_KV_KEY),
	);
	return {
		confirmedFloors,
		budgetFloors,
		computeProfile,
		uncapped,
		regularUsed,
		regularLimit,
		remainingRegular: uncapped
			? Number.MAX_SAFE_INTEGER
			: Math.max(0, regularLimit - regularUsed),
		exemptUsed: {
			import: exemptImport,
			illustration: exemptIllustration,
			replay: exemptReplay,
			total: exemptImport + exemptIllustration + exemptReplay,
		},
		floorAutoRetries,
		recentEvents,
	};
}

/** 按优先级降序、创建时间（id）升序排列待执行后台任务，优先保障核心场记/结算。 */
export function sortPendingJobsByPriority(
	jobs: readonly BackgroundJob[],
	registry: BackgroundJobRegistry,
): BackgroundJob[] {
	return [...jobs].sort((left, right) => {
		const leftPrio = resolveBackgroundJobPriority(
			left.kind,
			registry.get(left.kind),
		);
		const rightPrio = resolveBackgroundJobPriority(
			right.kind,
			registry.get(right.kind),
		);
		return rightPrio - leftPrio || left.id - right.id;
	});
}
