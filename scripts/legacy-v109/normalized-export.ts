import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { openSqliteDatabase } from "../../packages/core/src/store/sqlite-driver.js";

type Database = ReturnType<typeof openSqliteDatabase>;

export interface NormalizedExport {
	readonly data: string;
	readonly structure: string;
	readonly fts: string;
	readonly vectors: string;
	readonly media: string;
	readonly sha256: string;
}

interface NamedRow {
	readonly name: string;
	readonly sql: string | null;
}

interface ColumnRow {
	readonly name: string;
	readonly type: string;
	readonly pk: number;
}

interface SchemaRow extends NamedRow {
	readonly type: string;
	readonly tbl_name: string;
}

export function sha256Bytes(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

export function fileSha256(path: string): string {
	return sha256Bytes(readFileSync(path));
}

function compareText(left: string, right: string): number {
	return left < right ? -1 : left > right ? 1 : 0;
}

function normalizeSql(sql: string): string {
	return sql.replaceAll(/\s+/g, " ").trim();
}

function quoteIdentifier(name: string): string {
	return `"${name.replaceAll('"', '""')}"`;
}

function jsonLine(value: unknown): string {
	return JSON.stringify(value);
}

function typedCell(value: unknown, storageType: string): unknown {
	if (value === null || value === undefined) return { t: "null" };
	if (Buffer.isBuffer(value)) {
		return { t: "blob", v: value.toString("base64") };
	}
	if (typeof value === "number") {
		if (storageType === "REAL") {
			const bytes = new Uint8Array(8);
			new DataView(bytes.buffer).setFloat64(0, value);
			return { t: "real", v: Buffer.from(bytes).toString("hex") };
		}
		return { t: "integer", v: value };
	}
	if (typeof value === "bigint") return { t: "integer", v: value.toString() };
	return { t: "text", v: String(value) };
}

function sortKeys(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(sortKeys);
	if (value instanceof Uint8Array) return value;
	if (typeof value !== "object" || value === null) return value;
	const record = value as Record<string, unknown>;
	return Object.fromEntries(
		Object.keys(record)
			.sort(compareText)
			.map((key) => [key, sortKeys(record[key])]),
	);
}

function stableJson(value: unknown): string {
	return JSON.stringify(sortKeys(value));
}

function tableColumns(db: Database, table: string): ColumnRow[] {
	return db.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as ColumnRow[];
}

function primaryKeyColumns(db: Database, table: string): string[] {
	return tableColumns(db, table)
		.filter((column) => column.pk > 0)
		.sort((left, right) => left.pk - right.pk)
		.map((column) => column.name);
}

function tableNames(db: Database): string[] {
	const rows = db
		.prepare(
			"SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
		)
		.all() as NamedRow[];
	return rows.map((row) => row.name);
}

function supportsRowid(db: Database, table: string): boolean {
	const row = db
		.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name=?")
		.get(table) as { sql: string | null } | undefined;
	return !/WITHOUT\s+ROWID/i.test(row?.sql ?? "");
}

export function isShadowTable(db: Database, table: string): boolean {
	const virtual = db
		.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=? AND sql LIKE 'CREATE VIRTUAL TABLE%'")
		.get(table);
	if (virtual !== undefined) return false;
	const virtualTables = db
		.prepare("SELECT name FROM sqlite_master WHERE type='table' AND sql LIKE 'CREATE VIRTUAL TABLE%'")
		.all() as NamedRow[];
	return virtualTables.some((row) => table.startsWith(`${row.name}_`));
}

function primaryKeyValue(
	row: Record<string, unknown>,
	columns: readonly string[],
	rowid: number,
): string {
	if (columns.length === 0) return `rowid:${rowid}`;
	return columns
		.map((column) => `${column}=${stableJson(typedCell(row[column], ""))}`)
		.join("\u0000");
}

function floatBytesFromValue(value: unknown): Buffer | null {
	if (Buffer.isBuffer(value)) return value;
	if (typeof value !== "string") return null;
	const parsed: unknown = JSON.parse(value);
	if (!Array.isArray(parsed)) return null;
	const bytes = new Uint8Array(parsed.length * 4);
	const view = new DataView(bytes.buffer);
	for (let index = 0; index < parsed.length; index += 1) {
		const number = parsed[index];
		if (typeof number !== "number") throw new Error("向量包含非数值元素");
		view.setFloat32(index * 4, number, true);
	}
	return Buffer.from(bytes);
}

export function normalizedData(db: Database): string {
	const records: { key: string; line: string }[] = [];
	for (const table of tableNames(db)) {
		if (isShadowTable(db, table)) continue;
		const columns = tableColumns(db, table);
		const pk = primaryKeyColumns(db, table);
		const includeRowid = pk.length === 0 && supportsRowid(db, table);
		const rows = db
			.prepare(`SELECT ${includeRowid ? "rowid AS __export_rowid__, " : ""}* FROM ${quoteIdentifier(table)}`)
			.all() as Record<string, unknown>[];
		for (const row of rows) {
			const rowid = Number(row.__export_rowid__ ?? 0);
			const values = Object.fromEntries(
				columns.map((column) => [
					column.name,
					typedCell(row[column.name], column.type),
				]),
			);
			records.push({
				key: `${table}\u0000${primaryKeyValue(row, pk, rowid)}`,
				line: jsonLine({ table, key: primaryKeyValue(row, pk, rowid), values }),
			});
		}
	}
	records.sort((left, right) => compareText(left.key, right.key));
	return records.length === 0 ? "" : `${records.map((record) => record.line).join("\n")}\n`;
}

export function normalizedVectors(db: Database): string {
	const exists = db
		.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='chunk_vectors'")
		.get();
	if (exists === undefined) return "";
	const columns = tableColumns(db, "chunk_vectors");
	if (!columns.some((column) => column.name === "embedding")) {
		throw new Error("chunk_vectors 缺少 embedding 列");
	}
	const rows = db.prepare("SELECT chunk_id, story_id, node_id, embedding FROM chunk_vectors ORDER BY chunk_id").all() as Record<string, unknown>[];
	return rows
		.map((row) => {
			const bytes = floatBytesFromValue(row.embedding);
			if (bytes === null) throw new Error("无法规范化向量");
			return jsonLine({
				chunk_id: row.chunk_id,
				story_id: row.story_id,
				node_id: row.node_id,
				embedding_float32_le: bytes.toString("base64"),
			});
		})
		.join("\n");
}

export function normalizedFts(db: Database): string {
	const queries: [string, string][] = [
		["chunks_fts", "钟楼"],
		["chunks_fts", "旅人"],
		["chunks_fts_bigram", "钟楼"],
		["assistant_message_text", "线索"],
	];
	const lines: string[] = [];
	for (const [table, query] of queries) {
		const exists = db
			.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
			.get(table);
		if (exists === undefined) continue;
		const rows = db
			.prepare(`SELECT rowid, * FROM ${quoteIdentifier(table)} WHERE ${quoteIdentifier(table)} MATCH ? ORDER BY rowid`)
			.all(query) as Record<string, unknown>[];
		lines.push(jsonLine({ table, query, rows }));
	}
	return lines.join("\n");
}

export function normalizedStructure(db: Database): string {
	const userVersion = db.pragma("user_version", { simple: true });
	const rows = db
		.prepare(
			"SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND sql IS NOT NULL ORDER BY type, name",
		)
		.all() as SchemaRow[];
	const objects = rows
		.map((row) => ({
		type: row.type,
		name: row.name,
		table: row.tbl_name,
		sql: normalizeSql(row.sql ?? ""),
		columns: row.type === "table" ? tableColumns(db, row.name) : undefined,
		foreign_keys:
			row.type === "table"
				? db.prepare(`PRAGMA foreign_key_list(${quoteIdentifier(row.name)})`).all()
				: undefined,
	}));
	return stableJson({ user_version: userVersion, objects });
}

export function normalizedMedia(mediaDir: string | undefined): string {
	if (mediaDir === undefined || !existsSync(mediaDir)) return "";
	const entries: { path: string; sha256: string }[] = [];
	const visit = (directory: string): void => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const path = join(directory, entry.name);
			const stat = statSync(path);
			if (stat.isDirectory()) visit(path);
			else if (stat.isFile()) {
				entries.push({
					path: relative(mediaDir, path).replaceAll("\\", "/"),
					sha256: fileSha256(path),
				});
			}
		}
	};
	visit(mediaDir);
	entries.sort((left, right) => compareText(left.path, right.path));
	return entries.map((entry) => `${entry.path}\u0000${entry.sha256}\n`).join("");
}

export function exportNormalizedDatabase(
	db: Database,
	options: { readonly mediaDir?: string } = {},
): NormalizedExport {
	const data = normalizedData(db);
	const structure = normalizedStructure(db);
	const fts = normalizedFts(db);
	const vectors = normalizedVectors(db);
	const media = normalizedMedia(options.mediaDir);
	const sha256 = sha256Bytes(
		Buffer.from(
			stableJson({
				data: sha256Bytes(Buffer.from(data)),
				fts: sha256Bytes(Buffer.from(fts)),
				vectors: sha256Bytes(Buffer.from(vectors)),
				media: sha256Bytes(Buffer.from(media)),
			}),
		),
	);
	return { data, structure, fts, vectors, media, sha256 };
}
