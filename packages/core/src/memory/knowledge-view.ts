import { normalizeEntityName } from "../entity.js";
import {
	readKnowledgePositions,
	splitKnowledgeKey,
} from "../ledger/character-profile.js";
import type { StoryStore } from "../store/story-store.js";
import {
	type MemorySecret,
	readAllPathEvents,
	readMemorySecrets,
} from "./epistemic.js";
import { indexPath, requireAnchor } from "./view-shared.js";

/** 一条与知情范围有关的事实；全部字段来自 readMemorySecrets 的投影。 */
export interface KnowledgeFact {
	readonly id: string;
	readonly text: string;
	readonly floorNo: number | null;
	readonly nodeId: string | null;
	readonly knowers: readonly string[];
	readonly unlockWhen: string | null;
	readonly locked: boolean;
	readonly edited: boolean;
}

/** 他知情的事实。 */
export interface KnownFact extends KnowledgeFact {
	/** 何时得知：knowledge 台账写下这一条的楼层；没有记录时为 null。 */
	readonly learnedFloorNo: number | null;
	readonly learnedNodeId: string | null;
}

/** 他误以为的事。 */
export interface MistakenFact extends KnowledgeFact {
	readonly belief: string;
}

/** 一个人物的认知边界。 */
export interface CharacterKnowledge {
	readonly who: string;
	readonly known: readonly KnownFact[];
	readonly mistaken: readonly MistakenFact[];
	/** 知情者名单里没有他的事实；口径是「尚未记录」，不是断言他不知道。 */
	readonly unrecorded: readonly KnowledgeFact[];
}

/** 人物选择器里的一行。 */
export interface KnowledgeCastEntry {
	readonly who: string;
	readonly knownCount: number;
	readonly mistakenCount: number;
	readonly unrecordedCount: number;
	/** 最近一次出场的楼层号；没有记录时为 null。 */
	readonly lastFloorNo: number | null;
}

export interface KnowledgeView {
	readonly storyId: string;
	readonly nodeId: string | null;
	/** 按最近出场楼层降序，其次按名字。 */
	readonly cast: readonly KnowledgeCastEntry[];
	/** 未指定人物或人物不存在时为 null。 */
	readonly selected: CharacterKnowledge | null;
}

interface CastMember {
	readonly who: string;
	lastFloorNo: number | null;
}

function factOf(secret: MemorySecret): KnowledgeFact {
	return {
		id: secret.id,
		text: secret.text,
		floorNo: secret.floorNo,
		nodeId: secret.nodeId,
		knowers: secret.knowers,
		unlockWhen: secret.unlockWhen,
		locked: secret.locked,
		edited: secret.edited,
	};
}

function compareFacts(
	a: { readonly floorNo: number | null },
	b: { readonly floorNo: number | null },
): number {
	if (a.floorNo === null) return b.floorNo === null ? 0 : 1;
	if (b.floorNo === null) return -1;
	return a.floorNo - b.floorNo;
}

/** 从已有秘密投影派生人物认知边界，不读取模型、不生成新的叙事事实。 */
export function readKnowledgeView(
	store: StoryStore,
	storyId: string,
	nodeId?: string | null,
	who?: string | null,
): KnowledgeView {
	const anchor = requireAnchor(store, storyId, nodeId ?? null);
	if (anchor === null) {
		return { storyId, nodeId: null, cast: [], selected: null };
	}
	const { floorOf } = indexPath(store, anchor);
	const secrets = readMemorySecrets(store, storyId, anchor, {
		allEvents: true,
	});
	const entityNameByNorm = new Map<string, string>();
	for (const entity of store.listEntities(storyId)) {
		const normalized = normalizeEntityName(entity.name);
		if (normalized.length > 0 && !entityNameByNorm.has(normalized)) {
			entityNameByNorm.set(normalized, entity.name);
		}
	}
	const cast = new Map<string, CastMember>();
	const addCast = (rawName: string): string | null => {
		const normalized = normalizeEntityName(rawName);
		if (normalized.length === 0) return null;
		const existing = cast.get(normalized);
		if (existing !== undefined) return normalized;
		const name = entityNameByNorm.get(normalized) ?? rawName.trim();
		if (name.length > 0) cast.set(normalized, { who: name, lastFloorNo: null });
		return normalized;
	};
	const noteFloor = (rawName: string, floorNo: number | null): void => {
		const normalized = addCast(rawName);
		if (normalized === null) return;
		const member = cast.get(normalized);
		if (member === undefined) return;
		if (
			floorNo !== null &&
			(member.lastFloorNo === null || floorNo > member.lastFloorNo)
		) {
			member.lastFloorNo = floorNo;
		}
	};
	for (const event of readAllPathEvents(store, anchor)) {
		const floorNo = floorOf.get(event.sourceNodeId) ?? null;
		for (const name of event.participants) noteFloor(name, floorNo);
		for (const name of event.knowers) {
			if (name !== "*") noteFloor(name, floorNo);
		}
	}
	for (const secret of secrets) {
		for (const name of secret.knowers) addCast(name);
		for (const name of Object.keys(secret.mistakenBeliefs)) addCast(name);
	}

	const learned = new Map<
		string,
		{ readonly nodeId: string | null; readonly floorNo: number | null }
	>();
	const selectedKey =
		who === undefined || who === null ? null : normalizeEntityName(who);
	if (selectedKey !== null && cast.has(selectedKey)) {
		const position = new Map(
			[...floorOf].map(([id, floorNo]) => [id, floorNo - 1] as const),
		);
		const nodeAtPosition = new Map(
			[...floorOf].map(([id, floorNo]) => [floorNo - 1, id] as const),
		);
		for (const [key, at] of readKnowledgePositions(store, anchor, position)) {
			const { who: rawWho, factId } = splitKnowledgeKey(key);
			if (normalizeEntityName(rawWho) !== selectedKey) continue;
			learned.set(factId, {
				nodeId: nodeAtPosition.get(at) ?? null,
				floorNo: at + 1,
			});
		}
	}

	const selected: {
		known: KnownFact[];
		mistaken: MistakenFact[];
		unrecorded: KnowledgeFact[];
	} = { known: [], mistaken: [], unrecorded: [] };
	const selectedExists =
		selectedKey !== null && cast.has(selectedKey) ? selectedKey : null;
	const counts = new Map(
		[...cast.keys()].map((normalized) => [
			normalized,
			{ known: 0, mistaken: 0, unrecorded: 0 },
		]),
	);
	for (const secret of secrets) {
		const knowerNames = new Set(
			secret.knowers.map((name) => normalizeEntityName(name)),
		);
		const beliefs = new Map<string, string>();
		for (const [name, belief] of Object.entries(secret.mistakenBeliefs)) {
			const normalized = normalizeEntityName(name);
			if (!beliefs.has(normalized)) beliefs.set(normalized, belief);
		}
		let selectedFact: KnowledgeFact | null = null;
		for (const [normalized, count] of counts) {
			if (knowerNames.has(normalized)) {
				count.known += 1;
				if (normalized === selectedExists) {
					selectedFact ??= factOf(secret);
					const source = learned.get(secret.id);
					selected.known.push({
						...selectedFact,
						learnedFloorNo: source?.floorNo ?? null,
						learnedNodeId: source?.nodeId ?? null,
					});
				}
				continue;
			}
			const belief = beliefs.get(normalized);
			if (belief !== undefined) {
				count.mistaken += 1;
				if (normalized === selectedExists) {
					selectedFact ??= factOf(secret);
					selected.mistaken.push({ ...selectedFact, belief });
				}
			} else {
				count.unrecorded += 1;
				if (normalized === selectedExists) {
					selectedFact ??= factOf(secret);
					selected.unrecorded.push(selectedFact);
				}
			}
		}
	}
	selected.known.sort(compareFacts);
	selected.mistaken.sort(compareFacts);
	selected.unrecorded.sort(compareFacts);

	const entries = [...cast].map(([normalized, member]) => {
		const count = counts.get(normalized);
		if (count === undefined) throw new Error(`人物计数缺失：${member.who}`);
		return {
			who: member.who,
			knownCount: count.known,
			mistakenCount: count.mistaken,
			unrecordedCount: count.unrecorded,
			lastFloorNo: member.lastFloorNo,
		};
	});
	entries.sort(
		(a, b) =>
			(b.lastFloorNo ?? -1) - (a.lastFloorNo ?? -1) ||
			a.who.localeCompare(b.who, "zh-CN"),
	);
	return {
		storyId,
		nodeId: anchor,
		cast: entries,
		selected:
			selectedExists === null
				? null
				: {
						who: cast.get(selectedExists)?.who ?? who ?? "",
						...selected,
					},
	};
}
