import type {
	ContextTraceEntry,
	RetrievalInjectionTrace,
} from "../context/assembler.js";
import type { BackgroundBudgetEvent } from "../domain/background.js";
import type { ResolvedDirectorBeat } from "../domain/director-plan-resolve.js";
import type { DirectorDecision } from "../domain/director.js";
import type { TurnHookTraceEntry } from "../domain/extensions.js";
import type { LedgerFact } from "../ledger/read.js";
import type { SceneBoundary } from "../ledger/scenes.js";
import type { TurnRunDetail } from "../run-log.js";
import type { StateDiff, TimelineRole } from "../timeline.js";
import type { TurnTrace } from "../trace.js";

/** 排障报告里的上下文分段：全部片段、被预算裁掉的片段、缺失槽位与条件不满足片段。 */
export interface ExplainContextSection {
	readonly budgetTokens: number;
	readonly totalTokens: number;
	readonly entries: readonly ContextTraceEntry[];
	readonly dropped: readonly ContextTraceEntry[];
	readonly missingSlots: readonly ContextTraceEntry[];
	readonly conditionFalse: readonly ContextTraceEntry[];
}

/** 某个分段记录的检索名次、融合结果与实际注入的楼层。 */
export interface ExplainRetrievalSection {
	readonly segmentId: string;
	readonly routes: NonNullable<ContextTraceEntry["retrieval"]>["routes"];
	readonly hits: NonNullable<ContextTraceEntry["retrieval"]>["hits"];
	readonly injectedNodeIds: readonly string[];
	readonly injected: readonly RetrievalInjectionTrace[];
}

export interface ExplainLedgerSection {
	readonly facts: readonly LedgerFact[];
	readonly diffs: readonly StateDiff[];
}

export interface ExplainDirectorSection {
	/** 决策写在哪一个楼层：生成助手楼层时写在它的父消息楼层上。 */
	readonly nodeId: string;
	readonly decision: DirectorDecision;
}

/** 一条落拍记录：结算时写下的节拍、所在楼层与程序是否已经前进。 */
export interface ExplainBeatRecord {
	readonly nodeId: string;
	readonly beatId: string;
	readonly completed: boolean;
	readonly createdAt: string;
	readonly advanced: boolean;
}

/** 当前拍与沿路径的落拍记录；没有计划时 `current` 为 null 且记录为空。 */
export interface ExplainBeatSection {
	readonly current: ResolvedDirectorBeat | null;
	readonly planBeats: number;
	readonly exhausted: boolean;
	readonly records: readonly ExplainBeatRecord[];
}

/** 一条可以照着做的修正建议，附带它依据的记录。 */
export interface ExplainSuggestion {
	readonly advice: string;
	readonly evidence: string;
}

/** 一场的归档摘要；`stale` 表示存下来的归档与当前场次划分不一致。 */
export interface ExplainSceneArchiveState {
	readonly summary: string;
	readonly stateChanges: number;
	readonly cluesOpened: number;
	readonly cluesClosed: number;
	readonly createdAt: string;
}

/** 当前路径上的一场；没有结束时 `endNodeId` 为 null。 */
export interface ExplainSceneRecord {
	readonly startNodeId: string;
	readonly endNodeId: string | null;
	readonly floorCount: number;
	readonly boundary: SceneBoundary | null;
	readonly archive: ExplainSceneArchiveState | null;
	readonly stale: boolean;
}

/** 场次是路径上的派生区间；这里给出划分与每场的归档状态。 */
export interface ExplainSceneSection {
	readonly maxSceneFloors: number;
	readonly scenes: readonly ExplainSceneRecord[];
}

export interface ExplainReport {
	readonly nodeId: string;
	readonly storyId: string;
	readonly role: TimelineRole;
	readonly trace: TurnTrace | null;
	/** 这一轮的运行日志；快回合或没有运行记录时为 null。 */
	readonly run: TurnRunDetail | null;
	readonly context: ExplainContextSection | null;
	/** 回合内钩子的耗时与跳过原因；没有记录时为空数组。 */
	readonly hooks: readonly TurnHookTraceEntry[];
	readonly retrieval: readonly ExplainRetrievalSection[];
	readonly ledger: ExplainLedgerSection;
	readonly director: ExplainDirectorSection | null;
	readonly beats: ExplainBeatSection;
	/** 当前路径的场次划分与每场归档状态。 */
	readonly scenes: ExplainSceneSection;
	/** 近期与该楼层或故事相关的后台预算延后与重试上限事件。 */
	readonly backgroundBudgetEvents: readonly BackgroundBudgetEvent[];
	/** 某一部分没有记录时的明确说明。 */
	readonly notes: readonly string[];
	readonly suggestions: readonly ExplainSuggestion[];
}
