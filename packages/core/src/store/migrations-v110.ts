import type { Migration } from "./migrations-v2.js";

/**
 * 终态数据面的宿主级表：租户元数据、对象存储引用、可靠 outbox 与故事审计。
 * 与既有叙事表一样全部使用 STRICT；审计/outbox 只追加，
 * 仅受 ADR-0179 的 `story_purge_guard` 整本删除例外。
 */
export const TENANT_PLATFORM_BASELINE_STATEMENTS: readonly string[] = [
	`CREATE TABLE IF NOT EXISTS tenant_meta (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL
	) STRICT`,
	`CREATE TABLE IF NOT EXISTS object_refs (
		id TEXT PRIMARY KEY,
		sha256 TEXT NOT NULL UNIQUE,
		size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
		mime TEXT NOT NULL,
		storage_key TEXT NOT NULL,
		encryption_key_id TEXT,
		created_at TEXT NOT NULL
	) STRICT`,
	"CREATE INDEX IF NOT EXISTS idx_object_refs_created_at ON object_refs(created_at)",
	`CREATE TABLE IF NOT EXISTS outbox_events (
		id TEXT PRIMARY KEY,
		kind TEXT NOT NULL CHECK (kind IN ('usage', 'sync', 'audit', 'webhook')),
		payload TEXT NOT NULL,
		idempotency_key TEXT NOT NULL,
		attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
		next_attempt_at TEXT,
		created_at TEXT NOT NULL,
		delivered_at TEXT
	) STRICT`,
	"CREATE UNIQUE INDEX IF NOT EXISTS idx_outbox_events_idempotency ON outbox_events(idempotency_key)",
	"CREATE INDEX IF NOT EXISTS idx_outbox_events_pending ON outbox_events(delivered_at, next_attempt_at)",
	`CREATE TABLE IF NOT EXISTS story_audit (
		id TEXT PRIMARY KEY,
		story_id TEXT NOT NULL REFERENCES stories(id),
		actor TEXT NOT NULL,
		action TEXT NOT NULL,
		target TEXT,
		before_hash TEXT,
		after_hash TEXT,
		request_id TEXT,
		created_at TEXT NOT NULL
	) STRICT`,
	"CREATE INDEX IF NOT EXISTS idx_story_audit_story_time ON story_audit(story_id, created_at)",
	`CREATE TRIGGER IF NOT EXISTS story_audit_immutable
	BEFORE UPDATE ON story_audit
	BEGIN
		SELECT RAISE(ABORT, '故事审计只追加，不能修改');
	END`,
	`CREATE TRIGGER IF NOT EXISTS story_audit_no_delete
	BEFORE DELETE ON story_audit
	WHEN NOT EXISTS (SELECT 1 FROM story_purge_guard WHERE story_id = old.story_id)
	BEGIN
		SELECT RAISE(ABORT, '故事审计只追加，不能删除');
	END`,
];

/** v110：终态数据面的宿主级表。 */
export const MIGRATIONS_V110: readonly Migration[] = [
	{
		version: 110,
		description:
			"终态数据面宿主表：tenant_meta、对象存储引用、可靠 outbox 与故事审计",
		statements: [...TENANT_PLATFORM_BASELINE_STATEMENTS],
	},
];
