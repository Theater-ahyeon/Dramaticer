import type Database from "better-sqlite3";
import type { StoryPackSandboxStorageEntry } from "../domain/host-extensions.js";
import type { Story } from "../timeline.js";

export type RawSqlRow = Record<string, string | number | null>;

export interface StoryPackDbSnapshot {
	readonly schemaVersion: number;
	readonly story: Story & {
		readonly headNodeId: string | null;
		readonly headRevision: number;
		readonly archivedAt: string | null;
	};
	readonly storySettings: RawSqlRow | null;
	readonly contextTemplate: RawSqlRow | null;
	readonly imageWorkflows: readonly RawSqlRow[];
	readonly storyKv: readonly RawSqlRow[];
	readonly storyCanon: RawSqlRow | null;
	readonly canonCursors: readonly RawSqlRow[];
	readonly worldAxioms: readonly RawSqlRow[];
	readonly entities: readonly RawSqlRow[];
	readonly entityAliases: readonly RawSqlRow[];
	readonly entityProfiles: readonly RawSqlRow[];
	readonly entityRelations: readonly RawSqlRow[];
	readonly openThreads: readonly RawSqlRow[];
	readonly npcAgendas: readonly RawSqlRow[];
	readonly pendingWorldBeats: readonly RawSqlRow[];
	readonly storyRules: readonly RawSqlRow[];
	readonly loreEntries: readonly RawSqlRow[];
	readonly importAuditEntries: readonly RawSqlRow[];
	readonly blueprintBaselines: readonly RawSqlRow[];
	readonly sandboxRejections: readonly RawSqlRow[];
	readonly directorMutedLines: readonly RawSqlRow[];
	readonly characterVisualProfiles: readonly RawSqlRow[];
	readonly characterOutfits: readonly RawSqlRow[];
	readonly tagLibraryEntries: readonly RawSqlRow[];
	readonly storyMedia: readonly RawSqlRow[];
	readonly playerEdits: readonly RawSqlRow[];
	readonly memoryRejections: readonly RawSqlRow[];
	readonly openingPacks: readonly RawSqlRow[];
	readonly openingCandidates: readonly RawSqlRow[];
	readonly nodes: readonly RawSqlRow[];
	readonly nodeMetadata: readonly RawSqlRow[];
	readonly stateDiffs: readonly RawSqlRow[];
	readonly ledgerSettlements: readonly RawSqlRow[];
	readonly ledgerChangeCards: readonly RawSqlRow[];
	readonly traces: readonly RawSqlRow[];
	readonly directorDecisions: readonly RawSqlRow[];
	readonly directorLines: readonly RawSqlRow[];
	readonly directorNotes: readonly RawSqlRow[];
	readonly plotNotes: readonly RawSqlRow[];
	readonly storyBlueprints: readonly RawSqlRow[];
	readonly blueprintSuggestions: readonly RawSqlRow[];
	readonly memoryEvents: readonly RawSqlRow[];
	readonly memoryEventQuotes: readonly RawSqlRow[];
	readonly summaries: readonly RawSqlRow[];
	readonly chapterCompressions: readonly RawSqlRow[];
	readonly sceneLogs: readonly RawSqlRow[];
	readonly sceneArchives: readonly RawSqlRow[];
	readonly sceneControls: readonly RawSqlRow[];
	readonly preferenceEvents: readonly RawSqlRow[];
	readonly notebookVersions: readonly RawSqlRow[];
	readonly nodeImages: readonly RawSqlRow[];
	readonly sandboxStorage: readonly StoryPackSandboxStorageEntry[];
}

export function tableExists(db: Database.Database, tableName: string): boolean {
	const row = db
		.prepare(
			"SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
		)
		.get(tableName) as { readonly present: number } | undefined;
	return row !== undefined;
}

function selectByStory(
	db: Database.Database,
	table: string,
	storyId: string,
	orderBy?: string,
): RawSqlRow[] {
	const suffix = orderBy ? ` ORDER BY ${orderBy}` : "";
	return db
		.prepare(`SELECT * FROM ${table} WHERE story_id = ?${suffix}`)
		.all(storyId) as RawSqlRow[];
}

/** 按拓扑顺序（父节点永远先于子节点）排列故事节点。 */
export function sortNodesTopologically(
	rows: readonly RawSqlRow[],
): RawSqlRow[] {
	const byId = new Map<string, RawSqlRow>();
	const children = new Map<string | null, RawSqlRow[]>();
	for (const row of rows) {
		const id = String(row.id);
		byId.set(id, row);
		const parentId = row.parent_id === null ? null : String(row.parent_id);
		const list = children.get(parentId);
		if (list === undefined) children.set(parentId, [row]);
		else list.push(row);
	}
	const out: RawSqlRow[] = [];
	const visited = new Set<string>();
	const queue: RawSqlRow[] = [];
	for (const row of rows) {
		const parentId = row.parent_id === null ? null : String(row.parent_id);
		if (parentId === null || !byId.has(parentId)) {
			queue.push(row);
		}
	}
	while (queue.length > 0) {
		const current = queue.shift();
		if (current === undefined) break;
		const id = String(current.id);
		if (visited.has(id)) continue;
		visited.add(id);
		out.push(current);
		for (const child of children.get(id) ?? []) {
			queue.push(child);
		}
	}
	for (const row of rows) {
		const id = String(row.id);
		if (!visited.has(id)) out.push(row);
	}
	return out;
}

export function readStoryPackDbSnapshot(
	db: Database.Database,
	storyId: string,
): StoryPackDbSnapshot {
	const storyRow = db
		.prepare(
			"SELECT id, title, created_at, head_node_id, head_revision, archived_at FROM stories WHERE id = ?",
		)
		.get(storyId) as
		| {
				readonly id: string;
				readonly title: string;
				readonly created_at: string;
				readonly head_node_id: string | null;
				readonly head_revision: number;
				readonly archived_at: string | null;
		  }
		| undefined;
	if (storyRow === undefined) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const schemaVersion = db.pragma("user_version", { simple: true }) as number;
	const storySettings =
		(db
			.prepare("SELECT * FROM story_settings WHERE story_id = ?")
			.get(storyId) as RawSqlRow | undefined) ?? null;
	const templateId =
		storySettings !== null && typeof storySettings.template_id === "string"
			? storySettings.template_id
			: null;
	const contextTemplate =
		templateId === null
			? null
			: ((db
					.prepare("SELECT * FROM context_templates WHERE id = ?")
					.get(templateId) as RawSqlRow | undefined) ?? null);
	const entities = selectByStory(
		db,
		"entities",
		storyId,
		"created_at ASC, id ASC",
	);
	const entityIds = entities.map((row) => String(row.id));
	const entityAliases =
		entityIds.length === 0
			? []
			: (db
					.prepare(
						`SELECT * FROM entity_aliases WHERE entity_id IN (${entityIds.map(() => "?").join(", ")})`,
					)
					.all(...entityIds) as RawSqlRow[]);
	const openingPacks = selectByStory(db, "opening_packs", storyId);
	const packIds = openingPacks.map((row) => String(row.id));
	const openingCandidates =
		packIds.length === 0
			? []
			: (db
					.prepare(
						`SELECT * FROM opening_candidates WHERE pack_id IN (${packIds.map(() => "?").join(", ")}) ORDER BY ordinal ASC`,
					)
					.all(...packIds) as RawSqlRow[]);
	const nodeImages = selectByStory(
		db,
		"node_images",
		storyId,
		"created_at ASC, ordinal ASC",
	);
	const workflowIds = [
		...new Set(
			nodeImages
				.map((row) => row.workflow_id)
				.filter((id): id is string => typeof id === "string" && id.length > 0),
		),
	];
	const imageWorkflows =
		workflowIds.length === 0
			? []
			: (db
					.prepare(
						`SELECT * FROM image_workflows WHERE id IN (${workflowIds.map(() => "?").join(", ")})`,
					)
					.all(...workflowIds) as RawSqlRow[]);
	const rawNodes = selectByStory(db, "nodes", storyId, "row_id ASC");
	const nodes = sortNodesTopologically(rawNodes);
	const sandboxStorage = tableExists(db, "sandbox_storage")
		? (
				db
					.prepare(
						"SELECT scope, key, value, updated_at FROM sandbox_storage WHERE story_id = ? ORDER BY scope ASC, key ASC",
					)
					.all(storyId) as {
					readonly scope: string;
					readonly key: string;
					readonly value: string;
					readonly updated_at: string;
				}[]
			).map((row) => ({
				scope: row.scope,
				key: row.key,
				value: row.value,
				updatedAt: row.updated_at,
			}))
		: [];

	return {
		schemaVersion,
		story: {
			id: storyRow.id,
			title: storyRow.title,
			createdAt: storyRow.created_at,
			headNodeId: storyRow.head_node_id,
			headRevision: storyRow.head_revision,
			archivedAt: storyRow.archived_at,
		},
		storySettings,
		contextTemplate,
		imageWorkflows,
		storyKv: selectByStory(db, "story_kv", storyId, "key ASC"),
		storyCanon:
			(db
				.prepare("SELECT * FROM story_canon WHERE story_id = ?")
				.get(storyId) as RawSqlRow | undefined) ?? null,
		canonCursors: selectByStory(db, "canon_cursors", storyId, "created_at ASC"),
		worldAxioms: selectByStory(
			db,
			"world_axioms",
			storyId,
			"sort_order ASC, id ASC",
		),
		entities,
		entityAliases,
		entityProfiles: selectByStory(
			db,
			"entity_profiles",
			storyId,
			"entity_id ASC",
		),
		entityRelations: selectByStory(
			db,
			"entity_relations",
			storyId,
			"updated_at ASC, id ASC",
		),
		openThreads: selectByStory(
			db,
			"open_threads",
			storyId,
			"updated_at ASC, id ASC",
		),
		npcAgendas: selectByStory(db, "npc_agendas", storyId, "entity_id ASC"),
		pendingWorldBeats: selectByStory(
			db,
			"pending_world_beats",
			storyId,
			"created_at ASC, id ASC",
		),
		storyRules: selectByStory(db, "story_rules", storyId, "rule_id ASC"),
		loreEntries: selectByStory(db, "lore_entries", storyId, "row_id ASC"),
		importAuditEntries: selectByStory(
			db,
			"import_audit_entries",
			storyId,
			"source ASC",
		),
		blueprintBaselines: selectByStory(
			db,
			"story_blueprint_baselines",
			storyId,
			"created_at ASC",
		),
		sandboxRejections: selectByStory(
			db,
			"sandbox_rejections",
			storyId,
			"id ASC",
		),
		directorMutedLines: selectByStory(
			db,
			"director_muted_lines",
			storyId,
			"line_id ASC",
		),
		characterVisualProfiles: selectByStory(
			db,
			"character_visual_profiles",
			storyId,
			"character ASC",
		),
		characterOutfits: selectByStory(
			db,
			"character_outfits",
			storyId,
			"character ASC, name ASC",
		),
		tagLibraryEntries: selectByStory(
			db,
			"tag_library_entries",
			storyId,
			"category ASC, priority ASC, name ASC",
		),
		storyMedia: selectByStory(db, "story_media", storyId, "slot ASC, name ASC"),
		playerEdits: selectByStory(db, "player_edits", storyId, "id ASC"),
		memoryRejections: selectByStory(db, "memory_rejections", storyId, "id ASC"),
		openingPacks,
		openingCandidates,
		nodes,
		nodeMetadata: selectByStory(db, "node_metadata", storyId, "created_at ASC"),
		stateDiffs: selectByStory(db, "state_diffs", storyId, "id ASC"),
		ledgerSettlements: selectByStory(
			db,
			"ledger_settlements",
			storyId,
			"created_at ASC",
		),
		ledgerChangeCards: selectByStory(
			db,
			"ledger_change_cards",
			storyId,
			"created_at ASC",
		),
		traces: selectByStory(db, "traces", storyId, "created_at ASC"),
		directorDecisions: selectByStory(
			db,
			"director_decisions",
			storyId,
			"created_at ASC",
		),
		directorLines: selectByStory(
			db,
			"director_lines",
			storyId,
			"created_at ASC",
		),
		directorNotes: selectByStory(
			db,
			"director_notes",
			storyId,
			"created_at ASC",
		),
		plotNotes: selectByStory(db, "plot_notes", storyId, "row_id ASC"),
		storyBlueprints: selectByStory(
			db,
			"story_blueprints",
			storyId,
			"created_at ASC, seq ASC",
		),
		blueprintSuggestions: selectByStory(
			db,
			"blueprint_suggestions",
			storyId,
			"created_at ASC",
		),
		memoryEvents: selectByStory(db, "memory_events", storyId, "row_id ASC"),
		memoryEventQuotes: selectByStory(db, "memory_event_quotes", storyId),
		summaries: selectByStory(db, "summaries", storyId, "row_id ASC"),
		chapterCompressions: selectByStory(
			db,
			"chapter_compressions",
			storyId,
			"created_at ASC",
		),
		sceneLogs: selectByStory(db, "scene_logs", storyId, "created_at ASC"),
		sceneArchives: selectByStory(
			db,
			"scene_archives",
			storyId,
			"created_at ASC",
		),
		sceneControls: selectByStory(
			db,
			"scene_controls",
			storyId,
			"created_at ASC",
		),
		preferenceEvents: selectByStory(db, "preference_events", storyId, "id ASC"),
		notebookVersions: selectByStory(db, "notebook_versions", storyId, "id ASC"),
		nodeImages,
		sandboxStorage,
	};
}
