import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	openSqliteDatabase,
	tryLoadSqliteVec,
} from "../../packages/core/src/store/sqlite-driver.js";
import { applyMigrations, buildMigrations } from "./migrations.js";

type Database = ReturnType<typeof openSqliteDatabase>;

export const LEGACY_GENERATOR_VERSION = "k1b-deterministic-v2";
export const LEGACY_GENERATOR_SEED = "k1b-2026-12-14";
export const LEGACY_EMBEDDING_DIMENSIONS = 4;
export const LEGACY_VERSIONS = [1, 60, 109] as const;

const CREATED_AT = "2026-01-15T08:00:00.000Z";

interface ColumnRow {
	readonly name: string;
}

function columns(db: Database, table: string): Set<string> {
	return new Set(
		(db.prepare(`PRAGMA table_info("${table}")`).all() as ColumnRow[]).map(
			(column) => column.name,
		),
	);
}

function insert(db: Database, table: string, row: Record<string, unknown>): void {
	const names = Object.keys(row).filter((name) => columns(db, table).has(name));
	if (names.length === 0) throw new Error(`表 ${table} 不存在`);
	const fields = names.map((name) => `"${name}"`).join(", ");
	const placeholders = names.map(() => "?").join(", ");
	db.prepare(`INSERT INTO "${table}" (${fields}) VALUES (${placeholders})`).run(
		...names.map((name) => row[name]),
	);
}

function seedCore(db: Database, version: number): void {
	for (const storyId of ["story-a", "story-b"]) {
		insert(db, "stories", {
			id: storyId,
			title: storyId === "story-a" ? "钟楼来信" : "旅人手记",
			created_at: CREATED_AT,
			card_id: "card-fixed",
		});
	}
	const nodes = [
		["node-a-user", "story-a", null, "user", "我去钟楼寻找线索。"],
		["node-a-assistant", "story-a", "node-a-user", "assistant", "钟楼的门留着一条缝。"],
		["node-a-branch-user", "story-a", "node-a-assistant", "user", "我沿左侧楼梯上去。"],
		["node-a-branch-assistant", "story-a", "node-a-branch-user", "assistant", "旅人在楼上留下了记录。"],
		["node-b-user", "story-b", null, "user", "另一本故事从雨天开始。"],
	] as const;
	for (const [id, storyId, parentId, role, raw] of nodes) {
		insert(db, "nodes", { id, story_id: storyId, parent_id: parentId, role, raw, created_at: CREATED_AT });
	}
	if (columns(db, "stories").has("head_node_id")) {
		for (const [storyId, head] of [["story-a", "node-a-branch-assistant"], ["story-b", "node-b-user"]]) {
			db.prepare("UPDATE stories SET head_node_id = ? WHERE id = ?").run(head, storyId);
		}
	}
	insert(db, "state_diffs", {
		id: 1, story_id: "story-a", node_id: "node-a-assistant", ordinal: 0,
		path: '["mvu","hp"]', op: "set", value: "88", reason: "固定种子",
		source: "model", created_at: CREATED_AT, confidence: 0.75,
	});
	if (columns(db, "story_kv").size > 0) {
		insert(db, "story_kv", {
			story_id: "story-a", key: "generator.seed", value: LEGACY_GENERATOR_SEED, updated_at: CREATED_AT,
		});
	}
	if (version >= 60) {
		insert(db, "story_settings", {
			story_id: "story-a", card_name: "守望者", character_prompt: "沉稳", persona: "旅人",
			budget_tokens: 16000, structured_output: "function-call", temperature: 0.7,
			max_tokens: 2048, reasoning: "off", director_config: "{}", updated_at: CREATED_AT,
		});
		if (columns(db, "player_edits").size > 0) {
			insert(db, "player_edits", {
				id: 1, story_id: "story-a", node_id: "node-a-user", kind: "choice",
				target: "mvu.hp", value: "90", locked: 1, disabled: 0, source: "player",
				note: "玩家锁定", created_at: CREATED_AT,
			});
		}
		insert(db, "ledger_change_cards", {
			id: "card-fixed", story_id: "story-a", source: "player", source_node_id: "node-a-assistant",
			text: "生命调整为 90", diffs: '[{"path":["mvu","hp"],"op":"set","value":90}]',
			before: '[{"path":["mvu","hp"],"value":88}]', status: "pending", created_at: CREATED_AT,
		});
		insert(db, "entities", {
			row_id: 1, id: "entity-clock", story_id: "story-a", kind: "location", name: "钟楼",
			normalized_name: "钟楼", description: "旧城钟楼", source: "model", created_at: CREATED_AT,
		});
		insert(db, "memory_events", {
			row_id: 1, id: "memory-clock", story_id: "story-a", source_node_id: "node-a-assistant",
			ordinal: 0, participants: '["旅人"]', importance: 0.5, knowers: '["旅人"]',
			text: "钟楼门开着。", created_at: CREATED_AT,
		});
		insert(db, "director_lines", {
			node_id: "node-a-assistant", story_id: "story-a", diffs: "[]", created_at: CREATED_AT,
		});
	}
}

function seedCanon(db: Database): void {
	insert(db, "canon_books", {
		id: "book-fixed",
		title: "钟楼原著",
		filename: "clock-tower.txt",
		encoding: "utf-8",
		char_count: 42,
		chapter_count: 1,
		status: "extracted",
		has_text: 1,
		created_at: CREATED_AT,
	});
	insert(db, "canon_chapters", {
		id: "chapter-fixed",
		book_id: "book-fixed",
		ordinal: 1,
		volume_title: "第一卷",
		title: "钟声",
		kind: "chapter",
		paragraphs: '["旅人走进钟楼。","钟声响起。"]',
		paragraph_count: 2,
		char_count: 42,
		created_at: CREATED_AT,
	});
	insert(db, "canon_extractions", {
		book_id: "book-fixed",
		status: "done",
		model: "synthetic-model",
		total_chapters: 1,
		done_chapters: 1,
		failed_chapters: 0,
		llm_calls: 2,
		llm_tokens: 128,
		started_at: CREATED_AT,
		updated_at: CREATED_AT,
	});
	insert(db, "canon_chapter_extractions", {
		chapter_id: "chapter-fixed",
		book_id: "book-fixed",
		chapter_ordinal: 1,
		status: "done",
		chunks: "[]",
		tokens: 64,
		updated_at: CREATED_AT,
	});
	insert(db, "canon_entities", {
		book_id: "book-fixed",
		name: "旅人",
		aliases: '["守望者"]',
		kind: "人物",
		first_chapter_ordinal: 1,
		last_chapter_ordinal: 1,
	});
	insert(db, "canon_events", {
		id: 1,
		book_id: "book-fixed",
		chapter_id: "chapter-fixed",
		chapter_ordinal: 1,
		seq: 1,
		title: "钟楼来信",
		summary: "旅人听见钟声。",
		digest: "钟声带来线索。",
		participants: '["旅人"]',
		location: "钟楼",
		time_text: "清晨",
		paragraph_start: 1,
		paragraph_end: 2,
		is_interlude: 0,
		timeline_order: 1,
		is_turning_point: 1,
		created_at: CREATED_AT,
	});
	insert(db, "canon_voices", {
		id: 1,
		book_id: "book-fixed",
		chapter_id: "chapter-fixed",
		chapter_ordinal: 1,
		ordinal: 1,
		character: "旅人",
		kind: "speech",
		text: "我听见了钟声。",
		created_at: CREATED_AT,
	});
	insert(db, "canon_facts", {
		id: 1,
		book_id: "book-fixed",
		chapter_id: "chapter-fixed",
		chapter_ordinal: 1,
		entity_name: "旅人",
		aliases: '["守望者"]',
		entity_kind: "人物",
		fact: "旅人来到钟楼寻找线索。",
		created_at: CREATED_AT,
	});
	insert(db, "canon_compilations", {
		book_id: "book-fixed",
		status: "done",
		model: "synthetic-model",
		llm_calls: 1,
		llm_tokens: 64,
		started_at: CREATED_AT,
		updated_at: CREATED_AT,
	});
	insert(db, "canon_compiled_entities", {
		book_id: "book-fixed",
		name: "旅人",
		aliases: '["守望者"]',
		kind: "人物",
		lead: "寻找钟楼线索的旅人。",
		base: "旅人进入钟楼。",
		base_entries: '["钟楼"]',
		first_chapter_ordinal: 1,
		last_chapter_ordinal: 1,
	});
	insert(db, "story_canon", {
		story_id: "story-a",
		book_id: "book-fixed",
		start_event_id: 1,
		start_chapter_ordinal: 1,
		identity_kind: "canon",
		player_entity_name: "旅人",
		player_page: "钟楼旅人",
		allow_full_book_spoilers: 0,
		window_mode: "summary_voice",
		pending_advance: 1,
		created_at: CREATED_AT,
	});
	insert(db, "canon_cursors", {
		story_id: "story-a",
		node_id: "node-a-assistant",
		event_id: 1,
		event_ordinal: 1,
		chapter_ordinal: 1,
		from_here: 1,
		created_at: CREATED_AT,
	});
	insert(db, "canon_event_edits", {
		id: 1,
		story_id: "story-a",
		event_id: 1,
		node_id: "node-a-assistant",
		field: "summary",
		value: "旅人循着钟声前进。",
		source: "player",
		note: "玩家修改",
		created_at: CREATED_AT,
	});
}

function seedV109(db: Database): void {
	seedCanon(db);
	insert(db, "assistant_conversations", {
		id: "assistant-fixed", story_id: "story-a", skill: "lore", title: "线索整理",
		permission: "read_only", status: "completed", thinking: "off", created_at: CREATED_AT, updated_at: CREATED_AT,
	});
	insert(db, "assistant_messages", {
		conversation_id: "assistant-fixed", ordinal: 1, role: "assistant",
		text: "线索指向钟楼。", created_at: CREATED_AT,
	});
	insert(db, "background_jobs", {
		id: 1, story_id: "story-a", node_id: "node-a-assistant", kind: "events",
		status: "done", attempts: 1, created_at: CREATED_AT, started_at: CREATED_AT, finished_at: CREATED_AT,
	});
	insert(db, "sandbox_storage", {
		story_id: "story-a", scope_kind: "local", scope: "local", key: "flag", value: "ready", updated_at: CREATED_AT,
	});
	insert(db, "sync_oplog", {
		seq: 1, hlc: "2026-01-15T08:00:00.000Z-0001", device_id: "fixed-device",
		entity_table: "stories", entity_id: "story-a", op: "upsert", payload_hash: "fixed-hash",
		payload_json: '{"id":"story-a"}', created_at: CREATED_AT,
	});
	insert(db, "media_blobs", {
		id: "media-fixed", sha256: "fixed-media-hash", mime_type: "image/png", byte_size: 4,
		kind: "node", filename: "fixed.png", created_at: CREATED_AT,
	});
	insert(db, "story_media", {
		story_id: "story-a", slot: "cover", name: "cover", file_name: "cover.png",
		media_type: "image/png", byte_size: 4, created_at: CREATED_AT,
	});
	insert(db, "node_attachments", {
		id: "attachment-fixed", story_id: "story-a", node_id: "node-a-assistant",
		media_id: "media-fixed", kind: "image", mime_type: "image/png", filename: "fixed.png", created_at: CREATED_AT,
	});
	insert(db, "chunks", {
		id: 1, story_id: "story-a", node_id: "node-a-assistant", ordinal: 0, text: "钟楼的门开着。",
	});
	insert(db, "chunks", {
		id: 2, story_id: "story-a", node_id: "node-a-branch-assistant", ordinal: 0, text: "旅人留下线索。",
	});
}

export function generateLegacyDatabase(
	path: string,
	version: (typeof LEGACY_VERSIONS)[number],
	mediaDir: string = join(dirname(path), "media"),
): { readonly version: number; readonly generator: string; readonly seed: string; readonly embeddingDimensions: number } {
	mkdirSync(dirname(path), { recursive: true });
	const db = openSqliteDatabase(path);
	try {
		db.pragma("page_size = 4096");
		db.pragma("auto_vacuum = INCREMENTAL");
		db.pragma("journal_mode = DELETE");
		const loaded = tryLoadSqliteVec(db);
		applyMigrations(db, buildMigrations(LEGACY_EMBEDDING_DIMENSIONS, { vec0Available: loaded }).slice(0, version));
		db.transaction(() => {
			seedCore(db, version);
			if (version === 109) seedV109(db);
		})();
		if (version === 109) {
			const vectors = db.prepare("SELECT sql FROM sqlite_master WHERE name='chunk_vectors'").get() as { sql: string };
			if (/USING\s+vec0/i.test(vectors.sql)) {
				db.prepare("INSERT INTO chunk_vectors(chunk_id, story_id, node_id, embedding) VALUES (?, ?, ?, ?)")
					.run(1n, "story-a", "node-a-assistant", JSON.stringify([0.25, -0.5, 0.75, 1]));
			} else {
				const bytes = Buffer.alloc(LEGACY_EMBEDDING_DIMENSIONS * 4);
				[0.25, -0.5, 0.75, 1].forEach((value, index) => bytes.writeFloatLE(value, index * 4));
				db.prepare("INSERT INTO chunk_vectors(chunk_id, story_id, node_id, embedding) VALUES (?, ?, ?, ?)")
					.run(1, "story-a", "node-a-assistant", bytes);
			}
			db.prepare("INSERT INTO chunk_vector_meta(chunk_id, story_id, node_id, embedding_model_id, stale, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
				.run(1, "story-a", "node-a-assistant", "fixed-model", 0, CREATED_AT);
		}
	} finally {
		db.close();
	}
	if (version === 109) {
		mkdirSync(mediaDir, { recursive: true });
		writeFileSync(join(mediaDir, "cover.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		mkdirSync(join(mediaDir, "nested"), { recursive: true });
		writeFileSync(join(mediaDir, "nested", "note.bin"), Buffer.from("fixed-media"), { flag: "wx" });
	}
	return { version, generator: LEGACY_GENERATOR_VERSION, seed: LEGACY_GENERATOR_SEED, embeddingDimensions: LEGACY_EMBEDDING_DIMENSIONS };
}
