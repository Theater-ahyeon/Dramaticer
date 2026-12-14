import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_CLASSIFICATION_URL = new URL(
	"./sqlite-table-classification.json",
	import.meta.url,
);

function loadClassificationFromFile(pathOrUrl) {
	if (!existsSync(pathOrUrl)) {
		throw new Error(`缺少 SQLite 表分类清单：${String(pathOrUrl)}`);
	}
	const parsed = JSON.parse(readFileSync(pathOrUrl, "utf8"));
	if (
		typeof parsed !== "object" ||
		parsed === null ||
		typeof parsed.SQLITE_TABLE_CLASSIFICATION !== "object" ||
		parsed.SQLITE_TABLE_CLASSIFICATION === null ||
		!Array.isArray(parsed.STORY_DOMAIN_FACT_TABLES) ||
		typeof parsed.STORY_PACK_FACT_FIELDS !== "object" ||
		parsed.STORY_PACK_FACT_FIELDS === null
	) {
		throw new Error(`SQLite 表分类清单格式无效：${String(pathOrUrl)}`);
	}
	return parsed;
}

const defaultClassification = loadClassificationFromFile(
	DEFAULT_CLASSIFICATION_URL,
);

export const SQLITE_TABLE_CLASSIFICATION = Object.freeze(
	defaultClassification.SQLITE_TABLE_CLASSIFICATION,
);
export const STORY_DOMAIN_FACT_TABLES = Object.freeze(
	defaultClassification.STORY_DOMAIN_FACT_TABLES,
);
export const STORY_PACK_FACT_FIELDS = Object.freeze(
	defaultClassification.STORY_PACK_FACT_FIELDS,
);

const CREATE_TABLE_PATTERN =
	/CREATE\s+(VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]?([A-Za-z_][A-Za-z0-9_]*)/gi;

export function collectSqliteTables(storeDir, legacyDir) {
	if (!existsSync(storeDir)) {
		throw new Error(`缺少存储目录：${storeDir}`);
	}
	const tables = new Map();
	const schemaPath = join(storeDir, "..", "storage", "schema.ts");
	const files = [
		...(existsSync(schemaPath) ? [schemaPath] : []),
		...readdirSync(storeDir)
			.filter((name) => /^migrations-(?:baseline|v)[^/]*\.ts$/.test(name))
			.map((name) => join(storeDir, name)),
		...(legacyDir !== undefined && existsSync(legacyDir)
			? readdirSync(legacyDir)
					.filter((name) => /^migrations.*\.ts$/.test(name))
					.map((name) => join(legacyDir, name))
			: []),
	];
	for (const path of files.sort()) {
		const text = readFileSync(path, "utf8");
		for (const match of text.matchAll(CREATE_TABLE_PATTERN)) {
			const table = match[2];
			if (table === undefined) continue;
			const locations = tables.get(table) ?? [];
			locations.push(path);
			tables.set(table, locations);
		}
	}
	return tables;
}

export function auditSqliteTableClassification(root, fail) {
	const classificationPath = join(
		root,
		"scripts",
		"sqlite-table-classification.json",
	);
	if (!existsSync(classificationPath)) {
		fail(
			"SQLITE_TABLE_CLASS",
			"缺少 SQLite 表分类清单 scripts/sqlite-table-classification.json",
		);
		return;
	}
	let loaded;
	try {
		loaded = loadClassificationFromFile(classificationPath);
	} catch (error) {
		fail(
			"SQLITE_TABLE_CLASS",
			`无法读取 SQLite 表分类清单：${error instanceof Error ? error.message : String(error)}`,
		);
		return;
	}
	const tableClass = loaded.SQLITE_TABLE_CLASSIFICATION;
	const storyFactTables = loaded.STORY_DOMAIN_FACT_TABLES;
	const storyPackFields = loaded.STORY_PACK_FACT_FIELDS;

	const storeDir = join(root, "packages", "core", "src", "store");
	if (!existsSync(storeDir)) {
		fail("SQLITE_TABLE_CLASS", "缺少存储目录 packages/core/src/store");
		return;
	}
	const legacyDir = join(root, "scripts", "legacy-v109");
	const tables = collectSqliteTables(storeDir, legacyDir);
	if (tables.size === 0) {
		fail(
			"SQLITE_TABLE_CLASS",
			"未在 storage/schema.ts、历史迁移或旧版迁移文件中发现任何 SQLite 表",
		);
		return;
	}
	for (const [table, locations] of tables) {
		const kind = tableClass[table];
		if (kind !== "fact" && kind !== "derived" && kind !== "diagnostic") {
			fail(
				"SQLITE_TABLE_CLASS",
				`未登记或分类无效的 SQLite 表 ${table}（${locations.join(", ")}）`,
			);
		}
	}
	for (const table of Object.keys(tableClass)) {
		if (!tables.has(table)) {
			fail("SQLITE_TABLE_CLASS", `分类清单包含不存在的 SQLite 表 ${table}`);
		}
	}

	const snapshotPath = join(storeDir, "story-pack-snapshot.ts");
	if (!existsSync(snapshotPath)) {
		fail(
			"SQLITE_TABLE_CLASS",
			"缺少故事包快照定义 packages/core/src/store/story-pack-snapshot.ts",
		);
		return;
	}
	if (storyFactTables.length === 0) {
		fail("SQLITE_TABLE_CLASS", "STORY_DOMAIN_FACT_TABLES 不能为空");
		return;
	}
	const snapshotSource = readFileSync(snapshotPath, "utf8");
	for (const table of storyFactTables) {
		if (!tables.has(table)) {
			fail("SQLITE_TABLE_CLASS", `故事域 fact 表 ${table} 不存在于迁移 DDL`);
		}
		if (tableClass[table] !== "fact") {
			fail("SQLITE_TABLE_CLASS", `故事域表 ${table} 必须分类为 fact`);
		}
		const field = storyPackFields[table];
		if (typeof field !== "string" || field.trim().length === 0) {
			fail("SQLITE_TABLE_CLASS", `故事域 fact 表 ${table} 缺少故事包字段映射`);
			continue;
		}
		if (!new RegExp(`\\b${field}\\s*\\??:`).test(snapshotSource)) {
			fail(
				"SQLITE_TABLE_CLASS",
				`StoryPackDbSnapshot 缺少故事域 fact 表 ${table} 的字段 ${field}`,
			);
		}
	}
}
