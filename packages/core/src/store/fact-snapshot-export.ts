import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { strToU8, zipSync } from "fflate";
import type { JsonValue } from "../json.js";
import { assertSafeArchiveEntryPath } from "./backup.js";
import type { StoryStore } from "./story-store.js";

export type SqliteTableClass = "fact" | "derived" | "diagnostic";

interface ClassificationFileShape {
	readonly SQLITE_TABLE_CLASSIFICATION?: Readonly<
		Record<string, SqliteTableClass>
	>;
}

/** 回退表分类（仅列出派生缓存与诊断表；主路径始终优先读取 scripts/sqlite-table-classification.json）。 */
const FALLBACK_DERIVED_TABLES: ReadonlySet<string> = new Set([
	"assistant_message_text",
	"chunk_vector_meta",
	"chunk_vectors",
	"chunks",
	"chunks_fts",
	"chunks_fts_bigram",
	"context_packs",
	"entity_summary_cache",
	"lore_prefilter",
	"node_text",
	"state_snapshots",
]);

const FALLBACK_DIAGNOSTIC_TABLES: ReadonlySet<string> = new Set([
	"background_jobs",
	"blueprint_suggestion_requests",
	"entity_candidates",
	"event_extractions",
	"event_pool",
	"gap_pass_runs",
	"llm_usage_events",
	"memory_rejections",
	"node_images",
	"replay_run_nodes",
	"replay_runs",
	"replay_stale_branches",
	"sandbox_rejections",
	"scene_analyses",
	"traces",
	"turn_run_events",
	"turn_runs",
]);

function locateClassificationJson(): string | null {
	const here = dirname(fileURLToPath(import.meta.url));
	const candidates = [
		resolve(here, "../../../../scripts/sqlite-table-classification.json"),
		resolve(process.cwd(), "scripts/sqlite-table-classification.json"),
	];
	for (const candidate of candidates) {
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

/** 读取 SQLite 三分类表清单（优先直接读取 scripts/sqlite-table-classification.json）。 */
export function loadSqliteTableClassification(): {
	readonly source: "sqlite-table-classification.json" | "fallback";
	readonly classification: Readonly<Record<string, SqliteTableClass>>;
} {
	const filePath = locateClassificationJson();
	if (filePath !== null) {
		try {
			const parsed = JSON.parse(
				readFileSync(filePath, "utf8"),
			) as ClassificationFileShape;
			if (
				parsed.SQLITE_TABLE_CLASSIFICATION !== undefined &&
				typeof parsed.SQLITE_TABLE_CLASSIFICATION === "object" &&
				parsed.SQLITE_TABLE_CLASSIFICATION !== null
			) {
				return {
					source: "sqlite-table-classification.json",
					classification: parsed.SQLITE_TABLE_CLASSIFICATION,
				};
			}
		} catch {
			// 回退至内置分类策略。
		}
	}
	const fallback: Record<string, SqliteTableClass> = {};
	for (const table of FALLBACK_DERIVED_TABLES) fallback[table] = "derived";
	for (const table of FALLBACK_DIAGNOSTIC_TABLES)
		fallback[table] = "diagnostic";
	return { source: "fallback", classification: fallback };
}

function classifyTable(
	table: string,
	source: "sqlite-table-classification.json" | "fallback",
	classification: Readonly<Record<string, SqliteTableClass>>,
): SqliteTableClass {
	const direct = classification[table];
	if (direct !== undefined) return direct;
	if (source === "sqlite-table-classification.json") {
		// FTS/vec 内部影表不在清单中，一律视为 derived 排除。
		return "derived";
	}
	if (
		table.startsWith("chunks_fts") ||
		table.startsWith("assistant_message_text") ||
		table.startsWith("chunk_vectors")
	) {
		return "derived";
	}
	return "fact";
}

function serializeCell(value: unknown): JsonValue {
	if (value === null || value === undefined) return null;
	if (
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		return value;
	}
	if (typeof value === "bigint") {
		return Number(value);
	}
	if (value instanceof Uint8Array) {
		return { __base64: Buffer.from(value).toString("base64") };
	}
	return String(value);
}

export interface LightFactBackupManifest {
	readonly format: "dramaticer-light-backup";
	readonly version: 1;
	readonly createdAt: string;
	readonly schemaVersion: number;
	readonly classificationSource:
		| "sqlite-table-classification.json"
		| "fallback";
	readonly includedTables: readonly string[];
	readonly excludedDerivedTables: readonly string[];
	readonly excludedDiagnosticTables: readonly string[];
	readonly rowCounts: Readonly<Record<string, number>>;
}

export interface LightFactBackupOutput {
	readonly manifest: LightFactBackupManifest;
	readonly tables: Readonly<
		Record<string, readonly Record<string, JsonValue>[]>
	>;
	readonly zipBytes: Uint8Array;
}

const SAFE_TABLE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * 轻量热备份：严格按 `sqlite-table-classification.json` 仅导出 `fact` 表数据，
 * 跳过所有 `derived` 派生缓存（FTS、向量、快照、context_packs 等）与 `diagnostic` 诊断表。
 */
export function exportLightFactBackup(
	store: StoryStore,
	options: { readonly createdAt?: string } = {},
): LightFactBackupOutput {
	const createdAt = options.createdAt ?? new Date().toISOString();
	const { source: classificationSource, classification } =
		loadSqliteTableClassification();
	const db = store.extensionDb;
	const schemaVersion = store.getSchemaVersion();

	const existingTables = (
		db
			.prepare(
				`SELECT name FROM sqlite_master
				WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
				ORDER BY name ASC`,
			)
			.all() as { readonly name: string }[]
	).map((row) => row.name);

	const includedTables: string[] = [];
	const excludedDerivedTables: string[] = [];
	const excludedDiagnosticTables: string[] = [];
	const tables: Record<string, Record<string, JsonValue>[]> = {};
	const rowCounts: Record<string, number> = {};

	store.withReadScope(() => {
		for (const table of existingTables) {
			if (!SAFE_TABLE_NAME_RE.test(table)) continue;
			const tableClass = classifyTable(
				table,
				classificationSource,
				classification,
			);
			if (tableClass === "fact") {
				includedTables.push(table);
				const rows = db.prepare(`SELECT * FROM "${table}"`).all() as Record<
					string,
					unknown
				>[];
				const serializedRows = rows.map((row) => {
					const out: Record<string, JsonValue> = {};
					for (const [col, val] of Object.entries(row)) {
						out[col] = serializeCell(val);
					}
					return out;
				});
				tables[table] = serializedRows;
				rowCounts[table] = serializedRows.length;
			} else if (tableClass === "diagnostic") {
				excludedDiagnosticTables.push(table);
			} else {
				excludedDerivedTables.push(table);
			}
		}
	});

	const manifest: LightFactBackupManifest = {
		format: "dramaticer-light-backup",
		version: 1,
		createdAt,
		schemaVersion,
		classificationSource,
		includedTables,
		excludedDerivedTables,
		excludedDiagnosticTables,
		rowCounts,
	};

	const zipBytes = zipSync(
		{
			[assertSafeArchiveEntryPath("manifest.json")]: strToU8(
				`${JSON.stringify(manifest, null, 2)}\n`,
			),
			[assertSafeArchiveEntryPath("facts.json")]: strToU8(
				`${JSON.stringify(tables)}\n`,
			),
		},
		{ level: 6 },
	);

	return { manifest, tables, zipBytes };
}
