import type Database from "better-sqlite3";
import type { StoryPackSandboxStorageEntry } from "../domain/host-extensions.js";
import type { SandboxStorageScope } from "../domain/sandbox.js";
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
	readonly storyLorebookLinks?: readonly RawSqlRow[];
	readonly boundGlobalLorebooks?: readonly RawSqlRow[];
	readonly boundCharacterCard?: RawSqlRow | null;
	readonly globalRegexScripts?: readonly RawSqlRow[];
	readonly mediaBlobs?: readonly RawSqlRow[];
	/** 仅运行时传递，不参与故事包序列化。 */
	readonly mediaBlobContents?: ReadonlyMap<string, Uint8Array>;
	readonly mediaBlobIds?: readonly string[];
	readonly contextTemplate: RawSqlRow | null;
	readonly storyKv: readonly RawSqlRow[];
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
	readonly directorCandidateActions?: readonly RawSqlRow[];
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
	readonly sandboxStorage: readonly StoryPackSandboxStorageEntry[];
	readonly storyArcs?: readonly RawSqlRow[];
	readonly storySequences?: readonly RawSqlRow[];
	readonly storyBeats?: readonly RawSqlRow[];
	readonly directorBeatStates?: readonly RawSqlRow[];
	readonly storyDirectorBits?: readonly RawSqlRow[];
	readonly storyDirectorBitJudgments?: readonly RawSqlRow[];
	readonly worldWikiRevisions?: readonly RawSqlRow[];
	readonly directorChapterReviews?: readonly RawSqlRow[];
	readonly pluginInstallations?: readonly RawSqlRow[];
	readonly boundWritingPreset?: RawSqlRow | null;
}

export function tableExists(db: Database.Database, tableName: string): boolean {
	const row = db
		.prepare(
			"SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?",
		)
		.get(tableName) as { readonly present: number } | undefined;
	return row !== undefined;
}

function tableHasColumn(
	db: Database.Database,
	table: string,
	column: string,
): boolean {
	return (
		db.pragma(`table_info(${table})`) as { readonly name: string }[]
	).some((row) => row.name === column);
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

function selectByStoryIfExists(
	db: Database.Database,
	table: string,
	storyId: string,
	orderBy?: string,
): RawSqlRow[] {
	if (!tableExists(db, table)) return [];
	return selectByStory(db, table, storyId, orderBy);
}

function readBoundCharacterCard(
	db: Database.Database,
	cardId: string | null,
): RawSqlRow | null {
	if (cardId === null || !tableExists(db, "character_cards")) return null;
	const deletedFilter = tableHasColumn(db, "character_cards", "deleted_at")
		? " AND deleted_at IS NULL"
		: "";
	return (
		(db
			.prepare(`SELECT * FROM character_cards WHERE id = ?${deletedFilter}`)
			.get(cardId) as RawSqlRow | undefined) ?? null
	);
}

function addMediaReference(
	ids: Set<string>,
	value: string | number | null | undefined,
): void {
	if (typeof value !== "string" || value.length === 0) return;
	const reference = value.trim();
	if (reference.length === 0) return;
	const match = /(?:^|\/)blobs\/(?:[^/]+\/)?([^/?#]+)(?:[?#].*)?$/.exec(
		reference,
	);
	if (match?.[1]) ids.add(match[1]);
	else if (!reference.includes("/")) ids.add(reference);
}

function readReferencedMediaBlobs(
	db: Database.Database,
	boundCharacterCard: RawSqlRow | null,
	storyMedia: readonly RawSqlRow[],
	storyId: string,
): { readonly mediaBlobs: RawSqlRow[]; readonly mediaBlobIds: string[] } {
	const ids = new Set<string>();
	addMediaReference(ids, boundCharacterCard?.avatar_media_id);
	for (const row of storyMedia) addMediaReference(ids, row.file_name);
	if (tableExists(db, "background_assets")) {
		const rows = db
			.prepare("SELECT media_path FROM background_assets WHERE story_id = ?")
			.all(storyId) as RawSqlRow[];
		for (const row of rows) addMediaReference(ids, row.media_path);
	}
	const references = [...ids];
	if (references.length === 0 || !tableExists(db, "media_blobs")) {
		return { mediaBlobs: [], mediaBlobIds: [] };
	}
	const rows = db
		.prepare(
			`SELECT * FROM media_blobs WHERE id IN (${references.map(() => "?").join(", ")}) OR sha256 IN (${references.map(() => "?").join(", ")}) ORDER BY created_at ASC, id ASC`,
		)
		.all(...references, ...references) as RawSqlRow[];
	return {
		mediaBlobs: rows,
		mediaBlobIds: rows.map((row) => String(row.id)),
	};
}

function readBoundWritingPreset(
	db: Database.Database,
	storyKv: readonly RawSqlRow[],
): RawSqlRow | null {
	if (!tableExists(db, "writing_presets")) return null;
	const libraryIdRow = storyKv.find(
		(row) => row.key === "writing.preset_library_id",
	);
	if (typeof libraryIdRow?.value === "string") {
		try {
			const parsed: unknown = JSON.parse(libraryIdRow.value);
			if (typeof parsed === "string" && parsed.trim().length > 0) {
				const found = db
					.prepare("SELECT * FROM writing_presets WHERE id = ?")
					.get(parsed.trim()) as RawSqlRow | undefined;
				if (found !== undefined) return found;
			}
		} catch {
			// 忽略损坏 JSON，继续按名称回退匹配。
		}
	}
	const presetRow = storyKv.find((row) => row.key === "writing.preset");
	if (typeof presetRow?.value === "string") {
		try {
			const parsed: unknown = JSON.parse(presetRow.value);
			if (
				typeof parsed === "object" &&
				parsed !== null &&
				!Array.isArray(parsed) &&
				typeof (parsed as { readonly name?: unknown }).name === "string"
			) {
				const name = (parsed as { readonly name: string }).name.trim();
				if (name.length > 0) {
					const found = db
						.prepare(
							"SELECT * FROM writing_presets WHERE name = ? ORDER BY updated_at DESC LIMIT 1",
						)
						.get(name) as RawSqlRow | undefined;
					if (found !== undefined) return found;
				}
			}
		} catch {
			// 忽略损坏 JSON。
		}
	}
	return null;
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
			"SELECT id, title, created_at, card_id, head_node_id, head_revision, archived_at FROM stories WHERE id = ?",
		)
		.get(storyId) as
		| {
				readonly id: string;
				readonly title: string;
				readonly created_at: string;
				readonly card_id: string | null;
				readonly head_node_id: string | null;
				readonly head_revision: number;
				readonly archived_at: string | null;
		  }
		| undefined;
	if (storyRow === undefined) {
		throw new Error(`故事不存在：${storyId}`);
	}
	const schemaVersion = db.pragma("user_version", { simple: true }) as number;
	const linkDeletedFilter = tableHasColumn(
		db,
		"story_lorebook_links",
		"deleted_at",
	)
		? " AND deleted_at IS NULL"
		: "";
	const storyLorebookLinks = db
		.prepare(
			`SELECT * FROM story_lorebook_links WHERE story_id = ?${linkDeletedFilter} ORDER BY priority DESC, lorebook_id ASC`,
		)
		.all(storyId) as RawSqlRow[];
	const lorebookDeletedFilter = tableHasColumn(
		db,
		"global_lorebooks",
		"deleted_at",
	)
		? " AND deleted_at IS NULL"
		: "";
	const boundGlobalLorebooks =
		storyLorebookLinks.length === 0
			? []
			: (db
					.prepare(
						`SELECT * FROM global_lorebooks WHERE id IN (${storyLorebookLinks.map(() => "?").join(", ")})${lorebookDeletedFilter} ORDER BY name ASC`,
					)
					.all(
						...storyLorebookLinks.map((row) => String(row.lorebook_id)),
					) as RawSqlRow[]);
	const boundCharacterCard = readBoundCharacterCard(db, storyRow.card_id);
	const regexDeletedFilter = tableHasColumn(
		db,
		"global_regex_scripts",
		"deleted_at",
	)
		? " WHERE deleted_at IS NULL"
		: "";
	const globalRegexScripts = tableExists(db, "global_regex_scripts")
		? (db
				.prepare(
					`SELECT * FROM global_regex_scripts${regexDeletedFilter} ORDER BY sort_order ASC, updated_at DESC, id ASC`,
				)
				.all() as RawSqlRow[])
		: [];
	const storyMedia = selectByStory(
		db,
		"story_media",
		storyId,
		"slot ASC, name ASC",
	);
	const { mediaBlobs, mediaBlobIds } = readReferencedMediaBlobs(
		db,
		boundCharacterCard,
		storyMedia,
		storyId,
	);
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
	const openingCandidates = selectByStory(
		db,
		"opening_candidates",
		storyId,
		"ordinal ASC",
	);
	const rawNodes = selectByStory(db, "nodes", storyId, "row_id ASC");
	const nodes = sortNodesTopologically(rawNodes);
	const sandboxStorage = tableExists(db, "sandbox_storage")
		? (
				db
					.prepare(
						"SELECT * FROM sandbox_storage WHERE story_id = ? ORDER BY scope ASC, key ASC",
					)
					.all(storyId) as RawSqlRow[]
			).map(
				(row): StoryPackSandboxStorageEntry => ({
					scope: String(row.scope),
					scopeKind: (typeof row.scope_kind === "string"
						? row.scope_kind
						: row.scope) as SandboxStorageScope,
					nodeId: typeof row.node_id === "string" ? row.node_id : null,
					scriptId: typeof row.script_id === "string" ? row.script_id : null,
					key: String(row.key),
					value: String(row.value),
					updatedAt: String(row.updated_at),
				}),
			)
		: [];

	const storyKv = selectByStory(db, "story_kv", storyId, "key ASC");
	const pluginInstallations = tableExists(db, "plugin_installations")
		? (db
				.prepare("SELECT * FROM plugin_installations ORDER BY name ASC")
				.all() as RawSqlRow[])
		: [];
	const boundWritingPreset = readBoundWritingPreset(db, storyKv);

	return {
		schemaVersion,
		story: {
			id: storyRow.id,
			title: storyRow.title,
			createdAt: storyRow.created_at,
			...(storyRow.card_id === null ? {} : { cardId: storyRow.card_id }),
			headNodeId: storyRow.head_node_id,
			headRevision: storyRow.head_revision,
			archivedAt: storyRow.archived_at,
		},
		storySettings,
		storyLorebookLinks,
		boundGlobalLorebooks,
		boundCharacterCard,
		globalRegexScripts,
		mediaBlobs,
		...(mediaBlobIds.length === 0 ? {} : { mediaBlobIds }),
		contextTemplate,
		storyKv,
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
		storyMedia,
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
		directorCandidateActions: selectByStory(
			db,
			"director_candidate_actions",
			storyId,
			"node_id ASC, ordinal ASC",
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
		sandboxStorage,
		storyArcs: selectByStoryIfExists(
			db,
			"story_arcs",
			storyId,
			"ordinal ASC, arc_id ASC",
		),
		storySequences: selectByStoryIfExists(
			db,
			"story_sequences",
			storyId,
			"ordinal ASC, sequence_id ASC",
		),
		storyBeats: selectByStoryIfExists(
			db,
			"story_beats",
			storyId,
			"ordinal ASC, beat_id ASC",
		),
		directorBeatStates: selectByStoryIfExists(
			db,
			"director_beat_states",
			storyId,
			"created_at ASC, node_id ASC",
		),
		storyDirectorBits: selectByStoryIfExists(
			db,
			"story_director_bits",
			storyId,
			"created_at ASC, bit_id ASC",
		),
		storyDirectorBitJudgments: selectByStoryIfExists(
			db,
			"story_director_bit_judgments",
			storyId,
			"created_at ASC, node_id ASC",
		),
		worldWikiRevisions: selectByStoryIfExists(
			db,
			"world_wiki_revisions",
			storyId,
			"id ASC",
		),
		directorChapterReviews: selectByStoryIfExists(
			db,
			"director_chapter_reviews",
			storyId,
			"created_at ASC, node_id ASC",
		),
		pluginInstallations,
		boundWritingPreset,
	};
}
