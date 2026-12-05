import { parseJsonOutputObject } from "../domain/json-output.js";
import type { NotebookPatch } from "../domain/memory.js";
import {
	type NewSceneArchive,
	SCENE_ARCHIVE_JOB_KIND,
	type SceneArchive,
	type SceneStateChange,
	assertNewSceneArchive,
	assertSceneStateChange,
	assertSceneStateChanges,
} from "../domain/scene-records.js";
import {
	OPEN_THREAD_STATUSES,
	type OpenThreadStatus,
} from "../domain/world-codex.js";
import { assertPlainObject, isJsonObject, rejectUnknownKeys } from "../json.js";
import type { StoryStore } from "../store/story-store.js";
import {
	type SceneInformed,
	type SceneProfileUpdate,
	assertSceneArchiveLinks,
	assertSceneInformedList,
	assertSceneProfileUpdates,
} from "./character-profile.js";
import {
	type SceneBoundary,
	type SceneSegment,
	readSceneSegments,
} from "./scenes.js";
import { AFFECTION_LEVELS, type AffectionLevel } from "./schema.js";

export {
	SCENE_ARCHIVE_JOB_KIND,
	assertNewSceneArchive,
	assertSceneStateChange,
	assertSceneStateChanges,
	type NewSceneArchive,
	type SceneArchive,
	type SceneStateChange,
} from "../domain/scene-records.js";

const RESPONSE_KEYS = [
	"summary",
	"present",
	"profiles",
	"informed",
	"stateChanges",
	"cluesOpened",
	"cluesClosed",
	"notebook",
	"emotionArcs",
	"motivations",
	"openThreads",
	"entityStates",
] as const;

const NOTEBOOK_KEYS = ["who", "now", "past", "base"] as const;

export interface SceneEmotionArcUpdate {
	readonly from: string;
	readonly to: string;
	readonly affectionInner?: AffectionLevel;
	readonly affectionOuter?: AffectionLevel;
	readonly inertia?: number;
	readonly turningPoint?: string;
	readonly reason?: string;
}

export interface SceneActorMotivation {
	readonly who: string;
	readonly surfaceAttitude: string;
	readonly trueDesire: string;
	readonly hiding: string;
}

export interface SceneOpenThreadUpdate {
	readonly id?: string;
	readonly title: string;
	readonly status?: OpenThreadStatus;
	readonly entityNames?: readonly string[];
	readonly locationName?: string | null;
}

export interface SceneEntityStateUpdate {
	readonly who: string;
	readonly selfReality?: string | null;
	readonly publicReputation?: string | null;
	readonly baseProfileDirty?: boolean;
}

/** 归档输出里由模型填写的部分。 */
export interface ParsedSceneArchive {
	readonly summary: string;
	readonly present: readonly string[];
	readonly profiles: readonly SceneProfileUpdate[];
	readonly informed: readonly SceneInformed[];
	readonly stateChanges: readonly SceneStateChange[];
	readonly cluesOpened: readonly string[];
	readonly cluesClosed: readonly string[];
	readonly notebook: readonly NotebookPatch[];
	readonly emotionArcs: readonly SceneEmotionArcUpdate[];
	readonly motivations: readonly SceneActorMotivation[];
	readonly openThreads: readonly SceneOpenThreadUpdate[];
	readonly entityStates: readonly SceneEntityStateUpdate[];
}

/**
 * 解析归档输出。线索 id 必须出现在这一场结束时的台账里，标为收了的线索
 * 还必须是已兑现状态；对不上整次拒绝，让任务框架重试。
 */
export function parseSceneArchiveResponse(
	text: string,
	clueSnapshot: unknown,
): ParsedSceneArchive {
	const record = assertPlainObject(
		parseJsonOutputObject(text, "场次归档"),
		"场次归档",
	);
	rejectUnknownKeys(record, RESPONSE_KEYS, "场次归档");
	const summary = requireNonEmptyString(record.summary, "场次归档.summary");
	const present = readStringArray(record.present, "场次归档.present");
	const profiles = assertSceneProfileUpdates(
		record.profiles ?? [],
		"场次归档.profiles",
	);
	const informed = assertSceneInformedList(
		record.informed ?? [],
		"场次归档.informed",
	);
	assertSceneArchiveLinks(present, profiles, informed, "场次归档");
	const stateChanges = assertSceneStateChanges(
		record.stateChanges,
		"场次归档.stateChanges",
	);
	const cluesOpened = readStringArray(
		record.cluesOpened,
		"场次归档.cluesOpened",
	);
	const cluesClosed = readStringArray(
		record.cluesClosed,
		"场次归档.cluesClosed",
	);
	const clues = isJsonObject(clueSnapshot) ? clueSnapshot : {};
	for (const id of cluesOpened) {
		if (!Object.hasOwn(clues, id)) {
			throw new Error(`场次归档.cluesOpened 里的线索在台账里不存在：${id}`);
		}
	}
	for (const id of cluesClosed) {
		const clue = clues[id];
		const status = isJsonObject(clue) ? clue.status : undefined;
		if (!Object.hasOwn(clues, id)) {
			throw new Error(`场次归档.cluesClosed 里的线索在台账里不存在：${id}`);
		}
		if (status !== "fulfilled") {
			throw new Error(`场次归档.cluesClosed 里的线索没有兑现：${id}`);
		}
	}
	return {
		summary,
		present,
		profiles,
		informed,
		stateChanges,
		cluesOpened,
		cluesClosed,
		notebook: readNotebookPatches(record.notebook, present),
		emotionArcs: readEmotionArcs(record.emotionArcs),
		motivations: readMotivations(record.motivations, present),
		openThreads: readOpenThreads(record.openThreads),
		entityStates: readEntityStates(record.entityStates, present),
	};
}

function readEmotionArcs(value: unknown): SceneEmotionArcUpdate[] {
	if (!Array.isArray(value)) return [];
	const allowed = new Set<string>(AFFECTION_LEVELS);
	const out: SceneEmotionArcUpdate[] = [];
	for (const item of value) {
		if (!isJsonObject(item)) continue;
		const from = typeof item.from === "string" ? item.from.trim() : "";
		const to = typeof item.to === "string" ? item.to.trim() : "";
		if (from.length === 0 || to.length === 0 || from === to) continue;
		const affectionInner =
			typeof item.affectionInner === "string" &&
			allowed.has(item.affectionInner)
				? (item.affectionInner as AffectionLevel)
				: undefined;
		const affectionOuter =
			typeof item.affectionOuter === "string" &&
			allowed.has(item.affectionOuter)
				? (item.affectionOuter as AffectionLevel)
				: undefined;
		const inertia =
			typeof item.inertia === "number" &&
			Number.isFinite(item.inertia) &&
			item.inertia >= 0 &&
			item.inertia <= 1
				? item.inertia
				: undefined;
		const turningPoint =
			typeof item.turningPoint === "string" &&
			item.turningPoint.trim().length > 0
				? item.turningPoint.trim()
				: undefined;
		const reason =
			typeof item.reason === "string" && item.reason.trim().length > 0
				? item.reason.trim()
				: undefined;
		if (
			affectionInner === undefined &&
			affectionOuter === undefined &&
			inertia === undefined &&
			turningPoint === undefined
		) {
			continue;
		}
		out.push({
			from,
			to,
			...(affectionInner === undefined ? {} : { affectionInner }),
			...(affectionOuter === undefined ? {} : { affectionOuter }),
			...(inertia === undefined ? {} : { inertia }),
			...(turningPoint === undefined ? {} : { turningPoint }),
			...(reason === undefined ? {} : { reason }),
		});
	}
	return out;
}

function readMotivations(
	value: unknown,
	present: readonly string[],
): SceneActorMotivation[] {
	if (!Array.isArray(value)) return [];
	const out: SceneActorMotivation[] = [];
	for (const item of value) {
		if (!isJsonObject(item)) continue;
		const who = typeof item.who === "string" ? item.who.trim() : "";
		if (who.length === 0 || !present.includes(who)) continue;
		const surfaceAttitude =
			typeof item.surfaceAttitude === "string"
				? item.surfaceAttitude.trim()
				: "";
		const trueDesire =
			typeof item.trueDesire === "string" ? item.trueDesire.trim() : "";
		const hiding = typeof item.hiding === "string" ? item.hiding.trim() : "";
		if (
			surfaceAttitude.length === 0 &&
			trueDesire.length === 0 &&
			hiding.length === 0
		) {
			continue;
		}
		out.push({
			who,
			surfaceAttitude: surfaceAttitude || "平常应对",
			trueDesire: trueDesire || "待观察",
			hiding: hiding || "无明显隐瞒",
		});
	}
	return out;
}

function readOpenThreads(value: unknown): SceneOpenThreadUpdate[] {
	if (!Array.isArray(value)) return [];
	const allowedStatuses = new Set<string>(OPEN_THREAD_STATUSES);
	const out: SceneOpenThreadUpdate[] = [];
	for (const item of value) {
		if (!isJsonObject(item)) continue;
		const title = typeof item.title === "string" ? item.title.trim() : "";
		if (title.length === 0) continue;
		const id =
			typeof item.id === "string" && item.id.trim().length > 0
				? item.id.trim()
				: undefined;
		const status =
			typeof item.status === "string" && allowedStatuses.has(item.status)
				? (item.status as OpenThreadStatus)
				: undefined;
		const entityNames = Array.isArray(item.entityNames)
			? item.entityNames
					.filter((name): name is string => typeof name === "string")
					.map((name) => name.trim())
					.filter((name) => name.length > 0)
			: undefined;
		const locationName =
			typeof item.locationName === "string" &&
			item.locationName.trim().length > 0
				? item.locationName.trim()
				: item.locationName === null
					? null
					: undefined;
		out.push({
			...(id === undefined ? {} : { id }),
			title,
			...(status === undefined ? {} : { status }),
			...(entityNames === undefined ? {} : { entityNames }),
			...(locationName === undefined ? {} : { locationName }),
		});
	}
	return out;
}

function readEntityStates(
	value: unknown,
	present: readonly string[],
): SceneEntityStateUpdate[] {
	if (!Array.isArray(value)) return [];
	const out: SceneEntityStateUpdate[] = [];
	for (const item of value) {
		if (!isJsonObject(item)) continue;
		const who = typeof item.who === "string" ? item.who.trim() : "";
		if (who.length === 0 || !present.includes(who)) continue;
		const selfReality =
			typeof item.selfReality === "string" && item.selfReality.trim().length > 0
				? item.selfReality.trim()
				: item.selfReality === null
					? null
					: undefined;
		const publicReputation =
			typeof item.publicReputation === "string" &&
			item.publicReputation.trim().length > 0
				? item.publicReputation.trim()
				: item.publicReputation === null
					? null
					: undefined;
		const baseProfileDirty =
			typeof item.baseProfileDirty === "boolean"
				? item.baseProfileDirty
				: undefined;
		if (
			selfReality === undefined &&
			publicReputation === undefined &&
			baseProfileDirty === undefined
		) {
			continue;
		}
		out.push({
			who,
			...(selfReality === undefined ? {} : { selfReality }),
			...(publicReputation === undefined ? {} : { publicReputation }),
			...(baseProfileDirty === undefined ? {} : { baseProfileDirty }),
		});
	}
	return out;
}

/**
 * 记事页补丁格式不对时只丢掉那一条（v5：格式问题由程序修复，不打回）；
 * 补丁的人物必须在这一场在场。
 */
function readNotebookPatches(
	value: unknown,
	present: readonly string[],
): NotebookPatch[] {
	if (!Array.isArray(value)) return [];
	const patches: NotebookPatch[] = [];
	for (const item of value) {
		if (!isJsonObject(item)) continue;
		if (
			Object.keys(item).some(
				(key) => !(NOTEBOOK_KEYS as readonly string[]).includes(key),
			)
		) {
			continue;
		}
		const who = typeof item.who === "string" ? item.who.trim() : "";
		if (who.length === 0 || !present.includes(who)) continue;
		const text = (field: unknown): string | null =>
			typeof field === "string" && field.trim().length > 0
				? field.trim()
				: null;
		patches.push({
			who,
			now: text(item.now),
			past: text(item.past),
			base: text(item.base),
		});
	}
	return patches;
}

export interface PendingScene {
	readonly segment: SceneSegment & {
		readonly endNodeId: string;
		readonly boundary: SceneBoundary;
	};
}

export function findSceneNeedingArchive(
	store: StoryStore,
	storyId: string,
	maxSceneFloors: number,
): PendingScene | null {
	const head = store.getHead(storyId);
	if (head === null) return null;
	const scenes = readSceneSegments(store, head.id, maxSceneFloors);
	for (const segment of scenes) {
		if (segment.endNodeId === null || segment.boundary === null) continue;
		// 场末整理滞后一楼：场末那一楼还是 head 时玩家仍可能重写它，等玩家在它
		// 之后发出下一条输入再编译，免得重写造成重复编译（v5 §3.2）。
		if (segment.endNodeId === head.id) continue;
		const archive = store.getSceneArchive(segment.endNodeId);
		if (archive === null) {
			return {
				segment: {
					...segment,
					endNodeId: segment.endNodeId,
					boundary: segment.boundary,
				},
			};
		}
		const stale =
			archive.startNodeId !== segment.startNodeId ||
			archive.floorCount !== segment.floorIds.length ||
			archive.boundary !== segment.boundary;
		if (stale) {
			return {
				segment: {
					...segment,
					endNodeId: segment.endNodeId,
					boundary: segment.boundary,
				},
			};
		}
	}
	return null;
}

function readStringArray(value: unknown, label: string): readonly string[] {
	if (!Array.isArray(value)) {
		throw new Error(`${label} 必须是数组`);
	}
	const seen = new Set<string>();
	const result: string[] = [];
	for (const [index, item] of value.entries()) {
		if (typeof item !== "string" || item.trim().length === 0) {
			throw new Error(`${label}[${index}] 必须是非空字符串`);
		}
		const text = item.trim();
		if (seen.has(text)) continue;
		seen.add(text);
		result.push(text);
	}
	return result;
}

function requireNonEmptyString(value: unknown, label: string): string {
	if (typeof value !== "string" || value.trim().length === 0) {
		throw new Error(`${label} 必须是非空字符串`);
	}
	return value.trim();
}
