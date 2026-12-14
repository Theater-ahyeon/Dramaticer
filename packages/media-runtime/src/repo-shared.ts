import { type SqliteExtensionPort, serializeJsonValue } from "@dramaticer/core";

export function assertNonEmptyText(value: string, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 不能为空`);
	}
	return value.trim();
}

export function storyExists(db: SqliteExtensionPort, storyId: string): boolean {
	const row = db
		.prepare("SELECT 1 AS present FROM stories WHERE id = ?")
		.get(storyId) as { readonly present: number } | undefined;
	return row !== undefined;
}

export function requireStoryExists(
	db: SqliteExtensionPort,
	storyId: string,
	label = "故事",
): void {
	assertNonEmptyText(storyId, `${label} id`);
	if (!storyExists(db, storyId)) {
		throw new Error(`故事不存在：${storyId}`);
	}
}

export function readSqliteBoolean(value: number, label: string): boolean {
	if (value !== 0 && value !== 1) {
		throw new Error(`${label} 的布尔列取值不合法：${value}`);
	}
	return value === 1;
}

export function serializeJson(value: unknown, path: string): string {
	return serializeJsonValue(value, path);
}
