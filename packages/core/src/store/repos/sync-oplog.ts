import { createHash, randomUUID } from "node:crypto";
import type { SqliteExtensionPort } from "../../domain/ports.js";
import { isJsonObject } from "../../json.js";
import { StoreRepo } from "./base.js";
import { assertNonEmptyString } from "./shared.js";

export type SyncOplogOp = "upsert" | "delete";

export interface HlcTimestamp {
	readonly physicalMs: number;
	readonly logical: number;
	readonly deviceId: string;
}

export interface SyncOplogEntry {
	readonly seq: number;
	readonly hlc: string;
	readonly deviceId: string;
	readonly entityTable: string;
	readonly entityId: string;
	readonly op: SyncOplogOp;
	readonly payloadHash: string;
	readonly payloadJson: string;
	readonly createdAt: string;
}

export interface AppendSyncOplogInput {
	readonly hlc: string;
	readonly deviceId: string;
	readonly entityTable: string;
	readonly entityId: string;
	readonly op: SyncOplogOp;
	readonly payloadJson: string;
	readonly payloadHash?: string;
	readonly createdAt?: string;
}

export interface ListSyncOplogOptions {
	readonly sinceSeq?: number;
	readonly sinceHlc?: string;
	readonly limit?: number;
}

export interface SyncOplogState {
	readonly deviceId: string;
	readonly latestSeq: number;
	readonly latestHlc: string | null;
}

interface SyncOplogRow {
	readonly seq: number;
	readonly hlc: string;
	readonly device_id: string;
	readonly entity_table: string;
	readonly entity_id: string;
	readonly op: SyncOplogOp;
	readonly payload_hash: string;
	readonly payload_json: string;
	readonly created_at: string;
}

const SYNC_DEVICE_ID_KV_KEY = "sync.device_id";
const SYNC_LATEST_HLC_KV_KEY = "sync.latest_hlc";
const HLC_RE = /^(\d{16})-(\d{4})-(.+)$/;
const FORBIDDEN_KEY_RE =
	/^(api[_-]?key|secret[_-]?key|access[_-]?token|private[_-]?key|password|channels_yaml|dotenv)$/i;
const FORBIDDEN_VAL_RE =
	/(?:^|[\s"'`=:])(sk-[A-Za-z0-9_-]{16,}|sk-ant-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|(?:OPENAI|ANTHROPIC|GEMINI|DEEPSEEK|OPENROUTER)_API_KEY\s*=|DRAMATICER_SERVER_PASSWORD\s*=)/i;

export const SYNC_ALLOWED_TABLES: ReadonlySet<string> = new Set([
	"media_blobs",
	"stories",
	"nodes",
	"player_edits",
	"character_profiles",
	"lore_libraries",
	"lore_library_links",
	"text_transforms",
	"story_cast_members",
]);

export function formatHlc(ts: HlcTimestamp): string {
	const ms = Math.max(0, Math.floor(ts.physicalMs));
	const logical = Math.max(0, Math.min(9999, Math.floor(ts.logical)));
	const device = ts.deviceId.trim();
	if (device.length === 0) throw new Error("HLC deviceId 不能为空");
	return `${String(ms).padStart(16, "0")}-${String(logical).padStart(4, "0")}-${device}`;
}

export function parseHlc(hlc: string): HlcTimestamp {
	const m = HLC_RE.exec(hlc.trim());
	if (m === null) throw new Error(`非法 HLC 格式：${hlc}`);
	return {
		physicalMs: Number.parseInt(m[1] ?? "0", 10),
		logical: Number.parseInt(m[2] ?? "0", 10),
		deviceId: m[3] ?? "",
	};
}

export function compareHlc(left: string, right: string): number {
	return left === right ? 0 : left < right ? -1 : 1;
}

export function tickHlc(
	lastHlc: string | null,
	deviceId: string,
	nowMs: number = Date.now(),
): string {
	const physicalNow = Math.max(0, Math.floor(nowMs));
	if (lastHlc === null) {
		return formatHlc({ physicalMs: physicalNow, logical: 0, deviceId });
	}
	const prev = parseHlc(lastHlc);
	return physicalNow > prev.physicalMs
		? formatHlc({ physicalMs: physicalNow, logical: 0, deviceId })
		: formatHlc({
				physicalMs: prev.physicalMs,
				logical: prev.logical + 1,
				deviceId,
			});
}

export function mergeHlc(
	localHlc: string | null,
	remoteHlc: string,
	deviceId: string,
	nowMs: number = Date.now(),
): string {
	const pt = Math.max(0, Math.floor(nowMs));
	const remote = parseHlc(remoteHlc);
	const local = localHlc === null ? null : parseHlc(localHlc);
	const maxPhysical = Math.max(pt, local?.physicalMs ?? -1, remote.physicalMs);
	let logical = 0;
	if (
		local !== null &&
		maxPhysical === local.physicalMs &&
		maxPhysical === remote.physicalMs
	) {
		logical = Math.max(local.logical, remote.logical) + 1;
	} else if (local !== null && maxPhysical === local.physicalMs) {
		logical = local.logical + 1;
	} else if (maxPhysical === remote.physicalMs) {
		logical = remote.logical + 1;
	}
	return formatHlc({ physicalMs: maxPhysical, logical, deviceId });
}

function hasSecret(value: unknown): boolean {
	if (typeof value === "string") return FORBIDDEN_VAL_RE.test(value);
	if (Array.isArray(value)) return value.some(hasSecret);
	if (isJsonObject(value)) {
		return Object.entries(value).some(
			([k, v]) => FORBIDDEN_KEY_RE.test(k) || hasSecret(v),
		);
	}
	return false;
}

/** 严格拒绝明文 API 密钥、`.env`、`channels.yaml` 及非白名单表进入同步链路（I2）。 */
export function isSyncEntrySafe(
	entityTable: string,
	payloadJson: string,
): boolean {
	if (
		!SYNC_ALLOWED_TABLES.has(entityTable) ||
		FORBIDDEN_VAL_RE.test(payloadJson)
	) {
		return false;
	}
	try {
		const parsed: unknown = JSON.parse(payloadJson);
		return isJsonObject(parsed) && !hasSecret(parsed);
	} catch {
		return false;
	}
}

export function computeSyncPayloadHash(payloadJson: string): string {
	return createHash("sha256").update(payloadJson, "utf8").digest("hex");
}

function rowToEntry(row: SyncOplogRow): SyncOplogEntry {
	return {
		seq: row.seq,
		hlc: row.hlc,
		deviceId: row.device_id,
		entityTable: row.entity_table,
		entityId: row.entity_id,
		op: row.op,
		payloadHash: row.payload_hash,
		payloadJson: row.payload_json,
		createdAt: row.created_at,
	};
}

/** `sync_oplog` 端到端增量同步操作日志仓储。 */
export class SyncOplogRepo extends StoreRepo {
	getSyncDeviceId(): string {
		const row = this.db
			.prepare("SELECT value FROM app_kv WHERE key = ?")
			.get(SYNC_DEVICE_ID_KV_KEY) as { readonly value: string } | undefined;
		if (row !== undefined) {
			try {
				const parsed: unknown = JSON.parse(row.value);
				if (typeof parsed === "string" && parsed.trim().length > 0) {
					return parsed;
				}
			} catch {
				// 回退重新生成
			}
		}
		const generated = `dev_${randomUUID()}`;
		const now = new Date().toISOString();
		this.db
			.prepare(
				`INSERT INTO app_kv (key, value, updated_at) VALUES (?, ?, ?)
				ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
			)
			.run(SYNC_DEVICE_ID_KV_KEY, JSON.stringify(generated), now);
		return generated;
	}

	getSyncLatestHlc(): string | null {
		const kvRow = this.db
			.prepare("SELECT value FROM app_kv WHERE key = ?")
			.get(SYNC_LATEST_HLC_KV_KEY) as { readonly value: string } | undefined;
		let kvHlc: string | null = null;
		if (kvRow !== undefined) {
			try {
				const parsed: unknown = JSON.parse(kvRow.value);
				if (typeof parsed === "string" && parsed.trim().length > 0) {
					kvHlc = parsed;
				}
			} catch {
				kvHlc = null;
			}
		}
		const maxRow = this.db
			.prepare("SELECT MAX(hlc) AS max_hlc FROM sync_oplog")
			.get() as { readonly max_hlc: string | null } | undefined;
		const logHlc = maxRow?.max_hlc ?? null;
		if (kvHlc === null) return logHlc;
		if (logHlc === null) return kvHlc;
		return kvHlc >= logHlc ? kvHlc : logHlc;
	}

	setSyncLatestHlc(hlc: string): void {
		assertNonEmptyString(hlc, "同步 HLC");
		const now = new Date().toISOString();
		this.db
			.prepare(
				`INSERT INTO app_kv (key, value, updated_at) VALUES (?, ?, ?)
				ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
			)
			.run(SYNC_LATEST_HLC_KV_KEY, JSON.stringify(hlc), now);
	}

	appendSyncOplogEntry(input: AppendSyncOplogInput): SyncOplogEntry {
		assertNonEmptyString(input.hlc, "同步 HLC");
		assertNonEmptyString(input.deviceId, "设备标识");
		assertNonEmptyString(input.entityTable, "实体表名");
		assertNonEmptyString(input.entityId, "实体标识");
		if (input.op !== "upsert" && input.op !== "delete") {
			throw new Error(`同步操作类型不合法：${String(input.op)}`);
		}
		if (typeof input.payloadJson !== "string") {
			throw new Error("同步载荷必须是 JSON 字符串");
		}
		const payloadHash =
			input.payloadHash ?? computeSyncPayloadHash(input.payloadJson);
		const createdAt = input.createdAt ?? new Date().toISOString();
		const res = this.db
			.prepare(
				`INSERT INTO sync_oplog
				(hlc, device_id, entity_table, entity_id, op, payload_hash, payload_json, created_at)
				VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			)
			.run(
				input.hlc,
				input.deviceId,
				input.entityTable,
				input.entityId,
				input.op,
				payloadHash,
				input.payloadJson,
				createdAt,
			);
		const currentHlc = this.getSyncLatestHlc();
		if (currentHlc === null || input.hlc > currentHlc) {
			this.setSyncLatestHlc(input.hlc);
		}
		return {
			seq: Number(res.lastInsertRowid),
			hlc: input.hlc,
			deviceId: input.deviceId,
			entityTable: input.entityTable,
			entityId: input.entityId,
			op: input.op,
			payloadHash,
			payloadJson: input.payloadJson,
			createdAt,
		};
	}

	listSyncOplogEntries(options: ListSyncOplogOptions = {}): SyncOplogEntry[] {
		const where: string[] = [];
		const params: (string | number)[] = [];
		if (options.sinceSeq !== undefined) {
			if (!Number.isInteger(options.sinceSeq) || options.sinceSeq < 0) {
				throw new Error("sinceSeq 必须是非负整数");
			}
			where.push("seq > ?");
			params.push(options.sinceSeq);
		}
		if (options.sinceHlc !== undefined && options.sinceHlc.trim().length > 0) {
			where.push("hlc > ?");
			params.push(options.sinceHlc.trim());
		}
		let sql = "SELECT * FROM sync_oplog";
		if (where.length > 0) sql += ` WHERE ${where.join(" AND ")}`;
		sql += " ORDER BY seq ASC";
		if (options.limit !== undefined) {
			if (!Number.isInteger(options.limit) || options.limit < 1) {
				throw new Error("limit 必须是正整数");
			}
			sql += " LIMIT ?";
			params.push(options.limit);
		}
		return (this.db.prepare(sql).all(...params) as SyncOplogRow[]).map(
			rowToEntry,
		);
	}

	getSyncOplogState(): SyncOplogState {
		const deviceId = this.getSyncDeviceId();
		const row = this.db
			.prepare("SELECT COALESCE(MAX(seq), 0) AS max_seq FROM sync_oplog")
			.get() as { readonly max_seq: number };
		return {
			deviceId,
			latestSeq: row.max_seq,
			latestHlc: this.getSyncLatestHlc(),
		};
	}
}

interface SnapshotQuery {
	readonly table: string;
	readonly cols: string;
	readonly where?: string;
	readonly order: string;
	readonly idOf: (row: Record<string, unknown>) => string;
	readonly softDelete?: boolean;
}

const SNAPSHOT_QUERIES: readonly SnapshotQuery[] = [
	{
		table: "media_blobs",
		cols: "id, sha256, mime_type, byte_size, kind, filename, created_at",
		order: "created_at ASC, id ASC",
		idOf: (r) => String(r.sha256),
	},
	{
		table: "stories",
		cols: "id, title, created_at, head_node_id, archived_at, head_revision, card_id, edit_revision",
		order: "created_at ASC, id ASC",
		idOf: (r) => String(r.id),
	},
	{
		table: "nodes",
		cols: "id, story_id, parent_id, role, raw, created_at",
		order: "row_id ASC",
		idOf: (r) => String(r.id),
	},
	{
		table: "player_edits",
		cols: "sync_uid, story_id, node_id, kind, target, value, locked, disabled, source, note, created_at",
		where: "sync_uid IS NOT NULL",
		order: "id ASC",
		idOf: (r) => String(r.sync_uid),
	},
	{
		table: "character_profiles",
		cols: "id, name, avatar_media_id, source_blob_id, format, payload_json, ext_json, tags_json, folder, favorite, creator_notes, created_at, updated_at, deleted_at",
		order: "updated_at ASC, id ASC",
		idOf: (r) => String(r.id),
		softDelete: true,
	},
	{
		table: "lore_libraries",
		cols: "id, name, description, entries_json, ext_json, created_at, updated_at, deleted_at",
		order: "updated_at ASC, id ASC",
		idOf: (r) => String(r.id),
		softDelete: true,
	},
	{
		table: "lore_library_links",
		cols: "story_id, library_id, enabled, priority, updated_at, deleted_at",
		order: "updated_at ASC, story_id ASC, library_id ASC",
		idOf: (r) => `${String(r.story_id)}::${String(r.library_id)}`,
		softDelete: true,
	},
	{
		table: "text_transforms",
		cols: "id, name, find_regex, replace_string, trim_strings_json, placement_json, disabled, display_only, prompt_only, min_depth, max_depth, macro_mode, sort_order, ext_json, updated_at, deleted_at",
		order: "updated_at ASC, id ASC",
		idOf: (r) => String(r.id),
		softDelete: true,
	},
	{
		table: "story_cast_members",
		cols: "story_id, profile_id, entity_id, talkativeness, muted, sort_order, trigger_keywords_json, updated_at, deleted_at",
		order: "updated_at ASC, story_id ASC, profile_id ASC",
		idOf: (r) => `${String(r.story_id)}::${String(r.profile_id)}`,
		softDelete: true,
	},
];

export interface SyncCaptureTarget {
	readonly extensionDb: SqliteExtensionPort;
	getSyncDeviceId(): string;
	getSyncLatestHlc(): string | null;
	appendSyncOplogEntry(input: AppendSyncOplogInput): SyncOplogEntry;
}

/** 将本地尚未写入 `sync_oplog` 的增量变更物化到操作日志（幂等去重）。 */
export function captureLocalSyncOplog(
	store: SyncCaptureTarget,
	options: { readonly nowMs?: number } = {},
): number {
	const db = store.extensionDb;
	const deviceId = store.getSyncDeviceId();
	const nowMs = options.nowMs ?? Date.now();
	const latestRows = db
		.prepare(
			"SELECT entity_table, entity_id, op, payload_hash FROM sync_oplog WHERE seq IN (SELECT MAX(seq) FROM sync_oplog GROUP BY entity_table, entity_id)",
		)
		.all() as {
		readonly entity_table: string;
		readonly entity_id: string;
		readonly op: SyncOplogOp;
		readonly payload_hash: string;
	}[];
	const latestMap = new Map(
		latestRows.map((r) => [
			`${r.entity_table}\u0000${r.entity_id}`,
			{ op: r.op, hash: r.payload_hash },
		]),
	);
	let appended = 0;
	let lastHlc = store.getSyncLatestHlc();
	db.transaction(() => {
		for (const q of SNAPSHOT_QUERIES) {
			const whereSql = q.where === undefined ? "" : ` WHERE ${q.where}`;
			const rows = db
				.prepare(
					`SELECT ${q.cols} FROM ${q.table}${whereSql} ORDER BY ${q.order}`,
				)
				.all() as Record<string, unknown>[];
			for (const row of rows) {
				const payloadJson = JSON.stringify(row);
				if (!isSyncEntrySafe(q.table, payloadJson)) continue;
				const entityId = q.idOf(row);
				const op: SyncOplogOp =
					q.softDelete && row.deleted_at !== null ? "delete" : "upsert";
				const hash = computeSyncPayloadHash(payloadJson);
				const key = `${q.table}\u0000${entityId}`;
				const prev = latestMap.get(key);
				if (prev !== undefined && prev.op === op && prev.hash === hash) {
					continue;
				}
				lastHlc = tickHlc(lastHlc, deviceId, nowMs);
				store.appendSyncOplogEntry({
					hlc: lastHlc,
					deviceId,
					entityTable: q.table,
					entityId,
					op,
					payloadHash: hash,
					payloadJson,
				});
				latestMap.set(key, { op, hash });
				appended += 1;
			}
		}
	})();
	return appended;
}
