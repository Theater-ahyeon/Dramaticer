import type { Migration } from "./migrations-v2.js";

/**
 * v112：故事与对象存储引用的关联表。`object_refs` 按内容哈希去重，
 * 一个对象可以被多个故事复用，因此关联单独成表。
 * 新库走基线建表，同一批语句也进了 `TENANT_STORY_ASSET_STATEMENTS`。
 */
export const TENANT_STORY_ASSET_STATEMENTS: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS story_assets (
		story_id TEXT NOT NULL REFERENCES stories(id),
		object_ref_id TEXT NOT NULL REFERENCES object_refs(id),
		created_at TEXT NOT NULL,
		PRIMARY KEY (story_id, object_ref_id)
	) STRICT`,
	"CREATE INDEX IF NOT EXISTS idx_story_assets_object ON story_assets(object_ref_id)",
];

export const MIGRATIONS_V112: readonly Migration[] = [
	{
		version: 112,
		description: "故事与对象存储引用的关联表",
		statements: [...TENANT_STORY_ASSET_STATEMENTS],
	},
];
