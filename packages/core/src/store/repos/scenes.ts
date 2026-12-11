// StoryStore 的领域仓储：现场分析、场记、场次归档与控制、摘要与章节压缩（refactor/05）。
// 公开方法由 StoryStore 原样委托过来，签名不变；跨领域调用经窄依赖注入。
import { assertLedgerRepairs } from "../../domain/ledger-records.js";
import type {
	ChapterCompression,
	NewChapterCompressionInput,
	NewSceneAnalysis,
	NewSummaryInput,
	SceneAnalysis,
	Summary,
} from "../../domain/memory.js";
import {
	type GapPassRun,
	type NewGapPassRun,
	type NewSceneControl,
	type NewSceneLog,
	type SceneControl,
	type SceneControlKind,
	type SceneLog,
	assertGapPassDroppedEntries,
	assertGapPassRejections,
	assertNewSceneLog,
	assertSceneCard,
	assertSceneLogConditions,
	assertSceneLogHints,
	assertSceneLogQuotes,
	assertSceneLogStates,
} from "../../domain/scene-log.js";
import type {
	NewSceneArchive,
	SceneArchive,
} from "../../domain/scene-records.js";
import { parseJsonUnknown } from "../json-value.js";
import { StoreRepo } from "./base.js";
import {
	getMemoryEventQuotes,
	getSceneArchive,
	getSceneControl,
	listMemoryRejections,
	listSceneArchivesAlongPath,
	listSceneControlKindsOnPath,
	readStringArray,
	recordMemoryRejection,
	saveMemoryEventQuotes,
	saveSceneArchive,
	saveSceneControl,
} from "./scenes-archives.js";
import {
	getValidCompressions,
	getValidSummaries,
	insertChapterCompression,
	insertSummary,
	isCompressionValid,
	isSummaryValid,
} from "./scenes-summaries.js";
import { assertNonEmptyString, readBooleanColumn } from "./shared.js";

interface SceneAnalysisRow {
	readonly node_id: string;
	readonly story_id: string;
	readonly text: string;
	readonly token_count: number;
	readonly created_at: string;
}

interface SceneLogRow {
	readonly node_id: string;
	readonly story_id: string;
	readonly beat: string;
	readonly present: string;
	readonly scene_ends: number;
	readonly scene_card: string | null;
	readonly bits: string;
	readonly conditions: string;
	readonly states: string;
	readonly quote_submitted: number;
	readonly quote_verified: number;
	readonly repairs: string;
	readonly hints_json?: string;
	readonly scene_tone?: string | null;
	readonly story_day_offset?: number | null;
	readonly created_at: string;
}

interface GapPassRunRow {
	readonly node_id: string;
	readonly story_id: string;
	readonly rejected_segments: string;
	readonly dropped_entries: string;
	readonly created_at: string;
}

function rowToSceneAnalysis(row: SceneAnalysisRow): SceneAnalysis {
	return {
		nodeId: row.node_id,
		storyId: row.story_id,
		text: row.text,
		tokenCount: row.token_count,
		createdAt: row.created_at,
	};
}

function rowToSceneLog(row: SceneLogRow): SceneLog {
	const label = `楼层 ${row.node_id} 的场记记录`;
	return {
		nodeId: row.node_id,
		storyId: row.story_id,
		beat: row.beat,
		present: readStringArray(row.present, `${label}.present`),
		sceneEnds: readBooleanColumn(row.scene_ends, `${label}.scene_ends`),
		sceneCard:
			row.scene_card === null
				? null
				: assertSceneCard(
						parseJsonUnknown(row.scene_card),
						`${label}.scene_card`,
					),
		bits: readStringArray(row.bits, `${label}.bits`),
		conditions: assertSceneLogConditions(
			parseJsonUnknown(row.conditions),
			`${label}.conditions`,
		),
		states: assertSceneLogStates(
			parseJsonUnknown(row.states),
			`${label}.states`,
		),
		quotes: assertSceneLogQuotes(
			{
				submitted: row.quote_submitted,
				verified: row.quote_verified,
			},
			`${label}.quotes`,
		),
		repairs: assertLedgerRepairs(
			parseJsonUnknown(row.repairs),
			`${label}.repairs`,
		),
		...((): { hints?: ReturnType<typeof assertSceneLogHints> } => {
			const hints =
				row.hints_json === undefined
					? []
					: assertSceneLogHints(
							parseJsonUnknown(row.hints_json),
							`${label}.hints`,
						);
			return hints.length > 0 ? { hints } : {};
		})(),
		...(row.scene_tone !== undefined && row.scene_tone !== null
			? { sceneTone: row.scene_tone }
			: {}),
		...(row.story_day_offset !== undefined && row.story_day_offset !== null
			? { storyDayOffset: row.story_day_offset }
			: {}),
		createdAt: row.created_at,
	};
}

function rowToGapPassRun(row: GapPassRunRow): GapPassRun {
	return {
		nodeId: row.node_id,
		storyId: row.story_id,
		rejectedSegments: assertGapPassRejections(
			parseJsonUnknown(row.rejected_segments),
			`楼层 ${row.node_id} 的合并调用记录`,
		),
		droppedEntries: assertGapPassDroppedEntries(
			parseJsonUnknown(row.dropped_entries),
			`楼层 ${row.node_id} 的合并调用记录`,
		),
		createdAt: row.created_at,
	};
}

export class ScenesRepo extends StoreRepo {
	/** 写入一个楼层的现场分析；同一楼层重复执行覆盖同一行。 */
	saveSceneAnalysis(input: NewSceneAnalysis): SceneAnalysis {
		assertNonEmptyString(input.nodeId, "现场分析的楼层 id");
		assertNonEmptyString(input.storyId, "现场分析的故事 id");
		const node = this.deps.nodes.getNode(input.nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${input.nodeId}`);
		}
		if (node.storyId !== input.storyId) {
			throw new Error(
				`现场分析的 storyId 与楼层所属故事不一致：${input.storyId}`,
			);
		}
		if (typeof input.text !== "string" || input.text.trim().length === 0) {
			throw new Error("现场分析的正文必须是非空字符串");
		}
		if (!Number.isInteger(input.tokenCount) || input.tokenCount < 0) {
			throw new Error("现场分析的 token 数必须是非负整数");
		}
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "现场分析的创建时间");
		this.db
			.prepare(
				`INSERT INTO scene_analyses (node_id, story_id, text, token_count, created_at)
				VALUES (?, ?, ?, ?, ?)
				ON CONFLICT (node_id) DO UPDATE SET
					text = excluded.text,
					token_count = excluded.token_count,
					created_at = excluded.created_at`,
			)
			.run(
				input.nodeId,
				input.storyId,
				input.text,
				input.tokenCount,
				createdAt,
			);
		return {
			nodeId: input.nodeId,
			storyId: input.storyId,
			text: input.text,
			tokenCount: input.tokenCount,
			createdAt,
		};
	}

	/** 读取一个楼层的现场分析；没有时返回 null。 */
	getSceneAnalysis(nodeId: string): SceneAnalysis | null {
		if (!this.deps.nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const row = this.db
			.prepare("SELECT * FROM scene_analyses WHERE node_id = ?")
			.get(nodeId) as SceneAnalysisRow | undefined;
		return row === undefined ? null : rowToSceneAnalysis(row);
	}

	/** 沿节点所在的路径取最近一层的现场分析；没有时返回 null。 */
	getLatestSceneAnalysisOnPath(nodeId: string): SceneAnalysis | null {
		if (!this.deps.nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const row = this.db
			.prepare(
				`WITH RECURSIVE chain(node_id, depth) AS (
					SELECT id, 0 FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id, chain.depth + 1
					FROM nodes JOIN chain ON nodes.id = chain.node_id
					WHERE nodes.parent_id IS NOT NULL
				)
				SELECT scene_analyses.*
				FROM scene_analyses JOIN chain ON scene_analyses.node_id = chain.node_id
				ORDER BY chain.depth ASC
				LIMIT 1`,
			)
			.get(nodeId) as SceneAnalysisRow | undefined;
		return row === undefined ? null : rowToSceneAnalysis(row);
	}

	/** 记录的逐字出处；与事件表分开存，事件表保持只追加。 */
	saveMemoryEventQuotes(
		storyId: string,
		items: readonly { eventId: string; quote: string }[],
	): void {
		saveMemoryEventQuotes(this.db, storyId, items);
	}

	getMemoryEventQuotes(storyId: string): Map<string, string> {
		return getMemoryEventQuotes(this.db, storyId);
	}

	/** 被拒绝的记忆写入：出处对不上的记录、写向锁定项的后台修改。 */
	recordMemoryRejection(input: {
		storyId: string;
		nodeId: string | null;
		kind: string;
		text: string;
		reason: string;
	}): void {
		recordMemoryRejection(this.db, input);
	}

	listMemoryRejections(
		storyId: string,
		limit = 50,
	): {
		id: number;
		nodeId: string | null;
		kind: string;
		text: string;
		reason: string;
		createdAt: string;
	}[] {
		return listMemoryRejections(this.db, storyId, limit);
	}

	/** 写入一个楼层的合并调用执行记录；同一楼层重复执行覆盖同一行。 */
	saveGapPassRun(input: NewGapPassRun): GapPassRun {
		assertNonEmptyString(input.nodeId, "合并调用记录的楼层 id");
		assertNonEmptyString(input.storyId, "合并调用记录的故事 id");
		const node = this.deps.nodes.getNode(input.nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${input.nodeId}`);
		}
		if (node.storyId !== input.storyId) {
			throw new Error(
				`合并调用记录的 storyId 与楼层所属故事不一致：${input.storyId}`,
			);
		}
		const rejectedSegments = assertGapPassRejections(
			input.rejectedSegments,
			"合并调用记录的 rejectedSegments",
		);
		const droppedEntries = assertGapPassDroppedEntries(
			input.droppedEntries ?? [],
			"合并调用记录的 droppedEntries",
		);
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "合并调用记录的创建时间");
		this.db
			.prepare(
				`INSERT INTO gap_pass_runs (node_id, story_id, rejected_segments, dropped_entries, created_at)
				VALUES (?, ?, ?, ?, ?)
				ON CONFLICT (node_id) DO UPDATE SET
					rejected_segments = excluded.rejected_segments,
					dropped_entries = excluded.dropped_entries,
					created_at = excluded.created_at`,
			)
			.run(
				input.nodeId,
				input.storyId,
				JSON.stringify(rejectedSegments),
				JSON.stringify(droppedEntries),
				createdAt,
			);
		return {
			nodeId: input.nodeId,
			storyId: input.storyId,
			rejectedSegments,
			droppedEntries,
			createdAt,
		};
	}

	/** 读取一个楼层的合并调用执行记录；没有时返回 null。 */
	getGapPassRun(nodeId: string): GapPassRun | null {
		if (!this.deps.nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const row = this.db
			.prepare("SELECT * FROM gap_pass_runs WHERE node_id = ?")
			.get(nodeId) as GapPassRunRow | undefined;
		return row === undefined ? null : rowToGapPassRun(row);
	}

	/** 写入一个楼层的场记记录；同一楼层重复执行覆盖同一行。 */
	saveSceneLog(input: NewSceneLog): SceneLog {
		const normalised = assertNewSceneLog(input);
		const node = this.deps.nodes.getNode(normalised.nodeId);
		if (!node) {
			throw new Error(`楼层节点不存在：${normalised.nodeId}`);
		}
		if (node.storyId !== normalised.storyId) {
			throw new Error(
				`场记记录的 storyId 与楼层所属故事不一致：${normalised.storyId}`,
			);
		}
		const createdAt = input.createdAt ?? new Date().toISOString();
		assertNonEmptyString(createdAt, "场记记录的创建时间");
		this.db
			.prepare(
				`INSERT INTO scene_logs
					(node_id, story_id, beat, present, scene_ends, scene_card, bits,
					 conditions, states, quote_submitted, quote_verified, repairs,
					 hints_json, scene_tone, story_day_offset, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT (node_id) DO UPDATE SET
					beat = excluded.beat,
					present = excluded.present,
					scene_ends = excluded.scene_ends,
					scene_card = excluded.scene_card,
					bits = excluded.bits,
					conditions = excluded.conditions,
					states = excluded.states,
					quote_submitted = excluded.quote_submitted,
					quote_verified = excluded.quote_verified,
					repairs = excluded.repairs,
					hints_json = excluded.hints_json,
					scene_tone = excluded.scene_tone,
					story_day_offset = excluded.story_day_offset,
					created_at = excluded.created_at`,
			)
			.run(
				normalised.nodeId,
				normalised.storyId,
				normalised.beat,
				JSON.stringify(normalised.present),
				normalised.sceneEnds ? 1 : 0,
				normalised.sceneCard === null
					? null
					: JSON.stringify(normalised.sceneCard),
				JSON.stringify(normalised.bits),
				JSON.stringify(normalised.conditions),
				JSON.stringify(normalised.states),
				normalised.quotes.submitted,
				normalised.quotes.verified,
				JSON.stringify(normalised.repairs),
				JSON.stringify(normalised.hints ?? []),
				normalised.sceneTone ?? null,
				normalised.storyDayOffset ?? null,
				createdAt,
			);
		return { ...normalised, createdAt };
	}

	/** 读取一个楼层的场记记录；没有时返回 null。 */
	getSceneLog(nodeId: string): SceneLog | null {
		if (!this.deps.nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const row = this.db
			.prepare("SELECT * FROM scene_logs WHERE node_id = ?")
			.get(nodeId) as SceneLogRow | undefined;
		return row === undefined ? null : rowToSceneLog(row);
	}

	/** 按节点集合批量读取场记记录（消除逐楼 N+1 查询）。 */
	listSceneLogsForNodes(
		nodeIds: readonly string[],
	): ReadonlyMap<string, SceneLog> {
		const uniqueIds = [...new Set(nodeIds)];
		const result = new Map<string, SceneLog>();
		if (uniqueIds.length === 0) return result;
		for (let i = 0; i < uniqueIds.length; i += 400) {
			const chunk = uniqueIds.slice(i, i + 400);
			const placeholders = chunk.map(() => "?").join(", ");
			const rows = this.db
				.prepare(`SELECT * FROM scene_logs WHERE node_id IN (${placeholders})`)
				.all(...chunk) as SceneLogRow[];
			for (const row of rows) {
				result.set(row.node_id, rowToSceneLog(row));
			}
		}
		return result;
	}

	/** 沿节点所在的路径取最近一层的场记记录；没有时返回 null。 */
	getLatestSceneLogOnPath(nodeId: string): SceneLog | null {
		if (!this.deps.nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const row = this.db
			.prepare(
				`WITH RECURSIVE chain(node_id, depth) AS (
					SELECT id, 0 FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id, chain.depth + 1
					FROM nodes JOIN chain ON nodes.id = chain.node_id
					WHERE nodes.parent_id IS NOT NULL
				)
				SELECT scene_logs.*
				FROM scene_logs JOIN chain ON scene_logs.node_id = chain.node_id
				ORDER BY chain.depth ASC
				LIMIT 1`,
			)
			.get(nodeId) as SceneLogRow | undefined;
		return row === undefined ? null : rowToSceneLog(row);
	}

	/** 沿路径一次查出所有被场记判定为场末（scene_ends = 1）的楼层 id。 */
	listSceneEndNodeIdsOnPath(nodeId: string): ReadonlySet<string> {
		if (!this.deps.nodes.getNode(nodeId)) {
			throw new Error(`楼层节点不存在：${nodeId}`);
		}
		const rows = this.db
			.prepare(
				`WITH RECURSIVE chain(node_id) AS (
					SELECT id FROM nodes WHERE id = ?
					UNION ALL
					SELECT nodes.parent_id
					FROM nodes JOIN chain ON nodes.id = chain.node_id
					WHERE nodes.parent_id IS NOT NULL
				)
				SELECT scene_logs.node_id
				FROM scene_logs JOIN chain ON scene_logs.node_id = chain.node_id
				WHERE scene_logs.scene_ends = 1`,
			)
			.all(nodeId) as { readonly node_id: string }[];
		return new Set(rows.map((row) => row.node_id));
	}

	/** 写入一场的归档；同一场次（结束楼层）重复执行覆盖同一行。 */
	saveSceneArchive(input: NewSceneArchive): SceneArchive {
		return saveSceneArchive(this.db, this.deps, input);
	}

	/** 读取一场的归档；没有时返回 null。 */
	getSceneArchive(endNodeId: string): SceneArchive | null {
		return getSceneArchive(this.db, this.deps, endNodeId);
	}

	/** 按路径顺序读出已经归档的场次；分支切换后只返回当前分支上的场次。 */
	listSceneArchivesAlongPath(nodeId: string): SceneArchive[] {
		return listSceneArchivesAlongPath(this.db, this.deps, nodeId);
	}

	/** 写入一条场面控制；同一楼层同一操作覆盖同一行。 */
	saveSceneControl(input: NewSceneControl): SceneControl {
		return saveSceneControl(this.db, this.deps, input);
	}

	/** 读取一个楼层的场面控制；没有时返回 null。 */
	getSceneControl(nodeId: string, kind: SceneControlKind): SceneControl | null {
		return getSceneControl(this.db, this.deps, nodeId, kind);
	}

	/** 沿楼层所在路径读出某一种场面控制落在哪些楼层。 */
	listSceneControlKindsOnPath(
		nodeId: string,
		kind: SceneControlKind,
	): ReadonlySet<string> {
		return listSceneControlKindsOnPath(this.db, this.deps, nodeId, kind);
	}

	/**
	 * 写入一条摘要。起点必须是终点的祖先，text 去掉首尾空白后必须非空；
	 * token_count 在这里用统一估算器计算。
	 */
	insertSummary(input: NewSummaryInput): Summary {
		return insertSummary(
			this.db,
			this.deps,
			(storyId) => this.storyExists(storyId),
			input,
		);
	}

	/** 起止节点都在 head 的路径上、且起点在终点之前的摘要才有效。 */
	isSummaryValid(summary: Summary, headNodeId: string): boolean {
		return isSummaryValid(this.deps, summary, headNodeId);
	}

	/** 只返回在当前 head 路径上仍然有效的摘要；先章节后主线，各自从早到晚。 */
	getValidSummaries(storyId: string, headNodeId: string): Summary[] {
		return getValidSummaries(this.db, this.deps, storyId, headNodeId);
	}

	/**
	 * 写入一条八段式压缩。起点必须是终点的祖先，八段必须齐全且都是非空字符串；
	 * token_count 在这里按渲染后的八段正文计算。同一区间重复写入由唯一约束拒绝。
	 */
	insertChapterCompression(
		input: NewChapterCompressionInput,
	): ChapterCompression {
		return insertChapterCompression(
			this.db,
			this.deps,
			(storyId) => this.storyExists(storyId),
			input,
		);
	}

	/** 起止节点都在 head 的路径上、且起点在终点之前的压缩才有效。 */
	isCompressionValid(
		compression: ChapterCompression,
		headNodeId: string,
	): boolean {
		return isCompressionValid(this.deps, compression, headNodeId);
	}

	/** 只返回在当前 head 路径上仍然有效的压缩；先章节后主线，各自从早到晚。 */
	getValidCompressions(
		storyId: string,
		headNodeId: string,
	): ChapterCompression[] {
		return getValidCompressions(this.db, this.deps, storyId, headNodeId);
	}
}
