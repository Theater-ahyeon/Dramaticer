import {
	createCipheriv,
	createDecipheriv,
	randomBytes,
	scryptSync,
} from "node:crypto";
import type { SqliteExtensionPort } from "../domain/ports.js";
import { isJsonObject } from "../json.js";
import {
	type SyncOplogEntry,
	captureLocalSyncOplog,
	compareHlc,
	isSyncEntrySafe,
	mergeHlc,
} from "./repos/sync-oplog.js";
import type { StoryStore } from "./story-store.js";

export {
	type AppendSyncOplogInput,
	type HlcTimestamp,
	type ListSyncOplogOptions,
	SYNC_ALLOWED_TABLES,
	type SyncOplogEntry,
	type SyncOplogOp,
	type SyncOplogState,
	captureLocalSyncOplog,
	compareHlc,
	computeSyncPayloadHash,
	formatHlc,
	isSyncEntrySafe,
	mergeHlc,
	parseHlc,
	tickHlc,
} from "./repos/sync-oplog.js";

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

export interface SyncDeltaPayload {
	readonly version: 1;
	readonly sourceDeviceId: string;
	readonly exportedAt: string;
	readonly fromSeq: number;
	readonly toSeq: number;
	readonly latestHlc: string | null;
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

export class SyncSecretViolationError extends Error {
	readonly code = "sync_secret_violation";
	constructor(message: string) {
		super(message);
		this.name = "SyncSecretViolationError";
	}
}

const DEFAULT_KDF: EncryptedSyncKdfParams = {
	N: 16384,
	r: 8,
	p: 1,
	keyLen: 32,
};

function envelopeAad(m: {
	readonly sourceDeviceId: string;
	readonly fromSeq: number;
	readonly toSeq: number;
}): Buffer {
	return Buffer.from(
		`dramaticer-sync-v1:${m.sourceDeviceId}:${m.fromSeq}:${m.toSeq}`,
		"utf8",
	);
}

function assertPassAndKdf(
	passphrase: string,
	kdf: EncryptedSyncKdfParams,
): void {
	if (typeof passphrase !== "string" || passphrase.trim().length === 0) {
		throw new SyncDecryptionError("同步加密口令不能为空");
	}
	const pow2 =
		Number.isInteger(kdf.N) &&
		kdf.N >= 1024 &&
		kdf.N <= 131072 &&
		(kdf.N & (kdf.N - 1)) === 0;
	if (
		!pow2 ||
		!Number.isInteger(kdf.r) ||
		kdf.r < 1 ||
		kdf.r > 16 ||
		!Number.isInteger(kdf.p) ||
		kdf.p < 1 ||
		kdf.p > 8 ||
		kdf.keyLen !== 32
	) {
		throw new SyncDecryptionError("同步信封 KDF 参数不合法");
	}
}

function isEntryRecord(v: unknown): v is SyncOplogEntry {
	return (
		isJsonObject(v) &&
		typeof v.seq === "number" &&
		typeof v.hlc === "string" &&
		typeof v.deviceId === "string" &&
		typeof v.entityTable === "string" &&
		typeof v.entityId === "string" &&
		(v.op === "upsert" || v.op === "delete") &&
		typeof v.payloadHash === "string" &&
		typeof v.payloadJson === "string" &&
		typeof v.createdAt === "string"
	);
}

function isDeltaPayload(v: unknown): v is SyncDeltaPayload {
	return (
		isJsonObject(v) &&
		v.version === 1 &&
		typeof v.sourceDeviceId === "string" &&
		typeof v.exportedAt === "string" &&
		typeof v.fromSeq === "number" &&
		typeof v.toSeq === "number" &&
		(v.latestHlc === null || typeof v.latestHlc === "string") &&
		Array.isArray(v.entries) &&
		v.entries.every(isEntryRecord)
	);
}

export function encryptSyncDeltaEnvelope(
	passphrase: string,
	delta: SyncDeltaPayload,
	options: { readonly kdfParams?: EncryptedSyncKdfParams } = {},
): EncryptedSyncEnvelope {
	const kdfParams = options.kdfParams ?? DEFAULT_KDF;
	assertPassAndKdf(passphrase, kdfParams);
	const salt = randomBytes(16);
	const iv = randomBytes(12);
	const key = scryptSync(passphrase, salt, kdfParams.keyLen, {
		N: kdfParams.N,
		r: kdfParams.r,
		p: kdfParams.p,
	});
	const cipher = createCipheriv("aes-256-gcm", key, iv);
	cipher.setAAD(envelopeAad(delta));
	const pt = Buffer.from(JSON.stringify(delta), "utf8");
	const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
	return {
		version: 1,
		kdf: "scrypt",
		kdfParams,
		cipher: "aes-256-gcm",
		saltBase64: salt.toString("base64"),
		ivBase64: iv.toString("base64"),
		authTagBase64: cipher.getAuthTag().toString("base64"),
		ciphertextBase64: ct.toString("base64"),
		exportedAt: delta.exportedAt,
		sourceDeviceId: delta.sourceDeviceId,
		fromSeq: delta.fromSeq,
		toSeq: delta.toSeq,
		latestHlc: delta.latestHlc,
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
	) {
		throw new SyncDecryptionError("不支持的同步加密信封版本或算法");
	}
	assertPassAndKdf(passphrase, envelope.kdfParams);
	const salt = Buffer.from(envelope.saltBase64, "base64");
	const iv = Buffer.from(envelope.ivBase64, "base64");
	const tag = Buffer.from(envelope.authTagBase64, "base64");
	const ct = Buffer.from(envelope.ciphertextBase64, "base64");
	if (salt.length < 8 || iv.length !== 12 || tag.length !== 16) {
		throw new SyncDecryptionError("同步加密信封参数长度非法");
	}
	try {
		const key = scryptSync(passphrase, salt, envelope.kdfParams.keyLen, {
			N: envelope.kdfParams.N,
			r: envelope.kdfParams.r,
			p: envelope.kdfParams.p,
		});
		const dec = createDecipheriv("aes-256-gcm", key, iv);
		dec.setAAD(envelopeAad(envelope));
		dec.setAuthTag(tag);
		const text = Buffer.concat([dec.update(ct), dec.final()]).toString("utf8");
		const parsed: unknown = JSON.parse(text);
		if (!isDeltaPayload(parsed)) {
			throw new SyncDecryptionError("解密后的同步载荷结构损坏");
		}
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
	const envelope = encryptSyncDeltaEnvelope(options.passphrase, delta, {
		...(options.kdfParams === undefined
			? {}
			: { kdfParams: options.kdfParams }),
	});
	const cnt = (t: string): number =>
		safe.filter((e) => e.entityTable === t).length;
	return {
		envelope,
		summary: {
			sourceDeviceId: state.deviceId,
			entryCount: safe.length,
			storyCount: cnt("stories"),
			nodeCount: cnt("nodes"),
			playerEditCount: cnt("player_edits"),
			assetCount:
				cnt("character_profiles") +
				cnt("lore_libraries") +
				cnt("lore_library_links") +
				cnt("text_transforms") +
				cnt("story_cast_members"),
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
	const seen = new Set<string>();
	while (cur !== null && !seen.has(cur)) {
		if (cur === ancestorId) return true;
		seen.add(cur);
		const r = db.prepare("SELECT parent_id FROM nodes WHERE id = ?").get(cur) as
			| { readonly parent_id: string | null }
			| undefined;
		cur = r?.parent_id ?? null;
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
		const parent =
			typeof it.r.parent_id === "string" ? byId.get(it.r.parent_id) : undefined;
		if (parent !== undefined) visit(parent);
		out.push(it.e);
	};
	for (const it of items) visit(it);
	return out;
}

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
			avatar_media_id: null,
			source_blob_id: null,
			ext_json: "{}",
			tags_json: "[]",
			folder: null,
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
			min_depth: null,
			max_depth: null,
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
			db.prepare("SELECT 1 FROM stories WHERE id = ?").get(r.story_id) !==
				undefined &&
			db
				.prepare("SELECT 1 FROM lore_libraries WHERE id = ?")
				.get(r.library_id) !== undefined,
	},
	{
		table: "story_cast_members",
		cols: "story_id,profile_id,entity_id,talkativeness,muted,sort_order,trigger_keywords_json,updated_at,deleted_at",
		pk: ["story_id", "profile_id"],
		defs: {
			entity_id: null,
			talkativeness: 0.5,
			muted: 0,
			sort_order: 0,
			trigger_keywords_json: "[]",
		},
		fk: (db, r) => {
			if (
				db.prepare("SELECT 1 FROM stories WHERE id = ?").get(r.story_id) ===
					undefined ||
				db
					.prepare("SELECT 1 FROM character_profiles WHERE id = ?")
					.get(r.profile_id) === undefined
			) {
				return false;
			}
			if (
				typeof r.entity_id === "string" &&
				db
					.prepare("SELECT 1 FROM entities WHERE id = ? AND story_id = ?")
					.get(r.entity_id, r.story_id) === undefined
			) {
				r.entity_id = null;
			}
			return true;
		},
	},
];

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
	let applied = 0;
	let skipped = 0;
	let rejected = 0;
	let storiesMerged = 0;
	let nodesInserted = 0;
	let playerEditsInserted = 0;
	let assetsMerged = 0;
	let mediaBlobsMerged = 0;
	const touched = new Set<string>();
	const remoteHeads = new Map<string, string>();
	let mergedHlc = store.getSyncLatestHlc();

	const safe = delta.entries.filter((e) => {
		if (!isSyncEntrySafe(e.entityTable, e.payloadJson)) {
			rejected += 1;
			return false;
		}
		return true;
	});
	const byTable = (t: string): SyncOplogEntry[] =>
		safe.filter((e) => e.entityTable === t);
	const hasOp = (e: SyncOplogEntry): boolean =>
		db
			.prepare(
				"SELECT 1 FROM sync_oplog WHERE device_id=? AND hlc=? AND entity_table=? AND entity_id=? AND payload_hash=? LIMIT 1",
			)
			.get(e.deviceId, e.hlc, e.entityTable, e.entityId, e.payloadHash) !==
		undefined;
	const maxHlcOf = (t: string, id: string): string | null =>
		(
			db
				.prepare(
					"SELECT MAX(hlc) AS h FROM sync_oplog WHERE entity_table=? AND entity_id=?",
				)
				.get(t, id) as { readonly h: string | null } | undefined
		)?.h ?? null;
	const rec = (e: SyncOplogEntry): void => {
		if (!hasOp(e)) store.appendSyncOplogEntry(e);
		mergedHlc = mergeHlc(mergedHlc, e.hlc, localDev, nowMs);
	};

	db.transaction(() => {
		for (const e of byTable("media_blobs")) {
			const r = JSON.parse(e.payloadJson) as Record<string, unknown>;
			if (
				db
					.prepare("SELECT 1 FROM media_blobs WHERE sha256=? OR id=? LIMIT 1")
					.get(r.sha256, r.id) !== undefined
			) {
				skipped += 1;
				continue;
			}
			db.prepare(
				"INSERT INTO media_blobs (id,sha256,mime_type,byte_size,kind,filename,created_at) VALUES (?,?,?,?,?,?,?)",
			).run(
				r.id,
				r.sha256,
				r.mime_type,
				r.byte_size,
				r.kind,
				r.filename ?? "",
				r.created_at,
			);
			rec(e);
			mediaBlobsMerged += 1;
			applied += 1;
		}
		for (const e of byTable("stories")) {
			const r = JSON.parse(e.payloadJson) as Record<string, unknown>;
			const sid = String(r.id);
			touched.add(sid);
			if (typeof r.head_node_id === "string")
				remoteHeads.set(sid, r.head_node_id);
			if (
				db.prepare("SELECT 1 FROM stories WHERE id=?").get(sid) === undefined
			) {
				db.prepare(
					"INSERT INTO stories (id,title,created_at,head_node_id,archived_at,head_revision,card_id,edit_revision) VALUES (?,?,?,NULL,?,?,?,?)",
				).run(
					sid,
					r.title,
					r.created_at,
					r.archived_at ?? null,
					Number(r.head_revision ?? 0),
					r.card_id ?? null,
					Number(r.edit_revision ?? 0),
				);
				rec(e);
				storiesMerged += 1;
				applied += 1;
			} else {
				const lh = maxHlcOf("stories", sid);
				if (lh === null || compareHlc(e.hlc, lh) > 0) {
					db.prepare(
						"UPDATE stories SET title=?, archived_at=?, card_id=? WHERE id=?",
					).run(r.title, r.archived_at ?? null, r.card_id ?? null, sid);
					rec(e);
					storiesMerged += 1;
					applied += 1;
				} else skipped += 1;
			}
		}
		for (const e of topoSortNodes(byTable("nodes"))) {
			const r = JSON.parse(e.payloadJson) as Record<string, unknown>;
			const nid = String(r.id);
			const sid = String(r.story_id);
			touched.add(sid);
			if (
				db.prepare("SELECT 1 FROM nodes WHERE id=? LIMIT 1").get(nid) !==
					undefined ||
				db.prepare("SELECT 1 FROM stories WHERE id=? LIMIT 1").get(sid) ===
					undefined
			) {
				skipped += 1;
				continue;
			}
			db.prepare(
				"INSERT INTO nodes (id,story_id,parent_id,role,raw,created_at) VALUES (?,?,?,?,?,?)",
			).run(nid, sid, r.parent_id ?? null, r.role, r.raw, r.created_at);
			rec(e);
			nodesInserted += 1;
			applied += 1;
		}
		for (const [sid, rh] of remoteHeads.entries()) {
			const st = db
				.prepare("SELECT head_node_id FROM stories WHERE id=?")
				.get(sid) as { readonly head_node_id: string | null } | undefined;
			if (
				st === undefined ||
				db.prepare("SELECT 1 FROM nodes WHERE id=?").get(rh) === undefined
			) {
				continue;
			}
			if (
				st.head_node_id === null ||
				(st.head_node_id !== rh && isAncestor(db, st.head_node_id, rh))
			) {
				db.prepare(
					"UPDATE stories SET head_node_id=?, head_revision=head_revision+1 WHERE id=?",
				).run(rh, sid);
			}
		}
		for (const e of byTable("player_edits")) {
			const r = JSON.parse(e.payloadJson) as Record<string, unknown>;
			const uid = String(r.sync_uid ?? e.entityId);
			const sid = String(r.story_id);
			if (
				db
					.prepare("SELECT 1 FROM player_edits WHERE sync_uid=? LIMIT 1")
					.get(uid) !== undefined ||
				db.prepare("SELECT 1 FROM stories WHERE id=? LIMIT 1").get(sid) ===
					undefined
			) {
				skipped += 1;
				continue;
			}
			db.prepare(
				"INSERT INTO player_edits (sync_uid,story_id,node_id,kind,target,value,locked,disabled,source,note,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
			).run(
				uid,
				sid,
				r.node_id ?? null,
				r.kind,
				r.target,
				r.value ?? null,
				Number(r.locked ?? 0),
				Number(r.disabled ?? 0),
				r.source,
				r.note ?? null,
				r.created_at,
			);
			rec(e);
			playerEditsInserted += 1;
			applied += 1;
		}
		for (const spec of LWW_SPECS) {
			const cols = spec.cols.split(",");
			const upd = cols.filter(
				(c) => !spec.pk.includes(c) && c !== "created_at",
			);
			const sql = `INSERT INTO ${spec.table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")}) ON CONFLICT(${spec.pk.join(",")}) DO UPDATE SET ${upd.map((c) => `${c}=excluded.${c}`).join(",")}`;
			for (const e of byTable(spec.table)) {
				const lh = maxHlcOf(spec.table, e.entityId);
				if (hasOp(e) || (lh !== null && compareHlc(e.hlc, lh) <= 0)) {
					skipped += 1;
					continue;
				}
				const r = JSON.parse(e.payloadJson) as Record<string, unknown>;
				if (spec.fk !== undefined && !spec.fk(db, r)) {
					skipped += 1;
					continue;
				}
				db.prepare(sql).run(
					...cols.map((c) =>
						c === "deleted_at"
							? e.op === "delete"
								? (r.deleted_at ?? e.createdAt)
								: (r.deleted_at ?? null)
							: r[c] !== undefined
								? r[c]
								: (spec.defs[c] ?? null),
					),
				);
				rec(e);
				assetsMerged += 1;
				applied += 1;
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
	return {
		applied,
		skipped,
		rejected,
		branchCount,
		storiesMerged,
		nodesInserted,
		playerEditsInserted,
		assetsMerged,
		mediaBlobsMerged,
		divergingStoryIds,
		mergedHlc,
	};
}
