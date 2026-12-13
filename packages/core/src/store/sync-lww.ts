import type { PlayerEdit } from "../domain/edits.js";
import type { SqliteExtensionPort } from "../domain/ports.js";
import type { JsonValue } from "../json.js";
import type { NewStateDiff } from "../timeline.js";
import { compareHlc } from "./repos/sync-oplog.js";

export interface SyncLwwKey {
	readonly hlc: string;
	readonly deviceId: string;
	readonly opId: string;
}

/** 确定性 LWW 全序比较：先按 HLC 比较，同 HLC 按 deviceId 字典序，再按 opId 字典序。 */
export function compareSyncLwwKey(a: SyncLwwKey, b: SyncLwwKey): number {
	const hlcCmp = compareHlc(a.hlc, b.hlc);
	if (hlcCmp !== 0) return hlcCmp;
	if (a.deviceId !== b.deviceId) return a.deviceId < b.deviceId ? -1 : 1;
	if (a.opId !== b.opId) return a.opId < b.opId ? -1 : 1;
	return 0;
}

export function parseSyncStatePath(
	kind: unknown,
	target: unknown,
): string[] | null {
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

export interface TouchedPlayerEditSlot {
	readonly storyId: string;
	readonly anchorNodeId: string;
	readonly path: readonly string[];
	readonly pathKey: string;
}

interface PlayerEditWithOplogRow {
	readonly sync_uid: string | null;
	readonly story_id: string;
	readonly node_id: string | null;
	readonly kind: string;
	readonly target: string;
	readonly value: string | null;
	readonly disabled: number;
	readonly source: string;
	readonly id: number;
	readonly hlc: string | null;
	readonly device_id: string | null;
}

function loadOplogMetaForUids(
	db: SqliteExtensionPort,
	syncUids: readonly string[],
): Map<string, SyncLwwKey> {
	const map = new Map<string, SyncLwwKey>();
	if (syncUids.length === 0) return map;
	const placeholders = syncUids.map(() => "?").join(",");
	const rows = db
		.prepare(
			`SELECT entity_id, hlc, device_id FROM sync_oplog WHERE entity_table='player_edits' AND entity_id IN (${placeholders})`,
		)
		.all(...syncUids) as {
		readonly entity_id: string;
		readonly hlc: string;
		readonly device_id: string;
	}[];
	for (const row of rows) {
		const candidate: SyncLwwKey = {
			hlc: row.hlc,
			deviceId: row.device_id,
			opId: row.entity_id,
		};
		const prev = map.get(row.entity_id);
		if (prev === undefined || compareSyncLwwKey(candidate, prev) > 0) {
			map.set(row.entity_id, candidate);
		}
	}
	return map;
}

/**
 * 针对同步合入触碰到的 `(storyId, anchorNodeId, path)` 槽位，
 * 在本地已有与本次合入的全部非 rejected `player_edits` 中按确定性 max-HLC LWW 选出唯一胜者；
 * 仅当胜者属于本次新插入集合时才生成待落盘的 `state_diffs`，消除到达顺序分叉。
 */
export function resolveWinningPlayerEditDiffs(
	db: SqliteExtensionPort,
	touchedSlots: readonly TouchedPlayerEditSlot[],
	newlyInsertedUids: ReadonlySet<string>,
	resolveAnchor: (storyId: string, nodeId: unknown) => string | null,
): NewStateDiff[] {
	if (touchedSlots.length === 0 || newlyInsertedUids.size === 0) return [];
	const byStory = new Map<string, TouchedPlayerEditSlot[]>();
	for (const slot of touchedSlots) {
		const list = byStory.get(slot.storyId) ?? [];
		list.push(slot);
		byStory.set(slot.storyId, list);
	}
	const out: NewStateDiff[] = [];
	for (const [storyId, slots] of byStory.entries()) {
		const wantedKeys = new Set(
			slots.map((s) => `${s.anchorNodeId}\u0000${s.pathKey}`),
		);
		const rows = db
			.prepare(
				"SELECT id, sync_uid, story_id, node_id, kind, target, value, disabled, source FROM player_edits WHERE story_id=? AND source != 'rejected' ORDER BY id ASC",
			)
			.all(storyId) as Omit<PlayerEditWithOplogRow, "hlc" | "device_id">[];
		const uids = rows
			.map((r) => r.sync_uid)
			.filter((u): u is string => typeof u === "string" && u.length > 0);
		const oplogMeta = loadOplogMetaForUids(db, uids);

		const bestByKey = new Map<
			string,
			{
				readonly row: Omit<PlayerEditWithOplogRow, "hlc" | "device_id">;
				readonly key: SyncLwwKey;
				readonly slot: TouchedPlayerEditSlot;
			}
		>();
		const slotByKey = new Map(
			slots.map((s) => [`${s.anchorNodeId}\u0000${s.pathKey}`, s]),
		);

		for (const row of rows) {
			const path = parseSyncStatePath(row.kind, row.target);
			if (path === null) continue;
			const anchor = resolveAnchor(storyId, row.node_id);
			if (anchor === null) continue;
			const composite = `${anchor}\u0000${JSON.stringify(path)}`;
			if (!wantedKeys.has(composite)) continue;
			const slot = slotByKey.get(composite);
			if (slot === undefined) continue;
			const meta =
				row.sync_uid !== null ? oplogMeta.get(row.sync_uid) : undefined;
			const key: SyncLwwKey = meta ?? {
				hlc: "",
				deviceId: "",
				opId: row.sync_uid ?? String(row.id),
			};
			const prev = bestByKey.get(composite);
			if (
				prev === undefined ||
				compareSyncLwwKey(key, prev.key) > 0 ||
				(compareSyncLwwKey(key, prev.key) === 0 && row.id > prev.row.id)
			) {
				bestByKey.set(composite, { row, key, slot });
			}
		}

		for (const { row, slot } of bestByKey.values()) {
			if (row.sync_uid === null || !newlyInsertedUids.has(row.sync_uid)) {
				continue;
			}
			const parsed: JsonValue | null =
				typeof row.value === "string"
					? (JSON.parse(row.value) as JsonValue)
					: null;
			const val =
				row.kind === "pref" && Number(row.disabled ?? 0) === 1 ? null : parsed;
			out.push(
				val === null
					? {
							storyId,
							nodeId: slot.anchorNodeId,
							path: [...slot.path],
							op: "delete",
							source: "player",
							reason: "同步合并玩家修改",
						}
					: {
							storyId,
							nodeId: slot.anchorNodeId,
							path: [...slot.path],
							op: "set",
							value: val,
							source: "player",
							reason: "同步合并玩家修改",
						},
			);
		}
	}
	return out;
}

/**
 * 为 `resolveEffectivePlayerEdits` 提供跨端到达顺序无关的严格全序排列：
 * - 组 -1：历史无 `sync_uid` 行（按 `id ASC`）
 * - 组  0：已进入 `sync_oplog` 的同步行（按 `(hlc, deviceId, syncUid)` 确定性 LWW 升序，同键按 `id ASC`）
 * - 组  1：尚未物化入 `sync_oplog` 的本地最新行（按 `id ASC`，始终晚于已同步历史）
 */
export function sortPlayerEditsForLww(
	db: SqliteExtensionPort,
	edits: readonly PlayerEdit[],
): readonly PlayerEdit[] {
	if (edits.length <= 1) return edits;
	const uids = edits
		.map((e) => e.syncUid)
		.filter((u): u is string => typeof u === "string" && u.length > 0);
	if (uids.length === 0) return edits;
	const oplogMeta = loadOplogMetaForUids(db, uids);
	if (oplogMeta.size === 0) return edits;

	const groupOf = (e: PlayerEdit): number => {
		if (typeof e.syncUid !== "string" || e.syncUid.length === 0) return -1;
		return oplogMeta.has(e.syncUid) ? 0 : 1;
	};

	return [...edits].sort((a, b) => {
		const ga = groupOf(a);
		const gb = groupOf(b);
		if (ga !== gb) return ga - gb;
		if (ga === 0) {
			const ma = oplogMeta.get(a.syncUid as string) as SyncLwwKey;
			const mb = oplogMeta.get(b.syncUid as string) as SyncLwwKey;
			const cmp = compareSyncLwwKey(ma, mb);
			if (cmp !== 0) return cmp;
		}
		return a.id - b.id;
	});
}
