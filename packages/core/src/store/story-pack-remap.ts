import type Database from "better-sqlite3";
import type { RawSqlRow, StoryPackDbSnapshot } from "./story-pack-snapshot.js";
import { tableExists } from "./story-pack-snapshot.js";

function isPlainJsonRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function remapId(
	map: ReadonlyMap<string, string>,
	value: unknown,
): string | null {
	if (typeof value !== "string" || value.length === 0) return null;
	return map.get(value) ?? value;
}

function remapOptionalStringId(
	map: ReadonlyMap<string, string>,
	value: unknown,
): unknown {
	if (typeof value !== "string" || value.length === 0) return value;
	return map.get(value) ?? value;
}

function remapTraceItemSource(
	source: unknown,
	nodeIdMap: ReadonlyMap<string, string>,
	loreIdMap: ReadonlyMap<string, string>,
	entityIdMap: ReadonlyMap<string, string>,
): unknown {
	if (!isPlainJsonRecord(source)) return source;
	const kind = source.kind;
	if (kind === "floor" || kind === "scene" || kind === "record") {
		if (typeof source.nodeId === "string") {
			return {
				...source,
				nodeId: remapId(nodeIdMap, source.nodeId) ?? source.nodeId,
			};
		}
		return source;
	}
	if (kind === "lore" && typeof source.id === "string") {
		return {
			...source,
			id: remapId(loreIdMap, source.id) ?? source.id,
		};
	}
	if (kind === "wiki" && typeof source.id === "string") {
		return {
			...source,
			id: remapId(entityIdMap, source.id) ?? source.id,
		};
	}
	return source;
}

function remapRetrievalHits(
	hits: unknown,
	nodeIdMap: ReadonlyMap<string, string>,
): unknown {
	if (!Array.isArray(hits)) return hits;
	return hits.map((hit) => {
		if (!isPlainJsonRecord(hit) || typeof hit.nodeId !== "string") return hit;
		return { ...hit, nodeId: remapId(nodeIdMap, hit.nodeId) ?? hit.nodeId };
	});
}

function remapRetrievalTrace(
	retrieval: unknown,
	nodeIdMap: ReadonlyMap<string, string>,
): unknown {
	if (!isPlainJsonRecord(retrieval)) return retrieval;
	const next: Record<string, unknown> = { ...retrieval };
	if (Array.isArray(retrieval.injectedNodeIds)) {
		next.injectedNodeIds = retrieval.injectedNodeIds.map((id) =>
			remapOptionalStringId(nodeIdMap, id),
		);
	}
	if (Array.isArray(retrieval.injected)) {
		next.injected = remapRetrievalHits(retrieval.injected, nodeIdMap);
	}
	if (Array.isArray(retrieval.hits)) {
		next.hits = remapRetrievalHits(retrieval.hits, nodeIdMap);
	}
	if (Array.isArray(retrieval.routes)) {
		next.routes = retrieval.routes.map((route) => {
			if (!isPlainJsonRecord(route)) return route;
			return {
				...route,
				...(Array.isArray(route.hits)
					? { hits: remapRetrievalHits(route.hits, nodeIdMap) }
					: {}),
			};
		});
	}
	return next;
}

function remapContextTrace(
	context: unknown,
	nodeIdMap: ReadonlyMap<string, string>,
	loreIdMap: ReadonlyMap<string, string>,
	entityIdMap: ReadonlyMap<string, string>,
): unknown {
	if (!isPlainJsonRecord(context) || !Array.isArray(context.entries)) {
		return context;
	}
	return {
		...context,
		entries: context.entries.map((entry) => {
			if (!isPlainJsonRecord(entry)) return entry;
			const next: Record<string, unknown> = { ...entry };
			if (Array.isArray(entry.items)) {
				next.items = entry.items.map((item) => {
					if (!isPlainJsonRecord(item)) return item;
					return {
						...item,
						source: remapTraceItemSource(
							item.source,
							nodeIdMap,
							loreIdMap,
							entityIdMap,
						),
					};
				});
			}
			if (entry.retrieval !== undefined) {
				next.retrieval = remapRetrievalTrace(entry.retrieval, nodeIdMap);
			}
			return next;
		}),
	};
}

/**
 * 同步重映射 `traces.trace` JSON 内部的 `nodeId`、`storyId`、`parentNodeId`
 * 及上下文来源引用，保证与重映射后的 SQL 列完全一致，避免导回后 `getTurnTrace` 抛错。
 */
export function remapTraceJsonPayload(
	rawTrace: string | number | null | undefined,
	options: {
		readonly newStoryId: string;
		readonly newNodeId: string;
		readonly nodeIdMap: ReadonlyMap<string, string>;
		readonly loreIdMap: ReadonlyMap<string, string>;
		readonly entityIdMap: ReadonlyMap<string, string>;
	},
): string {
	if (typeof rawTrace !== "string") {
		return rawTrace === null || rawTrace === undefined
			? "{}"
			: String(rawTrace);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawTrace);
	} catch {
		return rawTrace;
	}
	if (!isPlainJsonRecord(parsed)) {
		return rawTrace;
	}
	const next: Record<string, unknown> = {
		...parsed,
		storyId: options.newStoryId,
		nodeId: options.newNodeId,
	};
	if (typeof parsed.parentNodeId === "string") {
		next.parentNodeId =
			remapId(options.nodeIdMap, parsed.parentNodeId) ?? parsed.parentNodeId;
	} else if (parsed.parentNodeId === null) {
		next.parentNodeId = null;
	}
	if (parsed.context !== undefined) {
		next.context = remapContextTrace(
			parsed.context,
			options.nodeIdMap,
			options.loreIdMap,
			options.entityIdMap,
		);
	}
	return JSON.stringify(next);
}

/** 重映射 `story_kv["story.checkpoints"]` 中的楼层节点键；已是新 ID 的键原样保留。 */
export function remapStoryCheckpointsKvValue(
	rawValue: string | number | null | undefined,
	nodeIdMap: ReadonlyMap<string, string>,
): string | number | null {
	if (rawValue === undefined) return null;
	if (typeof rawValue !== "string") return rawValue;
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawValue);
	} catch {
		return rawValue;
	}
	if (!isPlainJsonRecord(parsed)) return rawValue;
	const remapped: Record<string, unknown> = {};
	for (const [oldNodeId, entry] of Object.entries(parsed)) {
		const nextNodeId = nodeIdMap.get(oldNodeId) ?? oldNodeId;
		remapped[nextNodeId] = entry;
	}
	return JSON.stringify(remapped);
}

function insertRow(
	db: Database.Database,
	table: string,
	row: RawSqlRow,
	orIgnore = false,
): void {
	const cols = Object.keys(row);
	if (cols.length === 0) return;
	const placeholders = cols.map(() => "?").join(", ");
	const prefix = orIgnore ? "INSERT OR IGNORE INTO" : "INSERT INTO";
	db.prepare(
		`${prefix} ${table} (${cols.join(", ")}) VALUES (${placeholders})`,
	).run(...cols.map((col) => row[col] ?? null));
}

function omitAutoId(row: RawSqlRow): RawSqlRow {
	const copy: RawSqlRow = {};
	for (const [k, v] of Object.entries(row)) {
		if (k === "id" || k === "row_id") continue;
		copy[k] = v;
	}
	return copy;
}

/**
 * 写入故事包补全的导演规划树 6 表、百科修订、章末清点、插件安装记录及绑定预设快照。
 * 所有表均兼容旧版 `.dramaticer.zip`（缺省字段视为为空）及已退役表（按 `tableExists` 门控）。
 */
export function writeStoryPackExtendedTables(
	db: Database.Database,
	snapshot: StoryPackDbSnapshot,
	options: {
		readonly newStoryId: string;
		readonly nodeIdMap: ReadonlyMap<string, string>;
		readonly entityIdMap: ReadonlyMap<string, string>;
	},
): void {
	const { newStoryId, nodeIdMap, entityIdMap } = options;

	if (
		snapshot.pluginInstallations !== undefined &&
		snapshot.pluginInstallations.length > 0 &&
		tableExists(db, "plugin_installations")
	) {
		for (const plugin of snapshot.pluginInstallations) {
			insertRow(db, "plugin_installations", plugin, true);
		}
	}

	if (
		snapshot.boundWritingPreset !== undefined &&
		snapshot.boundWritingPreset !== null &&
		tableExists(db, "writing_presets")
	) {
		// 导入故事包时强制 `is_default = 0`，避免触发全局单默认唯一索引冲突或劫持目标库默认预设。
		insertRow(
			db,
			"writing_presets",
			{ ...snapshot.boundWritingPreset, is_default: 0 },
			true,
		);
	}

	const insertedArcIds = new Set<string>();
	if (
		snapshot.storyArcs !== undefined &&
		snapshot.storyArcs.length > 0 &&
		tableExists(db, "story_arcs")
	) {
		for (const arc of snapshot.storyArcs) {
			const arcId = typeof arc.arc_id === "string" ? arc.arc_id : "";
			if (arcId.length === 0) continue;
			insertRow(db, "story_arcs", { ...arc, story_id: newStoryId }, true);
			insertedArcIds.add(arcId);
		}
	}

	const insertedSeqIds = new Set<string>();
	if (
		snapshot.storySequences !== undefined &&
		snapshot.storySequences.length > 0 &&
		tableExists(db, "story_sequences")
	) {
		for (const seq of snapshot.storySequences) {
			const seqId = typeof seq.sequence_id === "string" ? seq.sequence_id : "";
			const arcId = typeof seq.arc_id === "string" ? seq.arc_id : "";
			if (seqId.length === 0 || !insertedArcIds.has(arcId)) continue;
			insertRow(db, "story_sequences", { ...seq, story_id: newStoryId }, true);
			insertedSeqIds.add(seqId);
		}
	}

	const insertedBeatIds = new Set<string>();
	if (
		snapshot.storyBeats !== undefined &&
		snapshot.storyBeats.length > 0 &&
		tableExists(db, "story_beats")
	) {
		for (const beat of snapshot.storyBeats) {
			const beatId = typeof beat.beat_id === "string" ? beat.beat_id : "";
			const seqId =
				typeof beat.sequence_id === "string" ? beat.sequence_id : "";
			if (beatId.length === 0 || !insertedSeqIds.has(seqId)) continue;
			insertRow(db, "story_beats", { ...beat, story_id: newStoryId }, true);
			insertedBeatIds.add(beatId);
		}
	}

	if (
		snapshot.directorBeatStates !== undefined &&
		snapshot.directorBeatStates.length > 0 &&
		tableExists(db, "director_beat_states")
	) {
		for (const state of snapshot.directorBeatStates) {
			const nodeId = remapId(nodeIdMap, state.node_id);
			const beatId = typeof state.beat_id === "string" ? state.beat_id : "";
			if (nodeId === null || !insertedBeatIds.has(beatId)) continue;
			insertRow(
				db,
				"director_beat_states",
				{ ...state, node_id: nodeId, story_id: newStoryId },
				true,
			);
		}
	}

	if (
		snapshot.storyDirectorBits !== undefined &&
		snapshot.storyDirectorBits.length > 0 &&
		tableExists(db, "story_director_bits")
	) {
		for (const bit of snapshot.storyDirectorBits) {
			insertRow(
				db,
				"story_director_bits",
				{ ...bit, story_id: newStoryId },
				true,
			);
		}
	}

	if (
		snapshot.storyDirectorBitJudgments !== undefined &&
		snapshot.storyDirectorBitJudgments.length > 0 &&
		tableExists(db, "story_director_bit_judgments")
	) {
		for (const judgment of snapshot.storyDirectorBitJudgments) {
			const nodeId = remapId(nodeIdMap, judgment.node_id);
			if (nodeId === null) continue;
			insertRow(
				db,
				"story_director_bit_judgments",
				{ ...judgment, node_id: nodeId, story_id: newStoryId },
				true,
			);
		}
	}

	if (
		snapshot.worldWikiRevisions !== undefined &&
		snapshot.worldWikiRevisions.length > 0 &&
		tableExists(db, "world_wiki_revisions")
	) {
		for (const rev of snapshot.worldWikiRevisions) {
			const nodeId = remapId(nodeIdMap, rev.node_id);
			const entityId = remapId(entityIdMap, rev.entity_id);
			if (nodeId === null || entityId === null) continue;
			insertRow(db, "world_wiki_revisions", {
				...omitAutoId(rev),
				story_id: newStoryId,
				entity_id: entityId,
				node_id: nodeId,
			});
		}
	}

	if (
		snapshot.directorChapterReviews !== undefined &&
		snapshot.directorChapterReviews.length > 0 &&
		tableExists(db, "director_chapter_reviews")
	) {
		for (const review of snapshot.directorChapterReviews) {
			const nodeId = remapId(nodeIdMap, review.node_id);
			if (nodeId === null) continue;
			insertRow(
				db,
				"director_chapter_reviews",
				{ ...review, node_id: nodeId, story_id: newStoryId },
				true,
			);
		}
	}
}
