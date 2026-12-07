// StoryStore 的领域仓储：导演的剧情线、伏笔、章节复盘、候选行动与决策（refactor/05）。
// 公开方法由 StoryStore 原样委托过来，签名不变；跨领域调用经窄依赖注入。
import {
	type DirectorChapterPlanRecord,
	type DirectorChapterReview,
	type DirectorLineRecord,
	type DirectorLineState,
	type NewDirectorChapterPlanInput,
	type NewDirectorChapterReviewInput,
	type NewDirectorLineRecordInput,
	applyDirectorLineDiffs,
	assertChapterReviewMatchesLines,
	assertDirectorChapterReviewPayload,
	assertDirectorLine,
	assertDirectorLineDiffs,
	assertPromiseBudget,
} from "../../domain/director-lines.js";
import type {
	DirectorCandidateAction,
	DirectorNoteEntry,
	DirectorNoteRecord,
	NewDirectorNoteInput,
	ReplaceDirectorCandidateActionsOptions,
} from "../../domain/director-notes.js";
import type {
	DirectorDecision,
	NewDirectorDecisionInput,
} from "../../domain/director.js";
import type { PlayerEdit } from "../../domain/edits.js";
import type { NewPlotNoteInput, PlotNote } from "../../domain/memory.js";
import { parseJsonUnknown } from "../json-value.js";
import { StoreRepo } from "./base.js";
import {
	getDirectorDecision,
	getDirectorDecisionsAlongPath,
	listDirectorDecisionsForNodes,
	saveDirectorDecision,
} from "./director-decisions.js";
import {
	countPlotNotesForNode,
	fulfillPlotNote,
	getDirectorNotes,
	getOpenPlotNotes,
	insertPlotNotes,
	listDirectorCandidateActions,
	readDirectorNoteEntries,
	replaceDirectorCandidateActions,
	saveDirectorNotes,
} from "./director-notes-decisions.js";
import { assertNonEmptyString } from "./shared.js";

interface DirectorLineRow {
	readonly node_id: string;
	readonly story_id: string;
	readonly diffs: string;
	readonly created_at: string;
}

interface DirectorChapterReviewRow {
	readonly node_id: string;
	readonly story_id: string;
	readonly payload: string;
	readonly created_at: string;
}

function rowToDirectorLine(row: DirectorLineRow): DirectorLineRecord {
	return {
		nodeId: row.node_id,
		storyId: row.story_id,
		diffs: assertDirectorLineDiffs(
			parseJsonUnknown(row.diffs),
			`楼层 ${row.node_id} 的线修改`,
		),
		createdAt: row.created_at,
	};
}

function rowToDirectorChapterReview(
	row: DirectorChapterReviewRow,
): DirectorChapterReview {
	return {
		nodeId: row.node_id,
		storyId: row.story_id,
		payload: assertDirectorChapterReviewPayload(
			parseJsonUnknown(row.payload),
			`楼层 ${row.node_id} 的章末清点`,
		),
		createdAt: row.created_at,
	};
}

export class DirectorLinesRepo extends StoreRepo {
	/** 写入一个楼层的导演手记修改；每个楼层只有一行，重复写入直接失败。 */
	saveDirectorNotes(input: NewDirectorNoteInput): DirectorNoteRecord {
		return saveDirectorNotes(this.db, this.deps, input);
	}

	/** 读取一个楼层的手记修改；没有记录时返回 null。 */
	getDirectorNotes(nodeId: string): DirectorNoteRecord | null {
		return getDirectorNotes(this.db, this.deps, nodeId);
	}

	/**
	 * 沿节点所在的路径从根到该楼层逐楼应用手记修改：后写的楼层覆盖同名键，
	 * `delete` 移除键。其他分支的记录不参与累加。
	 */
	readDirectorNoteEntries(nodeId: string): DirectorNoteEntry[] {
		return readDirectorNoteEntries(this.db, this.deps, nodeId);
	}

	/** 写入一个楼层的线修改；每个楼层只有一行，重复写入直接失败。 */
	saveDirectorLines(input: NewDirectorLineRecordInput): DirectorLineRecord {
		assertNonEmptyString(input.nodeId, "线修改的楼层 id");
		assertNonEmptyString(input.storyId, "线修改的故事 id");
		const node = this.deps.nodes.getNode(input.nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${input.nodeId}`);
		}
		if (node.storyId !== input.storyId) {
			throw new Error(
				`线修改的 storyId 与楼层所属故事不一致：${input.storyId}`,
			);
		}
		const diffs = assertDirectorLineDiffs(input.diffs, "线修改的 diffs");
		if (diffs.length === 0) {
			throw new Error("线修改的 diffs 至少要有一条");
		}
		const edits = this.#lineEditsOnPath(input.nodeId, input.storyId);
		for (const diff of diffs) {
			const id = diff.action === "set" ? diff.line.id : diff.id;
			if (edits.get(id)?.locked === true) {
				throw new Error(`剧情线 ${id} 已被玩家锁定，后台只能提建议`);
			}
		}
		assertPromiseBudget(
			this.readDirectorLineStates(input.nodeId),
			diffs,
			this.deps.cross.readPromiseLimit(input.storyId),
		);
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "线修改的创建时间");
		this.db
			.prepare(
				`INSERT INTO director_lines (node_id, story_id, diffs, created_at)
				VALUES (?, ?, ?, ?)`,
			)
			.run(input.nodeId, input.storyId, JSON.stringify(diffs), createdAt);
		return { nodeId: input.nodeId, storyId: input.storyId, diffs, createdAt };
	}

	/** 玩家撤回一条线：恢复之前导演不再选它。重复撤回只保留第一次。 */
	muteDirectorLine(
		storyId: string,
		lineId: string,
		nodeId: string | null,
	): void {
		assertNonEmptyString(storyId, "撤回剧情线的故事 id");
		assertNonEmptyString(lineId, "撤回的剧情线 id");
		if (!this.storyExists(storyId)) throw new Error(`故事不存在：${storyId}`);
		this.db
			.prepare(
				`INSERT OR IGNORE INTO director_muted_lines (story_id, line_id, node_id, created_at)
				VALUES (?, ?, ?, ?)`,
			)
			.run(storyId, lineId, nodeId, new Date().toISOString());
	}

	/** 恢复一条被撤回的线；返回是否真的恢复了。 */
	unmuteDirectorLine(storyId: string, lineId: string): boolean {
		return (
			this.db
				.prepare(
					"DELETE FROM director_muted_lines WHERE story_id = ? AND line_id = ?",
				)
				.run(storyId, lineId).changes > 0
		);
	}

	listMutedDirectorLines(
		storyId: string,
	): { lineId: string; nodeId: string | null; createdAt: string }[] {
		const rows = this.db
			.prepare(
				"SELECT line_id, node_id, created_at FROM director_muted_lines WHERE story_id = ? ORDER BY created_at, line_id",
			)
			.all(storyId) as {
			line_id: string;
			node_id: string | null;
			created_at: string;
		}[];
		return rows.map((row) => ({
			lineId: row.line_id,
			nodeId: row.node_id,
			createdAt: row.created_at,
		}));
	}

	/** 读取一个楼层的线修改；没有记录时返回 null。 */
	getDirectorLines(nodeId: string): DirectorLineRecord | null {
		if (!this.deps.nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const row = this.db
			.prepare("SELECT * FROM director_lines WHERE node_id = ?")
			.get(nodeId) as DirectorLineRow | undefined;
		return row === undefined ? null : rowToDirectorLine(row);
	}

	/**
	 * 沿节点所在的路径从根到该楼层逐楼应用线修改；楼层深度是路径上
	 * 已经出现的助手楼层数，冷热据此计算。其他分支的记录不参与累加。
	 */
	readDirectorLineStates(nodeId: string): DirectorLineState[] {
		if (!this.deps.nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const pathRows = this.db
			.prepare(
				`WITH RECURSIVE chain(id, parent_id, role, depth) AS (
					SELECT id, parent_id, role, 0 FROM nodes WHERE id = ?
					UNION ALL
					SELECT n.id, n.parent_id, n.role, chain.depth + 1
					FROM nodes n JOIN chain ON n.id = chain.parent_id
				)
				SELECT id, role FROM chain ORDER BY depth DESC`,
			)
			.all(nodeId) as { readonly id: string; readonly role: string }[];
		const depths = new Map<string, number>();
		let depth = 0;
		for (const item of pathRows) {
			if (item.role === "assistant") depth += 1;
			depths.set(item.id, depth);
		}
		const rows = this.db
			.prepare(
				`WITH RECURSIVE chain(node_id, depth) AS (
					SELECT id, 0 FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id, chain.depth + 1
					FROM nodes JOIN chain ON nodes.id = chain.node_id
					WHERE nodes.parent_id IS NOT NULL
				)
				SELECT director_lines.*
				FROM director_lines JOIN chain ON director_lines.node_id = chain.node_id
				ORDER BY chain.depth DESC`,
			)
			.all(nodeId) as DirectorLineRow[];
		let states: DirectorLineState[] = [];
		for (const row of rows) {
			const rowDepth = depths.get(row.node_id);
			if (rowDepth === undefined) {
				throw new Error(`线修改的楼层 ${row.node_id} 不在路径上`);
			}
			states = applyDirectorLineDiffs(
				states,
				rowToDirectorLine(row).diffs,
				rowDepth,
			);
		}
		return this.#applyLineEdits(nodeId, states, depth);
	}

	/**
	 * 玩家对剧情线的直接修改叠在规划结果上：改过的线以玩家的内容为准，
	 * 停用的线不再出现。只看当前路径上的修改，另一条分支不受影响。
	 */
	#applyLineEdits(
		nodeId: string,
		states: DirectorLineState[],
		depth: number,
	): DirectorLineState[] {
		const node = this.deps.nodes.getNode(nodeId);
		if (!node) return states;
		const latest = this.#lineEditsOnPath(nodeId, node.storyId);
		if (latest.size === 0) return states;
		const map = new Map(states.map((state) => [state.line.id, state] as const));
		for (const [target, edit] of latest) {
			if (edit.disabled) {
				map.delete(target);
				continue;
			}
			if (edit.value === null) continue;
			const existing = map.get(target);
			map.set(target, {
				line: assertDirectorLine(edit.value, `剧情线 ${target} 的修改`),
				openedDepth: existing?.openedDepth ?? depth,
				lastTouchedDepth: existing?.lastTouchedDepth ?? depth,
			});
		}
		return [...map.values()].sort((left, right) =>
			left.line.id < right.line.id ? -1 : left.line.id > right.line.id ? 1 : 0,
		);
	}

	/** 当前路径上每条线最后一条生效的玩家修改；被挡下的后台写入不算。 */
	#lineEditsOnPath(nodeId: string, storyId: string): Map<string, PlayerEdit> {
		const latest = new Map<string, PlayerEdit>();
		const edits = this.deps.playerEdits.listPlayerEdits(storyId, {
			kind: "line",
		});
		if (edits.length === 0) return latest;
		const idRows = this.db
			.prepare(
				`WITH RECURSIVE chain(id, parent_id) AS (
					SELECT id, parent_id FROM nodes WHERE id = ?
					UNION ALL
					SELECT n.id, n.parent_id FROM nodes n JOIN chain ON n.id = chain.parent_id
				)
				SELECT id FROM chain`,
			)
			.all(nodeId) as { readonly id: string }[];
		const ids = new Set(idRows.map((item) => item.id));
		for (const edit of edits) {
			if (edit.source === "rejected") continue;
			if (edit.nodeId !== null && !ids.has(edit.nodeId)) continue;
			latest.set(edit.target, edit);
		}
		return latest;
	}

	/** 沿节点所在的路径按从旧到新的顺序读出线修改记录；其他分支不参与。 */
	listDirectorLinesAlongPath(nodeId: string): DirectorLineRecord[] {
		if (!this.deps.nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const rows = this.db
			.prepare(
				`WITH RECURSIVE chain(node_id, depth) AS (
					SELECT id, 0 FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id, chain.depth + 1
					FROM nodes JOIN chain ON nodes.id = chain.node_id
					WHERE nodes.parent_id IS NOT NULL
				)
				SELECT director_lines.*
				FROM director_lines JOIN chain ON director_lines.node_id = chain.node_id
				ORDER BY chain.depth DESC`,
			)
			.all(nodeId) as DirectorLineRow[];
		return rows.map(rowToDirectorLine);
	}

	/**
	 * 写入一个楼层的章末清点；记录只追加，同一楼层重复写入直接失败。
	 * 写入前逐条核对当前路径上的伏笔与聚焦的线。
	 */
	saveDirectorChapterReview(
		input: NewDirectorChapterReviewInput,
	): DirectorChapterReview {
		assertNonEmptyString(input.nodeId, "章末清点的楼层 id");
		assertNonEmptyString(input.storyId, "章末清点的故事 id");
		const node = this.deps.nodes.getNode(input.nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${input.nodeId}`);
		}
		if (node.storyId !== input.storyId) {
			throw new Error(
				`章末清点的 storyId 与楼层所属故事不一致：${input.storyId}`,
			);
		}
		const payload = assertDirectorChapterReviewPayload(
			input.payload,
			"章末清点的 payload",
		);
		assertChapterReviewMatchesLines(
			payload,
			this.readDirectorLineStates(input.nodeId),
			"章末清点的 payload",
		);
		if (this.getDirectorChapterReview(input.nodeId) !== null) {
			throw new Error(`楼层 ${input.nodeId} 已经有章末清点记录`);
		}
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "章末清点的创建时间");
		this.db
			.prepare(
				`INSERT INTO director_chapter_reviews (node_id, story_id, payload, created_at)
				VALUES (?, ?, ?, ?)`,
			)
			.run(input.nodeId, input.storyId, JSON.stringify(payload), createdAt);
		return {
			nodeId: input.nodeId,
			storyId: input.storyId,
			payload,
			createdAt,
		};
	}

	/**
	 * 章级规划一次写入章末清点与线修改；两者在同一事务里。清点先写入并
	 * 对照清点之前的线，随后应用线修改（作废的伏笔在这里删除）。同一楼层
	 * 已经有清点时直接失败，重复调用不会追加。
	 */
	saveDirectorChapterPlan(
		input: NewDirectorChapterPlanInput,
	): DirectorChapterPlanRecord {
		assertNonEmptyString(input.nodeId, "章级规划的楼层 id");
		assertNonEmptyString(input.storyId, "章级规划的故事 id");
		const diffs = assertDirectorLineDiffs(input.diffs, "章级规划的 diffs");
		const review = assertDirectorChapterReviewPayload(
			input.review,
			"章级规划的 review",
		);
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "章级规划的创建时间");
		return this.db.transaction((): DirectorChapterPlanRecord => {
			if (this.getDirectorChapterReview(input.nodeId) !== null) {
				throw new Error(`楼层 ${input.nodeId} 已经有章末清点记录`);
			}
			const saved = this.saveDirectorChapterReview({
				nodeId: input.nodeId,
				storyId: input.storyId,
				payload: review,
				createdAt,
			});
			const lines =
				diffs.length === 0
					? null
					: this.saveDirectorLines({
							nodeId: input.nodeId,
							storyId: input.storyId,
							diffs,
							createdAt,
						});
			return { lines, review: saved };
		})();
	}

	/** 读取一个楼层的章末清点；没有记录时返回 null。 */
	getDirectorChapterReview(nodeId: string): DirectorChapterReview | null {
		if (!this.deps.nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const row = this.db
			.prepare("SELECT * FROM director_chapter_reviews WHERE node_id = ?")
			.get(nodeId) as DirectorChapterReviewRow | undefined;
		return row === undefined ? null : rowToDirectorChapterReview(row);
	}

	/** 沿节点所在的路径按从旧到新的顺序读出章末清点；其他分支不参与。 */
	listDirectorChapterReviewsAlongPath(nodeId: string): DirectorChapterReview[] {
		if (!this.deps.nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const rows = this.db
			.prepare(
				`WITH RECURSIVE chain(node_id, depth) AS (
					SELECT id, 0 FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id, chain.depth + 1
					FROM nodes JOIN chain ON nodes.id = chain.node_id
					WHERE nodes.parent_id IS NOT NULL
				)
				SELECT director_chapter_reviews.*
				FROM director_chapter_reviews
				JOIN chain ON director_chapter_reviews.node_id = chain.node_id
				ORDER BY chain.depth DESC`,
			)
			.all(nodeId) as DirectorChapterReviewRow[];
		return rows.map(rowToDirectorChapterReview);
	}

	/** 写入一批剧情笔记；整批在一个事务里，任一条非法就全部回滚。 */
	insertPlotNotes(inputs: readonly NewPlotNoteInput[]): PlotNote[] {
		return insertPlotNotes(
			this.db,
			this.deps,
			(id) => this.storyExists(id),
			inputs,
		);
	}

	/** 按创建顺序返回故事里尚未兑现的剧情笔记。 */
	getOpenPlotNotes(storyId: string): PlotNote[] {
		return getOpenPlotNotes(this.db, (id) => this.storyExists(id), storyId);
	}

	/** 把一条未兑现的剧情笔记标记为已兑现；已兑现的再次兑现直接抛错。 */
	fulfillPlotNote(noteId: string, at: string): PlotNote {
		return fulfillPlotNote(this.db, noteId, at);
	}

	/** 统计某个楼层新建的剧情笔记数；已兑现的笔记同样计入。 */
	countPlotNotesForNode(nodeId: string): number {
		return countPlotNotesForNode(this.db, this.deps, nodeId);
	}

	/**
	 * 整批替换某个楼层的候选行动：同一事务里删除旧行再按给定顺序写入，
	 * 重复执行不新增行。
	 */
	replaceDirectorCandidateActions(
		input: ReplaceDirectorCandidateActionsOptions,
	): DirectorCandidateAction[] {
		return replaceDirectorCandidateActions(this.db, this.deps, input);
	}

	/** 按 `ordinal` 读出某个楼层的候选行动；没有时返回空数组。 */
	listDirectorCandidateActions(nodeId: string): DirectorCandidateAction[] {
		return listDirectorCandidateActions(this.db, this.deps, nodeId);
	}

	/**
	 * 写入某个楼层的旧版导演决策。每拍动作选择删除后运行时不再调用，
	 * 只为旧数据迁移与测试夹具保留；同一楼层重复写入会覆盖旧记录。
	 */
	saveDirectorDecision(input: NewDirectorDecisionInput): DirectorDecision {
		return saveDirectorDecision(
			this.db,
			this.deps,
			(id) => this.storyExists(id),
			input,
		);
	}

	/** 读取某个楼层的导演决策；没有评估过时返回 null。 */
	getDirectorDecision(nodeId: string): DirectorDecision | null {
		return getDirectorDecision(this.db, this.deps, nodeId);
	}

	/** 按节点集合批量读取导演决策（消除逐楼 N+1 查询）。 */
	listDirectorDecisionsForNodes(
		nodeIds: readonly string[],
	): ReadonlyMap<string, DirectorDecision> {
		return listDirectorDecisionsForNodes(this.db, nodeIds);
	}

	/** 按根到给定楼层的路径顺序返回决策记录，其他分支的记录不参与。 */
	getDirectorDecisionsAlongPath(nodeId: string): DirectorDecision[] {
		return getDirectorDecisionsAlongPath(this.db, this.deps, nodeId);
	}
}
