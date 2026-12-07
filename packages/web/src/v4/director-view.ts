import type {
	DirectorArc,
	DirectorBeat,
	DirectorIntensity,
	DirectorMode,
	DirectorPlan,
	DirectorSequence,
	JsonObject,
	JsonValue,
} from "@dramaticer/core";
import type {
	DirectorDecisionView,
	NodeDirectorView,
} from "@dramaticer/protocol";

export function describeTurnMode(mode: string): string {
	switch (mode) {
		case "fast":
			return "快速";
		case "plan":
			return "规划";
		case "deep":
			return "深度";
		default:
			return mode;
	}
}

export function describePrefixRebuildReason(
	reason: string | null | undefined,
): string {
	switch (reason) {
		case "initial":
			return "首轮建立";
		case "cold_prefix_changed":
			return "冷前缀变更";
		case "chapter_archive_roll":
			return "章摘要滚动切换";
		case "chapter_archive_changed":
			return "章摘要变更";
		case "history_evicted":
			return "历史窗口截断";
		case "history_mutated":
			return "历史楼层变更";
		case "degraded_layout":
			return "缓存布局降级";
		default:
			return "无重建";
	}
}

export const DIRECTOR_MODE_CHOICES: readonly {
	readonly value: DirectorMode;
	readonly label: string;
}[] = [
	{ value: "off", label: "关闭" },
	{ value: "transparent", label: "透明（显示指令与信号）" },
	{ value: "blind", label: "盲盒（只显示机制触发状态）" },
];

export const DIRECTOR_INTENSITY_CHOICES: readonly {
	readonly value: DirectorIntensity;
	readonly label: string;
}[] = [
	{ value: "setup", label: "铺垫" },
	{ value: "natural", label: "自然" },
	{ value: "detonate", label: "引爆" },
];

const MECHANISM_LABELS: Readonly<Record<string, string>> = {
	beat: "节拍",
	clue: "线索",
	event_pool: "事件池",
	opening: "开场",
	pacing: "节奏",
	repetition: "重复",
};

export interface DirectorSignalRow {
	readonly label: string;
	readonly value: string;
}

export interface DirectorMechanismRow {
	readonly name: string;
	readonly label: string;
	readonly triggered: boolean;
	readonly reason: string;
}

/** 当前拍在计划里的位置与本次评估使用的强度。 */
export interface DirectorBeatView {
	readonly beatId: string;
	readonly arcId: string | null;
	readonly arcTitle: string | null;
	readonly sequenceId: string | null;
	readonly sequenceTitle: string | null;
	readonly goal: string | null;
	readonly intensity: DirectorIntensity | null;
	readonly difficulty: number | null;
	readonly floorDepth: number | null;
	readonly usedFitPoints: readonly string[];
}

export interface DirectorDecisionSummary {
	readonly directive: string | null;
	readonly intensity: DirectorIntensity | null;
	readonly beat: DirectorBeatView | null;
	readonly mechanisms: readonly DirectorMechanismRow[];
	readonly signalRows: readonly DirectorSignalRow[];
	readonly createdAt: string;
}

export interface DirectorModeSummary {
	readonly mode: DirectorMode;
	readonly label: string;
	readonly blind: boolean;
	/** 服务端在盲盒模式下已经隐去指令与信号。 */
	readonly decision: DirectorDecisionSummary | null;
}

export function describeDirectorMode(mode: DirectorMode): string {
	switch (mode) {
		case "off":
			return "关闭";
		case "transparent":
			return "透明";
		case "blind":
			return "盲盒";
	}
}

export function describeDirectorIntensity(
	intensity: DirectorIntensity,
): string {
	switch (intensity) {
		case "setup":
			return "铺垫";
		case "natural":
			return "自然";
		case "detonate":
			return "引爆";
	}
}

export function describeMechanismName(name: string): string {
	return MECHANISM_LABELS[name] ?? name;
}

export function summarizeDirectorView(
	view: NodeDirectorView,
	plan: DirectorPlan | null,
): DirectorModeSummary {
	return {
		mode: view.mode,
		label: describeDirectorMode(view.mode),
		blind: view.mode === "blind",
		decision:
			view.decision === null
				? null
				: summarizeDirectorDecision(view.decision, plan),
	};
}

export function summarizeDirectorDecision(
	decision: DirectorDecisionView,
	plan: DirectorPlan | null,
): DirectorDecisionSummary {
	const signals = decision.signals;
	const beatSignal = signals === undefined ? null : readObject(signals.beat);
	const beatId = beatSignal === null ? null : readString(beatSignal.beatId);
	const located = beatId === null ? null : findDirectorBeat(plan, beatId);
	const intensity =
		beatSignal === null
			? openingIntensity(signals)
			: (readIntensity(beatSignal.intensity) ?? openingIntensity(signals));
	return {
		directive: decision.directive,
		intensity,
		beat:
			beatId === null
				? null
				: {
						beatId,
						arcId: located?.arc.id ?? readString(beatSignal?.arcId),
						arcTitle: located?.arc.title ?? null,
						sequenceId:
							located?.sequence.id ?? readString(beatSignal?.sequenceId),
						sequenceTitle: located?.sequence.title ?? null,
						goal: located?.beat.goal ?? null,
						intensity,
						difficulty:
							located?.arc.difficulty ??
							(beatSignal === null ? null : readNumber(beatSignal.difficulty)),
						floorDepth:
							beatSignal === null ? null : readNumber(beatSignal.floorDepth),
						usedFitPoints:
							beatSignal === null
								? []
								: readStringArray(beatSignal.usedFitPoints),
					},
		mechanisms: decision.mechanisms.map((mechanism) => ({
			name: mechanism.name,
			label: describeMechanismName(mechanism.name),
			triggered: mechanism.triggered,
			reason: mechanism.reason,
		})),
		signalRows: signals === undefined ? [] : flattenSignalRows(signals),
		createdAt: decision.createdAt,
	};
}

/** 把导演信号按叶子展开成「键.子键 = 值」的行，数组按一行显示。 */
export function flattenSignalRows(
	value: JsonValue | undefined,
	prefix = "",
): readonly DirectorSignalRow[] {
	if (value === undefined) return [];
	if (value === null) {
		return [{ label: prefix.length === 0 ? "值" : prefix, value: "（空）" }];
	}
	if (Array.isArray(value)) {
		const label = prefix.length === 0 ? "值" : prefix;
		if (value.length === 0) return [{ label, value: "（空数组）" }];
		const primitive = value.every(
			(item) => item === null || typeof item !== "object",
		);
		return [
			{
				label,
				value: primitive
					? value
							.map((item) => (item === null ? "（空）" : formatPrimitive(item)))
							.join("、")
					: JSON.stringify(value),
			},
		];
	}
	if (typeof value === "object") {
		const entries = Object.entries(value);
		const label = prefix.length === 0 ? "值" : prefix;
		if (entries.length === 0) return [{ label, value: "（空对象）" }];
		return entries.flatMap(([key, child]) =>
			flattenSignalRows(child, prefix.length === 0 ? key : `${prefix}.${key}`),
		);
	}
	return [
		{
			label: prefix.length === 0 ? "值" : prefix,
			value: formatPrimitive(value),
		},
	];
}

function formatPrimitive(value: string | number | boolean): string {
	if (typeof value === "boolean") return value ? "是" : "否";
	return String(value);
}

export interface PlanLocation {
	readonly arc: DirectorArc;
	readonly sequence: DirectorSequence;
	readonly beat: DirectorBeat;
}

/** 在计划里按 id 找拍；找不到时返回 null。 */
export function findDirectorBeat(
	plan: DirectorPlan | null,
	beatId: string,
): PlanLocation | null {
	if (plan === null) return null;
	for (const arc of plan.arcs) {
		for (const sequence of arc.sequences) {
			const beat = sequence.beats.find((item) => item.id === beatId);
			if (beat !== undefined) return { arc, sequence, beat };
		}
	}
	return null;
}

export function countPlanBeats(plan: DirectorPlan): number {
	return plan.arcs.reduce(
		(total, arc) =>
			total +
			arc.sequences.reduce(
				(arcTotal, sequence) => arcTotal + sequence.beats.length,
				0,
			),
		0,
	);
}

export function emptyDirectorPlan(): DirectorPlan {
	return { arcs: [] };
}

export function splitPlanLines(text: string): readonly string[] {
	return text
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

export function joinPlanLines(items: readonly string[]): string {
	return items.join("\n");
}

/** 新增条目的 id 按 `前缀-序号` 递增，避开计划里已经存在的 id。 */
export function nextDirectorEntryId(
	prefix: string,
	plan: DirectorPlan,
): string {
	const existing = new Set<string>();
	for (const arc of plan.arcs) {
		existing.add(arc.id);
		for (const sequence of arc.sequences) {
			existing.add(sequence.id);
			for (const beat of sequence.beats) existing.add(beat.id);
		}
	}
	for (let index = 1; ; index += 1) {
		const candidate = `${prefix}-${index}`;
		if (!existing.has(candidate)) return candidate;
	}
}

export function addDirectorArc(plan: DirectorPlan): DirectorPlan {
	const arc: DirectorArc = {
		id: nextDirectorEntryId("arc", plan),
		title: "",
		throughLine: "",
		difficulty: 0.5,
		redLines: [],
		sequences: [],
	};
	return { arcs: [...plan.arcs, arc] };
}

export function updateDirectorArc(
	plan: DirectorPlan,
	arcIndex: number,
	patch: Partial<
		Pick<DirectorArc, "title" | "throughLine" | "difficulty" | "redLines">
	>,
): DirectorPlan {
	return {
		arcs: plan.arcs.map((arc, index) =>
			index === arcIndex ? { ...arc, ...patch } : arc,
		),
	};
}

export function removeDirectorArc(
	plan: DirectorPlan,
	arcIndex: number,
): DirectorPlan {
	return { arcs: plan.arcs.filter((_, index) => index !== arcIndex) };
}

export function addDirectorSequence(
	plan: DirectorPlan,
	arcIndex: number,
): DirectorPlan {
	const sequence: DirectorSequence = {
		id: nextDirectorEntryId("sequence", plan),
		title: "",
		beats: [],
	};
	return {
		arcs: plan.arcs.map((arc, index) =>
			index === arcIndex
				? { ...arc, sequences: [...arc.sequences, sequence] }
				: arc,
		),
	};
}

export function updateDirectorSequence(
	plan: DirectorPlan,
	arcIndex: number,
	sequenceIndex: number,
	patch: Partial<Pick<DirectorSequence, "title">>,
): DirectorPlan {
	return {
		arcs: plan.arcs.map((arc, index) =>
			index === arcIndex
				? {
						...arc,
						sequences: arc.sequences.map((sequence, inner) =>
							inner === sequenceIndex ? { ...sequence, ...patch } : sequence,
						),
					}
				: arc,
		),
	};
}

export function removeDirectorSequence(
	plan: DirectorPlan,
	arcIndex: number,
	sequenceIndex: number,
): DirectorPlan {
	return {
		arcs: plan.arcs.map((arc, index) =>
			index === arcIndex
				? {
						...arc,
						sequences: arc.sequences.filter(
							(_, inner) => inner !== sequenceIndex,
						),
					}
				: arc,
		),
	};
}

export function addDirectorBeat(
	plan: DirectorPlan,
	arcIndex: number,
	sequenceIndex: number,
): DirectorPlan {
	const beat: DirectorBeat = {
		id: nextDirectorEntryId("beat", plan),
		goal: "",
		entrySigns: [],
		fitPoints: [],
	};
	return {
		arcs: plan.arcs.map((arc, index) =>
			index === arcIndex
				? {
						...arc,
						sequences: arc.sequences.map((sequence, inner) =>
							inner === sequenceIndex
								? { ...sequence, beats: [...sequence.beats, beat] }
								: sequence,
						),
					}
				: arc,
		),
	};
}

export function updateDirectorBeat(
	plan: DirectorPlan,
	arcIndex: number,
	sequenceIndex: number,
	beatIndex: number,
	patch: Partial<Pick<DirectorBeat, "goal" | "entrySigns" | "fitPoints">>,
): DirectorPlan {
	return {
		arcs: plan.arcs.map((arc, index) =>
			index === arcIndex
				? {
						...arc,
						sequences: arc.sequences.map((sequence, inner) =>
							inner === sequenceIndex
								? {
										...sequence,
										beats: sequence.beats.map((beat, beatIndex_) =>
											beatIndex_ === beatIndex ? { ...beat, ...patch } : beat,
										),
									}
								: sequence,
						),
					}
				: arc,
		),
	};
}

export function removeDirectorBeat(
	plan: DirectorPlan,
	arcIndex: number,
	sequenceIndex: number,
	beatIndex: number,
): DirectorPlan {
	return {
		arcs: plan.arcs.map((arc, index) =>
			index === arcIndex
				? {
						...arc,
						sequences: arc.sequences.map((sequence, inner) =>
							inner === sequenceIndex
								? {
										...sequence,
										beats: sequence.beats.filter(
											(_, beatIndex_) => beatIndex_ !== beatIndex,
										),
									}
								: sequence,
						),
					}
				: arc,
		),
	};
}

function openingIntensity(
	signals: JsonObject | undefined,
): DirectorIntensity | null {
	if (signals === undefined) return null;
	const opening = readObject(signals.opening);
	return opening === null ? null : readIntensity(opening.intensity);
}

function readObject(value: JsonValue | undefined): JsonObject | null {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return null;
	}
	return value;
}

function readString(value: JsonValue | undefined): string | null {
	return typeof value === "string" && value.length > 0 ? value : null;
}

function readNumber(value: JsonValue | undefined): number | null {
	return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readStringArray(value: JsonValue | undefined): readonly string[] {
	if (!Array.isArray(value)) return [];
	return value.filter((item): item is string => typeof item === "string");
}

function readIntensity(value: JsonValue | undefined): DirectorIntensity | null {
	return value === "setup" || value === "natural" || value === "detonate"
		? value
		: null;
}
