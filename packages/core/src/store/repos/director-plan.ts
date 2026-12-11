// StoryStore 的领域仓储：导演计划、节拍、桥段与 NPC 议程（refactor/05）。
// 公开方法由 StoryStore 原样委托过来，签名不变；跨领域调用经窄依赖注入。
import type {
	DirectorBeatState,
	DirectorPlan,
	DirectorPlanEntries,
	DirectorPlanMergeResult,
	DirectorPlanMergeSource,
	DirectorPlanSource,
	NewDirectorBeatStateInput,
} from "../../domain/director-plan.js";
import type {
	AdvanceNpcAgendasInput,
	NewNpcAgendaInput,
	NpcAgenda,
	NpcAgendaUpsertResult,
} from "../../domain/director.js";
import type {
	NewPendingWorldBeatInput,
	PendingWorldBeat,
	PendingWorldBeatStatus,
} from "../../domain/living-world.js";
import type { MemoryEvent } from "../../domain/memory.js";
import { StoreRepo } from "./base.js";
import {
	advanceNpcAgendas,
	listNpcAgendas,
	recordAgendaClockTick,
	upsertNpcAgendas,
} from "./director-agendas.js";
import {
	getDirectorBeatState,
	listDirectorBeatStatesAlongPath,
	listDirectorPlanEntries,
	mergeDirectorPlan,
	replaceDirectorPlan,
	saveDirectorBeatState,
} from "./director-plan-tree.js";
import {
	insertPendingWorldBeats,
	listPendingWorldBeats,
	updatePendingWorldBeatStatus,
} from "./living-world.js";

export class DirectorPlanRepo extends StoreRepo {
	/** 读出故事的全部计划行，按各自 `ordinal` 排序；嵌套结构由调用方还原。 */
	listDirectorPlanEntries(storyId: string): DirectorPlanEntries {
		return listDirectorPlanEntries(
			this.db,
			(id) => this.storyExists(id),
			storyId,
		);
	}

	/** 整份替换计划；所有行标为 `source`，旧行在同一事务里删除。 */
	replaceDirectorPlan(
		storyId: string,
		plan: DirectorPlan,
		source: DirectorPlanSource = "player",
	): void {
		replaceDirectorPlan(
			this.db,
			(id) => this.storyExists(id),
			storyId,
			plan,
			source,
		);
	}

	/**
	 * 后台规划器与卡导入的合并写入：按 id 更新或追加，不删除任何行，
	 * `player` 行保持原样。新行追加在各自列表末尾。
	 */
	mergeDirectorPlan(
		storyId: string,
		plan: DirectorPlan,
		source: DirectorPlanMergeSource,
	): DirectorPlanMergeResult {
		return mergeDirectorPlan(
			this.db,
			(id) => this.storyExists(id),
			storyId,
			plan,
			source,
		);
	}

	/** 读取某个楼层的拍状态；没有写过时返回 null。 */
	getDirectorBeatState(nodeId: string): DirectorBeatState | null {
		return getDirectorBeatState(this.db, this.deps, nodeId);
	}

	/** 写入某个楼层的拍状态；同一楼层重复写入覆盖旧记录。 */
	saveDirectorBeatState(input: NewDirectorBeatStateInput): DirectorBeatState {
		return saveDirectorBeatState(
			this.db,
			this.deps,
			(id) => this.storyExists(id),
			input,
		);
	}

	/** 按从给定楼层到根的路径顺序返回拍状态，最近一条在前。 */
	listDirectorBeatStatesAlongPath(nodeId: string): DirectorBeatState[] {
		return listDirectorBeatStatesAlongPath(this.db, this.deps, nodeId);
	}

	/**
	 * 写入 NPC 议程。`(story_id, entity_id)` 唯一：重复导入更新目标、章节间隔与
	 * 重要度，保留已有的进度与上次推进楼层。
	 */
	upsertNpcAgendas(
		inputs: readonly NewNpcAgendaInput[],
	): NpcAgendaUpsertResult {
		return upsertNpcAgendas(
			this.db,
			this.deps,
			(id) => this.storyExists(id),
			inputs,
		);
	}

	/** 按首次导入顺序列出故事里的 NPC 议程。 */
	listNpcAgendas(storyId: string): NpcAgenda[] {
		return listNpcAgendas(this.db, (id) => this.storyExists(id), storyId);
	}

	/**
	 * 在一个事务里推进多条 NPC 议程：更新进度与推进楼层，并为每条写一条
	 * “与此同时”事件。任一条非法时整批回滚。事件的 ordinal 接在该楼层已有
	 * 事件之后，避免与事件抽取写入的行冲突。
	 */
	advanceNpcAgendas(input: AdvanceNpcAgendasInput): MemoryEvent[] {
		return advanceNpcAgendas(
			this.db,
			this.deps,
			(id) => this.storyExists(id),
			input,
		);
	}

	/** 第一层 0-LLM 时钟拍数累加（同一楼层幂等）。 */
	recordAgendaClockTick(
		storyId: string,
		nodeId: string,
		entityIds?: readonly string[],
	): number {
		return recordAgendaClockTick(
			this.db,
			this.deps,
			(id) => this.storyExists(id),
			storyId,
			nodeId,
			entityIds,
		);
	}

	insertPendingWorldBeats(
		inputs: readonly NewPendingWorldBeatInput[],
	): PendingWorldBeat[] {
		return insertPendingWorldBeats(
			this.db,
			this.deps,
			(id) => this.storyExists(id),
			inputs,
		);
	}

	listPendingWorldBeats(
		storyId: string,
		options?: {
			readonly status?: PendingWorldBeatStatus | "all";
			readonly anchorNodeId?: string | null;
			readonly nodeId?: string | null;
		},
	): PendingWorldBeat[] {
		return listPendingWorldBeats(
			this.db,
			(id) => this.storyExists(id),
			storyId,
			options,
		);
	}

	updatePendingWorldBeatStatus(
		storyId: string,
		beatId: string,
		status: PendingWorldBeatStatus,
		surfacedNodeId?: string | null,
	): PendingWorldBeat {
		return updatePendingWorldBeatStatus(
			this.db,
			this.deps,
			storyId,
			beatId,
			status,
			surfacedNodeId,
		);
	}
}
