import { randomUUID } from "node:crypto";
import type { SqliteExtensionPort } from "../domain/ports.js";

/** 可靠 outbox 的事件类型；与 v110 表上的 CHECK 约束保持一致。 */
export type OutboxEventKind = "usage" | "sync" | "audit" | "webhook";

export interface OutboxEvent {
	readonly id: string;
	readonly kind: OutboxEventKind;
	readonly payload: string;
	readonly idempotencyKey: string;
	readonly attempts: number;
	readonly nextAttemptAt: string | null;
	readonly createdAt: string;
	readonly deliveredAt: string | null;
	readonly deadLetteredAt: string | null;
	readonly lastError: string | null;
}

export interface ObjectRef {
	readonly id: string;
	readonly sha256: string;
	readonly sizeBytes: number;
	readonly mime: string;
	readonly storageKey: string;
	readonly encryptionKeyId: string | null;
	readonly createdAt: string;
}

export interface StoryAuditEntry {
	readonly id: string;
	readonly storyId: string;
	readonly actor: string;
	readonly action: string;
	readonly target: string | null;
	readonly beforeHash: string | null;
	readonly afterHash: string | null;
	readonly requestId: string | null;
	readonly createdAt: string;
}

/** 故事与对象引用的关联；`attachedAt` 是挂到故事上的时间。 */
export interface StoryAssetRecord {
	readonly objectRefId: string;
	readonly sha256: string;
	readonly sizeBytes: number;
	readonly mime: string;
	readonly storageKey: string;
	readonly encryptionKeyId: string | null;
	readonly createdAt: string;
	readonly attachedAt: string;
}

function asString(value: unknown, label: string): string {
	if (typeof value !== "string") {
		throw new Error(`${label} 必须是字符串`);
	}
	return value;
}

function asNullableString(value: unknown, label: string): string | null {
	if (value === null || value === undefined) return null;
	return asString(value, label);
}

function asNumber(value: unknown, label: string): number {
	if (typeof value !== "number" || !Number.isFinite(value)) {
		throw new Error(`${label} 必须是有限数字`);
	}
	return value;
}

function mapOutboxEvent(row: unknown): OutboxEvent {
	if (typeof row !== "object" || row === null) {
		throw new Error("outbox 行不是对象");
	}
	const record = row as Record<string, unknown>;
	return {
		id: asString(record.id, "outbox.id"),
		kind: asString(record.kind, "outbox.kind") as OutboxEventKind,
		payload: asString(record.payload, "outbox.payload"),
		idempotencyKey: asString(record.idempotency_key, "outbox.idempotency_key"),
		attempts: asNumber(record.attempts, "outbox.attempts"),
		nextAttemptAt: asNullableString(
			record.next_attempt_at,
			"outbox.next_attempt_at",
		),
		createdAt: asString(record.created_at, "outbox.created_at"),
		deliveredAt: asNullableString(record.delivered_at, "outbox.delivered_at"),
		deadLetteredAt: asNullableString(
			record.dead_lettered_at,
			"outbox.dead_lettered_at",
		),
		lastError: asNullableString(record.last_error, "outbox.last_error"),
	};
}

function mapObjectRef(row: unknown): ObjectRef {
	if (typeof row !== "object" || row === null) {
		throw new Error("object_ref 行不是对象");
	}
	const record = row as Record<string, unknown>;
	return {
		id: asString(record.id, "object_refs.id"),
		sha256: asString(record.sha256, "object_refs.sha256"),
		sizeBytes: asNumber(record.size_bytes, "object_refs.size_bytes"),
		mime: asString(record.mime, "object_refs.mime"),
		storageKey: asString(record.storage_key, "object_refs.storage_key"),
		encryptionKeyId: asNullableString(
			record.encryption_key_id,
			"object_refs.encryption_key_id",
		),
		createdAt: asString(record.created_at, "object_refs.created_at"),
	};
}

function mapStoryAudit(row: unknown): StoryAuditEntry {
	if (typeof row !== "object" || row === null) {
		throw new Error("story_audit 行不是对象");
	}
	const record = row as Record<string, unknown>;
	return {
		id: asString(record.id, "story_audit.id"),
		storyId: asString(record.story_id, "story_audit.story_id"),
		actor: asString(record.actor, "story_audit.actor"),
		action: asString(record.action, "story_audit.action"),
		target: asNullableString(record.target, "story_audit.target"),
		beforeHash: asNullableString(record.before_hash, "story_audit.before_hash"),
		afterHash: asNullableString(record.after_hash, "story_audit.after_hash"),
		requestId: asNullableString(record.request_id, "story_audit.request_id"),
		createdAt: asString(record.created_at, "story_audit.created_at"),
	};
}

/** 读取单个租户元数据；不存在时返回 null。 */
export function readTenantMeta(
	port: SqliteExtensionPort,
	key: string,
): string | null {
	const row = port
		.prepare("SELECT value FROM tenant_meta WHERE key = ?")
		.get(key);
	if (row === undefined || row === null) return null;
	if (typeof row !== "object") throw new Error("tenant_meta 行不是对象");
	const value = (row as Record<string, unknown>).value;
	return asString(value, "tenant_meta.value");
}

/** 写入租户元数据（UPSERT）。 */
export function writeTenantMeta(
	port: SqliteExtensionPort,
	key: string,
	value: string,
): void {
	port
		.prepare(
			`INSERT INTO tenant_meta (key, value) VALUES (?, ?)
			 ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
		)
		.run(key, value);
}

/** 读取全部租户元数据，按 key 排序。 */
export function listTenantMeta(
	port: SqliteExtensionPort,
): Readonly<Record<string, string>> {
	const rows = port
		.prepare("SELECT key, value FROM tenant_meta ORDER BY key")
		.all();
	const result: Record<string, string> = {};
	for (const row of rows) {
		if (typeof row !== "object" || row === null) {
			throw new Error("tenant_meta 行不是对象");
		}
		const record = row as Record<string, unknown>;
		result[asString(record.key, "tenant_meta.key")] = asString(
			record.value,
			"tenant_meta.value",
		);
	}
	return result;
}

/** 按内容哈希登记对象；同一 sha256 重复登记时保留第一次的存储键。 */
export function upsertObjectRef(
	port: SqliteExtensionPort,
	input: {
		readonly sha256: string;
		readonly sizeBytes: number;
		readonly mime: string;
		readonly storageKey: string;
		readonly encryptionKeyId?: string | null;
		readonly id?: string;
		readonly createdAt?: string;
	},
): ObjectRef {
	const id = input.id ?? randomUUID();
	const createdAt = input.createdAt ?? new Date().toISOString();
	port
		.prepare(
			`INSERT INTO object_refs
				(id, sha256, size_bytes, mime, storage_key, encryption_key_id, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(sha256) DO NOTHING`,
		)
		.run(
			id,
			input.sha256,
			input.sizeBytes,
			input.mime,
			input.storageKey,
			input.encryptionKeyId ?? null,
			createdAt,
		);
	const stored = findObjectRefBySha(port, input.sha256);
	if (stored === null) {
		throw new Error("对象引用登记失败");
	}
	return stored;
}

/** 按 sha256 查找对象引用。 */
export function findObjectRefBySha(
	port: SqliteExtensionPort,
	sha256: string,
): ObjectRef | null {
	const row = port
		.prepare("SELECT * FROM object_refs WHERE sha256 = ?")
		.get(sha256);
	return row === undefined || row === null ? null : mapObjectRef(row);
}

/** 列出超过宽限期仍未被任何故事引用的对象；供对象 GC 使用。 */
export function listOrphanObjectRefs(
	port: SqliteExtensionPort,
	options: { readonly olderThan: string; readonly limit?: number },
): readonly ObjectRef[] {
	const limit = Math.max(1, Math.min(options.limit ?? 100, 1_000));
	const rows = port
		.prepare(
			`SELECT r.* FROM object_refs r
			 WHERE NOT EXISTS (
				SELECT 1 FROM story_assets a WHERE a.object_ref_id = r.id
			 )
			 AND r.created_at <= ?
			 ORDER BY r.created_at ASC, r.id ASC
			 LIMIT ?`,
		)
		.all(options.olderThan, limit);
	return rows.map((row) => mapObjectRef(row));
}

/** 删除对象引用；返回是否确实删除了行。 */
export function deleteObjectRef(
	port: SqliteExtensionPort,
	id: string,
): boolean {
	return (
		port.prepare("DELETE FROM object_refs WHERE id = ?").run(id).changes > 0
	);
}

export interface TenantStorageUsage {
	readonly bytes: number;
	readonly objects: number;
}

/** 租户库内已登记对象的总字节与数量；未引用对象在 GC 前也计入。 */
export function tenantStorageUsage(
	port: SqliteExtensionPort,
): TenantStorageUsage {
	const row = port
		.prepare(
			`SELECT COALESCE(SUM(size_bytes), 0) AS bytes, COUNT(*) AS objects
			 FROM object_refs`,
		)
		.get();
	if (typeof row !== "object" || row === null) {
		throw new Error("对象用量查询失败");
	}
	const record = row as Record<string, unknown>;
	return {
		bytes: asNumber(record.bytes, "object_refs.bytes"),
		objects: asNumber(record.objects, "object_refs.objects"),
	};
}

function mapStoryAsset(row: unknown): StoryAssetRecord {
	if (typeof row !== "object" || row === null) {
		throw new Error("story_assets 行不是对象");
	}
	const record = row as Record<string, unknown>;
	return {
		objectRefId: asString(record.object_ref_id, "story_assets.object_ref_id"),
		sha256: asString(record.sha256, "story_assets.sha256"),
		sizeBytes: asNumber(record.size_bytes, "story_assets.size_bytes"),
		mime: asString(record.mime, "story_assets.mime"),
		storageKey: asString(record.storage_key, "story_assets.storage_key"),
		encryptionKeyId: asNullableString(
			record.encryption_key_id,
			"story_assets.encryption_key_id",
		),
		createdAt: asString(record.created_at, "story_assets.created_at"),
		attachedAt: asString(record.attached_at, "story_assets.attached_at"),
	};
}

const STORY_ASSET_SELECT = `SELECT o.id AS object_ref_id, o.sha256, o.size_bytes,
		o.mime, o.storage_key, o.encryption_key_id, o.created_at,
		a.created_at AS attached_at
	FROM story_assets a
	JOIN object_refs o ON o.id = a.object_ref_id`;

/** 把对象引用挂到故事上；重复挂接保持首次时间。 */
export function attachStoryAsset(
	port: SqliteExtensionPort,
	input: {
		readonly storyId: string;
		readonly objectRefId: string;
		readonly createdAt?: string;
	},
): StoryAssetRecord {
	port
		.prepare(
			`INSERT INTO story_assets (story_id, object_ref_id, created_at)
			 VALUES (?, ?, ?)
			 ON CONFLICT(story_id, object_ref_id) DO NOTHING`,
		)
		.run(
			input.storyId,
			input.objectRefId,
			input.createdAt ?? new Date().toISOString(),
		);
	const stored = findStoryAsset(port, input.storyId, input.objectRefId);
	if (stored === null) {
		throw new Error("故事对象关联写入失败");
	}
	return stored;
}

/** 查找故事上的单个对象引用。 */
export function findStoryAsset(
	port: SqliteExtensionPort,
	storyId: string,
	objectRefId: string,
): StoryAssetRecord | null {
	const row = port
		.prepare(
			`${STORY_ASSET_SELECT}
			 WHERE a.story_id = ? AND a.object_ref_id = ?
			 LIMIT 1`,
		)
		.get(storyId, objectRefId);
	return row === undefined || row === null ? null : mapStoryAsset(row);
}

/** 列出故事挂接的对象，按挂接时间倒序。 */
export function listStoryAssets(
	port: SqliteExtensionPort,
	storyId: string,
): readonly StoryAssetRecord[] {
	const rows = port
		.prepare(
			`${STORY_ASSET_SELECT}
			 WHERE a.story_id = ?
			 ORDER BY a.created_at DESC, o.id DESC`,
		)
		.all(storyId);
	return rows.map(mapStoryAsset);
}

/** 追加 outbox 事件；相同 idempotencyKey 只保留第一条。 */
export function appendOutboxEvent(
	port: SqliteExtensionPort,
	input: {
		readonly kind: OutboxEventKind;
		readonly payload: string;
		readonly idempotencyKey: string;
		readonly nextAttemptAt?: string | null;
		readonly id?: string;
		readonly createdAt?: string;
	},
): OutboxEvent {
	const id = input.id ?? randomUUID();
	const createdAt = input.createdAt ?? new Date().toISOString();
	port
		.prepare(
			`INSERT INTO outbox_events
				(id, kind, payload, idempotency_key, attempts, next_attempt_at, created_at)
			 VALUES (?, ?, ?, ?, 0, ?, ?)
			 ON CONFLICT(idempotency_key) DO NOTHING`,
		)
		.run(
			id,
			input.kind,
			input.payload,
			input.idempotencyKey,
			input.nextAttemptAt ?? null,
			createdAt,
		);
	const row = port
		.prepare("SELECT * FROM outbox_events WHERE idempotency_key = ?")
		.get(input.idempotencyKey);
	if (row === undefined || row === null) {
		throw new Error("outbox 事件写入失败");
	}
	return mapOutboxEvent(row);
}

/** 读取待投递事件；`now` 之前到期的优先。 */
export function listPendingOutboxEvents(
	port: SqliteExtensionPort,
	options: { readonly limit?: number; readonly now?: string } = {},
): readonly OutboxEvent[] {
	const limit = Math.max(1, Math.min(options.limit ?? 100, 1_000));
	const now = options.now ?? new Date().toISOString();
	const rows = port
		.prepare(
			`SELECT * FROM outbox_events
			 WHERE delivered_at IS NULL
			   AND dead_lettered_at IS NULL
			   AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
			 ORDER BY created_at ASC
			 LIMIT ?`,
		)
		.all(now, limit);
	return rows.map(mapOutboxEvent);
}

/** 标记 outbox 事件已投递。 */
export function markOutboxDelivered(
	port: SqliteExtensionPort,
	id: string,
	deliveredAt: string = new Date().toISOString(),
): void {
	port
		.prepare(
			"UPDATE outbox_events SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL",
		)
		.run(deliveredAt, id);
}

/** 占用一条到期事件直到租约结束；返回 false 表示已被其他消费者占用。 */
export function claimOutboxEvent(
	port: SqliteExtensionPort,
	id: string,
	leaseUntil: string,
	now: string = new Date().toISOString(),
): boolean {
	const result = port
		.prepare(
			`UPDATE outbox_events
			 SET next_attempt_at = ?
			 WHERE id = ? AND delivered_at IS NULL AND dead_lettered_at IS NULL
			   AND (next_attempt_at IS NULL OR next_attempt_at <= ?)`,
		)
		.run(leaseUntil, id, now);
	return result.changes > 0;
}

/** 投递失败后增加尝试次数并安排下一次；同时记录最后错误。 */
export function rescheduleOutboxEvent(
	port: SqliteExtensionPort,
	id: string,
	nextAttemptAt: string,
	lastError: string | null = null,
): void {
	port
		.prepare(
			`UPDATE outbox_events
			 SET attempts = attempts + 1, next_attempt_at = ?, last_error = ?
			 WHERE id = ? AND delivered_at IS NULL AND dead_lettered_at IS NULL`,
		)
		.run(nextAttemptAt, lastError, id);
}

/** 超过重试上限后转入死信：停止重试并保留最后的错误原因。 */
export function markOutboxDeadLettered(
	port: SqliteExtensionPort,
	id: string,
	lastError: string,
	deadLetteredAt: string = new Date().toISOString(),
): void {
	port
		.prepare(
			`UPDATE outbox_events
			 SET dead_lettered_at = ?, last_error = ?
			 WHERE id = ? AND delivered_at IS NULL AND dead_lettered_at IS NULL`,
		)
		.run(deadLetteredAt, lastError, id);
}

/** 追加故事级审计；审计只追加，触发器拒绝修改。 */
export function appendStoryAudit(
	port: SqliteExtensionPort,
	input: {
		readonly storyId: string;
		readonly actor: string;
		readonly action: string;
		readonly target?: string | null;
		readonly beforeHash?: string | null;
		readonly afterHash?: string | null;
		readonly requestId?: string | null;
		readonly id?: string;
		readonly createdAt?: string;
	},
): StoryAuditEntry {
	const entry: StoryAuditEntry = {
		id: input.id ?? randomUUID(),
		storyId: input.storyId,
		actor: input.actor,
		action: input.action,
		target: input.target ?? null,
		beforeHash: input.beforeHash ?? null,
		afterHash: input.afterHash ?? null,
		requestId: input.requestId ?? null,
		createdAt: input.createdAt ?? new Date().toISOString(),
	};
	port
		.prepare(
			`INSERT INTO story_audit
				(id, story_id, actor, action, target, before_hash, after_hash, request_id, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			entry.id,
			entry.storyId,
			entry.actor,
			entry.action,
			entry.target,
			entry.beforeHash,
			entry.afterHash,
			entry.requestId,
			entry.createdAt,
		);
	return entry;
}

/** 按时间倒序列出故事审计；`before` 为上一页最后一条的 createdAt。 */
export function listStoryAudit(
	port: SqliteExtensionPort,
	storyId: string,
	options: { readonly limit?: number; readonly before?: string | null } = {},
): readonly StoryAuditEntry[] {
	const limit = Math.max(1, Math.min(options.limit ?? 50, 500));
	const before = options.before ?? null;
	const rows =
		before === null
			? port
					.prepare(
						`SELECT * FROM story_audit WHERE story_id = ?
						 ORDER BY created_at DESC, id DESC LIMIT ?`,
					)
					.all(storyId, limit)
			: port
					.prepare(
						`SELECT * FROM story_audit WHERE story_id = ? AND created_at < ?
						 ORDER BY created_at DESC, id DESC LIMIT ?`,
					)
					.all(storyId, before, limit);
	return rows.map(mapStoryAudit);
}
