import {
	type JsonObject,
	type JsonValue,
	isJsonObject,
} from "@dramaticer/core";
import type { StChatDocument } from "../chat-jsonl.js";

/** 从 ST 对话（`sheets`/`hash_sheets`/`TavernDB_ACU_Data`/`TavernDB_ACU_IsolatedData`）静态提取出的单张表格。 */
export interface AcuExtractedTable {
	readonly id: string;
	readonly name: string;
	readonly headers: readonly string[];
	readonly rows: readonly (readonly string[])[];
}

export interface AcuRescueResult {
	readonly applicable: boolean;
	readonly tables: readonly AcuExtractedTable[];
	readonly ledgerPatch: JsonObject;
	readonly notes: readonly string[];
}

function readCellValues(
	chatMetadata: JsonValue,
	target: Map<string, string>,
	sheetNames: Map<string, string>,
): void {
	if (!isJsonObject(chatMetadata)) return;
	const sheets = chatMetadata.sheets;
	if (!Array.isArray(sheets)) return;
	for (const sheet of sheets) {
		if (!isJsonObject(sheet) || sheet.enable === false) continue;
		const sheetUid = typeof sheet.uid === "string" ? sheet.uid : null;
		const sheetName = typeof sheet.name === "string" ? sheet.name.trim() : "";
		if (sheetUid !== null && sheetName.length > 0) {
			sheetNames.set(sheetUid, sheetName);
		}
		const history = sheet.cellHistory;
		if (!Array.isArray(history)) continue;
		for (const cell of history) {
			if (!isJsonObject(cell)) continue;
			const uid = cell.uid;
			const data = cell.data;
			if (typeof uid !== "string" || !isJsonObject(data)) continue;
			const value = data.value;
			if (typeof value === "string" && value !== "") {
				target.set(uid, value);
			}
		}
	}
}

function readHashSheets(
	raw: JsonObject,
): ReadonlyMap<string, readonly (readonly string[])[]> | null {
	const hashes = raw.hash_sheets;
	if (!isJsonObject(hashes)) return null;
	const result = new Map<string, readonly (readonly string[])[]>();
	for (const [sheetId, value] of Object.entries(hashes)) {
		if (!Array.isArray(value)) continue;
		const rows: string[][] = [];
		for (const row of value) {
			if (!Array.isArray(row)) continue;
			rows.push(row.filter((uid): uid is string => typeof uid === "string"));
		}
		if (rows.length > 0) result.set(sheetId, rows);
	}
	return result.size > 0 ? result : null;
}

function normalizeCellText(value: JsonValue): string {
	if (typeof value === "string") return value;
	if (typeof value === "number" && Number.isFinite(value)) return String(value);
	if (typeof value === "boolean") return String(value);
	return "";
}

function collectSheetContents(
	value: JsonValue,
	target: Map<string, AcuExtractedTable>,
): boolean {
	if (Array.isArray(value)) {
		let found = false;
		for (const item of value) {
			if (collectSheetContents(item, target)) found = true;
		}
		return found;
	}
	if (!isJsonObject(value)) return false;
	const uid = value.uid;
	const content = value.content;
	if (typeof uid === "string" && Array.isArray(content)) {
		const rawRows: string[][] = [];
		for (const row of content) {
			if (!Array.isArray(row)) continue;
			const cells = row.map(normalizeCellText);
			if (cells.some((c) => c.trim().length > 0)) rawRows.push(cells);
		}
		if (rawRows.length > 0) {
			const name =
				typeof value.name === "string" && value.name.trim().length > 0
					? value.name.trim()
					: uid;
			const headers = rawRows[0] ?? [];
			const rows = rawRows.slice(1);
			target.set(uid, { id: uid, name, headers, rows });
			return true;
		}
		return false;
	}
	let found = false;
	for (const item of Object.values(value)) {
		if (collectSheetContents(item, target)) found = true;
	}
	return found;
}

function collectIndependentData(
	value: JsonValue,
	target: Map<string, AcuExtractedTable>,
): boolean {
	if (Array.isArray(value)) {
		let found = false;
		for (const item of value) {
			if (collectIndependentData(item, target)) found = true;
		}
		return found;
	}
	if (!isJsonObject(value)) return false;
	let found = false;
	if (
		value.independentData !== undefined &&
		collectSheetContents(value.independentData, target)
	) {
		found = true;
	}
	for (const [key, item] of Object.entries(value)) {
		if (key === "independentData") continue;
		if (collectIndependentData(item, target)) found = true;
	}
	return found;
}

function parseSqlInsertValues(valuesExpr: string): string[] {
	const result: string[] = [];
	let cur = "";
	let inQuote = false;
	for (let i = 0; i < valuesExpr.length; i += 1) {
		const ch = valuesExpr[i] as string;
		if (inQuote) {
			if (ch === "'" && valuesExpr[i + 1] === "'") {
				cur += "'";
				i += 1;
			} else if (ch === "'") {
				inQuote = false;
			} else {
				cur += ch;
			}
			continue;
		}
		if (ch === "'") {
			inQuote = true;
			continue;
		}
		if (ch === ",") {
			result.push(cur.trim());
			cur = "";
			continue;
		}
		cur += ch;
	}
	if (cur.trim().length > 0 || result.length > 0) {
		result.push(cur.trim());
	}
	return result.map((item) => (item.toUpperCase() === "NULL" ? "" : item));
}

function collectStaticSqlRows(
	value: JsonValue,
	tables: Map<string, { headers: string[]; rows: string[][] }>,
): boolean {
	if (Array.isArray(value)) {
		let found = false;
		for (const item of value) {
			if (collectStaticSqlRows(item, tables)) found = true;
		}
		return found;
	}
	if (!isJsonObject(value)) return false;
	let found = false;
	const kind = value.kind;
	if (
		(kind === "sql_sheet_batch" || kind === "sql_batch") &&
		Array.isArray(value.statements)
	) {
		const paramsList = Array.isArray(value.params) ? value.params : [];
		for (const [idx, rawStmt] of value.statements.entries()) {
			if (typeof rawStmt !== "string") continue;
			const match =
				/INSERT(?:\s+OR\s+\w+)?\s+INTO\s+[`"]?([A-Za-z_]\w*)[`"]?\s*\(([^)]+)\)\s*VALUES\s*\(([\s\S]+?)\)\s*;?$/i.exec(
					rawStmt.trim(),
				);
			if (!match) continue;
			const tableName = match[1] as string;
			const cols = (match[2] as string)
				.split(",")
				.map((c) => c.trim().replace(/^[`"]|[`"]$/g, ""))
				.filter((c) => c.length > 0);
			const rawVals = parseSqlInsertValues(match[3] as string);
			const boundParams = Array.isArray(paramsList[idx])
				? (paramsList[idx] as JsonValue[])
				: [];
			let paramCursor = 0;
			const resolved = rawVals.map((cell) => {
				if (cell === "?") {
					const bound = boundParams[paramCursor++];
					return bound === undefined || bound === null
						? ""
						: normalizeCellText(bound);
				}
				return cell;
			});
			const bucket = tables.get(tableName) ?? { headers: cols, rows: [] };
			bucket.rows.push(resolved);
			tables.set(tableName, bucket);
			found = true;
		}
	}
	for (const item of Object.values(value)) {
		if (collectStaticSqlRows(item, tables)) found = true;
	}
	return found;
}

/**
 * 纯静态提取 ST 对话中的 ACU 记忆表格（`hash_sheets`、`TavernDB_ACU_Data`、`TavernDB_ACU_IsolatedData`），
 * 零外部 SQL 执行，产出可安全落入初始台账与导入笔记的结构化摘要。
 */
export function extractAcuMemoryFromChat(
	document: StChatDocument,
): AcuRescueResult {
	const cellValues = new Map<string, string>();
	const sheetNames = new Map<string, string>();
	readCellValues(document.header.chatMetadata, cellValues, sheetNames);

	let latestHashSheets: ReadonlyMap<
		string,
		readonly (readonly string[])[]
	> | null = null;
	const fullTables = new Map<string, AcuExtractedTable>();
	const sqlTables = new Map<string, { headers: string[]; rows: string[][] }>();

	for (const message of document.messages) {
		const hashes = readHashSheets(message.raw);
		if (hashes !== null) latestHashSheets = hashes;
		if (message.raw.TavernDB_ACU_Data !== undefined) {
			collectSheetContents(message.raw.TavernDB_ACU_Data, fullTables);
		}
		if (message.raw.TavernDB_ACU_IsolatedData !== undefined) {
			collectIndependentData(message.raw.TavernDB_ACU_IsolatedData, fullTables);
			collectStaticSqlRows(message.raw.TavernDB_ACU_IsolatedData, sqlTables);
		}
	}

	const mergedTables = new Map<string, AcuExtractedTable>();
	if (latestHashSheets !== null) {
		for (const [sheetId, uidRows] of latestHashSheets.entries()) {
			const resolvedRows = uidRows
				.map((row) => row.map((uid) => cellValues.get(uid) ?? ""))
				.filter((row) => row.some((c) => c.trim().length > 0));
			if (resolvedRows.length === 0) continue;
			mergedTables.set(sheetId, {
				id: sheetId,
				name: sheetNames.get(sheetId) ?? sheetId,
				headers: resolvedRows[0] ?? [],
				rows: resolvedRows.slice(1),
			});
		}
	}
	for (const [id, table] of fullTables.entries()) {
		mergedTables.set(id, table);
	}
	for (const [name, sqlTable] of sqlTables.entries()) {
		mergedTables.set(`sql:${name}`, {
			id: `sql:${name}`,
			name,
			headers: sqlTable.headers,
			rows: sqlTable.rows,
		});
	}

	const tables = [...mergedTables.values()];
	if (tables.length === 0) {
		return { applicable: false, tables: [], ledgerPatch: {}, notes: [] };
	}

	const ledgerPatch: JsonObject = {};
	const notes: string[] = [];
	for (const table of tables) {
		const rowObjects: JsonValue[] = table.rows.map((row) => {
			const obj: JsonObject = {};
			for (let i = 0; i < Math.max(table.headers.length, row.length); i += 1) {
				const colName = table.headers[i]?.trim() || `col_${i + 1}`;
				obj[colName] = row[i] ?? "";
			}
			return obj;
		});
		ledgerPatch[table.name] = rowObjects;
		notes.push(`ACU 表格「${table.name}」：${table.rows.length} 行`);
	}

	return { applicable: true, tables, ledgerPatch, notes };
}
