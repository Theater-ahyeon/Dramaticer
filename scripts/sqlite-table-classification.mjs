import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const classification = JSON.parse(
	readFileSync(new URL("./sqlite-table-classification.json", import.meta.url), "utf8"),
);

export const SQLITE_TABLE_CLASSIFICATION = Object.freeze(
	classification.SQLITE_TABLE_CLASSIFICATION,
);
export const STORY_DOMAIN_FACT_TABLES = Object.freeze(
	classification.STORY_DOMAIN_FACT_TABLES,
);
export const STORY_PACK_FACT_FIELDS = Object.freeze(
	classification.STORY_PACK_FACT_FIELDS,
);

const CREATE_TABLE_PATTERN =
	/CREATE\s+(VIRTUAL\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"]?([A-Za-z_][A-Za-z0-9_]*)/gi;

export function collectSqliteTables(storeDir) {
	const tables = new Map();
	for (const name of readdirSync(storeDir).sort()) {
		if (!/^migrations-(?:baseline|v)[^/]*\.ts$/.test(name)) continue;
		const text = readFileSync(join(storeDir, name), "utf8");
		for (const match of text.matchAll(CREATE_TABLE_PATTERN)) {
			const table = match[2];
			if (table === undefined) continue;
			const locations = tables.get(table) ?? [];
			locations.push(name);
			tables.set(table, locations);
		}
	}
	return tables;
}

export function auditSqliteTableClassification(root, fail) {
	const storeDir = join(root, "packages", "core", "src", "store");
	const tables = collectSqliteTables(storeDir);
	for (const [table, locations] of tables) {
		const kind = SQLITE_TABLE_CLASSIFICATION[table];
		if (kind !== "fact" && kind !== "derived" && kind !== "diagnostic") {
			fail(
				"SQLITE_TABLE_CLASS",
				`未登记或分类无效的 SQLite 表 ${table}（${locations.join(", ")}）`,
			);
		}
	}
	for (const table of Object.keys(SQLITE_TABLE_CLASSIFICATION)) {
		if (!tables.has(table)) {
			fail("SQLITE_TABLE_CLASS", `分类清单包含不存在的 SQLite 表 ${table}`);
		}
	}

	const snapshotPath = join(
		root,
		"packages",
		"core",
		"src",
		"store",
		"story-pack-snapshot.ts",
	);
	const snapshotSource = readFileSync(snapshotPath, "utf8");
	for (const table of STORY_DOMAIN_FACT_TABLES) {
		if (SQLITE_TABLE_CLASSIFICATION[table] !== "fact") {
			fail("SQLITE_TABLE_CLASS", `故事域表 ${table} 必须分类为 fact`);
		}
		const field = STORY_PACK_FACT_FIELDS[table];
		if (typeof field !== "string") {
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
