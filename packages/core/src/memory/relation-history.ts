import { normalizeEntityName } from "../entity.js";
import { isJsonObject } from "../json.js";
import type { StoryStore } from "../store/story-store.js";
import { indexPath, requireAnchor } from "./view-shared.js";

export const RELATION_TRACK_FIELDS = [
	"affectionInner",
	"affectionOuter",
] as const;

export interface RelationChange {
	readonly nodeId: string;
	readonly floorNo: number | null;
	readonly field: string;
	readonly from: unknown;
	readonly to: unknown;
	readonly reason: string | null;
	readonly source: string;
}

export interface RelationPairHistory {
	readonly from: string;
	readonly to: string;
	readonly current: Readonly<Record<string, unknown>>;
	readonly changes: readonly RelationChange[];
	readonly lastFloorNo: number | null;
}

export interface RelationHistoryView {
	readonly storyId: string;
	readonly nodeId: string | null;
	readonly pairs: readonly {
		readonly from: string;
		readonly to: string;
		readonly changeCount: number;
		readonly lastFloorNo: number | null;
	}[];
	readonly selected: RelationPairHistory | null;
}

interface PairRecord {
	readonly from: string;
	readonly to: string;
	readonly current: Record<string, unknown>;
	changeCount: number;
	lastFloorNo: number | null;
}

function compareChanges(a: RelationChange, b: RelationChange): number {
	if (a.floorNo === null) return b.floorNo === null ? 0 : 1;
	if (b.floorNo === null) return -1;
	return a.floorNo - b.floorNo;
}

/** 从逐楼台账 diff 派生人物对的关系历史；快照只提供当前值。 */
export function readRelationHistory(
	store: StoryStore,
	storyId: string,
	nodeId?: string | null,
	pair?: { readonly from: string; readonly to: string } | null,
): RelationHistoryView {
	const anchor = requireAnchor(store, storyId, nodeId ?? null);
	if (anchor === null) {
		return { storyId, nodeId: null, pairs: [], selected: null };
	}
	const { floorOf } = indexPath(store, anchor);
	const canonicalNames = new Map<string, string>();
	const canonicalKeys = new Map<string, string>();
	for (const entity of store.listEntities(storyId)) {
		const canonicalKey = normalizeEntityName(entity.name);
		if (canonicalKey.length === 0) continue;
		for (const name of [entity.name, ...entity.aliases]) {
			const normalized = normalizeEntityName(name);
			if (normalized.length === 0) continue;
			if (!canonicalNames.has(normalized)) {
				canonicalNames.set(normalized, entity.name);
			}
			if (!canonicalKeys.has(normalized)) {
				canonicalKeys.set(normalized, canonicalKey);
			}
		}
	}
	const pairKey = (from: string, to: string): string | null => {
		const normalizedFrom = normalizeEntityName(from);
		const normalizedTo = normalizeEntityName(to);
		if (normalizedFrom.length === 0 || normalizedTo.length === 0) return null;
		const canonicalFrom = canonicalKeys.get(normalizedFrom) ?? normalizedFrom;
		const canonicalTo = canonicalKeys.get(normalizedTo) ?? normalizedTo;
		return `${canonicalFrom}\0${canonicalTo}`;
	};

	const pairs = new Map<string, PairRecord>();
	const resolvePair = (
		rawFrom: string,
		rawTo: string,
	): { readonly key: string; readonly pair: PairRecord } | null => {
		const key = pairKey(rawFrom, rawTo);
		if (key === null) return null;
		const existing = pairs.get(key);
		if (existing !== undefined) return { key, pair: existing };
		const normalizedFrom = normalizeEntityName(rawFrom);
		const normalizedTo = normalizeEntityName(rawTo);
		const created: PairRecord = {
			from: canonicalNames.get(normalizedFrom) ?? rawFrom.trim(),
			to: canonicalNames.get(normalizedTo) ?? rawTo.trim(),
			current: {},
			changeCount: 0,
			lastFloorNo: null,
		};
		pairs.set(key, created);
		return { key, pair: created };
	};

	const snapshot = store.getStateSnapshot(anchor).state;
	const relation = snapshot.relation;
	const snapshotFields = new Map<string, Map<string, unknown>>();
	const snapshotByRawPair = new Map<string, Record<string, unknown>>();
	if (isJsonObject(relation)) {
		for (const [from, targets] of Object.entries(relation)) {
			if (!isJsonObject(targets)) continue;
			for (const [to, current] of Object.entries(targets)) {
				if (!isJsonObject(current)) continue;
				const resolved = resolvePair(from, to);
				if (resolved === null) continue;
				snapshotByRawPair.set(`${from}\0${to}`, current);
				let fields = snapshotFields.get(resolved.key);
				if (fields === undefined) {
					fields = new Map();
					snapshotFields.set(resolved.key, fields);
				}
				for (const [field, value] of Object.entries(current)) {
					fields.set(field, value);
				}
			}
		}
	}

	const changesByPair = new Map<string, RelationChange[]>();
	const replayedFields = new Map<string, Map<string, unknown>>();
	const latestFieldSources = new Map<
		string,
		Map<
			string,
			{ readonly from: string; readonly to: string; readonly deleted: boolean }
		>
	>();
	const diffs = store.getStateDiffsAlongPath(anchor);
	for (const diff of diffs) {
		if (diff.path[0] !== "relation" || diff.path.length !== 4) continue;
		const from = diff.path[1];
		const to = diff.path[2];
		const field = diff.path[3];
		if (from === undefined || to === undefined || field === undefined) continue;
		const resolved = resolvePair(from, to);
		if (resolved === null) continue;
		let fields = replayedFields.get(resolved.key);
		if (fields === undefined) {
			fields = new Map();
			replayedFields.set(resolved.key, fields);
		}
		const change: RelationChange = {
			nodeId: diff.nodeId,
			floorNo: floorOf.get(diff.nodeId) ?? null,
			field,
			from: fields.get(field) ?? null,
			to: diff.op === "delete" ? null : diff.value,
			reason: diff.reason,
			source: diff.source,
		};
		const changes = changesByPair.get(resolved.key);
		if (changes === undefined) changesByPair.set(resolved.key, [change]);
		else changes.push(change);
		if (diff.op === "delete") fields.delete(field);
		else fields.set(field, diff.value);
		let sources = latestFieldSources.get(resolved.key);
		if (sources === undefined) {
			sources = new Map();
			latestFieldSources.set(resolved.key, sources);
		}
		sources.set(field, {
			from,
			to,
			deleted: diff.op === "delete",
		});
		resolved.pair.changeCount += 1;
		if (
			change.floorNo !== null &&
			(resolved.pair.lastFloorNo === null ||
				change.floorNo > resolved.pair.lastFloorNo)
		) {
			resolved.pair.lastFloorNo = change.floorNo;
		}
	}

	for (const [key, entry] of pairs) {
		const fields = snapshotFields.get(key);
		if (fields !== undefined) Object.assign(entry.current, fields);
		const sources = latestFieldSources.get(key);
		if (sources === undefined) continue;
		for (const [field, source] of sources) {
			if (source.deleted) {
				delete entry.current[field];
				continue;
			}
			const exact = snapshotByRawPair.get(`${source.from}\0${source.to}`);
			if (exact !== undefined && Object.hasOwn(exact, field)) {
				entry.current[field] = exact[field];
			}
		}
	}

	const entries = [...pairs.values()].map((entry) => ({
		from: entry.from,
		to: entry.to,
		changeCount: entry.changeCount,
		lastFloorNo: entry.lastFloorNo,
	}));
	entries.sort(
		(a, b) =>
			(b.lastFloorNo ?? -1) - (a.lastFloorNo ?? -1) ||
			a.from.localeCompare(b.from, "zh-CN") ||
			a.to.localeCompare(b.to, "zh-CN"),
	);

	const selectedKey =
		pair === undefined || pair === null ? null : pairKey(pair.from, pair.to);
	const selectedPair =
		selectedKey === null ? undefined : pairs.get(selectedKey);
	const selected: RelationPairHistory | null =
		selectedPair === undefined
			? null
			: {
					from: selectedPair.from,
					to: selectedPair.to,
					current: selectedPair.current,
					changes: (changesByPair.get(selectedKey ?? "") ?? []).sort(
						compareChanges,
					),
					lastFloorNo: selectedPair.lastFloorNo,
				};
	return { storyId, nodeId: anchor, pairs: entries, selected };
}
