// StoryStore 的领域仓储：沙箱拒绝记录与沙箱持久化存储（M5 契约）。
import {
	SANDBOX_STORAGE_STORY_QUOTA_BYTES,
	type SandboxRejection,
	type SandboxRejectionKind,
	type SandboxStorageEntry,
	type SandboxStorageScope,
	type SandboxStorageWriteOptions,
	isSandboxRejectionKind,
	isSandboxStorageScope,
} from "../../domain/sandbox.js";
import { StoreRepo } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

interface SandboxRejectionRow {
	readonly id: number;
	readonly story_id: string;
	readonly node_id: string | null;
	readonly renderer: string;
	readonly kind: string;
	readonly target: string;
	readonly reason: string;
	readonly created_at: string;
}

interface SandboxStorageRow {
	readonly story_id: string;
	readonly scope_kind: string;
	readonly scope: string;
	readonly node_id: string | null;
	readonly script_id: string | null;
	readonly key: string;
	readonly value: string;
	readonly updated_at: string;
}

function rowToRejection(row: SandboxRejectionRow): SandboxRejection {
	if (!isSandboxRejectionKind(row.kind)) {
		throw new Error(`沙箱拒绝记录 ${row.id} 的类型不合法：${row.kind}`);
	}
	return {
		id: Number(row.id),
		storyId: row.story_id,
		nodeId: row.node_id,
		renderer: row.renderer,
		kind: row.kind as SandboxRejectionKind,
		target: row.target,
		reason: row.reason,
		createdAt: row.created_at,
	};
}

function rowToStorageEntry(row: SandboxStorageRow): SandboxStorageEntry {
	if (
		!isSandboxStorageScope(row.scope) ||
		!isSandboxStorageScope(row.scope_kind)
	) {
		throw new Error(`沙箱存储作用域不合法：${row.scope}`);
	}
	if (row.scope_kind !== row.scope) {
		throw new Error("沙箱存储 scopeKind 必须与 scope 一致");
	}
	return {
		storyId: row.story_id,
		scopeKind: row.scope_kind,
		scope: row.scope,
		nodeId: row.node_id,
		scriptId: row.script_id,
		key: row.key,
		value: row.value,
		updatedAt: row.updated_at,
	};
}

function assertRecordText(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value;
}

function assertStorageScope(value: unknown): SandboxStorageScope {
	if (!isSandboxStorageScope(value)) {
		throw new Error(
			`沙箱存储 scope 只能是 local、session、chat、message 或 script，实际为 ${String(value)}`,
		);
	}
	return value;
}

function optionalStorageId(value: unknown, label: string): string | null {
	if (value === undefined || value === null) return null;
	assertNonEmptyString(value, label);
	return value;
}

function assertStorageOptions(
	scope: SandboxStorageScope,
	options: SandboxStorageWriteOptions,
): { readonly nodeId: string | null; readonly scriptId: string | null } {
	if (options.scopeKind !== undefined && options.scopeKind !== scope) {
		throw new Error("沙箱存储 scopeKind 必须与 scope 一致");
	}
	const nodeId = optionalStorageId(options.nodeId, "沙箱存储 nodeId");
	const scriptId = optionalStorageId(options.scriptId, "沙箱存储 scriptId");
	if (scope === "local" || scope === "session") {
		if (nodeId !== null || scriptId !== null) {
			throw new Error(`${scope} 作用域不能包含 nodeId 或 scriptId`);
		}
	}
	if (scope === "chat" && scriptId !== null) {
		throw new Error("chat 作用域不能包含 scriptId");
	}
	if (scope === "message" && nodeId === null) {
		throw new Error("message 作用域必须提供 nodeId");
	}
	if (scope === "script" && scriptId === null) {
		throw new Error("script 作用域必须提供 scriptId");
	}
	return { nodeId, scriptId };
}

export class SandboxRepo extends StoreRepo {
	recordSandboxRejection(input: {
		readonly storyId: string;
		readonly nodeId: string | null;
		readonly renderer: string;
		readonly kind: SandboxRejectionKind;
		readonly target: string;
		readonly reason: string;
	}): SandboxRejection {
		assertNonEmptyString(input.storyId, "storyId");
		if (!isSandboxRejectionKind(input.kind)) {
			throw new Error(`沙箱拒绝类型不合法：${String(input.kind)}`);
		}
		const renderer = assertRecordText(input.renderer, "renderer");
		const target = assertRecordText(input.target, "target");
		const reason = assertRecordText(input.reason, "reason");
		const createdAt = new Date().toISOString();
		const result = this.db
			.prepare(
				`INSERT INTO sandbox_rejections
					(story_id, node_id, renderer, kind, target, reason, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				input.storyId,
				input.nodeId,
				renderer,
				input.kind,
				target,
				reason,
				createdAt,
			);
		return {
			id: Number(result.lastInsertRowid),
			storyId: input.storyId,
			nodeId: input.nodeId,
			renderer,
			kind: input.kind,
			target,
			reason,
			createdAt,
		};
	}

	/** 最近的记录在前；检视器只要看最近这么多条。 */
	listSandboxRejections(
		storyId: string,
		limit = 50,
	): readonly SandboxRejection[] {
		if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
			throw new Error(
				`沙箱拒绝记录的条数必须在 1 到 200 之间，实际为 ${String(limit)}`,
			);
		}
		const rows = this.db
			.prepare(
				`SELECT id, story_id, node_id, renderer, kind, target, reason, created_at
				FROM sandbox_rejections WHERE story_id = ? ORDER BY id DESC LIMIT ?`,
			)
			.all(storyId, limit) as SandboxRejectionRow[];
		return rows.map(rowToRejection);
	}

	listSandboxStorage(
		storyId: string,
		scope?: SandboxStorageScope,
	): readonly SandboxStorageEntry[] {
		assertNonEmptyString(storyId, "storyId");
		if (scope !== undefined) {
			assertStorageScope(scope);
			const rows = this.db
				.prepare(
					`SELECT story_id, scope_kind, scope, node_id, script_id, key, value, updated_at
					FROM sandbox_storage
					WHERE story_id = ? AND scope = ?
					ORDER BY key ASC`,
				)
				.all(storyId, scope) as SandboxStorageRow[];
			return rows.map(rowToStorageEntry);
		}
		const rows = this.db
			.prepare(
				`SELECT story_id, scope_kind, scope, node_id, script_id, key, value, updated_at
				FROM sandbox_storage
				WHERE story_id = ?
				ORDER BY scope ASC, key ASC`,
			)
			.all(storyId) as SandboxStorageRow[];
		return rows.map(rowToStorageEntry);
	}

	getSandboxStorageUsageBytes(storyId: string): number {
		assertNonEmptyString(storyId, "storyId");
		const row = this.db
			.prepare(
				`SELECT COALESCE(SUM(length(CAST(key AS BLOB)) + length(CAST(value AS BLOB))), 0) AS total
				FROM sandbox_storage
				WHERE story_id = ?`,
			)
			.get(storyId) as { readonly total: number } | undefined;
		return Number(row?.total ?? 0);
	}

	setSandboxStorageItem(
		storyId: string,
		scope: SandboxStorageScope,
		key: string,
		value: string,
		options: SandboxStorageWriteOptions = {},
	): { readonly totalBytes: number } {
		assertNonEmptyString(storyId, "storyId");
		assertStorageScope(scope);
		const { nodeId, scriptId } = assertStorageOptions(scope, options);
		if (typeof key !== "string" || key.length === 0) {
			throw new Error("沙箱存储键必须是非空字符串");
		}
		if (typeof value !== "string") {
			throw new Error("沙箱存储值必须是字符串");
		}
		const itemBytes =
			Buffer.byteLength(key, "utf8") + Buffer.byteLength(value, "utf8");
		if (itemBytes > SANDBOX_STORAGE_STORY_QUOTA_BYTES) {
			throw new Error(
				`沙箱存储条目超出单故事 ${SANDBOX_STORAGE_STORY_QUOTA_BYTES} 字节配额`,
			);
		}
		const now = new Date().toISOString();
		return this.db.transaction(() => {
			const existing = this.db
				.prepare(
					`SELECT length(CAST(key AS BLOB)) + length(CAST(value AS BLOB)) AS bytes
					FROM sandbox_storage
					WHERE story_id = ? AND scope = ? AND key = ?`,
				)
				.get(storyId, scope, key) as { readonly bytes: number } | undefined;
			const currentTotal = this.getSandboxStorageUsageBytes(storyId);
			const nextTotal = currentTotal - Number(existing?.bytes ?? 0) + itemBytes;
			if (nextTotal > SANDBOX_STORAGE_STORY_QUOTA_BYTES) {
				throw new Error(
					`沙箱存储总量将达到 ${nextTotal} 字节，超出单故事 ${SANDBOX_STORAGE_STORY_QUOTA_BYTES} 字节配额`,
				);
			}
			this.db
				.prepare(
					`INSERT INTO sandbox_storage (story_id, scope_kind, scope, node_id, script_id, key, value, updated_at)
					VALUES (?, ?, ?, ?, ?, ?, ?, ?)
					ON CONFLICT(story_id, scope, key) DO UPDATE SET
						node_id = excluded.node_id,
						script_id = excluded.script_id,
						value = excluded.value,
						updated_at = excluded.updated_at`,
				)
				.run(storyId, scope, scope, nodeId, scriptId, key, value, now);
			return { totalBytes: nextTotal };
		})();
	}

	removeSandboxStorageItem(
		storyId: string,
		scope: SandboxStorageScope,
		key: string,
	): void {
		assertNonEmptyString(storyId, "storyId");
		assertStorageScope(scope);
		if (typeof key !== "string" || key.length === 0) {
			throw new Error("沙箱存储键必须是非空字符串");
		}
		this.db
			.prepare(
				"DELETE FROM sandbox_storage WHERE story_id = ? AND scope = ? AND key = ?",
			)
			.run(storyId, scope, key);
	}

	clearSandboxStorage(storyId: string, scope?: SandboxStorageScope): void {
		assertNonEmptyString(storyId, "storyId");
		if (scope !== undefined) {
			assertStorageScope(scope);
			const existing = this.db
				.prepare(
					"SELECT 1 AS present FROM sandbox_storage WHERE story_id = ? AND scope = ? LIMIT 1",
				)
				.get(storyId, scope);
			if (existing !== undefined) {
				this.deps.onBeforeDestructiveOp?.("sandbox_clear");
			}
			this.db
				.prepare("DELETE FROM sandbox_storage WHERE story_id = ? AND scope = ?")
				.run(storyId, scope);
			return;
		}
		const existing = this.db
			.prepare(
				"SELECT 1 AS present FROM sandbox_storage WHERE story_id = ? LIMIT 1",
			)
			.get(storyId);
		if (existing !== undefined) {
			this.deps.onBeforeDestructiveOp?.("sandbox_clear");
		}
		this.db
			.prepare("DELETE FROM sandbox_storage WHERE story_id = ?")
			.run(storyId);
	}

	purgeStorySandboxStorage(storyId: string): number {
		assertNonEmptyString(storyId, "storyId");
		const existing = this.db
			.prepare(
				"SELECT 1 AS present FROM sandbox_storage WHERE story_id = ? LIMIT 1",
			)
			.get(storyId);
		if (existing !== undefined) {
			this.deps.onBeforeDestructiveOp?.("sandbox_clear");
		}
		const result = this.db
			.prepare("DELETE FROM sandbox_storage WHERE story_id = ?")
			.run(storyId);
		return Number(result.changes);
	}
}
