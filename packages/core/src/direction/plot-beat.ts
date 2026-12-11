import type { JsonValue } from "../json.js";
import { isJsonObject } from "../json.js";
import type { StoryStore } from "../store/story-store.js";

/** `story_kv` 中保存声明式剧情节拍规则与已触发记录的键名。 */
export const PLOT_BEAT_RULES_KV_KEY = "direction.plot_beats.rules";
export const PLOT_BEAT_TRIGGERED_KV_KEY = "direction.plot_beats.triggered";

export type PlotBeatCondition =
	| {
			readonly kind: "ledger_equals";
			readonly path: readonly string[];
			readonly value: JsonValue;
	  }
	| {
			readonly kind: "ledger_gte" | "ledger_lte" | "ledger_gt" | "ledger_lt";
			readonly path: readonly string[];
			readonly value: number;
	  }
	| {
			readonly kind: "ledger_exists";
			readonly path: readonly string[];
			readonly exists?: boolean;
	  }
	| {
			readonly kind: "clock_day_gte" | "clock_day_lte";
			readonly value: number;
	  }
	| {
			readonly kind: "scene_tone_in";
			readonly tones: readonly string[];
	  }
	| {
			readonly kind: "floor_count_gte";
			readonly value: number;
	  };

export interface PlotBeatRule {
	readonly id: string;
	readonly title: string;
	readonly suggestionText: string;
	readonly kind?: "action" | "scene_change";
	readonly priority?: number;
	readonly match?: "all" | "any";
	readonly once?: boolean;
	readonly conditions: readonly PlotBeatCondition[];
}

/** 0-LLM 节拍命中的候选推进方向（严守 I9：仅作建议，不接管玩家控制权）。 */
export interface PlotBeatCandidateDirection {
	readonly beatId: string;
	readonly title: string;
	readonly kind: "action" | "scene_change";
	readonly text: string;
	readonly priority: number;
	readonly advisoryOnly: true;
	readonly matchedConditionKinds: readonly PlotBeatCondition["kind"][];
}

export interface EvaluatePlotBeatsOptions {
	readonly nodeId?: string | null;
	/** 覆盖已触发集合（默认从 `story_kv` 读取）。 */
	readonly alreadyTriggeredIds?: ReadonlySet<string>;
	/** 是否把新命中的 `once` 节拍记入 `story_kv`（默认 true）。 */
	readonly recordTriggered?: boolean;
	/** 是否同步写入 `director_candidate_actions` 表供玩家点选（默认 false）。 */
	readonly persistCandidates?: boolean;
}

export interface EvaluatePlotBeatsResult {
	readonly storyId: string;
	readonly anchorNodeId: string | null;
	readonly llmCalls: 0;
	readonly currentDayOffset: number | null;
	readonly currentSceneTone: string | null;
	readonly floorCount: number;
	readonly triggered: readonly PlotBeatCandidateDirection[];
}

function readLedgerValueAtPath(
	state: Record<string, JsonValue>,
	path: readonly string[],
): { readonly found: boolean; readonly value: JsonValue | undefined } {
	let cursor: JsonValue = state;
	for (const segment of path) {
		if (!isJsonObject(cursor) || !Object.hasOwn(cursor, segment)) {
			return { found: false, value: undefined };
		}
		cursor = cursor[segment] as JsonValue;
	}
	return { found: true, value: cursor };
}

function jsonEquals(a: JsonValue | undefined, b: JsonValue): boolean {
	if (a === b) return true;
	if (a === undefined) return false;
	return JSON.stringify(a) === JSON.stringify(b);
}

function resolveDayOffsetFromState(
	state: Record<string, JsonValue>,
): number | null {
	for (const path of [
		["world", "day"],
		["world", "dayOffset"],
		["time", "day"],
		["clock", "day"],
	] as const) {
		const hit = readLedgerValueAtPath(state, path);
		if (
			hit.found &&
			typeof hit.value === "number" &&
			Number.isFinite(hit.value)
		) {
			return hit.value;
		}
	}
	return null;
}

function evaluateCondition(
	condition: PlotBeatCondition,
	ctx: {
		readonly state: Record<string, JsonValue>;
		readonly dayOffset: number | null;
		readonly sceneTone: string | null;
		readonly floorCount: number;
	},
): boolean {
	switch (condition.kind) {
		case "ledger_equals": {
			const hit = readLedgerValueAtPath(ctx.state, condition.path);
			return hit.found && jsonEquals(hit.value, condition.value);
		}
		case "ledger_gte":
		case "ledger_lte":
		case "ledger_gt":
		case "ledger_lt": {
			const hit = readLedgerValueAtPath(ctx.state, condition.path);
			if (
				!hit.found ||
				typeof hit.value !== "number" ||
				!Number.isFinite(hit.value)
			) {
				return false;
			}
			if (condition.kind === "ledger_gte") return hit.value >= condition.value;
			if (condition.kind === "ledger_lte") return hit.value <= condition.value;
			if (condition.kind === "ledger_gt") return hit.value > condition.value;
			return hit.value < condition.value;
		}
		case "ledger_exists": {
			const hit = readLedgerValueAtPath(ctx.state, condition.path);
			const expected = condition.exists !== false;
			const actual = hit.found && hit.value !== null && hit.value !== undefined;
			return actual === expected;
		}
		case "clock_day_gte":
			return ctx.dayOffset !== null && ctx.dayOffset >= condition.value;
		case "clock_day_lte":
			return ctx.dayOffset !== null && ctx.dayOffset <= condition.value;
		case "scene_tone_in": {
			if (ctx.sceneTone === null) return false;
			const normalized = ctx.sceneTone.trim().toLowerCase();
			return condition.tones.some(
				(tone) => tone.trim().toLowerCase() === normalized,
			);
		}
		case "floor_count_gte":
			return ctx.floorCount >= condition.value;
	}
}

export function listTriggeredPlotBeatIds(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): Set<string> {
	const raw = store.getStoryValue(storyId, PLOT_BEAT_TRIGGERED_KV_KEY);
	if (!Array.isArray(raw)) return new Set();
	return new Set(
		raw.filter((item): item is string => typeof item === "string"),
	);
}

export function saveStoryPlotBeatRules(
	store: Pick<StoryStore, "setStoryValue">,
	storyId: string,
	rules: readonly PlotBeatRule[],
): void {
	store.setStoryValue(
		storyId,
		PLOT_BEAT_RULES_KV_KEY,
		JSON.parse(JSON.stringify(rules)) as JsonValue,
	);
}

function parsePlotBeatCondition(raw: JsonValue): PlotBeatCondition | null {
	if (!isJsonObject(raw) || typeof raw.kind !== "string") return null;
	const readPath = (v: JsonValue | undefined): readonly string[] | null =>
		Array.isArray(v) && v.every((s): s is string => typeof s === "string")
			? v
			: null;
	switch (raw.kind) {
		case "ledger_equals": {
			const path = readPath(raw.path);
			if (!path || raw.value === undefined) return null;
			return { kind: "ledger_equals", path, value: raw.value };
		}
		case "ledger_gte":
		case "ledger_lte":
		case "ledger_gt":
		case "ledger_lt": {
			const path = readPath(raw.path);
			if (!path || typeof raw.value !== "number") return null;
			return { kind: raw.kind, path, value: raw.value };
		}
		case "ledger_exists": {
			const path = readPath(raw.path);
			if (!path) return null;
			return {
				kind: "ledger_exists",
				path,
				...(typeof raw.exists === "boolean" ? { exists: raw.exists } : {}),
			};
		}
		case "clock_day_gte":
		case "clock_day_lte":
			if (typeof raw.value !== "number") return null;
			return { kind: raw.kind, value: raw.value };
		case "scene_tone_in": {
			const tones = readPath(raw.tones);
			if (!tones) return null;
			return { kind: "scene_tone_in", tones };
		}
		case "floor_count_gte":
			if (typeof raw.value !== "number") return null;
			return { kind: "floor_count_gte", value: raw.value };
		default:
			return null;
	}
}

export function listStoryPlotBeatRules(
	store: Pick<StoryStore, "getStoryValue">,
	storyId: string,
): PlotBeatRule[] {
	const raw = store.getStoryValue(storyId, PLOT_BEAT_RULES_KV_KEY);
	if (!Array.isArray(raw)) return [];
	const rules: PlotBeatRule[] = [];
	for (const item of raw) {
		if (
			!isJsonObject(item) ||
			typeof item.id !== "string" ||
			typeof item.title !== "string" ||
			typeof item.suggestionText !== "string" ||
			!Array.isArray(item.conditions)
		) {
			continue;
		}
		const conditions: PlotBeatCondition[] = [];
		for (const rawCond of item.conditions) {
			const parsed = parsePlotBeatCondition(rawCond);
			if (parsed !== null) conditions.push(parsed);
		}
		rules.push({
			id: item.id,
			title: item.title,
			suggestionText: item.suggestionText,
			...(item.kind === "scene_change"
				? { kind: "scene_change" }
				: { kind: "action" }),
			...(typeof item.priority === "number" ? { priority: item.priority } : {}),
			...(item.match === "any" ? { match: "any" } : { match: "all" }),
			...(item.once === true ? { once: true } : {}),
			conditions,
		});
	}
	return rules;
}

/**
 * 0-LLM 确定性剧情节拍求值器（Dramamancer plot-beat）：
 * - 基于当前台账快照、场记基调（`scene_logs.scene_tone`）、故事日偏移（`scene_logs.story_day_offset`）与楼层数判定条件；
 * - 命中后仅产出候选推进方向供玩家点选或导演参考，严守 I9（永不强行替玩家做决定或改写写法）；
 * - 全程 0 次 LLM 调用（`llmCalls: 0`）。
 */
export function evaluatePlotBeats(
	store: StoryStore,
	storyId: string,
	rules: readonly PlotBeatRule[],
	options: EvaluatePlotBeatsOptions = {},
): EvaluatePlotBeatsResult {
	const anchorNodeId =
		options.nodeId !== undefined
			? options.nodeId
			: (store.getHead(storyId)?.id ?? null);
	const state =
		anchorNodeId === null ? {} : store.getStateSnapshot(anchorNodeId).state;
	const latestSceneLog =
		anchorNodeId === null ? null : store.getLatestSceneLogOnPath(anchorNodeId);
	const floorCount =
		anchorNodeId === null ? 0 : store.getPathToNode(anchorNodeId).length;
	const currentSceneTone = latestSceneLog?.sceneTone ?? null;
	const currentDayOffset =
		latestSceneLog?.storyDayOffset ?? resolveDayOffsetFromState(state);

	const alreadyTriggered =
		options.alreadyTriggeredIds ?? listTriggeredPlotBeatIds(store, storyId);
	const newlyTriggeredOnce: string[] = [];
	const triggered: PlotBeatCandidateDirection[] = [];

	const sortedRules = [...rules].sort(
		(a, b) => (b.priority ?? 0) - (a.priority ?? 0) || a.id.localeCompare(b.id),
	);

	for (const rule of sortedRules) {
		if (rule.once === true && alreadyTriggered.has(rule.id)) continue;
		if (rule.conditions.length === 0) continue;
		const matchedKinds: PlotBeatCondition["kind"][] = [];
		for (const cond of rule.conditions) {
			if (
				evaluateCondition(cond, {
					state,
					dayOffset: currentDayOffset,
					sceneTone: currentSceneTone,
					floorCount,
				})
			) {
				matchedKinds.push(cond.kind);
			}
		}
		const isMatch =
			rule.match === "any"
				? matchedKinds.length > 0
				: matchedKinds.length === rule.conditions.length;
		if (!isMatch) continue;

		triggered.push({
			beatId: rule.id,
			title: rule.title,
			kind: rule.kind ?? "action",
			text: rule.suggestionText,
			priority: rule.priority ?? 0,
			advisoryOnly: true,
			matchedConditionKinds: matchedKinds,
		});
		if (rule.once === true) {
			newlyTriggeredOnce.push(rule.id);
		}
	}

	if (options.recordTriggered !== false && newlyTriggeredOnce.length > 0) {
		const merged = [...new Set([...alreadyTriggered, ...newlyTriggeredOnce])];
		store.setStoryValue(storyId, PLOT_BEAT_TRIGGERED_KV_KEY, merged);
	}

	if (
		options.persistCandidates === true &&
		anchorNodeId !== null &&
		triggered.length > 0
	) {
		store.replaceDirectorCandidateActions({
			storyId,
			nodeId: anchorNodeId,
			actions: triggered.map((item) => ({
				kind: item.kind,
				text: item.text,
			})),
		});
	}

	return {
		storyId,
		anchorNodeId,
		llmCalls: 0,
		currentDayOffset,
		currentSceneTone,
		floorCount,
		triggered,
	};
}
