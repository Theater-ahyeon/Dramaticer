import { randomUUID } from "node:crypto";
import {
	constants,
	copyFileSync,
	existsSync,
	linkSync,
	mkdirSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
	unlinkSync,
} from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
	sep,
} from "node:path";
import { backfillMissingChunks } from "../../packages/core/src/storage/chunk-backfill.js";
import { CoreDb } from "../../packages/core/src/storage/core-db.js";
import { buildSchemaStatements } from "../../packages/core/src/storage/schema.js";
import {
	openSqliteDatabase,
	tryLoadSqliteVec,
} from "../../packages/core/src/store/sqlite-driver.js";
import { applyMigrations, buildMigrations } from "./migrations.js";
import {
	exportNormalizedDatabase,
	fileSha256,
	isShadowTable,
} from "./normalized-export.js";

type Database = ReturnType<typeof openSqliteDatabase>;

export interface MigrateLegacyOptions {
	readonly embeddingDimensions?: number;
	readonly mediaDir?: string;
	readonly sourceMediaDir?: string;
}

export interface MigrateLegacyResult {
	readonly schemaVersion: number;
	readonly normalizedSha256: string;
	readonly sourceSha256: string;
}

interface NamedRow {
	readonly name: string;
}

interface ColumnRow {
	readonly name: string;
	readonly type: string;
}

function quoteIdentifier(name: string): string {
	return `"${name.replaceAll('"', '""')}"`;
}

function listTables(db: Database): string[] {
	const rows = db
		.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
		.all() as NamedRow[];
	return rows.map((row) => row.name);
}

function columnRows(db: Database, table: string): ColumnRow[] {
	return db.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all() as ColumnRow[];
}

function sameFile(left: string, right: string): boolean {
	if (!existsSync(left) || !existsSync(right)) return isSamePath(left, right);
	const leftStat = statSync(left);
	const rightStat = statSync(right);
	return (
		isSamePath(left, right) ||
		(leftStat.dev === rightStat.dev && leftStat.ino === rightStat.ino)
	);
}

function canonicalPath(path: string): string {
	let current = resolve(path);
	const suffix: string[] = [];
	while (!existsSync(current)) {
		const parent = dirname(current);
		if (parent === current) break;
		suffix.unshift(basename(current));
		current = parent;
	}
	const resolved = existsSync(current) ? realpathSync(current) : current;
	const canonical = suffix.length > 0 ? join(resolved, ...suffix) : resolved;
	return process.platform === "win32" ? canonical.toLowerCase() : canonical;
}

function isSamePath(left: string, right: string): boolean {
	return canonicalPath(left) === canonicalPath(right);
}

function isPathWithin(path: string, directory: string): boolean {
	const value = relative(canonicalPath(directory), canonicalPath(path));
	return value === "" || (!isAbsolute(value) && value !== ".." && !value.startsWith(`..${sep}`));
}

function resolveSourceMediaDir(
	input: string,
	explicitSourceMediaDir: string | undefined,
): string | null {
	if (explicitSourceMediaDir !== undefined) {
		if (explicitSourceMediaDir.trim().length === 0) {
			throw new Error("源媒体目录不能为空");
		}
		const source = resolve(explicitSourceMediaDir);
		if (!existsSync(source)) throw new Error(`源媒体目录不存在：${source}`);
		if (!statSync(source).isDirectory()) {
			throw new Error(`源媒体路径必须是目录：${source}`);
		}
		return source;
	}

	const inputDirectory = dirname(resolve(input));
	const images = join(inputDirectory, "images");
	const media = join(inputDirectory, "media");
	const hasImages = existsSync(images);
	const hasMedia = existsSync(media);
	if (hasImages && hasMedia) {
		throw new Error("检测到 images 与 media 两个媒体目录，请显式指定 --source-media-dir");
	}
	if (!hasImages && !hasMedia) return null;
	const source = hasImages ? images : media;
	if (!statSync(source).isDirectory()) {
		throw new Error(`源媒体路径必须是目录：${source}`);
	}
	return source;
}

function assertInput(input: string, output: string): void {
	if (!existsSync(input)) throw new Error(`输入数据库不存在：${input}`);
	if (!statSync(input).isFile()) throw new Error(`输入路径必须是文件：${input}`);
	if (sameFile(input, output)) throw new Error("输出必须是与输入不同的新文件");
	if (existsSync(output)) throw new Error(`输出文件已存在：${output}`);
}

function copyRows(
	source: Database,
	target: Database,
	table: string,
	sourceTables: readonly string[],
	targetVec0: boolean,
	sourceVec0: boolean,
): void {
	if (!sourceTables.includes(table)) {
		if (table === "story_payloads") return;
		throw new Error(`旧库缺少目标表 ${table}`);
	}
	const sourceColumns = columnRows(source, table);
	const targetColumns = columnRows(target, table);
	if (targetColumns.some((column) => !sourceColumns.some((previous) => previous.name === column.name))) {
		throw new Error(`表 ${table} 包含无法从旧库获得的非默认列`);
	}
	const names = targetColumns.map((column) => column.name);
	const hasPrimaryKey = targetColumns.some((column) => column.name === "rowid") || target.prepare(`PRAGMA table_info(${quoteIdentifier(table)})`).all().some((column) => (column as ColumnRow & { pk: number }).pk > 0);
	const includeRowid = table !== "chunk_vectors" && table !== "sqlite_sequence" && !hasPrimaryKey;
	const selectColumns = names.map((name) => quoteIdentifier(name)).join(", ");
	const insertColumns = includeRowid ? `rowid, ${selectColumns}` : selectColumns;
	const placeholders = names.map(() => "?").join(", ");
	const rowSelect = includeRowid ? `rowid AS __migration_rowid__, ${selectColumns}` : selectColumns;
	const rows = source.prepare(`SELECT ${rowSelect} FROM ${quoteIdentifier(table)}`).all() as Record<string, unknown>[];
	const insertSql = `INSERT INTO ${quoteIdentifier(table)} (${insertColumns}) VALUES (${includeRowid ? "?, " : ""}${placeholders})`;
	const insert = target.prepare(insertSql);
	const updateSequence = table === "sqlite_sequence"
		? target.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = ?")
		: undefined;
	for (const row of rows) {
		const values = names.map((name) => row[name]);
		if (includeRowid) values.unshift(row.__migration_rowid__);
		if (updateSequence !== undefined) {
			const updated = updateSequence.run(values[1], values[0]);
			if (updated.changes > 0) continue;
		}
		if (table === "chunk_vectors" && targetVec0) {
			values[names.indexOf("chunk_id")] = BigInt(String(values[names.indexOf("chunk_id")]));
		}
		if (table === "chunk_vectors" && targetVec0 !== sourceVec0) {
			const index = names.indexOf("embedding");
			const value = values[index];
			if (targetVec0 && Buffer.isBuffer(value)) {
				const floats: number[] = [];
				for (let offset = 0; offset < value.length; offset += 4) {
					floats.push(value.readFloatLE(offset));
				}
				values[index] = JSON.stringify(floats);
			} else if (!targetVec0 && typeof value === "string") {
				const parsed: unknown = JSON.parse(value);
				if (!Array.isArray(parsed)) throw new Error("旧库向量格式无效");
				const bytes = Buffer.alloc(parsed.length * 4);
				for (let floatIndex = 0; floatIndex < parsed.length; floatIndex += 1) {
					const float = parsed[floatIndex];
					if (typeof float !== "number") throw new Error("旧库向量包含非数值元素");
					bytes.writeFloatLE(float, floatIndex * 4);
				}
				values[index] = bytes;
			}
		}
		insert.run(...values);
	}
}

function assertVectorDimensions(
	db: Database,
	embeddingDimensions: number,
): void {
	const table = db
		.prepare("SELECT sql FROM sqlite_master WHERE name='chunk_vectors'")
		.get() as { sql: string } | undefined;
	if (table === undefined) throw new Error("旧库缺少 chunk_vectors");
	const vec0 = /embedding\s+float\[(\d+)\]/i.exec(table.sql);
	if (vec0 !== null) {
		if (Number(vec0[1]) !== embeddingDimensions) {
			throw new Error(
				`旧库向量维度 ${Number(vec0[1])} 与配置 ${embeddingDimensions} 不一致`,
			);
		}
		return;
	}
	const rows = db.prepare("SELECT embedding FROM chunk_vectors").all() as {
		embedding: unknown;
	}[];
	for (const row of rows) {
		if (
			!(row.embedding instanceof Uint8Array) ||
			row.embedding.byteLength !== embeddingDimensions * 4
		) {
			throw new Error(
				`旧库 Float32 向量长度与配置维度 ${embeddingDimensions} 不一致`,
			);
		}
	}
}

function rebuildV1(
	legacyPath: string,
	targetPath: string,
	embeddingDimensions: number,
): void {
	const source = openSqliteDatabase(legacyPath, { readonly: true });
	let target: Database | undefined;
	try {
		tryLoadSqliteVec(source);
		const sourceVec0 = source
			.prepare("SELECT sql FROM sqlite_master WHERE name='chunk_vectors'")
			.get() as { sql: string } | undefined;
		if (sourceVec0 === undefined) throw new Error("旧库缺少 chunk_vectors");
		const sourceUsesVec0 = /USING\s+vec0/i.test(sourceVec0.sql);
		const database = openSqliteDatabase(targetPath);
		target = database;
		const targetVec0 = tryLoadSqliteVec(database);
		database.pragma("foreign_keys = OFF");
		database.pragma("auto_vacuum = INCREMENTAL");
		const statements = buildSchemaStatements({ vec0Available: targetVec0, embeddingDimensions });
		const tables = statements.filter((statement) => /^CREATE\s+(VIRTUAL\s+)?TABLE\b/i.test(statement));
		const remainder = statements.filter((statement) => !tables.includes(statement));
		const sourceTables = listTables(source);
		database.transaction(() => {
			for (const statement of tables) database.exec(statement);
			const initialTargetTables = listTables(database);
			const extensionTables = source
				.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY name")
				.all() as { name: string; sql: string }[];
			for (const table of extensionTables) {
				if (!initialTargetTables.includes(table.name) && !isShadowTable(source, table.name)) {
					database.exec(table.sql);
				}
			}
			const targetTables = listTables(database);
			for (const table of targetTables) {
				if (!isShadowTable(database, table)) {
					copyRows(source, database, table, sourceTables, targetVec0, sourceUsesVec0);
				}
			}
			for (const table of sourceTables) {
				if (!targetTables.includes(table) && !table.startsWith("sqlite_")) {
					throw new Error(`目标结构缺少旧表 ${table}`);
				}
			}
			for (const statement of remainder) database.exec(statement);
			const coreTables = new Set(initialTargetTables);
			for (const object of source
				.prepare("SELECT tbl_name, sql FROM sqlite_master WHERE type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type, name")
				.all() as { tbl_name: string; sql: string }[]) {
				if (!coreTables.has(object.tbl_name)) database.exec(object.sql);
			}
			database.pragma("user_version = 1");
		})();
		database.pragma("foreign_keys = ON");
		const violations = database.pragma("foreign_key_check") as unknown[];
		if (violations.length > 0) throw new Error("迁移后外键校验失败");
		const integrity = database.pragma("integrity_check", { simple: true });
		if (integrity !== "ok") throw new Error(`迁移后完整性校验失败：${String(integrity)}`);
	} finally {
		target?.close();
		source.close();
	}
}

function removeTemporary(path: string): void {
	for (const suffix of ["", "-wal", "-shm", "-journal"]) {
		rmSync(`${path}${suffix}`, { force: true, maxRetries: 5, retryDelay: 50 });
	}
}

/**
 * 显式递归解引用复制媒体目录，避免 Node 22 下 `cpSync(..., { dereference: true })`
 * 在 Linux 上保留目录符号链接的回归缺陷（nodejs/node#59168）。
 */
function copyDereferencedDirectory(
	sourceDir: string,
	targetDir: string,
	ancestors: ReadonlySet<string> = new Set(),
): void {
	const realSource = realpathSync(sourceDir);
	if (ancestors.has(realSource)) {
		throw new Error(`媒体目录存在符号链接循环：${sourceDir}`);
	}
	const nextAncestors = new Set(ancestors);
	nextAncestors.add(realSource);
	mkdirSync(targetDir, { recursive: true });
	for (const name of readdirSync(sourceDir)) {
		const srcPath = join(sourceDir, name);
		const dstPath = join(targetDir, name);
		const st = statSync(srcPath);
		if (st.isDirectory()) {
			copyDereferencedDirectory(srcPath, dstPath, nextAncestors);
		} else if (st.isFile()) {
			copyFileSync(srcPath, dstPath, constants.COPYFILE_EXCL);
		} else {
			throw new Error(`媒体目录包含不支持的条目类型：${srcPath}`);
		}
	}
}

export function migrateLegacyDatabase(
	input: string,
	output: string,
	options: MigrateLegacyOptions = {},
): MigrateLegacyResult {
	assertInput(input, output);
	const sourceSha256 = fileSha256(input);
	const embeddingDimensions = options.embeddingDimensions ?? 1024;
	if (!Number.isInteger(embeddingDimensions) || embeddingDimensions < 1) {
		throw new Error("embeddingDimensions 必须是正整数");
	}
	const directory = dirname(resolve(output));
	const token = `${process.pid}-${randomUUID()}`;
	const legacyPath = join(directory, `.${token}-legacy.sqlite`);
	const targetPath = join(directory, `.${token}-target.sqlite`);
	const sourceMediaDir = resolveSourceMediaDir(input, options.sourceMediaDir);
	if (options.mediaDir !== undefined && options.mediaDir.trim().length === 0) {
		throw new Error("输出媒体目录不能为空");
	}
	const targetMediaDir = options.mediaDir === undefined ? join(directory, "images") : resolve(options.mediaDir);
	const hasSourceMedia = sourceMediaDir !== null;
	const outputPath = resolve(output);
	if (isSamePath(join(directory, "images"), outputPath) || isPathWithin(outputPath, targetMediaDir)) {
		throw new Error("输出数据库不能与输出媒体目录同路径或位于其内");
	}
	if (sourceMediaDir !== null && isPathWithin(outputPath, sourceMediaDir)) {
		throw new Error("输出数据库不能位于源媒体目录内");
	}
	let mediaAlreadyInPlace = false;
	if (sourceMediaDir !== null) {
		if (isSamePath(targetMediaDir, sourceMediaDir)) {
			mediaAlreadyInPlace = true;
		} else {
			if (isPathWithin(targetMediaDir, sourceMediaDir)) {
				throw new Error("目标媒体目录不能位于源媒体目录内，请换到空目录");
			}
			if (existsSync(targetMediaDir)) {
				throw new Error(`输出媒体目录已存在：${targetMediaDir}`);
			}
		}
	}
	mkdirSync(directory, { recursive: true });
	let moved = false;
	let mediaCreated = false;
	try {
		const sourceSnapshot = openSqliteDatabase(input, { readonly: true });
		try {
			sourceSnapshot.exec(`VACUUM INTO '${legacyPath.replaceAll("'", "''")}'`);
		} finally {
			sourceSnapshot.close();
		}
		const legacy = openSqliteDatabase(legacyPath);
		try {
			const version = Number(legacy.pragma("user_version", { simple: true }) ?? 0);
			if (version < 1 || version > 109) {
				throw new Error(`输入 schema 版本必须是 1–109，实际为 ${version}`);
			}
			const vec0Available = tryLoadSqliteVec(legacy);
			applyMigrations(
				legacy,
				buildMigrations(embeddingDimensions, { vec0Available }),
			);
			assertVectorDimensions(legacy, embeddingDimensions);
			if (legacy.pragma("integrity_check", { simple: true }) !== "ok") {
				throw new Error("旧库迁移链完整性校验失败");
			}
		} finally {
			legacy.close();
		}
		rebuildV1(legacyPath, targetPath, embeddingDimensions);
		const backfillDb = openSqliteDatabase(targetPath);
		try {
			const coreDb = CoreDb.fromDatabase(backfillDb, targetPath, { embeddingDimensions });
			backfillMissingChunks(backfillDb, (node) => coreDb.repositorySlots.nodes.indexNodeChunks(node));
		} finally {
			backfillDb.close();
		}
		if (hasSourceMedia && !mediaAlreadyInPlace) {
			mkdirSync(targetMediaDir);
			mediaCreated = true;
			copyDereferencedDirectory(sourceMediaDir, targetMediaDir);
		}
		const verification = openSqliteDatabase(targetPath, { readonly: true });
		try {
			tryLoadSqliteVec(verification);
			if (verification.pragma("user_version", { simple: true }) !== 1) {
				throw new Error("输出 schema 版本不是 1");
			}
		} finally {
			verification.close();
		}
		const exported = openSqliteDatabase(targetPath, { readonly: true });
		let normalizedSha256: string;
		try {
			tryLoadSqliteVec(exported);
			normalizedSha256 = exportNormalizedDatabase(exported, {
				mediaDir: hasSourceMedia ? targetMediaDir : undefined,
			}).sha256;
		} finally {
			exported.close();
		}
		if (fileSha256(input) !== sourceSha256) throw new Error("源数据库在迁移过程中发生变化");
		linkSync(targetPath, output);
		try {
			unlinkSync(targetPath);
		} catch (error) {
			rmSync(output, { force: true });
			throw error;
		}
		moved = true;
		return { schemaVersion: 1, normalizedSha256, sourceSha256 };
	} finally {
		removeTemporary(legacyPath);
		if (!moved) {
			removeTemporary(targetPath);
			if (mediaCreated) {
				rmSync(targetMediaDir, {
					recursive: true,
					force: true,
					maxRetries: 5,
					retryDelay: 50,
				});
			}
		}
	}
}
