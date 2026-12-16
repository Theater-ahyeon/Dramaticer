import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { NewMediaBlobInput } from "../domain/assets.js";
import { isSandboxStorageScope } from "../domain/sandbox.js";
import type { TimelineNode, TimelineRole } from "../timeline.js";
import {
	ALL_STORY_REVISION_KEYS,
	bumpStoryRevisionByDb,
	writingPresetJsonSourceDigest,
} from "./revisions.js";
import {
	writeStoryPackCastMembers,
	writeStoryPackPostStoryAssets,
	writeStoryPackPreStoryAssets,
} from "./story-pack-assets.js";
import {
	remapStoryCheckpointsKvValue,
	remapTraceJsonPayload,
	writeStoryPackExtendedTables,
} from "./story-pack-remap.js";
import {
	type RawSqlRow,
	type StoryPackDbSnapshot,
	readStoryPackDbSnapshot,
	sortNodesTopologically,
	tableExists,
} from "./story-pack-snapshot.js";

export {
	type RawSqlRow,
	type StoryPackDbSnapshot,
	readStoryPackDbSnapshot,
	sortNodesTopologically,
};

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

function remapVal(
	map: ReadonlyMap<string, string>,
	value: string | number | null | undefined,
): string | null {
	if (typeof value !== "string" || value.length === 0) return null;
	return map.get(value) ?? value;
}

function parseKvJsonString(value: unknown): string | null {
	if (typeof value !== "string") return null;
	try {
		const parsed: unknown = JSON.parse(value);
		return typeof parsed === "string" && parsed.trim().length > 0
			? parsed.trim()
			: null;
	} catch {
		return null;
	}
}

function presetRawDigest(rawJson: unknown): string | null {
	if (typeof rawJson !== "string") return null;
	try {
		return writingPresetJsonSourceDigest(rawJson);
	} catch {
		return null;
	}
}

function samePresetRaw(left: unknown, right: unknown): boolean {
	const leftDigest = presetRawDigest(left);
	const rightDigest = presetRawDigest(right);
	if (leftDigest !== null && rightDigest !== null) {
		return leftDigest === rightDigest;
	}
	return left === right;
}

function prepareStoryPackWritingPreset(
	db: Database.Database,
	snapshot: StoryPackDbSnapshot,
): {
	readonly storyKv: readonly RawSqlRow[];
	readonly boundWritingPreset: RawSqlRow | null;
} {
	const storyKv = snapshot.storyKv;
	const bindingRow = storyKv.find(
		(row) => row.key === "writing.preset_library_id",
	);
	const bindingId =
		bindingRow === undefined ? null : parseKvJsonString(bindingRow.value);
	let resolvedBound = snapshot.boundWritingPreset ?? null;
	let nextKv: readonly RawSqlRow[] = storyKv;
	let stripBinding = bindingRow !== undefined && bindingId === null;
	const hasPresetTable = tableExists(db, "writing_presets");

	if (resolvedBound !== null) {
		const boundId =
			typeof resolvedBound.id === "string" && resolvedBound.id.length > 0
				? resolvedBound.id
				: null;
		if (boundId === null || !hasPresetTable) {
			resolvedBound = null;
			if (bindingRow !== undefined) stripBinding = true;
		} else if (bindingRow !== undefined) {
			if (bindingId !== boundId) {
				resolvedBound = null;
				stripBinding = true;
			} else {
				const existing = db
					.prepare("SELECT * FROM writing_presets WHERE id = ?")
					.get(boundId) as RawSqlRow | undefined;
				if (
					existing !== undefined &&
					!samePresetRaw(existing.raw_json, resolvedBound.raw_json)
				) {
					let nextId = randomUUID();
					while (
						db
							.prepare("SELECT 1 FROM writing_presets WHERE id = ?")
							.get(nextId) !== undefined
					) {
						nextId = randomUUID();
					}
					resolvedBound = {
						...resolvedBound,
						id: nextId,
						is_default: 0,
					};
					nextKv = storyKv.map((row) =>
						row === bindingRow
							? { ...row, value: JSON.stringify(nextId) }
							: row,
					);
				}
			}
		} else {
			const existing = db
				.prepare("SELECT * FROM writing_presets WHERE id = ?")
				.get(boundId) as RawSqlRow | undefined;
			if (
				existing !== undefined &&
				!samePresetRaw(existing.raw_json, resolvedBound.raw_json)
			) {
				let nextId = randomUUID();
				while (
					db
						.prepare("SELECT 1 FROM writing_presets WHERE id = ?")
						.get(nextId) !== undefined
				) {
					nextId = randomUUID();
				}
				resolvedBound = { ...resolvedBound, id: nextId, is_default: 0 };
			}
		}
	} else if (bindingRow !== undefined) {
		stripBinding = true;
	}

	const finalKv = stripBinding
		? nextKv.filter((row) => row.key !== "writing.preset_library_id")
		: nextKv;
	return {
		storyKv: finalKv,
		boundWritingPreset: resolvedBound,
	};
}

function isPlainJsonRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function remapPreferencePayload(
	kind: string | number | null | undefined,
	rawPayload: string | number | null | undefined,
	nodeIdMap: ReadonlyMap<string, string>,
	cardIdMap: ReadonlyMap<string, string>,
): string {
	if (typeof rawPayload !== "string") {
		return rawPayload === null || rawPayload === undefined
			? "{}"
			: String(rawPayload);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawPayload);
	} catch {
		return rawPayload;
	}
	if (!isPlainJsonRecord(parsed)) {
		return rawPayload;
	}
	if (kind === "swipe") {
		const next: Record<string, unknown> = { ...parsed };
		if (typeof parsed.abandonedNodeId === "string") {
			next.abandonedNodeId =
				remapVal(nodeIdMap, parsed.abandonedNodeId) ?? parsed.abandonedNodeId;
		}
		if (typeof parsed.acceptedNodeId === "string") {
			next.acceptedNodeId =
				remapVal(nodeIdMap, parsed.acceptedNodeId) ?? parsed.acceptedNodeId;
		}
		return JSON.stringify(next);
	}
	if (kind === "edit") {
		const next: Record<string, unknown> = { ...parsed };
		if (typeof parsed.beforeNodeId === "string") {
			next.beforeNodeId =
				remapVal(nodeIdMap, parsed.beforeNodeId) ?? parsed.beforeNodeId;
		}
		if (typeof parsed.afterNodeId === "string") {
			next.afterNodeId =
				remapVal(nodeIdMap, parsed.afterNodeId) ?? parsed.afterNodeId;
		}
		return JSON.stringify(next);
	}
	if (kind === "card_decision") {
		const next: Record<string, unknown> = { ...parsed };
		if (typeof parsed.cardId === "string") {
			next.cardId = remapVal(cardIdMap, parsed.cardId) ?? parsed.cardId;
		}
		return JSON.stringify(next);
	}
	return rawPayload;
}

export function writeStoryPackDbSnapshot(
	db: Database.Database,
	snapshot: StoryPackDbSnapshot,
	options: {
		readonly titleOverride?: string;
		readonly nodeIdMap: ReadonlyMap<string, string>;
		readonly entityIdMap: ReadonlyMap<string, string>;
		readonly mediaBlobContents?: ReadonlyMap<string, Uint8Array>;
		readonly mediaBlobWriter?: (input: NewMediaBlobInput) => {
			readonly created: boolean;
			readonly absolutePath: string;
		};
		readonly onNodeInserted?: (node: TimelineNode) => void;
	},
): {
	readonly storyId: string;
	readonly title: string;
	readonly createdAt: string;
	readonly headNodeId: string | null;
	readonly headRevision: number;
} {
	const newStoryId = randomUUID();
	const title =
		options.titleOverride !== undefined &&
		options.titleOverride.trim().length > 0
			? options.titleOverride.trim()
			: snapshot.story.title;
	const createdAt = snapshot.story.createdAt || new Date().toISOString();
	const headNodeId = remapVal(options.nodeIdMap, snapshot.story.headNodeId);
	const loreIdMap = new Map<string, string>();
	for (const row of snapshot.loreEntries) {
		loreIdMap.set(String(row.id), randomUUID());
	}
	const eventIdMap = new Map<string, string>();
	for (const row of snapshot.memoryEvents) {
		eventIdMap.set(String(row.id), randomUUID());
	}

	const { mediaIdMap, profileIdMap, cardId } = writeStoryPackPreStoryAssets(
		db,
		snapshot,
		options,
	);
	const presetImport = prepareStoryPackWritingPreset(db, snapshot);
	const writeSnapshot: StoryPackDbSnapshot = {
		...snapshot,
		storyKv: presetImport.storyKv,
		boundWritingPreset: presetImport.boundWritingPreset,
	};
	// 1. 先创建故事记录（head_node_id 暂置 NULL，插入节点后再更新，满足 FK 与 stories_head_same_story）。
	const hasEditRevision = (
		db.pragma("table_info(stories)") as { readonly name: string }[]
	).some((col) => col.name === "edit_revision");
	if (hasEditRevision) {
		db.prepare(
			"INSERT INTO stories (id, title, created_at, card_id, head_node_id, head_revision, edit_revision, archived_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)",
		).run(
			newStoryId,
			title,
			createdAt,
			cardId,
			snapshot.story.headRevision,
			snapshot.story.editRevision ?? 0,
			snapshot.story.archivedAt,
		);
	} else {
		db.prepare(
			"INSERT INTO stories (id, title, created_at, card_id, head_node_id, head_revision, archived_at) VALUES (?, ?, ?, ?, NULL, ?, ?)",
		).run(
			newStoryId,
			title,
			createdAt,
			cardId,
			snapshot.story.headRevision,
			snapshot.story.archivedAt,
		);
	}

	writeStoryPackPostStoryAssets(db, snapshot, newStoryId);

	// 2. 可选全局模板。
	if (snapshot.contextTemplate !== null) {
		insertRow(db, "context_templates", snapshot.contextTemplate, true);
	}

	// 3. 故事设置与 KV。
	if (snapshot.storySettings !== null) {
		insertRow(db, "story_settings", {
			...snapshot.storySettings,
			story_id: newStoryId,
		});
	}
	for (const kv of writeSnapshot.storyKv) {
		const value =
			kv.key === "story.checkpoints"
				? remapStoryCheckpointsKvValue(kv.value, options.nodeIdMap)
				: kv.value;
		insertRow(db, "story_kv", { ...kv, story_id: newStoryId, value });
	}

	// 4. 实体、世界公理、档案、关系（先建实体再建楼层或无节点引用的表）。
	for (const axiom of snapshot.worldAxioms) {
		insertRow(db, "world_axioms", {
			...axiom,
			id: randomUUID(),
			story_id: newStoryId,
		});
	}
	for (const entity of snapshot.entities) {
		const newId =
			remapVal(options.entityIdMap, String(entity.id)) ?? randomUUID();
		insertRow(db, "entities", {
			...omitAutoId(entity),
			id: newId,
			story_id: newStoryId,
		});
	}
	for (const alias of snapshot.entityAliases) {
		const entityId = remapVal(options.entityIdMap, alias.entity_id);
		if (entityId === null) continue;
		insertRow(db, "entity_aliases", {
			...alias,
			entity_id: entityId,
			story_id: newStoryId,
		});
	}
	for (const profile of snapshot.entityProfiles) {
		const entityId = remapVal(options.entityIdMap, profile.entity_id);
		if (entityId === null) continue;
		insertRow(db, "entity_profiles", {
			...profile,
			entity_id: entityId,
			story_id: newStoryId,
		});
	}
	writeStoryPackCastMembers(
		db,
		snapshot,
		newStoryId,
		profileIdMap,
		options.entityIdMap,
	);

	// 5. 按拓扑顺序只追加插入全部楼层节点（I4）。
	const orderedNodes = sortNodesTopologically(snapshot.nodes);
	const insertNodeStmt = db.prepare(
		"INSERT INTO nodes (id, story_id, parent_id, role, raw, created_at) VALUES (?, ?, ?, ?, ?, ?)",
	);
	for (const row of orderedNodes) {
		const oldId = String(row.id);
		const newId = options.nodeIdMap.get(oldId) ?? randomUUID();
		const parentId = remapVal(options.nodeIdMap, row.parent_id);
		const role = String(row.role) as TimelineRole;
		const raw = String(row.raw);
		const nodeCreatedAt = String(row.created_at);
		insertNodeStmt.run(newId, newStoryId, parentId, role, raw, nodeCreatedAt);
		options.onNodeInserted?.({
			id: newId,
			storyId: newStoryId,
			parentId,
			role,
			raw,
			createdAt: nodeCreatedAt,
		});
	}
	if (headNodeId !== null) {
		db.prepare("UPDATE stories SET head_node_id = ? WHERE id = ?").run(
			headNodeId,
			newStoryId,
		);
	}

	// 6. 依赖楼层与实体的世界图谱、活体世界与规则。
	for (const rel of snapshot.entityRelations) {
		const sourceId = remapVal(options.entityIdMap, rel.source_entity_id);
		const targetId = remapVal(options.entityIdMap, rel.target_entity_id);
		if (sourceId === null || targetId === null) continue;
		insertRow(db, "entity_relations", {
			...rel,
			id: randomUUID(),
			story_id: newStoryId,
			source_entity_id: sourceId,
			target_entity_id: targetId,
			anchor_node_id: remapVal(options.nodeIdMap, rel.anchor_node_id),
			...(Object.hasOwn(rel, "superseded_at_node_id")
				? {
						superseded_at_node_id: remapVal(
							options.nodeIdMap,
							rel.superseded_at_node_id,
						),
					}
				: {}),
		});
	}
	for (const thread of snapshot.openThreads) {
		let remappedIds: string[] = [];
		try {
			const parsed: unknown = JSON.parse(
				String(thread.entity_ids_json ?? "[]"),
			);
			if (Array.isArray(parsed)) {
				remappedIds = parsed
					.filter((v): v is string => typeof v === "string")
					.map((id) => options.entityIdMap.get(id) ?? id);
			}
		} catch {
			remappedIds = [];
		}
		insertRow(db, "open_threads", {
			...thread,
			id: randomUUID(),
			story_id: newStoryId,
			entity_ids_json: JSON.stringify(remappedIds),
			location_entity_id: remapVal(
				options.entityIdMap,
				thread.location_entity_id,
			),
			source_node_id: remapVal(options.nodeIdMap, thread.source_node_id),
			resolved_node_id: remapVal(options.nodeIdMap, thread.resolved_node_id),
		});
	}
	for (const agenda of snapshot.npcAgendas) {
		const entityId = remapVal(options.entityIdMap, agenda.entity_id);
		if (entityId === null) continue;
		insertRow(db, "npc_agendas", {
			...agenda,
			story_id: newStoryId,
			entity_id: entityId,
			last_advanced_node_id: remapVal(
				options.nodeIdMap,
				agenda.last_advanced_node_id,
			),
			...(Object.hasOwn(agenda, "last_tick_node_id")
				? {
						last_tick_node_id: remapVal(
							options.nodeIdMap,
							agenda.last_tick_node_id,
						),
					}
				: {}),
		});
	}
	for (const beat of snapshot.pendingWorldBeats) {
		const sourceNodeId = remapVal(options.nodeIdMap, beat.source_node_id);
		if (sourceNodeId === null) continue;
		insertRow(db, "pending_world_beats", {
			...beat,
			id: randomUUID(),
			story_id: newStoryId,
			source_node_id: sourceNodeId,
			entity_id: remapVal(options.entityIdMap, beat.entity_id),
			surfaced_node_id: remapVal(options.nodeIdMap, beat.surfaced_node_id),
		});
	}
	for (const rule of snapshot.storyRules) {
		insertRow(db, "story_rules", { ...rule, story_id: newStoryId });
	}
	for (const lore of snapshot.loreEntries) {
		insertRow(db, "lore_entries", {
			...omitAutoId(lore),
			id: loreIdMap.get(String(lore.id)) ?? randomUUID(),
			story_id: newStoryId,
			entity_id: remapVal(options.entityIdMap, lore.entity_id),
		});
	}
	for (const entry of snapshot.importAuditEntries) {
		insertRow(db, "import_audit_entries", { ...entry, story_id: newStoryId });
	}
	for (const base of snapshot.blueprintBaselines) {
		insertRow(db, "story_blueprint_baselines", {
			...base,
			story_id: newStoryId,
		});
	}
	for (const rej of snapshot.sandboxRejections) {
		insertRow(db, "sandbox_rejections", {
			...omitAutoId(rej),
			story_id: newStoryId,
			node_id: remapVal(options.nodeIdMap, rej.node_id),
		});
	}
	for (const muted of snapshot.directorMutedLines) {
		insertRow(db, "director_muted_lines", {
			...muted,
			story_id: newStoryId,
			node_id: remapVal(options.nodeIdMap, muted.node_id),
		});
	}
	for (const media of snapshot.storyMedia) {
		const fileName = media.file_name;
		insertRow(db, "story_media", {
			...media,
			story_id: newStoryId,
			file_name:
				typeof fileName === "string"
					? (mediaIdMap.get(fileName) ?? fileName)
					: fileName,
		});
	}

	// 7. 节点附属数据。
	for (const meta of snapshot.nodeMetadata) {
		const nodeId = remapVal(options.nodeIdMap, meta.node_id);
		if (nodeId === null) continue;
		insertRow(db, "node_metadata", {
			...meta,
			node_id: nodeId,
			story_id: newStoryId,
			...(Object.hasOwn(meta, "rewrite_source_node_id")
				? {
						rewrite_source_node_id: remapVal(
							options.nodeIdMap,
							meta.rewrite_source_node_id,
						),
					}
				: {}),
			...(Object.hasOwn(meta, "speaker_profile_id")
				? {
						speaker_profile_id: remapVal(profileIdMap, meta.speaker_profile_id),
					}
				: {}),
		});
	}
	if (tableExists(db, "node_flags")) {
		for (const flag of snapshot.nodeFlags ?? []) {
			const nodeId = remapVal(options.nodeIdMap, flag.node_id);
			if (nodeId === null) continue;
			insertRow(db, "node_flags", {
				...flag,
				story_id: newStoryId,
				node_id: nodeId,
			});
		}
	}
	if (tableExists(db, "node_attachments")) {
		for (const att of snapshot.nodeAttachments ?? []) {
			const nodeId = remapVal(options.nodeIdMap, att.node_id);
			if (nodeId === null) continue;
			const rawMediaId = typeof att.media_id === "string" ? att.media_id : null;
			const mediaId =
				rawMediaId === null ? null : (mediaIdMap.get(rawMediaId) ?? rawMediaId);
			if (mediaId === null) continue;
			insertRow(db, "node_attachments", {
				...att,
				id: randomUUID(),
				story_id: newStoryId,
				node_id: nodeId,
				media_id: mediaId,
			});
		}
	}
	for (const diff of snapshot.stateDiffs) {
		const nodeId = remapVal(options.nodeIdMap, diff.node_id);
		if (nodeId === null) continue;
		insertRow(db, "state_diffs", {
			...omitAutoId(diff),
			story_id: newStoryId,
			node_id: nodeId,
		});
	}
	for (const st of snapshot.ledgerSettlements) {
		const nodeId = remapVal(options.nodeIdMap, st.node_id);
		if (nodeId === null) continue;
		insertRow(db, "ledger_settlements", {
			...st,
			node_id: nodeId,
			story_id: newStoryId,
		});
	}
	const cardIdMap = new Map<string, string>();
	for (const card of snapshot.ledgerChangeCards) {
		const sourceNodeId = remapVal(
			options.nodeIdMap,
			card.source_node_id ?? card.node_id,
		);
		if (sourceNodeId === null) continue;
		const newCardId = randomUUID();
		if (typeof card.id === "string" && card.id.length > 0) {
			cardIdMap.set(card.id, newCardId);
		}
		const { node_id: _ignoredNodeId, ...restCard } = card;
		insertRow(db, "ledger_change_cards", {
			...restCard,
			id: newCardId,
			story_id: newStoryId,
			source_node_id: sourceNodeId,
			...(Object.hasOwn(card, "assistant_conversation_id")
				? { assistant_conversation_id: null }
				: {}),
		});
	}
	for (const trace of snapshot.traces) {
		const nodeId = remapVal(options.nodeIdMap, trace.node_id);
		if (nodeId === null) continue;
		insertRow(db, "traces", {
			...trace,
			node_id: nodeId,
			story_id: newStoryId,
			trace: remapTraceJsonPayload(trace.trace, {
				newStoryId,
				newNodeId: nodeId,
				nodeIdMap: options.nodeIdMap,
				loreIdMap,
				entityIdMap: options.entityIdMap,
			}),
		});
	}
	for (const dec of snapshot.directorDecisions) {
		const nodeId = remapVal(options.nodeIdMap, dec.node_id);
		if (nodeId === null) continue;
		insertRow(db, "director_decisions", {
			...dec,
			node_id: nodeId,
			story_id: newStoryId,
		});
	}
	for (const action of snapshot.directorCandidateActions ?? []) {
		const nodeId = remapVal(options.nodeIdMap, action.node_id);
		if (nodeId === null) continue;
		insertRow(db, "director_candidate_actions", {
			...action,
			id: randomUUID(),
			node_id: nodeId,
			story_id: newStoryId,
		});
	}
	for (const line of snapshot.directorLines) {
		const nodeId = remapVal(options.nodeIdMap, line.node_id);
		if (nodeId === null) continue;
		insertRow(db, "director_lines", {
			...line,
			node_id: nodeId,
			story_id: newStoryId,
		});
	}
	for (const note of snapshot.directorNotes) {
		const nodeId = remapVal(options.nodeIdMap, note.node_id);
		if (nodeId === null) continue;
		insertRow(db, "director_notes", {
			...note,
			node_id: nodeId,
			story_id: newStoryId,
		});
	}
	for (const pn of snapshot.plotNotes) {
		const nodeId = remapVal(options.nodeIdMap, pn.source_node_id);
		if (nodeId === null) continue;
		insertRow(db, "plot_notes", {
			...omitAutoId(pn),
			id: randomUUID(),
			story_id: newStoryId,
			source_node_id: nodeId,
		});
	}
	for (const bp of snapshot.storyBlueprints) {
		insertRow(db, "story_blueprints", {
			...bp,
			story_id: newStoryId,
			node_id: remapVal(options.nodeIdMap, bp.node_id),
		});
	}
	for (const sug of snapshot.blueprintSuggestions) {
		insertRow(db, "blueprint_suggestions", {
			...sug,
			id: randomUUID(),
			story_id: newStoryId,
			node_id: remapVal(options.nodeIdMap, sug.node_id),
		});
	}
	for (const ev of snapshot.memoryEvents) {
		const nodeId = remapVal(options.nodeIdMap, ev.source_node_id);
		if (nodeId === null) continue;
		insertRow(db, "memory_events", {
			...omitAutoId(ev),
			id: eventIdMap.get(String(ev.id)) ?? randomUUID(),
			story_id: newStoryId,
			source_node_id: nodeId,
		});
	}
	for (const q of snapshot.memoryEventQuotes) {
		const eventId = eventIdMap.get(String(q.event_id));
		if (eventId === undefined) continue;
		insertRow(db, "memory_event_quotes", {
			...q,
			event_id: eventId,
			story_id: newStoryId,
		});
	}
	for (const sum of snapshot.summaries) {
		const startNodeId = remapVal(options.nodeIdMap, sum.start_node_id);
		const endNodeId = remapVal(options.nodeIdMap, sum.end_node_id);
		if (startNodeId === null || endNodeId === null) continue;
		insertRow(db, "summaries", {
			...omitAutoId(sum),
			id: randomUUID(),
			story_id: newStoryId,
			start_node_id: startNodeId,
			end_node_id: endNodeId,
		});
	}
	for (const comp of snapshot.chapterCompressions) {
		const startNodeId = remapVal(options.nodeIdMap, comp.start_node_id);
		const endNodeId = remapVal(options.nodeIdMap, comp.end_node_id);
		if (startNodeId === null || endNodeId === null) continue;
		insertRow(db, "chapter_compressions", {
			...comp,
			id: randomUUID(),
			story_id: newStoryId,
			start_node_id: startNodeId,
			end_node_id: endNodeId,
		});
	}
	for (const log of snapshot.sceneLogs) {
		const nodeId = remapVal(options.nodeIdMap, log.node_id);
		if (nodeId === null) continue;
		insertRow(db, "scene_logs", {
			...log,
			node_id: nodeId,
			story_id: newStoryId,
		});
	}
	for (const arch of snapshot.sceneArchives) {
		const startNodeId = remapVal(options.nodeIdMap, arch.start_node_id);
		const endNodeId = remapVal(options.nodeIdMap, arch.end_node_id);
		if (startNodeId === null || endNodeId === null) continue;
		insertRow(db, "scene_archives", {
			...arch,
			story_id: newStoryId,
			start_node_id: startNodeId,
			end_node_id: endNodeId,
		});
	}
	for (const ctl of snapshot.sceneControls) {
		const nodeId = remapVal(options.nodeIdMap, ctl.node_id);
		if (nodeId === null) continue;
		insertRow(db, "scene_controls", {
			...ctl,
			node_id: nodeId,
			story_id: newStoryId,
		});
	}
	for (const pref of snapshot.preferenceEvents) {
		const nodeId = remapVal(options.nodeIdMap, pref.node_id);
		if (nodeId === null) continue;
		insertRow(db, "preference_events", {
			...omitAutoId(pref),
			id: randomUUID(),
			story_id: newStoryId,
			node_id: nodeId,
			payload: remapPreferencePayload(
				pref.kind,
				pref.payload,
				options.nodeIdMap,
				cardIdMap,
			),
		});
	}
	for (const nb of snapshot.notebookVersions) {
		const entityId = remapVal(options.entityIdMap, nb.entity_id);
		if (entityId === null) continue;
		insertRow(db, "notebook_versions", {
			...omitAutoId(nb),
			story_id: newStoryId,
			entity_id: entityId,
			node_id: remapVal(options.nodeIdMap, nb.node_id),
		});
	}

	// 7.5 导演规划树、百科修订、章末清点、代码插件安装记录及绑定预设快照。
	writeStoryPackExtendedTables(db, writeSnapshot, {
		newStoryId,
		nodeIdMap: options.nodeIdMap,
		entityIdMap: options.entityIdMap,
	});

	// 8. 玩家编辑、拒绝记录与开场。
	for (const edit of snapshot.playerEdits) {
		const rawTarget = String(edit.target);
		const target =
			edit.kind === "lore"
				? (loreIdMap.get(rawTarget) ?? rawTarget)
				: rawTarget;
		insertRow(db, "player_edits", {
			...omitAutoId(edit),
			...(Object.hasOwn(edit, "sync_uid") ? { sync_uid: randomUUID() } : {}),
			story_id: newStoryId,
			node_id: remapVal(options.nodeIdMap, edit.node_id),
			target,
		});
	}
	for (const rej of snapshot.memoryRejections) {
		insertRow(db, "memory_rejections", {
			...omitAutoId(rej),
			story_id: newStoryId,
			node_id: remapVal(options.nodeIdMap, rej.node_id),
		});
	}
	// opening_packs 主键为 story_id（无 id 列），source_node_id 须重映射或置空以过触发器；opening_candidates 归属 story_id（无 pack_id 列）。
	for (const pack of snapshot.openingPacks) {
		if (typeof pack.payload !== "string" || typeof pack.input_hash !== "string")
			continue;
		const sourceNodeId =
			typeof pack.source_node_id === "string"
				? (options.nodeIdMap.get(pack.source_node_id) ?? null)
				: null;
		insertRow(
			db,
			"opening_packs",
			{
				story_id: newStoryId,
				payload: pack.payload,
				input_hash: pack.input_hash,
				source_node_id: sourceNodeId,
				created_at:
					typeof pack.created_at === "string" && pack.created_at.length > 0
						? pack.created_at
						: createdAt,
			},
			true,
		);
	}
	for (const cand of snapshot.openingCandidates) {
		if (
			typeof cand.raw !== "string" ||
			cand.raw.length === 0 ||
			typeof cand.ordinal !== "number"
		)
			continue;
		const status =
			cand.status === "chosen" || cand.status === "discarded"
				? cand.status
				: "pending";
		insertRow(
			db,
			"opening_candidates",
			{
				id: randomUUID(),
				story_id: newStoryId,
				ordinal: cand.ordinal,
				raw: cand.raw,
				status,
				created_at:
					typeof cand.created_at === "string" && cand.created_at.length > 0
						? cand.created_at
						: createdAt,
			},
			true,
		);
	}
	if (
		snapshot.sandboxStorage.length > 0 &&
		tableExists(db, "sandbox_storage")
	) {
		const columns = new Set(
			(
				db.pragma("table_info(sandbox_storage)") as { readonly name: string }[]
			).map((column) => column.name),
		);
		const optionalColumns = ["scope_kind", "node_id", "script_id"] as const;
		const insertedColumns = optionalColumns.filter((column) =>
			columns.has(column),
		);
		const stmt = db.prepare(
			`INSERT OR REPLACE INTO sandbox_storage (story_id, scope, ${insertedColumns.length > 0 ? `${insertedColumns.join(", ")}, ` : ""}key, value, updated_at) VALUES (?, ?, ${insertedColumns.map(() => "?").join(", ")}${insertedColumns.length > 0 ? ", " : ""}?, ?, ?)`,
		);
		for (const item of snapshot.sandboxStorage) {
			const scopeKind = item.scopeKind ?? item.scope;
			if (!isSandboxStorageScope(scopeKind) || scopeKind !== item.scope) {
				throw new Error(`故事包沙箱存储 scope 不合法：${item.scope}`);
			}
			const nodeId =
				typeof item.nodeId === "string"
					? (options.nodeIdMap.get(item.nodeId) ?? item.nodeId)
					: null;
			if (
				(scopeKind === "message" && nodeId === null) ||
				(scopeKind === "script" &&
					(typeof item.scriptId !== "string" || item.scriptId.length === 0))
			) {
				throw new Error(`故事包沙箱存储缺少归属：${item.scope}/${item.key}`);
			}
			const values: Record<string, string | null> = {
				scope_kind: scopeKind,
				node_id: nodeId,
				script_id: typeof item.scriptId === "string" ? item.scriptId : null,
			};
			stmt.run(
				newStoryId,
				item.scope,
				...insertedColumns.map((column) => values[column]),
				item.key,
				item.value,
				item.updatedAt,
			);
		}
	}

	const nowIso = new Date().toISOString();
	for (const key of ALL_STORY_REVISION_KEYS) {
		bumpStoryRevisionByDb(db, newStoryId, key, nowIso);
	}
	return {
		storyId: newStoryId,
		title,
		createdAt,
		headNodeId,
		headRevision: snapshot.story.headRevision,
	};
}
