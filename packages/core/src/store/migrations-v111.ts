import type { Migration } from "./migrations-v2.js";

/**
 * v111：outbox 死信状态。投递超过上限的事件不再无限重试，
 * 保留最后一次错误便于排查与人工重放。
 * 新库走 BASELINE_DDL 时不会执行增量迁移，所以同一批语句也进了
 * `TENANT_OUTBOX_DEAD_LETTER_STATEMENTS` 供基线使用。
 */
export const TENANT_OUTBOX_DEAD_LETTER_STATEMENTS: readonly string[] = [
	"ALTER TABLE outbox_events ADD COLUMN dead_lettered_at TEXT",
	"ALTER TABLE outbox_events ADD COLUMN last_error TEXT",
	"CREATE INDEX IF NOT EXISTS idx_outbox_events_dead_letter ON outbox_events(dead_lettered_at)",
];

export const MIGRATIONS_V111: readonly Migration[] = [
	{
		version: 111,
		description: "outbox 事件增加死信时间与最后错误",
		statements: [...TENANT_OUTBOX_DEAD_LETTER_STATEMENTS],
	},
];
