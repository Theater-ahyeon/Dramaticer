import {
	createCipheriv,
	createDecipheriv,
	randomBytes,
	scryptSync,
} from "node:crypto";
import type { SqliteExtensionPort } from "../domain/ports.js";
import { ReplayConflictError } from "../domain/replay.js";
import { type JsonValue, isJsonObject } from "../json.js";
import {
	type SyncOplogEntry,
	captureLocalSyncOplog,
	compareHlc,
	isSyncEntrySafe,
	mergeHlc,
} from "./repos/sync-oplog.js";
import type { StoryStore } from "./story-store.js";

export * from "./repos/sync-oplog.js";

export interface EncryptedSyncKdfParams {
	readonly N: number;
	readonly r: number;
	readonly p: number;
	readonly keyLen: number;
}

export interface EncryptedSyncEnvelope {
	readonly version: 1;
	readonly kdf: "scrypt";
	readonly kdfParams: EncryptedSyncKdfParams;
	readonly cipher: "aes-256-gcm";
	readonly saltBase64: string;
	readonly ivBase64: string;
	readonly authTagBase64: string;
	readonly ciphertextBase64: string;
	readonly exportedAt: string;
	readonly sourceDeviceId: string;
	readonly fromSeq: number;
	readonly toSeq: number;
	readonly latestHlc: string | null;
}

export interface SyncDeltaPayload
	extends Pick<
		EncryptedSyncEnvelope,
		| "version"
		| "sourceDeviceId"
		| "exportedAt"
		| "fromSeq"
		| "toSeq"
		| "latestHlc"
	> {
	readonly entries: readonly SyncOplogEntry[];
}

export interface SyncExportDeltaSummary {
	readonly sourceDeviceId: string;
	readonly entryCount: number;
	readonly storyCount: number;
	readonly nodeCount: number;
	readonly playerEditCount: number;
	readonly assetCount: number;
	readonly mediaBlobCount: number;
	readonly fromSeq: number;
	readonly toSeq: number;
}

export interface SyncApplyDeltaSummary {
	readonly applied: number;
	readonly skipped: number;
	readonly rejected: number;
	readonly branchCount: number;
	readonly storiesMerged: number;
	readonly nodesInserted: number;
	readonly playerEditsInserted: number;
	readonly assetsMerged: number;
	readonly mediaBlobsMerged: number;
	readonly divergingStoryIds: readonly string[];
	readonly mergedHlc: string | null;
}

export class SyncDecryptionError extends Error {
	readonly code = "sync_decryption_failed";
	constructor(message: string) {
		super(message);
		this.name = "SyncDecryptionError";
	}
}

const DEFAULT_KDF: EncryptedSyncKdfParams = {
	N: 16384,
	r: 8,
	p: 1,
	keyLen: 32,
};
const deriveSyncKey = (
	pass: string,
	salt: Buffer,
	k: EncryptedSyncKdfParams,
): Buffer => scryptSync(pass, salt, k.keyLen, { N: k.N, r: k.r, p: k.p });
const envelopeAad = (
	m: Pick<EncryptedSyncEnvelope, "sourceDeviceId" | "fromSeq" | "toSeq">,
): Buffer =>
	Buffer.from(
		`dramaticer-sync-v1:${m.sourceDeviceId}:${m.fromSeq}:${m.toSeq}`,
		"utf8",
	);
const inRange = (n: number, min: number, max: number): boolean =>
	Number.isInteger(n) && n >= min && n <= max;

function assertPassAndKdf(pass: string, k: EncryptedSyncKdfParams): void {
	if (typeof pass !== "string" || !pass.trim())
		throw new SyncDecryptionError("同步加密口令不能为空");
	if (
		!inRange(k.N, 1024, 131072) ||
		(k.N & (k.N - 1)) !== 0 ||
		!inRange(k.r, 1, 16) ||
		!inRange(k.p, 1, 8) ||
		k.keyLen !== 32
	) {
		throw new SyncDecryptionError("同步信封 KDF 参数不合法");
	}
}

const ENTRY_STR_KEYS = [
	"hlc",
	"deviceId",
	"entityTable",
	"entityId",
	"payloadHash",
	"payloadJson",
	"createdAt",
] as const;
const isEntryRecord = (v: unknown): v is SyncOplogEntry =>
	isJsonObject(v) &&
	typeof v.seq === "number" &&
	(v.op === "upsert" || v.op === "delete") &&
	ENTRY_STR_KEYS.every((k) => typeof v[k] === "string");
const isDeltaPayload = (v: unknown): v is SyncDeltaPayload =>
	isJsonObject(v) &&
	v.version === 1 &&
	typeof v.sourceDeviceId === "string" &&
	typeof v.exportedAt === "string" &&
	typeof v.fromSeq === "number" &&
	typeof v.toSeq === "number" &&
	(v.latestHlc === null || typeof v.latestHlc === "string") &&
	Array.isArray(v.entries) &&
	v.entries.every(isEntryRecord);

export function encryptSyncDeltaEnvelope(
	passphrase: string,
	delta: SyncDeltaPayload,
	options: { readonly kdfParams?: EncryptedSyncKdfParams } = {},
): EncryptedSyncEnvelope {
	const kdfParams = options.kdfParams ?? DEFAULT_KDF;
	assertPassAndKdf(passphrase, kdfParams);
	const salt = randomBytes(16);
	const iv = randomBytes(12);
	const cipher = createCipheriv(
		"aes-256-gcm",
		deriveSyncKey(passphrase, salt, kdfParams),
		iv,
	);
	cipher.setAAD(envelopeAad(delta));
	const ct = Buffer.concat([
		cipher.update(Buffer.from(JSON.stringify(delta), "utf8")),
		cipher.final(),
	]);
	const { exportedAt, sourceDeviceId, fromSeq, toSeq, latestHlc } = delta;
	return {
		version: 1,
		kdf: "scrypt",
		kdfParams,
		cipher: "aes-256-gcm",
		saltBase64: salt.toString("base64"),
		ivBase64: iv.toString("base64"),
		authTagBase64: cipher.getAuthTag().toString("base64"),
		ciphertextBase64: ct.toString("base64"),
		exportedAt,
		sourceDeviceId,
		fromSeq,
		toSeq,
		latestHlc,
	};
}

export function decryptSyncDeltaEnvelope(
	passphrase: string,
	envelope: EncryptedSyncEnvelope,
): SyncDeltaPayload {
	if (
		envelope.version !== 1 ||
		envelope.kdf !== "scrypt" ||
		envelope.cipher !== "aes-256-gcm"
	)
		throw new SyncDecryptionError("不支持的同步加密信封版本或算法");
	assertPassAndKdf(passphrase, envelope.kdfParams);
	const [salt, iv, tag, ct] = [
		envelope.saltBase64,
		envelope.ivBase64,
		envelope.authTagBase64,
		envelope.ciphertextBase64,
	].map((s) => Buffer.from(s, "base64"));
	if (
		!salt ||
		!iv ||
		!tag ||
		!ct ||
		salt.length < 8 ||
		iv.length !== 12 ||
		tag.length !== 16
	)
		throw new SyncDecryptionError("同步加密信封参数长度非法");
	try {
		const dec = createDecipheriv(
			"aes-256-gcm",
			deriveSyncKey(passphrase, salt, envelope.kdfParams),
			iv,
		);
		dec.setAAD(envelopeAad(envelope));
		dec.setAuthTag(tag);
		const parsed: unknown = JSON.parse(
			Buffer.concat([dec.update(ct), dec.final()]).toString("utf8"),
		);
		if (!isDeltaPayload(parsed))
			throw new SyncDecryptionError("解密后的同步载荷结构损坏");
		return parsed;
	} catch (error) {
		if (error instanceof SyncDecryptionError) throw error;
		throw new SyncDecryptionError("同步口令错误或密文已损坏");
	}
}

export function exportEncryptedSyncDelta(
	store: StoryStore,
	options: {
		readonly passphrase: string;
		readonly sinceSeq?: number;
		readonly sinceHlc?: string;
		readonly nowMs?: number;
		readonly kdfParams?: EncryptedSyncKdfParams;
	},
): {
	readonly envelope: EncryptedSyncEnvelope;
	readonly summary: SyncExportDeltaSummary;
} {
	captureLocalSyncOplog(store, { nowMs: options.nowMs });
	const state = store.getSyncOplogState();
	const safe = store
		.listSyncOplogEntries({
			...(options.sinceSeq === undefined ? {} : { sinceSeq: options.sinceSeq }),
			...(options.sinceHlc === undefined ? {} : { sinceHlc: options.sinceHlc }),
		})
		.filter((e) => isSyncEntrySafe(e.entityTable, e.payloadJson));
	const fromSeq = safe[0]?.seq ?? options.sinceSeq ?? 0;
	const toSeq = safe[safe.length - 1]?.seq ?? state.latestSeq;
	const latestHlc = safe[safe.length - 1]?.hlc ?? state.latestHlc ?? null;
	const delta: SyncDeltaPayload = {
		version: 1,
		sourceDeviceId: state.deviceId,
		exportedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
		fromSeq,
		toSeq,
		latestHlc,
		entries: safe,
	};
	const envelope = encryptSyncDeltaEnvelope(
		options.passphrase,
		delta,
		options.kdfParams === undefined ? {} : { kdfParams: options.kdfParams },
	);
	const cnt = (...tables: string[]): number =>
		safe.filter((e) => tables.includes(e.entityTable)).length;
	return {
		envelope,
		summary: {
			sourceDeviceId: state.deviceId,
			entryCount: safe.length,
			storyCount: cnt("stories"),
			nodeCount: cnt("nodes"),
			playerEditCount: cnt("player_edits"),
			assetCount: cnt(...LWW_SPECS.map((s) => s.table)),
			mediaBlobCount: cnt("media_blobs"),
			fromSeq,
			toSeq,
		},
	};
}

function isAncestor(
	db: SqliteExtensionPort,
	ancestorId: string,
	descendantId: string,
): boolean {
	let cur: string | null = descendantId;
	for (const seen = new Set<string>(); cur !== null && !seen.has(cur); ) {
		if (cur === ancestorId) return true;
		seen.add(cur);
		cur =
			(
				db.prepare("SELECT parent_id FROM nodes WHERE id=?").get(cur) as
					| { readonly parent_id: string | null }
					| undefined
			)?.parent_id ?? null;
	}
	return false;
}

function topoSortNodes(entries: readonly SyncOplogEntry[]): SyncOplogEntry[] {
	const items = entries.map((e) => ({
		e,
		r: JSON.parse(e.payloadJson) as Record<string, unknown>,
	}));
	const byId = new Map(items.map((it) => [String(it.r.id), it]));
	const seen = new Set<string>();
	const out: SyncOplogEntry[] = [];
	const visit = (it: (typeof items)[number]): void => {
		const id = String(it.r.id);
		if (seen.has(id)) return;
		seen.add(id);
		const p =
			typeof it.r.parent_id === "string" ? byId.get(it.r.parent_id) : undefined;
		if (p) visit(p);
		out.push(it.e);
	};
	items.forEach(visit);
	return out;
}

const hasTableRow = (
	db: SqliteExtensionPort,
	sql: string,
	...args: unknown[]
): boolean => db.prepare(sql).get(...args) !== undefined;

const LWW_SPECS: readonly {
	readonly table: string;
	readonly cols: string;
	readonly pk: readonly string[];
	readonly defs: Readonly<Record<string, unknown>>;
	readonly fk?: (
		db: SqliteExtensionPort,
		r: Record<string, unknown>,
	) => boolean;
}[] = [
	{
		table: "character_profiles",
		cols: "id,name,avatar_media_id,source_blob_id,format,payload_json,ext_json,tags_json,folder,favorite,creator_notes,created_at,updated_at,deleted_at",
		pk: ["id"],
		defs: {
			ext_json: "{}",
			tags_json: "[]",
			favorite: 0,
			creator_notes: "",
		},
	},
	{
		table: "lore_libraries",
		cols: "id,name,description,entries_json,ext_json,created_at,updated_at,deleted_at",
		pk: ["id"],
		defs: { description: "", entries_json: "[]", ext_json: "{}" },
	},
	{
		table: "text_transforms",
		cols: "id,name,find_regex,replace_string,trim_strings_json,placement_json,disabled,display_only,prompt_only,min_depth,max_depth,macro_mode,sort_order,ext_json,updated_at,deleted_at",
		pk: ["id"],
		defs: {
			trim_strings_json: "[]",
			placement_json: "[]",
			disabled: 0,
			display_only: 0,
			prompt_only: 0,
			macro_mode: 0,
			sort_order: 0,
			ext_json: "{}",
		},
	},
	{
		table: "lore_library_links",
		cols: "story_id,library_id,enabled,priority,updated_at,deleted_at",
		pk: ["story_id", "library_id"],
		defs: { enabled: 1, priority: 0 },
		fk: (db, r) =>
			hasTableRow(db, "SELECT 1 FROM stories WHERE id=?", r.story_id) &&
			hasTableRow(db, "SELECT 1 FROM lore_libraries WHERE id=?", r.library_id),
	},
	{
		table: "story_cast_members",
		cols: "story_id,profile_id,entity_id,talkativeness,muted,sort_order,trigger_keywords_json,updated_at,deleted_at",
		pk: ["story_id", "profile_id"],
		defs: {
			talkativeness: 0.5,
			muted: 0,
			sort_order: 0,
			trigger_keywords_json: "[]",
		},
		fk: (db, r) => {
			if (
				!hasTableRow(db, "SELECT 1 FROM stories WHERE id=?", r.story_id) ||
				!hasTableRow(
					db,
					"SELECT 1 FROM character_profiles WHERE id=?",
					r.profile_id,
				)
			) {
				return false;
			}
			if (
				typeof r.entity_id === "string" &&
				!hasTableRow(
					db,
					"SELECT 1 FROM entities WHERE id=? AND story_id=?",
					r.entity_id,
					r.story_id,
				)
			) {
				r.entity_id = null;
			}
			return true;
		},
	},
];

function assertNoActiveReplay(
	store: StoryStore,
	byTable: (t: string) => SyncOplogEntry[],
): void {
	const ids = new Set<string>();
	for (const t of ["stories", "nodes", "player_edits"] as const) {
		for (const e of byTable(t)) {
			const r = JSON.parse(e.payloadJson) as Record<string, unknown>;
			const sid = t === "stories" ? r.id : r.story_id;
			if (typeof sid === "string" && sid.length > 0) ids.add(sid);
		}
	}
	for (const sid of ids) {
		if (store.getActiveStagingReplay(sid) !== null) {
			throw new ReplayConflictError(
				"后台重放正在进行中，暂不能合并同步增量包，请等待重放完成或先中止重放",
			);
		}
	}
}

function parseSyncStatePath(kind: unknown, target: unknown): string[] | null {
	if (typeof target !== "string") return null;
	if (kind === "pref") return ["userWill", target];
	if (kind !== "state") return null;
	try {
		const arr: unknown = JSON.parse(target);
		return Array.isArray(arr) &&
			arr.length > 0 &&
			arr.every((s) => typeof s === "string")
			? arr
			: null;
	} catch {
		return null;
	}
}

/** 解密并幂等、无损合并远端加密增量包：保留所有离线分叉且拒绝明文密钥。 */
export function applyEncryptedSyncDelta(
	store: StoryStore,
	options: {
		readonly passphrase: string;
		readonly envelope: EncryptedSyncEnvelope;
		readonly nowMs?: number;
	},
): SyncApplyDeltaSummary {
	const delta = decryptSyncDeltaEnvelope(options.passphrase, options.envelope);
	captureLocalSyncOplog(store, { nowMs: options.nowMs });
	const db = store.extensionDb;
	const localDev = store.getSyncDeviceId();
	const nowMs = options.nowMs ?? Date.now();
	const stats = {
		applied: 0,
		skipped: 0,
		rejected: 0,
		storiesMerged: 0,
		nodesInserted: 0,
		playerEditsInserted: 0,
		assetsMerged: 0,
		mediaBlobsMerged: 0,
	};
	const touched = new Set<string>();
	const remoteHeads = new Map<string, string>();
	let mergedHlc = store.getSyncLatestHlc();
	const safe = delta.entries.filter((e) => {
		if (isSyncEntrySafe(e.entityTable, e.payloadJson)) return true;
		stats.rejected += 1;
		return false;
	});
	const byTable = (t: string): SyncOplogEntry[] =>
		safe.filter((e) => e.entityTable === t);
	const parseRow = (e: SyncOplogEntry): Record<string, unknown> =>
		JSON.parse(e.payloadJson) as Record<string, unknown>;
	const hasRow = (sql: string, ...args: unknown[]): boolean =>
		hasTableRow(db, sql, ...args);
	const runSql = (sql: string, ...args: unknown[]): void => {
		db.prepare(sql).run(...args);
	};
	const getHeadId = (sid: string): string | null | undefined =>
		(
			db.prepare("SELECT head_node_id FROM stories WHERE id=?").get(sid) as
				| { readonly head_node_id: string | null }
				| undefined
		)?.head_node_id;
	const hasOp = (e: SyncOplogEntry): boolean =>
		hasRow(
			"SELECT 1 FROM sync_oplog WHERE device_id=? AND hlc=? AND entity_table=? AND entity_id=? AND payload_hash=? LIMIT 1",
			e.deviceId,
			e.hlc,
			e.entityTable,
			e.entityId,
			e.payloadHash,
		);
	const maxHlcOf = (t: string, id: string): string | null =>
		(
			db
				.prepare(
					"SELECT MAX(hlc) AS h FROM sync_oplog WHERE entity_table=? AND entity_id=?",
				)
				.get(t, id) as { readonly h: string | null } | undefined
		)?.h ?? null;
	const rec = (
		e: SyncOplogEntry,
		counter:
			| "storiesMerged"
			| "nodesInserted"
			| "playerEditsInserted"
			| "assetsMerged"
			| "mediaBlobsMerged",
	): void => {
		if (!hasOp(e)) store.appendSyncOplogEntry(e);
		mergedHlc = mergeHlc(mergedHlc, e.hlc, localDev, nowMs);
		stats[counter] += 1;
		stats.applied += 1;
	};
	const insertCols = (
		table: string,
		cols: string,
		r: Record<string, unknown>,
		overrides: Readonly<Record<string, unknown>> = {},
	): void => {
		const list = cols.split(",");
		runSql(
			`INSERT INTO ${table} (${cols}) VALUES (${list.map(() => "?").join(",")})`,
			...list.map((c) => (c in overrides ? overrides[c] : (r[c] ?? null))),
		);
	};
	const pendingStateDiffs: Parameters<
		StoryStore["appendStateDiffs"]
	>[0][number][] = [];

	const hasStory = (sid: string): boolean =>
		hasRow("SELECT 1 FROM stories WHERE id=? LIMIT 1", sid);
	const hasNode = (nid: string): boolean =>
		hasRow("SELECT 1 FROM nodes WHERE id=? LIMIT 1", nid);

	db.transaction(() => {
		assertNoActiveReplay(store, byTable);
		for (const e of byTable("media_blobs")) {
			const r = parseRow(e);
			if (
				hasRow(
					"SELECT 1 FROM media_blobs WHERE sha256=? OR id=? LIMIT 1",
					r.sha256,
					r.id,
				)
			) {
				stats.skipped += 1;
				continue;
			}
			insertCols(
				"media_blobs",
				"id,sha256,mime_type,byte_size,kind,filename,created_at",
				r,
				{ filename: r.filename ?? "" },
			);
			rec(e, "mediaBlobsMerged");
		}
		for (const e of byTable("stories")) {
			const r = parseRow(e);
			const sid = String(r.id);
			touched.add(sid);
			if (typeof r.head_node_id === "string")
				remoteHeads.set(sid, r.head_node_id);
			if (!hasStory(sid)) {
				insertCols(
					"stories",
					"id,title,created_at,head_node_id,archived_at,head_revision,card_id,edit_revision",
					r,
					{
						id: sid,
						head_node_id: null,
						head_revision: Number(r.head_revision ?? 0),
						edit_revision: Number(r.edit_revision ?? 0),
					},
				);
				rec(e, "storiesMerged");
			} else {
				const lh = maxHlcOf("stories", sid);
				if (lh === null || compareHlc(e.hlc, lh) > 0) {
					runSql(
						"UPDATE stories SET title=?, archived_at=?, card_id=? WHERE id=?",
						r.title,
						r.archived_at ?? null,
						r.card_id ?? null,
						sid,
					);
					rec(e, "storiesMerged");
				} else stats.skipped += 1;
			}
		}
		for (const e of topoSortNodes(byTable("nodes"))) {
			const r = parseRow(e);
			const [nid, sid] = [String(r.id), String(r.story_id)];
			touched.add(sid);
			if (hasNode(nid) || !hasStory(sid)) {
				stats.skipped += 1;
				continue;
			}
			insertCols("nodes", "id,story_id,parent_id,role,raw,created_at", r, {
				id: nid,
				story_id: sid,
			});
			rec(e, "nodesInserted");
		}
		for (const [sid, rh] of remoteHeads.entries()) {
			const headId = getHeadId(sid);
			if (
				headId !== undefined &&
				hasNode(rh) &&
				(headId === null || (headId !== rh && isAncestor(db, headId, rh)))
			) {
				runSql(
					"UPDATE stories SET head_node_id=?, head_revision=head_revision+1 WHERE id=?",
					rh,
					sid,
				);
			}
		}
		for (const e of byTable("player_edits")) {
			const r = parseRow(e);
			const [uid, sid] = [String(r.sync_uid ?? e.entityId), String(r.story_id)];
			if (
				hasRow("SELECT 1 FROM player_edits WHERE sync_uid=? LIMIT 1", uid) ||
				!hasStory(sid)
			) {
				stats.skipped += 1;
				continue;
			}
			insertCols(
				"player_edits",
				"sync_uid,story_id,node_id,kind,target,value,locked,disabled,source,note,created_at",
				r,
				{
					sync_uid: uid,
					story_id: sid,
					locked: Number(r.locked ?? 0),
					disabled: Number(r.disabled ?? 0),
				},
			);
			if (r.source !== "rejected") {
				runSql(
					"UPDATE stories SET edit_revision = edit_revision + 1 WHERE id = ?",
					sid,
				);
				const path = parseSyncStatePath(r.kind, r.target);
				const anchor =
					typeof r.node_id === "string" && hasNode(r.node_id)
						? r.node_id
						: (getHeadId(sid) ?? null);
				if (path !== null && anchor !== null) {
					const parsed: JsonValue | null =
						typeof r.value === "string" ? JSON.parse(r.value) : null;
					const val =
						r.kind === "pref" && Number(r.disabled ?? 0) === 1 ? null : parsed;
					pendingStateDiffs.push({
						storyId: sid,
						nodeId: anchor,
						path,
						op: val === null ? "delete" : "set",
						value: val,
						source: "player",
						reason: "同步合并玩家修改",
					});
				}
			}
			rec(e, "playerEditsInserted");
		}
		if (pendingStateDiffs.length > 0) store.appendStateDiffs(pendingStateDiffs);
		for (const spec of LWW_SPECS) {
			const cols = spec.cols.split(",");
			const upd = cols.filter(
				(c) => !spec.pk.includes(c) && c !== "created_at",
			);
			const sql = `INSERT INTO ${spec.table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")}) ON CONFLICT(${spec.pk.join(",")}) DO UPDATE SET ${upd.map((c) => `${c}=excluded.${c}`).join(",")}`;
			for (const e of byTable(spec.table)) {
				const lh = maxHlcOf(spec.table, e.entityId);
				const r = parseRow(e);
				if (
					hasOp(e) ||
					(lh !== null && compareHlc(e.hlc, lh) <= 0) ||
					(spec.fk !== undefined && !spec.fk(db, r))
				) {
					stats.skipped += 1;
					continue;
				}
				runSql(
					sql,
					...cols.map((c) =>
						c === "deleted_at"
							? e.op === "delete"
								? (r.deleted_at ?? e.createdAt)
								: (r.deleted_at ?? null)
							: (r[c] ?? spec.defs[c] ?? null),
					),
				);
				rec(e, "assetsMerged");
			}
		}
		if (mergedHlc !== null) store.setSyncLatestHlc(mergedHlc);
	})();

	let branchCount = 0;
	const divergingStoryIds: string[] = [];
	for (const sid of touched) {
		const row = db
			.prepare(
				"SELECT COUNT(*) AS cnt FROM nodes n WHERE n.story_id=? AND NOT EXISTS (SELECT 1 FROM nodes c WHERE c.parent_id=n.id)",
			)
			.get(sid) as { readonly cnt: number };
		branchCount += row.cnt;
		if (row.cnt > 1) divergingStoryIds.push(sid);
	}
	return { ...stats, branchCount, divergingStoryIds, mergedHlc };
}
