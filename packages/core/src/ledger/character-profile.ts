import {
	CHARACTER_PROFILE_FIELDS,
	CHARACTER_PROFILE_FIELD_LABELS,
	CHARACTER_PROFILE_TEXT_LIMIT,
	type CharacterProfile,
	type CharacterProfileField,
	type CharacterProfileNote,
	type CharacterProfileScene,
	type ProfileSceneArchive,
	SCENE_INFORMED_VIA,
	type SceneInformed,
	type SceneInformedVia,
	type SceneProfileUpdate,
	assertSceneArchiveLinks,
	assertSceneInformed,
	assertSceneInformedList,
	assertSceneProfileUpdate,
	assertSceneProfileUpdates,
	isSceneInformedVia,
} from "../domain/scene-records.js";
import { isJsonObject } from "../json.js";
import type { StoryStore } from "../store/story-store.js";

export {
	assertSceneArchiveLinks,
	assertSceneInformed,
	assertSceneInformedList,
	assertSceneProfileUpdate,
	assertSceneProfileUpdates,
	CHARACTER_PROFILE_FIELD_LABELS,
	CHARACTER_PROFILE_FIELDS,
	CHARACTER_PROFILE_TEXT_LIMIT,
	type CharacterProfile,
	type CharacterProfileField,
	type CharacterProfileNote,
	type CharacterProfileScene,
	isSceneInformedVia,
	type ProfileSceneArchive,
	SCENE_INFORMED_VIA,
	type SceneInformed,
	type SceneInformedVia,
	type SceneProfileUpdate,
};

interface ProfileAccumulator {
	readonly notes: CharacterProfileNote[];
	lastScene: CharacterProfileScene | null;
}

/**
 * 按路径顺序累加场次归档里的人物档案；分支切换后只保留当前分支上的场次。
 * 上次出场取最后一场该人物在场的归档。
 */
export function readCharacterProfiles(
	store: StoryStore,
	nodeId: string,
): readonly CharacterProfile[] {
	const archives = store.listSceneArchivesAlongPath(nodeId);
	const byWho = new Map<string, ProfileAccumulator>();
	const ensure = (who: string): ProfileAccumulator => {
		const existing = byWho.get(who);
		if (existing !== undefined) return existing;
		const created: ProfileAccumulator = { notes: [], lastScene: null };
		byWho.set(who, created);
		return created;
	};
	for (const archive of archives) {
		const scene = {
			endNodeId: archive.endNodeId,
			startNodeId: archive.startNodeId,
		};
		for (const who of archive.present) ensure(who).lastScene = scene;
		for (const update of archive.profiles) {
			const entry = ensure(update.who);
			for (const field of CHARACTER_PROFILE_FIELDS) {
				const text = update[field];
				if (text === null) continue;
				entry.notes.push({
					field,
					text,
					sceneEndNodeId: archive.endNodeId,
					sceneStartNodeId: archive.startNodeId,
				});
			}
		}
	}
	return [...byWho.entries()].map(([who, entry]) => ({
		who,
		notes: [...entry.notes],
		lastScene: entry.lastScene,
	}));
}

/** 一场里谁知道什么：`informed` 为在场或后续被告知的知情者，`uninformed` 仅作只读统计对照。 */
export interface SceneKnowledgeFact {
	readonly endNodeId: string;
	readonly startNodeId: string;
	readonly summary: string;
	readonly present: readonly string[];
	readonly informed: readonly string[];
	readonly uninformed: readonly string[];
}

export interface SceneKnowledge {
	readonly cast: readonly string[];
	readonly facts: readonly SceneKnowledgeFact[];
}

const KNOWLEDGE_KEY_SEP = "\u0000";

function knowledgeKey(who: string, factId: string): string {
	return `${who}${KNOWLEDGE_KEY_SEP}${factId}`;
}

/** 拆开 knowledgeKey；投影按归一化名匹配时需要键里的原始名。 */
export function splitKnowledgeKey(key: string): {
	readonly who: string;
	readonly factId: string;
} {
	const at = key.indexOf(KNOWLEDGE_KEY_SEP);
	return { who: key.slice(0, at), factId: key.slice(at + 1) };
}

/**
 * 知情由在场推导：在那一场里，或者之后某一场里被告知，才算知情。
 * 旧的 `knowledge` 事实也参与推导：`factId` 指向该场或其开出的线索，
 * 且写入位置不早于这一场，就算知道。
 */
export function readSceneKnowledge(
	store: StoryStore,
	nodeId: string,
): SceneKnowledge {
	const archives = store.listSceneArchivesAlongPath(nodeId);
	if (archives.length === 0) return { cast: [], facts: [] };
	const position = new Map(
		store.getPathToNode(nodeId).map((node, index) => [node.id, index]),
	);
	const cast: string[] = [];
	const seenCast = new Set<string>();
	for (const archive of archives) {
		for (const who of archive.present) {
			if (seenCast.has(who)) continue;
			seenCast.add(who);
			cast.push(who);
		}
	}
	const informed = new Set<string>();
	for (const archive of archives) {
		const archivePosition = position.get(archive.endNodeId);
		if (archivePosition === undefined) continue;
		for (const entry of archive.informed) {
			const factPosition = position.get(entry.factId);
			if (factPosition === undefined || factPosition > archivePosition) {
				continue;
			}
			informed.add(knowledgeKey(entry.who, entry.factId));
		}
	}
	const knownAt = readKnowledgePositions(store, nodeId, position);
	const facts: SceneKnowledgeFact[] = archives.map((archive) => {
		const archivePosition = position.get(archive.endNodeId) ?? -1;
		const present = new Set(archive.present);
		const informedCast = cast.filter((who) => {
			if (present.has(who)) return true;
			if (informed.has(knowledgeKey(who, archive.endNodeId))) return true;
			const sceneKnown = knownAt.get(knowledgeKey(who, archive.endNodeId));
			if (sceneKnown !== undefined && sceneKnown >= archivePosition) {
				return true;
			}
			for (const clueId of archive.cluesOpened) {
				const clueKnown = knownAt.get(knowledgeKey(who, clueId));
				if (clueKnown !== undefined && clueKnown >= archivePosition) {
					return true;
				}
			}
			return false;
		});
		const informedSet = new Set(informedCast);
		const uninformed = cast.filter((who) => !informedSet.has(who));
		return {
			endNodeId: archive.endNodeId,
			startNodeId: archive.startNodeId,
			summary: archive.summary,
			present: [...archive.present],
			informed: informedCast,
			uninformed,
		};
	});
	return { cast, facts };
}

/**
 * 旧的 `knowledge` 事实按楼层顺序叠加：条目 id 到 `factId` 的对应关系记在
 * 这里，删除时一并撤掉，位置用于判断得知发生在这一场之后。
 */
export function readKnowledgePositions(
	store: StoryStore,
	nodeId: string,
	position: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
	const entryFacts = new Map<string, string>();
	const knownAt = new Map<string, number>();
	for (const diff of store.getStateDiffsAlongPath(nodeId)) {
		if (diff.path.length < 3 || diff.path[0] !== "knowledge") continue;
		const who = diff.path[1];
		const entryId = diff.path[2];
		if (typeof who !== "string" || typeof entryId !== "string") continue;
		const nodePosition = position.get(diff.nodeId);
		if (nodePosition === undefined) continue;
		const entryKey = `${who}\u0000${entryId}`;
		if (diff.op === "delete") {
			const factId = entryFacts.get(entryKey);
			entryFacts.delete(entryKey);
			if (factId !== undefined) knownAt.delete(knowledgeKey(who, factId));
			continue;
		}
		if (!isJsonObject(diff.value)) continue;
		const factId = diff.value.factId;
		if (typeof factId !== "string" || factId.length === 0) continue;
		entryFacts.set(entryKey, factId);
		knownAt.set(knowledgeKey(who, factId), nodePosition);
	}
	return knownAt;
}
